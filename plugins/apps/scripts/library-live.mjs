import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {startSandbox} from '../lib/sandbox.js'
import {bundleFingerprint} from '../lib/fingerprint.js'

const origin='https://hacker-news.firebaseio.com/v0/'
async function get(path){
  const response=await fetch(origin+path,{redirect:'error',signal:AbortSignal.timeout(15000)})
  if(!response.ok)throw Error('HTTP '+response.status)
  return response.json()
}

// Keep the network in trusted code. The untrusted connector sees only these responses.
async function checkPublic(item){
  const base=await mkdtemp(join(tmpdir(),'hn-read-'))
  let sandbox,phase='list'
  try {
    const ids=await get('showstories.json')
    if(!Array.isArray(ids)||!Number.isSafeInteger(ids[0])||ids[0]<=0)throw Error()
    phase='story'
    const path='item/'+ids[0]+'.json'
    const story=await get(path)
    if(story?.id!==ids[0]||story.type!=='story'||!story.title)throw Error()
    phase='connector'
    const data=join(base,'responses.json')
    await writeFile(data,JSON.stringify({[origin+'showstories.json']:ids,[origin+path]:story}),{mode:0o600})
    sandbox=await startSandbox({dsh:process.execPath,base,read:[item.dir],hosts:[]})
    const script=`
      import {readFileSync} from 'node:fs'
      import assert from 'node:assert/strict'
      import {showStoryIds,getItem} from './index.js'
      const responses=JSON.parse(readFileSync(process.argv[1]))
      const [ids,story]=Object.values(responses)
      const deps={fetch:async(url,opts)=>{
        assert.equal(opts.method,'GET')
        assert.ok(Object.hasOwn(responses,url))
        const raw=responses[url]
        delete responses[url]
        return Response.json(raw)
      }}
      assert.deepEqual(await showStoryIds({},deps),ids)
      const item=await getItem(ids[0],{},deps)
      assert.equal(item.id,story.id)
      assert.equal(item.title,story.title)
      assert.deepEqual(item.kids,story.kids)
      assert.deepEqual(Object.keys(responses),[])
    `
    await promisify(execFile)(sandbox.dsh,['--input-type=module','-e',script,data],{cwd:item.dir,env:sandbox.env,timeout:20000})
    if(await bundleFingerprint(item.dir)!==item.fingerprint)throw Error()
    return {status:'passed',method:'public GET and sandbox replay'}
  }catch(e){
    return {status:'failed',phase,code:e.cause?.code??e.code??(/^HTTP \d+$/.test(e.message)?e.message:'invalid response')}
  }finally{await sandbox?.stop();await rm(base,{recursive:true,force:true})}
}

// Any new operation defaults to blocked. A classification never grants permission.
const testOnly=new Set(['create_page','upload_file','add_comment','generate_image','mark_read','refund_charge','write_total'])
const readOnly=new Set(['list_stock','list_pages','get_page','list_folder','search_issues','list_files','count_tasks','list_products','list_issues','list_unread','list_invoices','list_receipts','list_charges','read_roster'])

export async function liveRead(graph,bundle){
  const selected=new Set()
  function add(name){
    if(selected.has(name))return
    selected.add(name)
    for(const dep of graph[name].depends??[])add(dep)
  }
  if(bundle)add(bundle)
  else Object.keys(graph).forEach(add)
  const results=[]
  for(const name of selected){
    const item=graph[name]
    const publicResult=name==='hacker-news'?await checkPublic(item):undefined
    for(const operation of item.operations??[]){
      const result=publicResult && ['list_stories','get_item'].includes(operation)?publicResult:
        {status:'pending',reason:'no approved live adapter for this operation'}
      const scope=result===publicResult?'public-read':testOnly.has(operation)?'isolated-test-only':
        readOnly.has(operation)?'authenticated-read':'unclassified'
      results.push({name,operation,scope,fingerprint:item.fingerprint,at:new Date().toISOString(),...result})
    }
  }
  return results
}
