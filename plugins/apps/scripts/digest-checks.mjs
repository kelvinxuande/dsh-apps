// Focused checks of the app's own suite, separate from independent browser evidence.
import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {startSandbox} from '../lib/sandbox.js'
import {bundleFingerprint} from '../lib/fingerprint.js'
import {mutation} from './verification.mjs'

const faults=[
  ['text: summaryPrompt(post, comments)','text: summaryPrompt(post, [])','a missing summary is grounded'],
  ['if (item.parent !== post.id) continue','','a missing summary is grounded'],
  ['await fetchTopLevelComments(runtime, post)','await fetchTopLevelComments(runtime, post).catch(()=>[])','HTTP 503 on a comment'],
  ['if (saved) return { status:', 'if (false) return { status:', 'saved summaries are reused'],
  ['kids: storyKids(post),','kids: [],','changed story content or kids'],
  ['if (kids.length === 0) return []',"if (kids.length === 0) throw Error('no comments')",'a story with no usable']
]
export async function digestChecks(subject){
  const base=await mkdtemp(join(tmpdir(),'digest-checks-'))
  const dir=join(base,'app')
  let sandbox
  const results=[]
  try{
    await cp(subject.dir,dir,{recursive:true,verbatimSymlinks:true})
    if(await bundleFingerprint(dir)!==subject.fingerprint)throw Error('Changed digest source')
    const file=join(dir,'index.js')
    const source=await readFile(file,'utf8')
    for(const [before,after,expected] of faults){
      await writeFile(file,mutation(source,[before,after]))
      const fingerprint=await bundleFingerprint(dir)
      const work=await mkdtemp(join(tmpdir(),'digest-run-'))
      let caught=false
      try{
        sandbox=await startSandbox({dsh:process.execPath,base:work,read:[dir],hosts:[]})
        await promisify(execFile)(sandbox.dsh,['--test','--test-reporter=tap','test/plugin.test.mjs'],
          {cwd:dir,env:sandbox.env,timeout:30000,maxBuffer:4000000})
      }catch(e){
        caught=e.code===1 && e.stdout?.split('\n').some(l=>l.replace(/^not ok \d+ - /,'').startsWith(expected)&&l.startsWith('not ok '))===true
      }finally{await sandbox?.stop();sandbox=undefined;await rm(work,{recursive:true,force:true})}
      results.push({before,expected,fingerprint,caught})
    }
    return results
  }finally{await rm(base,{recursive:true,force:true})}
}
