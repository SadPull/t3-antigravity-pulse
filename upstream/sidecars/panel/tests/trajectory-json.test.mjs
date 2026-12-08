import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {TrajectoryJson} from '../trajectory-json.mjs';
import {AntigravityClient} from '../client.mjs';
import {trajectoryMetrics} from '../metrics.mjs';
import {usageRecords} from '../usage.mjs';
const id='11111111-1111-1111-1111-111111111111';
const record={trajectory:{cascadeId:id,steps:[{type:'USER_INPUT',userInput:{text:'PRIVATE PROMPT'}},
 {type:'PLANNER_RESPONSE',metadata:{createdAt:'2026-10-13T01:00:00Z'},plannerResponse:{response:'A short reply',toolCalls:[{arguments:'PRIVATE TOOL INPUT'}]}},
 {type:'RUN_COMMAND',metadata:{startedAt:'2026-10-13T01:00:00Z',completedAt:'2026-10-13T01:00:05Z',toolCall:{}},result:'PRIVATE OUTPUT'}],
 generatorMetadata:[{stepIndices:[1],chatModel:{messages:[{content:'PRIVATE CONTEXT'}],usage:{inputTokens:100,outputTokens:200,responseOutputTokens:200,cacheReadTokens:300,cacheWriteTokens:0,apiProvider:'API_PROVIDER_GOOGLE_GEMINI',responseId:'request-1'},
 modelDisplayName:'Gemini',streamingDuration:'2s',timeToFirstToken:{seconds:1,nanos:0},retryInfos:[{usage:{outputTokens:200}}],
 chatStartMetadata:{createdAt:'2026-10-13T01:00:00Z',contextWindowMetadata:{estimatedTokensUsed:400,maxContextTokens:10000}}}}]},numTotalSteps:3,numTotalGeneratorMetadata:1,status:'CASCADE_RUN_STATUS_IDLE'};
const project=(text,size=1)=>{const p=new TrajectoryJson();for(let i=0;i<text.length;i+=size)p.write(text.slice(i,i+size));return p.end();};
test('all statistical values and usage identities survive projection across single-character chunks',()=>{
 const raw=JSON.stringify(record),small=project(raw);
 assert.deepEqual(trajectoryMetrics(small),trajectoryMetrics(record));assert.deepEqual(usageRecords(small,id),usageRecords(record,id));
 assert.ok(!JSON.stringify(small).includes('PRIVATE'));assert.equal(small.trajectory.steps.length,3);
 assert.deepEqual(small,project(raw,65));
});
test('escaped response text retains only its trimmed presence; tool calls retain presence, not arguments',()=>{
 for(const response of ['', ' \u2000\n', ' \u2000正文🧩']){
  const raw={trajectory:{steps:[{plannerResponse:{response,toolCalls:response?['private']:[]}}]}};
  const reduced=project(JSON.stringify(raw));const planner=reduced.trajectory.steps[0].plannerResponse;
  assert.equal(Boolean(planner.response.trim()),Boolean(response.trim()));assert.equal(planner.toolCalls.length,raw.trajectory.steps[0].plannerResponse.toolCalls.length);
 }
});
test('malformed JSON is rejected even in discarded fields',()=>{
 for(const text of ['{"ignored":"bad\\x"}','{"ignored":"bad\\uABQ1"}','{"ignored":[1,]}','{"ignored":{"x":1,}}','{"ignored":01}','{"trajectory":{}}garbage','{"ignored":"unterminated','{"ignored":"\n"}'])assert.throws(()=>project(text));
 const p=new TrajectoryJson({maxRetainedBytes:1});assert.throws(()=>p.write('{"trajectory":{}}'),/上限/);
 assert.deepEqual(project('{"__proto__":{"usage":"private"},"constructor":"private"}'),{});
});
test('step and generator page schemas preserve array offsets and distinct metadata spelling',()=>{
 assert.deepEqual(project(JSON.stringify({steps:record.trajectory.steps})).steps.length,3);
 assert.equal(project(JSON.stringify({generatorMetadatas:record.trajectory.generatorMetadata})).generatorMetadatas.length,1);
});
test('a real HTTP step page above the old 32 MiB cap restores all metrics without whole-trajectory RPCs',async t=>{
 const head=JSON.stringify({steps:record.trajectory.steps}).slice(0,-1)+',"largeToolOutput":"',tail='"}',chunk='x'.repeat(64*1024);let wireBytes=0,scans=0;const methods=[];
 const server=createServer(async(req,res)=>{
  let text='';for await(const c of req)text+=c;const body=JSON.parse(text),method=req.url.split('/').at(-1);methods.push(method);res.writeHead(200,{'Content-Type':'application/json'});
  if(method==='GetAllCascadeTrajectories'){res.end(JSON.stringify({trajectorySummaries:{[id]:{stepCount:3,lastModifiedTime:'2026-10-13T01:00:00Z',status:record.status}}}));return;}
  if(method==='GetCascadeTrajectoryGeneratorMetadata'){assert.equal(body.includeMessages,false);res.end(JSON.stringify({generatorMetadata:body.generatorMetadataOffset===0?record.trajectory.generatorMetadata:[]}));return;}
  assert.equal(method,'GetCascadeTrajectorySteps');assert.equal(body.stepOffset,0);
  res.write(head);wireBytes+=Buffer.byteLength(head);
  for(let i=0;i<640;i++){wireBytes+=chunk.length;if(!res.write(chunk))await once(res,'drain');}
  res.end(tail);wireBytes+=Buffer.byteLength(tail);
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const port=server.address().port,client=new AntigravityClient({paths:()=>({log:'fixture'}),readLog:async()=>`listening on random port at ${port} for HTTP\n`,
 processes:async()=>{scans++;return [{ProcessId:42,CommandLine:'language_server --standalone --csrf_token=fixture',Ports:[port]}];}});
 const raw=await client.trajectory(id);assert.ok(wireBytes>32*1024*1024);assert.ok(Buffer.byteLength(JSON.stringify(raw))<4096);assert.ok(!methods.includes('GetCascadeTrajectory'));
 assert.deepEqual(trajectoryMetrics(raw),trajectoryMetrics(record));assert.deepEqual(usageRecords(raw,id),usageRecords(record,id));assert.equal(scans,1);
 assert.equal(trajectoryMetrics(raw).tps,100);assert.equal(trajectoryMetrics(raw).cache.hitRate,.75);
 console.log(JSON.stringify({longConversationRegression:true,wireBytes,retainedBytes:Buffer.byteLength(JSON.stringify(raw)),context:trajectoryMetrics(raw).context.usedTokens,cache:trajectoryMetrics(raw).cache.hitRate}));
});
test('retained sliced strings detach large chunk parents and preserve unpaired surrogates',()=>{
 const mixed='123456789012\\uD800tail';
 const parsed=project(JSON.stringify({steps:[{type:JSON.parse(`"${mixed}"`)}]}));
 assert.equal(parsed.trajectory?.steps?.[0]?.type??parsed.steps?.[0]?.type,'123456789012\ud800tail');
 const modUrl=new URL('../trajectory-json.mjs',import.meta.url).href;
 const script=`import {TrajectoryJson} from ${JSON.stringify(modUrl)};
  global.gc();const base=process.memoryUsage().heapUsed;
  const parser=new TrajectoryJson();parser.write('{"steps":[');
  for(let i=0;i<160;i++){
   const chunk=(i?',':'')+'{"type":"CORTEX_STEP_TYPE_PLANNER_'+String(i).padStart(3,'0')+'","payload":"'+'a'.repeat(256*1024)+'"}';
   parser.write(chunk);
  }
  parser.write(']}');const out=parser.end();
  global.gc();const retained=process.memoryUsage().heapUsed-base;
  if(out.steps.length!==160||retained>=8*1024*1024)throw new Error('Unexpected heap retention: '+retained);`;
 execFileSync(process.execPath,['--expose-gc','--input-type=module','-e',script],{stdio:'pipe'});
});

test('TrajectoryJson projects phase tool names, plan review, /compact, checkpoint, executionModel, and swarm IDs without leaking text (#182)',()=>{
 const child='22222222-2222-2222-2222-222222222222';
 const raw={
  status:'CASCADE_RUN_STATUS_RUNNING',
  trajectory:{
   cascadeId:id,
   steps:[
    {type:'CORTEX_STEP_TYPE_USER_INPUT',userInput:{text:'PRIVATE prompt text'}},
    {type:'CORTEX_STEP_TYPE_PLANNER_RESPONSE',metadata:{createdAt:'2026-12-08T01:00:00Z',finishedGeneratingAt:'2026-12-08T01:00:12Z'},plannerResponse:{response:'plan',toolCalls:[{name:'read_file',arguments:'PRIVATE arg'},{name:'exit_plan_mode',arguments:'PRIVATE plan'}]}},
    {type:'CORTEX_STEP_TYPE_PLANNER_RESPONSE',plannerResponse:{response:'exec',toolCalls:[{name:'enter_plan_mode',arguments:{name:'exit_plan_mode',secret:'PRIVATE'}}]}},
    {type:'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',systemMessage:{message:'[plan review] PRIVATE feedback'}},
    {type:'CORTEX_STEP_TYPE_CHECKPOINT',checkpoint:{sessionSummary:'PRIVATE summary'}},
    {type:'CORTEX_STEP_TYPE_USER_INPUT',userInput:{items:[{text:'   /compact PRIVATE instructions'}]}},
    {type:'CORTEX_STEP_TYPE_SWARM',swarm:{conversationId:child.toUpperCase(),prompt:'PRIVATE swarm'}},
   ],
   generatorMetadata:[
    {stepIndices:[1],plannerConfig:{planExecuteConfig:{executionModel:'MODEL_PLACEHOLDER_M525'},systemPrompt:'PRIVATE'},
     chatModel:{model:'MODEL_PLACEHOLDER_M532',streamingDuration:'2s',usage:{responseId:'p1',apiProvider:'API_PROVIDER_GOOGLE_GEMINI',inputTokens:1000,cacheReadTokens:2000,outputTokens:400,thinkingOutputTokens:150}}},
    {stepIndices:[2],
     chatModel:{model:'MODEL_PLACEHOLDER_M525',streamingDuration:'1s',usage:{responseId:'e1',apiProvider:'API_PROVIDER_GOOGLE_GEMINI',inputTokens:3000,cacheReadTokens:0,outputTokens:200}}},
   ],
  },
 };
 const projected=project(JSON.stringify(raw),1);
 assert.equal(JSON.stringify(projected).includes('PRIVATE'),false,'No private prompt/summary/tool argument text may survive projection');
 assert.deepEqual(projected.trajectory.steps[1].plannerResponse.toolCalls,[{name:'exit_plan_mode'}]);
 assert.equal(projected.trajectory.steps[1].metadata.finishedGeneratingAt,'2026-12-08T01:00:12Z');
 assert.deepEqual(projected.trajectory.steps[2].plannerResponse.toolCalls,[{name:'enter_plan_mode'}]);
 assert.equal(projected.trajectory.steps[3].systemMessage.message,'[plan review]');
 assert.equal(projected.trajectory.steps[4].checkpoint,true);
 assert.equal(projected.trajectory.steps[5].userInput.items[0].text,'/compact');
 assert.equal(projected.trajectory.steps[6].swarm.conversationId,child);
 assert.equal(projected.trajectory.generatorMetadata[0].plannerConfig.planExecuteConfig.executionModel,'MODEL_PLACEHOLDER_M525');
 const metrics=trajectoryMetrics(projected);
 assert.equal(metrics.orchestrator?.detected,true);
 assert.equal(metrics.orchestrator?.source,'trajectory');
 assert.equal(metrics.orchestrator?.phaseSwitchCount,2);
 assert.equal(metrics.orchestrator?.planner?.thinkingTokens,150);
 assert.equal(metrics.orchestrator?.configuredExecutor,'Gemini 4 Hydrogen (High)');
 assert.equal(metrics.compactionState,'compacting');
});

test('AntigravityClient.listChildConversations queries ConversationService/ListConversations with bounded projection (#182)',async t=>{
 const child1='22222222-2222-2222-2222-222222222222';
 const child2='33333333-3333-3333-3333-333333333333';
 let seenPath=null,seenBody=null;
 const server=createServer(async(req,res)=>{
  let text='';for await(const c of req)text+=c;
  seenPath=req.url;seenBody=JSON.parse(text);
  res.writeHead(200,{'Content-Type':'application/json'});
  res.end(JSON.stringify({conversations:[
   {id:child1.toUpperCase(),annotations:{title:'PRIVATE TITLE'},metadata:{parentConversationId:id}},
   {conversationId:child2,metadata:{parentConversationId:id}},
   {id:id},
   {id:'not-a-guid'},
  ]}));
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const port=server.address().port;
 const client=new AntigravityClient({paths:()=>({log:'fixture'}),readLog:async()=>`listening on random port at ${port} for HTTP\n`,
  processes:async()=>[{ProcessId:42,CommandLine:'language_server --standalone --csrf_token=fixture',Ports:[port]}]});
 const ids=await client.listChildConversations(id);
 assert.equal(seenPath,'/jetski.product.v1.ConversationService/ListConversations');
 assert.equal(seenBody.parentConversationId,id);
 assert.deepEqual(ids,[child1,child2]);
});
