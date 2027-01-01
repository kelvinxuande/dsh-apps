import { createHash, randomUUID } from 'node:crypto'
import {createServer} from 'node:net'
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { parse } from 'yaml'
import { bundleFingerprint, fingerprintProblem } from '../lib/fingerprint.js'
import { checkBundle } from '../lib/check.js'
import { listLibrary } from '../lib/library.js'
import { startSandbox, sandboxProblem } from '../lib/sandbox.js'
import { runTrial } from '../lib/trial.js'
import { checkScreen } from '../bench/app-check.mjs'
import { standInSources } from '../bench/task-hash.mjs'
import { dependencies } from './library-dependencies.mjs'
import { fileURLToPath } from 'node:url'

const base = fileURLToPath(new URL('../', import.meta.url))
const read = file => readFile(file, 'utf8')
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
export const now = () => new Date().toISOString()
export async function save(path, value) {
  await mkdir(dirname(path), {recursive:true,mode:0o700})
  const temp = path + '.' + randomUUID()
  await writeFile(temp, JSON.stringify(value, null, 2)+'\n', {mode:0o600,flag:'wx'})
  await rename(temp, path)
}

export function order(spec) {
  const result = [], visiting = new Set()
  function visit(name) {
    if (result.includes(name)) return
    if (!Object.hasOwn(spec,name)) throw Error('Unknown dependency ' + name)
    if (visiting.has(name)) throw Error('Cyclic dependency at ' + name)
    visiting.add(name)
    for (const d of spec[name].depends ?? []) visit(d)
    visiting.delete(name)
    result.push(name)
  }
  Object.keys(spec).forEach(visit)
  return result
}

export function mutation(text, [before, after]) {
  if (!before || typeof after !== 'string' || before === after || text.split(before).length !== 2)
    throw Error('Mutation no longer uniquely matches the source')
  return text.replace(before, () => after)
}

export async function inventory(root, runtime) {
  const spec = parse(await read(join(root,'verification.yml')))
  if (spec.version !== 1) throw Error('Unsupported verification contract version')
  const tasks = parse(await read(join(base,'bench/tasks-app.yml')))
  const items = await listLibrary(root, bundleFingerprint)
  const catalog = new Map(items.map(i => [i.name,i]))
  if (catalog.size !== items.length) throw Error('Duplicate bundle names')
  for (const item of items) if (!Object.hasOwn(spec.bundles,item.name)) throw Error('No contract for ' + item.name)
  const graph = {}
  for (const name of order(spec.bundles)) {
    const definition = spec.bundles[name], item = catalog.get(name)
    if (!item || !/^[a-z0-9-]+$/.test(name)) throw Error('Missing bundle ' + name)
    if (fingerprintProblem(item.fingerprint)) throw Error(name + ': ' + item.fingerprint)
    const file = definition.file ?? 'index.js'
    if (!['index.js','client.js'].includes(file)) throw Error('Invalid mutation file')
    const issues = await dependencies(item.dir)
    const key = hash([runtime, spec.version, definition, item.fingerprint, issues,
      (definition.depends ?? []).map(n => graph[n].key)])
    graph[name] = {...definition, name, dir:item.dir, role:item.role, file, fingerprint:item.fingerprint, version:item.version, issues, key}
  }
  const cases = []
  for (const app of Object.values(graph).filter(i => i.case)) {
    const task = tasks.find(t => t.id === app.case && t.split === 'train')
    if (!task?.check.screen) throw Error('No independent training case for ' + app.name)
    const subjects = order(graph).filter(n => closure(graph, app.name).has(n)).map(n => graph[n])
    const screen = structuredClone(task.check.screen)
    const files = [join(base,'bench/app-check.mjs'),fileURLToPath(import.meta.url)]
    for (const step of screen.steps) {
      if (step.file) for (const f of [step.file].flat()) files.push(join(base,'bench/stand-ins',f))
      if (step.action === 'expect' && subjects.some(s=>s.twin[2]===step.text)) step.within=20
    }
    for (const s of subjects) if (!screen.steps.some(step => step.action==='expect' && step.text===s.twin[2]))
      throw Error('Missing twin assertion for '+s.name)
    // A stand-in's answers may come from one it imports.
    const standIn = screen.standIn ? await standInSources(screen.standIn) : []
    const key = hash([app.key, screen, standIn, await Promise.all(files.map(f => readFile(f).then(hash)))])
    cases.push({name:app.name, id:app.case, key, subjects, screen})
  }
  for (const name of Object.keys(graph)) if (!cases.some(c=>c.subjects.some(s=>s.name===name))) throw Error('No trial for '+name)
  return {graph,cases}
}

function closure(graph, name, seen = new Set()) {
  if (!seen.has(name)) {
    seen.add(name)
    for (const d of graph[name].depends ?? []) closure(graph,d,seen)
  }
  return seen
}

export function select(cases, previous, {bundle,changed,resume}) {
  if (bundle && !cases.some(c=>c.subjects.some(s=>s.name===bundle))) throw Error('Unknown bundle '+bundle)
  return cases.filter(c=>{
    if (bundle && !c.subjects.some(s=>s.name===bundle)) return false
    const old=previous[c.name]
    return !(changed || resume) || old?.key!==c.key || old?.status!=='passed'
  })
}

export async function localChecks(item, version) {
  const result = await checkBundle(item.dir, {dshVersion:version,runTests:false})
  const checks = result.checks.filter(c=>!c.ok).map(c=>c.name)
  if (checks.length || item.issues.length) return {checks, dependencies:item.issues, ok:false}
  if (item.packageTests === false) return {checks,tests:null,reason:'no package suite',ok:true}
  const temp = await mkdtemp(join(tmpdir(),'dsh-check-'))
  let sandbox
  try {
    if (sandboxProblem()) throw Error('Sandbox unavailable')
    const ports=[], args=[]
    // On macOS only the declared port may be reached. Bind the test's ephemeral
    // HTTP fixture to that port. A competing listener makes the test fail.
    if(process.platform==='darwin' && ['cycle-board','drive-sweeper','issue-triage'].includes(item.name)){
      const server=createServer()
      await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
      ports.push(server.address().port)
      await new Promise(resolve=>server.close(resolve))
      const preload=join(temp,'fixture.cjs')
      await writeFile(preload,`const proto=require('node:net').Server.prototype, listen=proto.listen
proto.listen=function(...args){
  if(args[0]===0 && args[1]==='127.0.0.1')args[0]=${ports[0]}
  return listen.apply(this,args)
}`)
      args.push('--require',preload)
    }
    sandbox = await startSandbox({dsh:process.execPath, base:temp, read:[item.dir], hosts:[],ports})
    const {stdout} = await promisify(execFile)(sandbox.dsh,[...args,'--test','--test-reporter=tap','test/**/*.test.mjs'],
      {cwd:item.dir,env:sandbox.env,timeout:180000,maxBuffer:8_000_000})
    const passed = Number(stdout.match(/^# pass (\d+)$/m)?.[1] ?? 0)
    return {checks,tests:passed,ok:passed>0}
  } catch (e) {return {checks,ok:false,reason:e.killed?'package test timeout':'package tests or sandbox failed',code:e.code}}
  finally {await sandbox?.stop();await rm(temp,{recursive:true,force:true})}
}

export function caught(result, target) {
  const failed=result.screen?.find(s=>!s.ok)
  return !result.pass && result.loaded && !result.loadFailures?.length && !result.pageErrors?.length &&
    !!failed && failed.step.startsWith('expect ') && failed.step.includes('"'+target+'"') &&
    /not shown within/.test(failed.detail ?? '')
}

async function evaluate(spec, subjects, host) {
  let trialResult
  const result = await checkScreen(spec.screen, subjects, {...host,primaryOnly:true,
    trial:async options => {
      trialResult=await runTrial({...options,sandbox:true,timeoutMs:300000})
      return trialResult
    }})
  const failure=result.screen?.find(s=>!s.ok)
  return {pass:result.pass, loaded:result.loaded, stepsPassed:result.stepsPassed, stepsTotal:result.stepsTotal,
    failedStep:failure?.step, setup:!result.loaded, serviceFailures:result.serviceProblems?.length ?? 0,
    error: result.pass ? undefined : failure?.step ?? (result.serviceProblems?.length?'service assertions':'trial setup or execution'),
    tools:trialResult?.toolsSucceeded, durationMs:trialResult?.durationMs,
    detected:subjects.filter(s=>caught(result,s.twin[2])).map(s=>s.name)}
}

async function twin(spec, subject, host) {
  const temp = await mkdtemp(join(tmpdir(),'dsh-twin-'))
  try {
    const dir=join(temp,subject.name+'-twin')
    await cp(subject.dir,dir,{recursive:true,verbatimSymlinks:true})
    if(await bundleFingerprint(dir)!==subject.fingerprint) throw Error('copy differs')
    const file=join(dir,subject.file)
    await writeFile(file,mutation(await read(file),subject.twin))
    const fingerprint=await bundleFingerprint(dir)
    if(fingerprintProblem(fingerprint)||fingerprint===subject.fingerprint) throw Error('invalid twin')
    const result=await evaluate(spec,spec.subjects.map(s=>s===subject?{...s,dir}:s),host)
    return {name:subject.name,fingerprint,assertion:subject.twin[2],caught:result.detected.includes(subject.name),result}
  } finally {await rm(temp,{recursive:true,force:true})}
}

export async function verifyCase(spec, local, host) {
  const checks=Object.fromEntries(spec.subjects.map(s=>[s.name,local[s.name]]))
  const record={id:spec.id,key:spec.key,at:now(),checks,status:'failed',
    composition:spec.subjects.map(({name,version,fingerprint,operations})=>({name,version,fingerprint,operations})),twins:[]}
  try {
    if(Object.values(checks).some(c=>!c?.ok)) return Object.assign(record,{reason:'local checks failed'})
    record.trial=await evaluate(spec,spec.subjects,host)
    if(!record.trial.pass) return Object.assign(record,{reason:record.trial.error})
    for (const s of spec.subjects) {
      try {record.twins.push(await twin(spec,s,host))}
      catch(e) {record.twins.push({name:s.name,caught:false,error:e.message==='Mutation no longer uniquely matches the source'?e.message:'twin setup failed'})}
    }
    for(const s of spec.subjects) if(await bundleFingerprint(s.dir)!==s.fingerprint) return Object.assign(record,{reason:'source changed during verification'})
    if (record.twins.every(t=>t.caught)) record.status='passed'
    else record.reason='twin survived or its failure was inconclusive'
    return record
  } catch {return Object.assign(record,{reason:'trial infrastructure error'})}
  finally {record.finished=now()}
}

