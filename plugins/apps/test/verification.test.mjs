import test from 'node:test'
import assert from 'node:assert/strict'
import {order,mutation,select,caught} from '../scripts/verification.mjs'
import {due,review} from '../scripts/verification-report.mjs'
import {liveRead} from '../scripts/library-live.mjs'

const cases=[{name:'app',key:'a',subjects:[{name:'connector'},{name:'app'}]}]
test('connectors precede consumers and invalid graphs fail',()=>{
  assert.deepEqual(order({app:{depends:['connector']},connector:{}}),['connector','app'])
  assert.throws(()=>order({app:{depends:['app']}}),/Cyclic/)
  assert.throws(()=>order({app:{depends:['missing']}}),/Unknown/)
})
test('only unique mutations are valid, including literal replacement strings',()=>{
  assert.equal(mutation('one',['one','$&']),'$&')
  for(const text of ['two','one one'])assert.throws(()=>mutation(text,['one','two']))
})
test('resume skips only matching passes and includes dependent apps',()=>{
  const previous={app:{status:'passed',key:'a'}}
  assert.deepEqual(select(cases,previous,{resume:true}),[])
  previous.app.key='stale'
  assert.deepEqual(select(cases,previous,{changed:true,bundle:'connector'}),cases)
  assert.equal(review(cases,previous)[0].status,'unverified')
  previous.app={status:'failed',key:'a'}
  assert.deepEqual(select(cases,previous,{resume:true}),cases)
  assert.throws(()=>select(cases,previous,{bundle:'unknown'}))
})
test('a load failure, unrelated assertion or crash never validates a twin',()=>{
  const result={loaded:true,pass:false,screen:[{ok:false,step:'expect "count"',detail:'not shown within 20 s'}]}
  assert.ok(caught(result,'count'))
  assert.ok(!caught(result,'other'))
  for(const patch of [{loaded:false},{pass:true},{pageErrors:['crash']},{loadFailures:['bad']}])
    assert.ok(!caught({...result,...patch},'count'))
})
test('age checks include missing and invalid dates',()=>{
  assert.ok(due({},7))
  assert.ok(due({finished:new Date(0).toISOString()},7,7*86400000))
  assert.ok(!due({finished:new Date(0).toISOString()},7,1))
})
test('unapproved live operations remain pending',async()=>{
  const rows=await liveRead({app:{depends:['connector']},connector:{operations:['read','write']}},'app')
  assert.deepEqual(rows.map(r=>r.status),['pending','pending'])
})

