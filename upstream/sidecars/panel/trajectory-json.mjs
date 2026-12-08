import {budgetError} from './collection-state.mjs';
// Incremental JSON projection for trajectory RPCs. Large prompts, tool results,
// images and executor payloads are validated and skipped, never buffered.
import {normalizeConversationId} from './delegation.mjs';
const scalar='scalar',nonempty='nonempty',presence='presence',calls='calls',guid='conversationId',tokenSize='tokenSize',phaseTool='phaseTool',stepMarker='stepMarker',snippet='snippet';
function countNonAscii(text){
 let n=0;
 for(let i=0;i<text.length;i++)if(text.charCodeAt(i)>0x7f)n++;
 return n;
}
export function estimateTextTokens(text){
 if(typeof text!=='string'||!text.length)return 0;
 const other=countNonAscii(text);
 return Math.ceil((text.length-other)/4+other/1.5);
}
const usage=Object.fromEntries(['inputTokens','outputTokens','responseOutputTokens','thinkingOutputTokens','cacheReadTokens','cacheWriteTokens','apiProvider','responseId','messageId','model'].map(k=>[k,scalar]));
const duration={seconds:scalar,nanos:scalar};
const planExecuteConfig={executionModel:scalar},plannerConfig={planExecuteConfig};
const generators={'*':{stepIndices:{'*':scalar},plannerConfig,chatModel:{usage,model:scalar,modelDisplayName:scalar,responseModel:scalar,plannerConfig,
 streamingDuration:duration,timeToFirstToken:duration,retryInfos:{'*':{usage}},
 chatStartMetadata:{createdAt:scalar,contextWindowMetadata:{estimatedTokensUsed:scalar,maxContextTokens:scalar}}}}};
const subagentResult={conversationId:guid},subagentResults={'*':subagentResult};
const invokeSubagent={conversationId:guid,results:subagentResults};
const swarmMember={conversationId:guid,conversation_id:guid},swarmMembers={'*':swarmMember},swarmIds={'*':guid};
const swarmStep={conversationId:guid,conversationIds:swarmIds,results:subagentResults,members:swarmMembers};
const callItem={name:phaseTool};
const userInputItem={text:stepMarker},userInputItems={'*':userInputItem};
const userInput={text:stepMarker,userResponse:stepMarker,items:userInputItems};
const systemMessage={message:stepMarker,text:stepMarker};
const toolCall={name:scalar,argumentsJson:tokenSize};
const steps={'*':{type:scalar,status:scalar,metadata:{createdAt:scalar,startedAt:scalar,completedAt:scalar,finishedGeneratingAt:scalar,toolCall,toolSource:scalar,
 // Per-step usage buckets feed the context composition (issue #34). Scalars
 // only: no step text or identifiers beyond the existing allowlist.
 modelUsage:{inputTokens:scalar,outputTokens:scalar,responseOutputTokens:scalar,thinkingOutputTokens:scalar,cacheReadTokens:scalar,cacheWriteTokens:scalar}},
 plannerResponse:{response:nonempty,toolCalls:calls},invokeSubagent,swarm:swarmStep,userInput,systemMessage,checkpoint:presence}};
const subagentSpec={typeName:scalar,role:scalar,share:presence,branch:presence,model:scalar,modelTier:scalar,modelOption:scalar};
const agentScript={name:scalar};
const sourceMetadata={sidecar:presence,tool:presence,hideFromConversationList:scalar,rootConversationId:guid};
const trajectoryMetadata={parentConversationId:guid,rootConversationId:guid,nestingDepth:scalar,subagentSpec,agentScript,sourceMetadata};
const summary={summary:scalar,stepCount:scalar,lastModifiedTime:scalar,status:scalar,lastUserInputStepIndex:scalar,
 hasActiveChildren:scalar,hasRunningSubagents:scalar,notFullyIdle:scalar,trajectoryMetadata};
// Only this dictionary may project dynamic object keys. Ordinary object schemas
// retain their exact-key allowlist; '*' remains an array selector everywhere else.
const summaryEntry=Symbol('summaryEntry'),summaries={[summaryEntry]:summary};
const objectOnly=new Set([toolCall,callItem,planExecuteConfig,plannerConfig,userInputItem,userInput,systemMessage,swarmMember,swarmStep,subagentResult,invokeSubagent,subagentSpec,agentScript,sourceMetadata,trajectoryMetadata,summary,summaries]);
const omitIfEmpty=new Set([planExecuteConfig,plannerConfig,userInputItem,userInputItems,userInput,systemMessage,swarmMember,swarmMembers,swarmIds,swarmStep,subagentSpec,agentScript,sourceMetadata]);
const arrayOnly=new Set([subagentResults,userInputItems,swarmMembers,swarmIds]);
const structured=node=>objectOnly.has(node)||arrayOnly.has(node);
const stringAllowed=node=>node===scalar||typeof node==='object'&&!structured(node);
const schema={trajectory:{cascadeId:scalar,trajectoryId:scalar,steps,generatorMetadata:generators},steps,
 generatorMetadata:generators,generatorMetadatas:generators,status:scalar,numTotalSteps:scalar,numTotalGeneratorMetadata:scalar,
 trajectorySummaries:summaries};
const DROP=Symbol('discard');
const STRING_SPECIAL=/["\\\x00-\x1f]/g,HEX_CHAR=/^[0-9a-f]$/i,LIT_CHAR=/^[a-zA-Z0-9+\-.]$/,SPACE_CHAR=/^[ \r\n\t]$/,LIT_START=/^[tfn\d-]$/,NONEMPTY_RE=/\S/u;
// Copy retained slices out of large HTTP chunks so V8 does not pin whole chunks.
const detachString=value=>typeof value==='string'&&value.length>=13?(value.isWellFormed()?Buffer.from(value,'utf8').toString('utf8'):Buffer.from(value,'utf16le').toString('utf16le')):value;
export class TrajectoryJson {
 constructor({maxRetainedBytes=8*1024*1024,projection=schema,onRecord=null,recordKeys=null}={}){this.maxRetainedBytes=maxRetainedBytes;this.projection=projection;this.onRecord=onRecord;this.recordCounts={steps:0,generatorMetadata:0};this.streamedKinds=new Set();this.recordKeys=recordKeys;this.emitted=0;if(recordKeys&&(!Array.isArray(recordKeys)||recordKeys.length>8||recordKeys.some(k=>typeof k!=='string'||!Object.hasOwn(projection,k))))throw Error('Invalid streamed record keys');}
 stack=[];token=null;result=undefined;done=false;retained=0;
 reset(){this.stack.length=0;this.token=null;this.result=undefined;this.done=false;this.retained=0;this.emitted=0;this.streamedKinds.clear();this.recordCounts={steps:0,generatorMetadata:0};return this;}
 fail(){throw new Error('Antigravity 接口返回了无法解析的数据');}
 charge(n){if((this.retained+=n)>this.maxRetainedBytes)throw budgetError('retained-fields',this.retained,this.maxRetainedBytes);}
 node(){
  const f=this.stack.at(-1);if(!f)return this.projection;
  if(f.node===tokenSize)return tokenSize;
  if(f.node===calls)return f.array?callItem:undefined;
  if(f.node===summaries)return !f.array&&normalizeConversationId(f.key)?f.node[summaryEntry]:undefined;
  if(objectOnly.has(f.node)&&f.array||arrayOnly.has(f.node)&&!f.array)return undefined;
  const key=f.array?'*':f.key;return f.node&&typeof f.node==='object'&&Object.hasOwn(f.node,key)?f.node[key]:undefined;
 }
 valueAllowed(){const f=this.stack.at(-1);return f?['value','valueOrEnd'].includes(f.expect):!this.done;}
 finishValue(value){
  const f=this.stack.at(-1);
  if(!f){if(this.done)this.fail();this.result=value;this.done=true;return;}
  if(!['value','valueOrEnd'].includes(f.expect))this.fail();
  if(f.streamKind){
   if(value===DROP||!value||typeof value!=='object'||Array.isArray(value))this.fail();
   const index=this.recordCounts[f.streamKind]??0;this.recordCounts[f.streamKind]=index+1;this.emitted++;this.onRecord(f.streamKind,index,value);this.retained=f.baseRetained;
  }else if(value!==DROP&&f.out){this.charge(32+(f.node===summaries?f.key.length*2:0));if(f.array)f.out.push(value);else Object.defineProperty(f.out,f.key,{value,writable:true,enumerable:true,configurable:true});}
  f.count++;f.expect='commaOrEnd';f.key=null;
 }
 punctuation(c){
  const f=this.stack.at(-1);
  if(c==='{'||c==='['){
   if(!this.valueAllowed()||this.stack.length>=64)this.fail();const node=this.node(),array=c==='[';
   if(node===tokenSize){
    const sizeAcc=f?.sizeAcc||{ascii:0,other:0};
    this.stack.push({node:tokenSize,array,out:null,count:0,key:null,expect:array?'valueOrEnd':'keyOrEnd',streamKind:null,baseRetained:this.retained,sizeAcc,sizeRoot:!f?.sizeAcc});return;
   }
   const out=node!==callItem&&typeof node==='object'&&(!objectOnly.has(node)||!array)&&(!arrayOnly.has(node)||array)?(array?[]:{}):null;if(out)this.charge(64);
   let streamKind=null;
   const customKind=this.recordKeys&&f?.node===this.projection&&this.recordKeys.includes(f.key)?f.key:null;
   if(this.onRecord&&(this.recordKeys?customKind:node===steps||node===generators)){
    if(!array)this.fail();streamKind=customKind||(node===steps?'steps':'generatorMetadata');
    if(this.streamedKinds.has(streamKind))this.fail();this.streamedKinds.add(streamKind);
   }
   this.stack.push({node,array,out,count:0,key:null,expect:array?'valueOrEnd':'keyOrEnd',streamKind,baseRetained:this.retained});return;
  }
  if(c==='}'||c===']'){
   if(!f||f.array!==(c===']')||!['commaOrEnd',f.array?'valueOrEnd':'keyOrEnd'].includes(f.expect))this.fail();
   this.stack.pop();
   if(f.node===tokenSize){this.finishValue(f.sizeRoot?Math.ceil(f.sizeAcc.ascii/4+f.sizeAcc.other/1.5):DROP);return;}
   const emptyDrop=omitIfEmpty.has(f.node)&&(!f.out||(Array.isArray(f.out)?!f.out.length:!Object.keys(f.out).length));
   const callsValue=f.phaseCalls?.length?f.phaseCalls.map(name=>({name})):(f.count?[{}]:[]);
   this.finishValue(emptyDrop?DROP:f.node===presence?true:f.node===calls?callsValue:f.out||DROP);return;
  }
  if(c===':'){if(!f||f.array||f.expect!=='colon')this.fail();f.expect='value';return;}
  if(c===','){if(!f||f.expect!=='commaOrEnd')this.fail();f.expect=f.array?'value':'key';return;}
  this.fail();
 }
 startString(){
  const f=this.stack.at(-1),key=f&&!f.array&&['key','keyOrEnd'].includes(f.expect);
  if(!key&&!this.valueAllowed())this.fail();
  const node=key?null:this.node();
  this.token={kind:'string',key,node,sizeAcc:f?.sizeAcc||null,buffer:'',overflow:false,escape:0,hex:'',any:false,ascii:0,other:0,lead:'',leadDone:false,tail:'',hasPlanReview:false};
 }
 stringPart(text){
  const t=this.token;if(t.node===nonempty&&NONEMPTY_RE.test(text)||t.node===presence&&text.length)t.any=true;
  if(t.node===phaseTool){if(!t.overflow){if(t.buffer.length+text.length>24){t.buffer='';t.overflow=true;}else t.buffer+=text;}return;}
  if(t.node===stepMarker){
   if(!t.leadDone){
    const chunk=t.lead.length?text:text.replace(/^\s+/,'');
    if(chunk){t.lead+=chunk.slice(0,16-t.lead.length);if(t.lead.length>=16)t.leadDone=true;}
   }
   if(!t.hasPlanReview){const w=t.tail+text;if(/\[plan review\]/i.test(w))t.hasPlanReview=true;t.tail=w.slice(-16);}
   return;
  }
  if(t.node==='textEstimate'||t.node===tokenSize||t.sizeAcc){
   const other=countNonAscii(text);
   if(t.sizeAcc){t.sizeAcc.ascii+=text.length-other;t.sizeAcc.other+=other;return;}
   t.ascii+=text.length-other;t.other+=other;
   if(t.node==='textEstimate'&&t.buffer.length<256)t.buffer+=text.slice(0,256-t.buffer.length);
   if(t.node===tokenSize)return;
  }
  // IDs are bounded independently of arbitrary prompt-sized strings. Invalid
  // values are still validated as JSON but never retained as relation metadata.
  if(t.node===snippet){if(!t.overflow){const room=2048-t.buffer.length;if(room>0)t.buffer+=text.slice(0,room);if(t.buffer.length>=2048)t.overflow=true;}return;}
  if(t.node===guid){if(!t.overflow){if(t.buffer.length+text.length>36){t.buffer='';t.overflow=true;}else t.buffer+=text;}return;}
  if(t.key||stringAllowed(t.node)){
   if(t.overflow)return;t.buffer+=text;
   if(t.buffer.length>(t.key?1024:16384)){if(!t.key)throw budgetError('field',t.buffer.length,16384);t.buffer='';t.overflow=true;}
  }
 }
 endString(){
  const t=this.token;this.token=null;
  if(t.key){const f=this.stack.at(-1);if(t.sizeAcc){t.sizeAcc.ascii+=3;f.expect='colon';return;}const raw=t.overflow?null:f.node===summaries?normalizeConversationId(t.buffer):t.buffer;const keep=raw&&f.out&&(f.node===summaries||(typeof f.node==='object'&&Object.hasOwn(f.node,raw)));f.key=keep?detachString(raw):raw;f.expect='colon';return;}
  let value=DROP;
  if(t.node===nonempty)value=t.any?'1':'';
  else if(t.node===phaseTool){
   if(!t.overflow){
    const name=t.buffer.trim();
    if(name==='exit_plan_mode'||name==='enter_plan_mode'){
     const callsFrame=this.stack.at(-2);
     if(callsFrame?.node===calls){callsFrame.phaseCalls||=[];if(!callsFrame.phaseCalls.includes(name)){callsFrame.phaseCalls.push(name);this.charge(64);}}
    }
   }
  }
  else if(t.node===stepMarker){
   const isCompact=/^\/compact(?:\s|$)/i.test(t.lead);
   if(isCompact&&t.hasPlanReview){value='/compact [plan review]';this.charge(44);}
   else if(isCompact){value='/compact';this.charge(16);}
   else if(t.hasPlanReview){value='[plan review]';this.charge(26);}
  }
  else if(t.node==='textEstimate')value={tokens:Math.ceil(t.ascii/4+t.other/1.5),prefix:detachString(t.buffer)};
  else if(t.node==='tokenSize'){if(t.sizeAcc)t.sizeAcc.ascii+=2;else value=Math.ceil(t.ascii/4+t.other/1.5);}
  else if(t.node===presence)value=t.any;
  else if(t.node===snippet){value=detachString(t.buffer);this.charge(value.length*2);}
  else if(t.node===guid){const id=!t.overflow&&normalizeConversationId(t.buffer);if(id){value=detachString(id);this.charge(value.length*2);}}
  else if(stringAllowed(t.node)){value=detachString(t.buffer);this.charge(value.length*2);}
  this.finishValue(value);
 }
 literalEnd(){
  const t=this.token;this.token=null;
  if(!/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(t.buffer))this.fail();
  if(t.node===tokenSize){
   if(t.sizeAcc){t.sizeAcc.ascii+=t.buffer.length+1;this.finishValue(DROP);}
   else this.finishValue(t.buffer==='null'?0:Math.ceil(t.buffer.length/4));
   return;
  }
  const value=JSON.parse(t.buffer);
  if(t.node===presence){this.finishValue(value===true?true:DROP);return;}
  if(t.node===phaseTool||t.node===stepMarker||t.node===snippet){this.finishValue(DROP);return;}
  this.finishValue(t.node&&t.node!==guid&&!structured(t.node)?value:DROP);
 }
 write(text,{stopAfterRecord=false}={}){
  let i=0;const before=this.emitted;
  while(i<text.length){
   if(stopAfterRecord&&this.emitted!==before)return i;
   const t=this.token;
   if(t?.kind==='string'){
    if(t.escape===1){
     const c=text[i++];if(c==='u'){t.escape=2;t.hex='';continue;}
     const decoded={'"':'"','\\':'\\','/':'/','b':'\b','f':'\f','n':'\n','r':'\r','t':'\t'}[c];
     if(decoded===undefined)this.fail();this.stringPart(decoded);t.escape=0;continue;
    }
    if(t.escape===2){const c=text[i++];if(!HEX_CHAR.test(c))this.fail();t.hex+=c;if(t.hex.length===4){this.stringPart(String.fromCharCode(parseInt(t.hex,16)));t.escape=0;}continue;}
    STRING_SPECIAL.lastIndex=i;const hit=STRING_SPECIAL.exec(text),end=hit?hit.index:text.length;
    this.stringPart(text.slice(i,end));i=end;if(!hit)continue;
    const c=text[i++];if(c==='"')this.endString();else if(c==='\\')t.escape=1;else this.fail();continue;
   }
   if(t?.kind==='literal'){
    const start=i;while(i<text.length&&LIT_CHAR.test(text[i]))i++;
    t.buffer+=text.slice(start,i);if(t.buffer.length>1024)this.fail();if(i<text.length)this.literalEnd();continue;
   }
   const c=text[i++];if(SPACE_CHAR.test(c))continue;
   if(c==='"'){this.startString();continue;}
   if('{}[]:,'.includes(c)){this.punctuation(c);continue;}
   if(!this.valueAllowed()||!LIT_START.test(c))this.fail();this.token={kind:'literal',node:this.node(),buffer:c};
  }
  return i;
 }
 end(){if(this.token?.kind==='literal')this.literalEnd();if(this.token||this.stack.length||!this.done||!this.result||typeof this.result!=='object')this.fail();if(this.onRecord)this.result.recordCounts={...this.recordCounts};return this.result;}
}
