import {due,review,stage} from './verification-report.mjs'
import {parseArgs} from 'node:util'
import {readFile,realpath} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {appsHome,findDsh,profileDir} from '../lib/runtime.js'
import {libraryRoot} from '../lib/library.js'
import {keyResolver} from '../bench/driver.mjs'
import {inventory,localChecks,now,save,select,verifyCase} from './verification.mjs'

const {values:a}=parseArgs({options:{
  library:{type:'string'},bundle:{type:'string'},jobs:{type:'string',default:'2'},
  'due-days':{type:'string'},'stage-failed':{type:'boolean'},'digest-checks':{type:'boolean'},
  all:{type:'boolean'},changed:{type:'boolean'},resume:{type:'boolean'},plan:{type:'boolean'},
  'live-read':{type:'boolean'},'local-only':{type:'boolean'}
}})
const days=Number(a['due-days'])
if(a['due-days']!==undefined&&(!Number.isInteger(days)||days<1))throw Error('Choose a positive number of days')
if(a['stage-failed']&&a['local-only'])throw Error('Staging requires trial results')
if([a.all,a.changed,a.resume,days].filter(Boolean).length>1) throw Error('Choose one selection mode')
const jobs=Number(a.jobs)
if(!Number.isInteger(jobs)||jobs<1||jobs>4) throw Error('Choose 1 to 4 workers')
const root=await realpath(a.library || libraryRoot() || resolve(fileURLToPath(new URL('../../../../dsh-apps-library',import.meta.url))))
const version=JSON.parse(await readFile(join(process.env.DSH_APP||'/Applications/DeepSeek Harness.app','Contents/Resources/runtime/primary-runtime/runtime.json'),'utf8')).desktopVersion
const runtime={dsh:version,node:process.version,platform:process.platform,arch:process.arch}
const {graph,cases}=await inventory(root,runtime)
const dir=join(appsHome(),'revalidation',encodeURIComponent(root))
const previous={}
for(const c of cases){
  try { previous[c.name]=JSON.parse(await readFile(join(dir,'latest',c.name+'.json'),'utf8')) } catch(e){if(e.code!=='ENOENT') throw e}
}
const queue=select(cases,previous,a).filter(c=>!days||previous[c.name]?.key!==c.key||
  previous[c.name]?.status!=='passed'||due(previous[c.name],days))
const subjects=[...new Set(queue.flatMap(c=>c.subjects))]
console.log(queue.length+' cases, '+subjects.length+' bundles:',subjects.map(s=>s.name).join(', '))
if(a['digest-checks']&&!graph['show-hn-digest'])throw Error('No digest in this library')
if(a.plan)process.exit(0)
const run=join(dir,randomUUID())
const summary={started:now(),runtime,root,requested:queue.map(c=>c.name),local:{},cases:{}}
console.log('Report',run)
const host=a['local-only']||!queue.length?undefined:{dsh:findDsh(),resolveKey:await keyResolver(),sourceProfileDir:profileDir()}
if(host&&!host.dsh)throw Error('Harness unavailable')
async function pool(list, fn) {
  const pending=[...list]
  await Promise.all(Array.from({length:jobs},async()=>{while(pending.length)await fn(pending.shift())}))
}
await save(join(run,'report.json'),summary)
await pool(subjects,async s=>{
  const result=summary.local[s.name]=await localChecks(s,version)
  if(!result.ok)console.log(s.name, result)
  await save(join(run,'local',s.name+'.json'),result)
})
if(!a['local-only'])await pool(queue,async spec=>{
  const r=await verifyCase(spec,summary.local,host)
  summary.cases[spec.name]=r
  await save(join(run,'cases',spec.name+'.json'),r)
  previous[spec.name]={...r,run}
  await save(join(dir,'latest',spec.name+'.json'),previous[spec.name])
  console.log(spec.name,r.status,r.reason??'',r.twins.filter(t=>!t.caught).map(t=>t.name+' '+(t.error??t.result?.error??'survived')).join(', '))
})
if(a['digest-checks']){
  const {digestChecks}=await import('./digest-checks.mjs')
  const item=graph['show-hn-digest']
  summary.digest={fingerprint:item.fingerprint,results:await digestChecks(item)}
  if(summary.digest.results.some(r=>!r.caught))process.exitCode=1
}
if(a['live-read']){
  const {liveRead}=await import('./library-live.mjs')
  summary.live=await liveRead(graph,a.bundle)
  for(const status of ['passed','pending','failed'])console.log('Live operations',status,summary.live.filter(r=>r.status===status).length)
}
if(!a['local-only']){
  summary.review=review(cases,previous)
  console.log('Current passing cases',summary.review.filter(r=>r.status==='passed').length,'of',cases.length)
  if(a['stage-failed'])await stage(run,queue,previous)
}
summary.finished=now()
await save(join(run,'report.json'),summary)
if(Object.values(summary.local).some(x=>!x.ok)||Object.values(summary.cases).some(x=>x.status!=='passed')||summary.live?.some(x=>x.status==='failed'))process.exitCode=1
