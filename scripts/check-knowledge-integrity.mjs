import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
const root=await fs.mkdtemp(path.join(os.tmpdir(),'yui-vector-integrity-'))
process.env.YUI_CHAT_RUNTIME_ROOT=root
let sqliteClient,jobs,runner,originalEmbed
try {
  const {configStore}=await import('../output/runtime/config/store.js')
  ;({sqliteClient}=await import('../output/runtime/core/storage/sqlite/client.js'))
  const {knowledgeRepository:repo}=await import('../output/runtime/knowledge/repository.js')
  const {vectorIndex}=await import('../output/runtime/knowledge/vector-index.js')
  const {KnowledgeIndexJobs}=await import('../output/runtime/knowledge/index-jobs.js')
  ;({embeddingRunner:runner}=await import('../output/runtime/models/embeddings/runner.js'))
  await configStore.load()
  await configStore.update(c=>{c.models.push({name:'integrity-fixture',purpose:'embedding',modelIdentifier:'fixture',apiProvider:c.apiProviders[0].name,embedding:{defaultDimensions:2,allowedDimensions:[2],batchSize:32,timeoutMs:10000}})})
  const {validateConfig}=await import('../output/runtime/config/validator.js')
  for(const interval of [-1,8761]){
    const candidate=JSON.parse(JSON.stringify(configStore.get()))
    candidate.knowledge.indexing.integrityCheckIntervalHours=interval
    assert.equal(validateConfig(candidate).ok,false)
  }
  await repo.upsertBase({id:'integrity',name:'Integrity fixture',config:{embeddingModel:'integrity-fixture',dimensions:2,distanceMetric:'cosine'}})
  jobs=new KnowledgeIndexJobs();jobs.scheduleAvailable=()=>{}
  let fail=false,block=null,calls=0
  const requests=[]
  originalEmbed=runner.embedTexts
  runner.embedTexts=async({texts})=>{calls++;requests.push([...texts]);if(block)await block();if(fail)throw Error('fixture unavailable');return{vectors:texts.map(()=>[1,0]),dimensions:2,model:'integrity-fixture'}}
  const hash=s=>crypto.createHash('sha256').update(s).digest('hex')
  async function put(key,text,parts=[text],title=key) {
    const result=await repo.replaceDocument({knowledgeBaseId:'integrity',sourceKey:key,title,content:text,contentHash:hash(text),chunks:parts.map(content=>({content,contentHash:hash(content)}))})
    await sqliteClient.run("INSERT INTO knowledge_vector_tasks(kind,owner_id,knowledge_base_id,content_hash,updated_at) VALUES('document',?,'integrity',?,?) ON CONFLICT(kind,owner_id) DO UPDATE SET content_hash=excluded.content_hash,updated_at=knowledge_vector_tasks.updated_at+1,attempts=0,retry_at=0,error=''",[result.id,hash(text),Date.now()])
    return result.id
  }
  const task=id=>sqliteClient.get("SELECT * FROM knowledge_vector_tasks WHERE kind='document' AND owner_id=?",[id])
  const state=async()=> (await jobs.retrievalStates([await repo.getBase('integrity')])).get('integrity')
  let scans=0
  const originalInspectSpace=jobs.inspectSpace
  jobs.inspectSpace=async function(...args){scans++;return originalInspectSpace.apply(this,args)}
  await jobs.reconcileDocuments()
  assert.equal(scans,0,'startup must schedule the first daily scan without scanning')
  const restartSchedule=new KnowledgeIndexJobs();restartSchedule.scheduleAvailable=()=>{}
  restartSchedule.inspectSpace=async function(...args){scans++;return originalInspectSpace.apply(this,args)}
  await restartSchedule.reconcileDocuments();assert.equal(scans,0,'restart must retain the daily schedule')
  await jobs.reconcileDocuments(true,'integrity');assert.equal(scans,1,'manual scan bypasses the daily schedule')
  await configStore.update(c=>{c.knowledge.indexing.integrityCheckIntervalHours=1})
  await sqliteClient.run("UPDATE knowledge_index_checks SET inspection_json=json_set(inspection_json,'$.reconciledAt',?)",[Date.now()-2*60*60*1000])
  await jobs.reconcileDocuments();assert.equal(scans,2,'configured interval must take effect without a restart')
  await configStore.update(c=>{c.knowledge.indexing.integrityCheckIntervalHours=0})
  await jobs.reconcileDocuments();assert.equal(scans,2,'automatic scan can be disabled')
  await jobs.reconcileDocuments(true,'integrity');assert.equal(scans,3,'manual scan remains available when automatic scan is disabled')
  await configStore.update(c=>{c.knowledge.indexing.integrityCheckIntervalHours=24})
  jobs.inspectSpace=originalInspectSpace
  const id=await put('partial','partial-source',['part-one','part-two'])
  const upsert=vectorIndex.upsertBatch
  let drop=true
  vectorIndex.upsertBatch=async(space,items)=>upsert.call(vectorIndex,space,drop?items.slice(0,1):items)
  await jobs.runPendingDocuments()
  assert(await task(id),'silent partial write must retain task')
  assert.equal((await jobs.inspect('integrity')).missing,1)
  assert.equal((await jobs.retrievalStates([await repo.getBase('integrity')])).get('integrity'),'updating')
  drop=false;await sqliteClient.run('UPDATE knowledge_vector_tasks SET retry_at=0');await jobs.runPendingDocuments()
  assert.equal(await task(id),undefined)
  assert.equal(await state(),'ready','successful incrementals refresh readiness without a manual inspection')
  assert.deepEqual(requests.slice(0,2),[['part-one','part-two'],['part-two']],'retry embeds only the missing block')
  assert.equal((await jobs.inspect('integrity')).state,'ready')
  vectorIndex.upsertBatch=upsert
  const previousCalls=calls
  await put('copy','part-one');await jobs.runPendingDocuments()
  assert.equal(calls,previousCalls,'existing content vector must be copied without embedding')
  assert.equal(await state(),'ready','copy-only completion refreshes readiness too')
  // A batch drain performs one full inspection, not one scan for every document.
  let drainScans=0
  jobs.inspectSpace=async function(...args){drainScans++;return originalInspectSpace.apply(this,args)}
  for(let i=0;i<6;i++)await put(`batch-${i}`,`batch-body-${i}`)
  await jobs.runPendingDocuments();assert.equal(drainScans,1);assert.equal(await state(),'ready')
  jobs.inspectSpace=originalInspectSpace
  fail=true
  const failed=await put('failed','unique-failure')
  for(let i=0;i<3;i++){await sqliteClient.run('UPDATE knowledge_vector_tasks SET retry_at=0');await jobs.runPendingDocuments()}
  assert.equal((await task(failed)).attempts,3)
  const exhaustedCalls=calls
  await jobs.reconcileDocuments(true);assert.equal((await task(failed)).attempts,3,'cooldown cannot reset attempts')
  await sqliteClient.run('UPDATE knowledge_vector_checks SET retry_at=0');await sqliteClient.run('UPDATE knowledge_vector_tasks SET retry_at=0')
  await jobs.reconcileDocuments(true)
  await jobs.runPendingDocuments()
  assert.equal((await task(failed)).attempts,4)
  const restarted=new KnowledgeIndexJobs();restarted.scheduleAvailable=()=>{}
  for(let i=0;i<3;i++){await sqliteClient.run('UPDATE knowledge_vector_tasks SET retry_at=0');await restarted.reconcileDocuments(true);await restarted.runPendingDocuments()}
  assert.equal(calls,exhaustedCalls+1,'restart and repeated scans cannot renew compensation budget')
  await sqliteClient.run('DELETE FROM knowledge_vector_tasks WHERE owner_id=?',[failed]);await restarted.reconcileDocuments(true);await restarted.runPendingDocuments()
  assert.equal(calls,exhaustedCalls+1,'lost task must not lose persisted recovery allowance')
  fail=false;await jobs.retryPendingDocuments('integrity');await jobs.runPendingDocuments()
  assert.equal((await jobs.inspect('integrity')).state,'ready')
  const space=await vectorIndex.getSpace((await repo.getBase('integrity')).active_vector_space_id)
  const chunk=await sqliteClient.get('SELECT id FROM knowledge_chunks WHERE document_id=?',[id])
  await vectorIndex.deleteOwners('knowledge_chunk',[chunk.id])
  const dueAt=Date.now()-25*60*60*1000
  await sqliteClient.run("UPDATE knowledge_index_checks SET inspection_json=json_set(inspection_json,'$.reconciledAt',?)",[dueAt])
  assert.equal((await jobs.inspect('integrity')).state,'missing')
  assert.equal((await jobs.retrievalStates([await repo.getBase('integrity')])).get('integrity'),'missing','empty task queue cannot imply ready')
  assert.equal(JSON.parse((await sqliteClient.get('SELECT inspection_json FROM knowledge_index_checks')).inspection_json).reconciledAt,dueAt,'read-only inspection must not postpone reconciliation')
  const registration=jobs.saveDocumentCheck
  jobs.saveDocumentCheck=async()=>{throw Error('fixture registration failure')}
  jobs.nextIntegrityCheck=0
  await assert.rejects(jobs.reconcileDocuments(),/fixture registration failure/)
  assert.equal(JSON.parse((await sqliteClient.get('SELECT inspection_json FROM knowledge_index_checks')).inspection_json).reconciledAt,dueAt,'failed registration cannot advance maintenance progress')
  jobs.saveDocumentCheck=registration
  jobs.nextIntegrityCheck=0
  await jobs.reconcileDocuments()
  assert(await task(id),'a recent status inspection must not suppress due orphan recovery')
  await jobs.runPendingDocuments();assert.equal(await state(),'ready')
  // Reuse reads one physical vector per distinct hash; dangling metadata is never chosen.
  const source=await vectorIndex.ensureSpace({modelName:'integrity-fixture',dimensions:2,scopeKey:'duplicate-fixture'})
  const duplicate=Array.from({length:800},(_,i)=>({ownerType:'knowledge_chunk',ownerId:`duplicate-${i}`,contentHash:'duplicate-hash',vector:[1,0]}))
  for(let i=0;i<duplicate.length;i+=200)await vectorIndex.upsertBatch(source,duplicate.slice(i,i+200))
  await sqliteClient.run("INSERT INTO embedding_records(id,space_id,owner_type,owner_id,content_hash) VALUES('000-dangling',?,'knowledge_chunk','dangling','duplicate-hash')",[source.id],'vectors')
  const all=sqliteClient.all
  let serializedVectors=0,maxParams=0
  sqliteClient.all=async function(sql,params,...rest){const rows=await all.call(this,sql,params,...rest);if(sql.includes('vec_to_json')){serializedVectors+=rows.length;maxParams=Math.max(maxParams,params.length)}return rows}
  try {
    assert.equal(await vectorIndex.copyMatching(source,source,[{id:'reuse-single',content_hash:'duplicate-hash'}]),1)
    assert.equal(serializedVectors,1,'reusing one chunk must not serialize every duplicate vector')
    serializedVectors=0
    const many=Array.from({length:805},(_,i)=>({id:`reuse-many-${i}`,content_hash:'duplicate-hash'}))
    assert.equal(await vectorIndex.copyMatching(source,source,many),many.length)
    assert.equal(serializedVectors,3,'large copies are bounded into batches and deduplicated before vector transfer')
    assert(maxParams<=401)
  } finally {sqliteClient.all=all;await vectorIndex.deleteSpace(source.id)}
  let release,entered
  const started=new Promise(r=>entered=r)
  block=async()=>{entered();await new Promise(r=>release=r)}
  const racing=await put('race','old-racing-content');const processing=jobs.runPendingDocuments();await started
  await put('race','new-racing-content');block=null;release();await processing
  assert.equal((await task(racing)).content_hash,hash('new-racing-content'))
  await jobs.runPendingDocuments();assert.equal((await jobs.inspect('integrity')).state,'ready')
  assert.equal((await repo.getDocument('integrity',racing)).content,'new-racing-content')
  let releaseModel,enteredModel
  const modelStarted=new Promise(r=>enteredModel=r)
  block=async()=>{enteredModel();await new Promise(r=>releaseModel=r)}
  const modelRace=await put('model-race','new-model-race-content')
  const inFlight=jobs.runPendingDocuments();await modelStarted
  await configStore.update(c=>{c.models.find(m=>m.name==='integrity-fixture').modelIdentifier='fixture-v2'})
  block=null;releaseModel();await inFlight
  assert(await task(modelRace),'model identity change must retain pending task')
  const currentChunk=await sqliteClient.get('SELECT id FROM knowledge_chunks WHERE document_id=?',[modelRace])
  assert.equal((await vectorIndex.indexedContentHashes(space,'knowledge_chunk',[currentChunk.id])).size,0,'late old-model result must not be published')
  const newModelJob=await jobs.queue('integrity');await jobs.runNext(newModelJob.id)
  assert.equal(await state(),'ready','publication saves its existing complete verification for the new space and revision')
  assert.equal((await jobs.inspect('integrity')).state,'ready')
  // Staging publication also rejects a successful return that omitted physical vectors.
  const rebuildBefore=calls
  const rebuildRow=await put('rebuild','staging-unique')
  await sqliteClient.run('DELETE FROM knowledge_vector_tasks WHERE owner_id=?',[rebuildRow])
  vectorIndex.upsertBatch=async()=>0
  const queued=await jobs.queue('integrity');const result=await jobs.runNext(queued.id)
  assert.equal(result.status,'retrying');assert.equal(calls,rebuildBefore,'failed vector reuse must not regenerate existing vectors');assert.notEqual((await repo.getBase('integrity')).active_vector_space_id,queued.vector_space_id)
  vectorIndex.upsertBatch=upsert
  await sqliteClient.run('UPDATE knowledge_index_jobs SET lease_until=0 WHERE id=?',[queued.id])
  const originalRun=sqliteClient.run
  let changedAfterPublish=false
  sqliteClient.run=async function(sql,...args){
    if(sql.startsWith("DELETE FROM knowledge_vector_tasks WHERE kind='document' AND knowledge_base_id=")&&!changedAfterPublish){
      changedAfterPublish=true
      await put('rebuild','staging-unique',['changed-split-a','changed-split-b'],'updated-title')
    }
    return originalRun.call(this,sql,...args)
  }
  try{await jobs.runNext(queued.id)}finally{sqliteClient.run=originalRun}
  assert(changedAfterPublish)
  assert(await task(rebuildRow),'publication cleanup must retain a newer task even when the document content hash is unchanged')
  await jobs.runPendingDocuments()
  assert.equal((await jobs.inspect('integrity')).state,'ready');assert(calls>rebuildBefore)
  console.log('ok knowledge integrity: partial writes, physical readback, reuse, 3+1 persistent cap, orphan recovery, readiness, newer-content race and staging publication')
} finally {
  if(runner&&originalEmbed)runner.embedTexts=originalEmbed
  jobs?.stop();await sqliteClient?.close();await fs.rm(root,{recursive:true,force:true})
}
