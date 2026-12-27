import {cp,mkdir,mkdtemp,writeFile} from 'node:fs/promises'
import {dirname,join,basename} from 'node:path'
import {stringify} from 'yaml'
import {bundleFingerprint} from '../lib/fingerprint.js'
import {save} from './verification.mjs'

export function due(record,days,time=Date.now()){
  const age=time-Date.parse(record?.finished)
  return !Number.isFinite(age)||age<0||age>=days*86400000
}

export function review(cases,records){
  return cases.map(c=>{
    const r=records[c.name]
    if(!r||r.key!==c.key)return {name:c.name,status:'unverified'}
    return {name:c.name,status:r.status,finished:r.finished,run:r.run,reason:r.reason,
      bundles:r.composition.map(b=>({...b,tests:r.checks[b.name].tests,
        brokenCopy:r.twins.find(t=>t.name===b.name&&t.caught)?.fingerprint})),
      next:r.status==='passed'?'review for native Apps Agent trials':'inspect the failure in the case report'}
  })
}

export async function stage(run,cases,records){
  const failed=cases.filter(c=>records[c.name]?.status==='failed')
  if(!failed.length)return
  const dest=await mkdtemp(join(run,'repair-'))
  const bundles={}
  for(const s of new Set(failed.flatMap(c=>c.subjects))){
    const shelf=join(dest,basename(dirname(s.dir)))
    await mkdir(shelf,{recursive:true})
    const copy=join(shelf,s.name)
    await cp(s.dir,copy,{recursive:true,verbatimSymlinks:true})
    if(await bundleFingerprint(copy)!==s.fingerprint)throw Error('Repair source changed for '+s.name)
    for(const suffix of ['.md','.stand-in.mjs']){
      const file=s.dir+suffix
      try{await cp(file,copy+suffix,{verbatimSymlinks:true})}
      catch(e){if(e.code!=='ENOENT')throw e}
    }
    const {name,dir,role,fingerprint,version,issues,key,...contract}=s
    bundles[name]=contract
  }
  await writeFile(join(dest,'verification.yml'),stringify({version:1,bundles}))
  await save(join(dest,'failures.json'),review(failed,records))
  console.log('Isolated repair library',dest)
}
