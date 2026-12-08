// Background task accounting. Every source remains an independent conversation;
// only numeric request projections are combined, never timing or context windows.
import {setImmediate as yieldLoop} from 'node:timers/promises';
import {delegatedIds,hasSwarmHint,isSwarmOwner,normalizeConversationId} from './delegation.mjs';
import {taskRecords,mergeTaskRecords,aggregateTaskUsage,safeTaskUsage,extractAgentContext} from './task-usage.mjs';
import {readSwarmMembers,agentDescriptor} from './swarm.mjs';

export class DelegatedUsage {
  constructor(client,{onSource=async()=>{},onUpdate=async()=>{},owns=()=>true,now=Date.now,
    budgetBytes=8*1024*1024,maxAgents=128,maxEntries=4,refreshMs=5000,brainRoot=null}={}) {
    Object.assign(this,{client,onSource,onUpdate,owns,now,budgetBytes,maxAgents,maxEntries,refreshMs});
    this.brainRoot=typeof brainRoot==='string'&&brainRoot?brainRoot:null;
    // A Promise is truthy but is never proof of ownership. Callers must supply
    // the synchronous cached predicate, not the asynchronous marker verifier.
    this.owns=()=>owns()===true;
  }
  tasks=new Map();swarmNegative=new Map();swarmProbes=new Map();swarmMembership=new Map();childListCache=new Map();epoch=0;scope=null;running=null;bytes=0;disposed=false;
  reset(){this.epoch++;this.tasks.clear();this.swarmNegative.clear();this.swarmProbes.clear();this.swarmMembership.clear();this.childListCache.clear();this.bytes=0;this.scope=null;}
  dispose(){this.disposed=true;this.reset();}
  links(id,raw,swarmMembers=null){return delegatedIds(id,raw,this.client.reader?.summaries||{},swarmMembers);}
  swarmTitleFor(id){
    const cid=normalizeConversationId(id);if(!cid)return null;
    return this.tasks.get(cid)?.swarmMembers?.title||this.swarmMembership.get(cid)?.info?.swarm?.title||null;
  }
  async lookupSwarmMember(id,summaryMeta=null){
    const cid=normalizeConversationId(id);
    if(!cid||!this.brainRoot||this.disposed)return null;
    const cached=this.swarmMembership.get(cid);
    const now=this.now();
    if(cached&&now-cached.at<(cached.info?10000:15000))return cached.info;
    const summaries=this.client.reader?.summaries||{};
    const meta=summaryMeta||summaries[cid]?.trajectoryMetadata||Object.entries(summaries).find(([k])=>k.toLowerCase()===cid)?.[1]?.trajectoryMetadata||null;
    const candidates=[...new Set([
      normalizeConversationId(meta?.rootConversationId),
      normalizeConversationId(meta?.sourceMetadata?.rootConversationId),
      normalizeConversationId(meta?.parentConversationId),
      cid,
    ].filter(Boolean))];
    let info=null;
    for(const rootId of candidates){
      const swarm=await readSwarmMembers(this.brainRoot,rootId);
      if(swarm&&(swarm.byId.has(cid)||isSwarmOwner(swarm,cid))){
        info={swarm,member:swarm.byId.get(cid)||null,isOwner:isSwarmOwner(swarm,cid)};
        break;
      }
    }
    if(this.disposed)return null;
    this.swarmMembership.delete(cid);
    this.swarmMembership.set(cid,{at:this.now(),info});
    while(this.swarmMembership.size>64)this.swarmMembership.delete(this.swarmMembership.keys().next().value);
    return info;
  }
  async listFallbackChildren(id){
    const cid=normalizeConversationId(id);
    if(!cid||typeof this.client?.listChildConversations!=='function'||this.disposed)return [];
    const cached=this.childListCache.get(cid);
    if(cached&&this.now()-cached.at<30000)return cached.ids;
    let ids=[];
    try{
      const listed=await this.client.listChildConversations(cid);
      ids=(Array.isArray(listed)?listed:[]).map(normalizeConversationId).filter(x=>x&&x!==cid).slice(0,this.maxAgents);
    }catch{ids=[];}
    if(this.disposed)return [];
    this.childListCache.delete(cid);
    this.childListCache.set(cid,{at:this.now(),ids});
    while(this.childListCache.size>64)this.childListCache.delete(this.childListCache.keys().next().value);
    return ids;
  }
  probeSwarm(scope,id,raw,saved,isCurrent){
    const canListFallback=typeof this.client?.listChildConversations==='function';
    if((!this.brainRoot&&!canListFallback)||this.swarmProbes.has(id))return;
    const negAt=this.swarmNegative.get(id);
    if(negAt!==undefined&&this.now()-negAt<15000)return;
    const summaries=this.client.reader?.summaries||{};
    const rootSum=summaries[id]||Object.entries(summaries).find(([k])=>k.toLowerCase()===id)?.[1];
    const meta=rootSum?.trajectoryMetadata;
    const isSub=Boolean(meta?.parentConversationId||meta?.subagentSpec||Number(meta?.nestingDepth)>0);
    if(isSub&&!this.brainRoot){
      this.swarmNegative.set(id,this.now());
      while(this.swarmNegative.size>64)this.swarmNegative.delete(this.swarmNegative.keys().next().value);
      return;
    }
    const epoch=this.epoch;
    let settled=false,job=null;
    job=(async()=>{
      try{
        const info=this.brainRoot?await this.lookupSwarmMember(id,meta):null;
        if(this.disposed||!this.owns()||epoch!==this.epoch||scope!==this.scope||isCurrent()!==true)return;
        const valid=info?.isOwner&&!isSub?info.swarm:null;
        if(valid&&valid.ids.some(cid=>cid!==id)){
          const refreshed=this.request(scope,id,raw,{saved,knownIds:valid.ids,force:false,isCurrent,swarmMembers:valid});
          if(refreshed)await this.onUpdate(scope,id,refreshed,valid.ids.filter(cid=>cid!==id));
          return;
        }
        if(!isSub&&canListFallback&&hasSwarmHint(raw,rootSum)){
          const listed=await this.listFallbackChildren(id);
          if(this.disposed||!this.owns()||epoch!==this.epoch||scope!==this.scope||isCurrent()!==true)return;
          if(listed.length){
            const refreshed=this.request(scope,id,raw,{saved,knownIds:listed,force:false,isCurrent});
            if(refreshed)await this.onUpdate(scope,id,refreshed,listed);
            return;
          }
        }
        this.swarmNegative.set(id,this.now());
        while(this.swarmNegative.size>64)this.swarmNegative.delete(this.swarmNegative.keys().next().value);
      }catch{}finally{settled=true;if(this.swarmProbes.get(id)===job)this.swarmProbes.delete(id);}
    })();
    if(!settled)this.swarmProbes.set(id,job);
  }
  request(scope,id,raw,{saved=null,knownIds=[],force=false,isCurrent=()=>true,swarmMembers=null}={}) {
    if(this.disposed||!scope||!this.owns())return safeTaskUsage(saved);
    id=normalizeConversationId(id);if(!id)return null;
    if(scope!==this.scope){this.reset();this.scope=scope;}
    let task=this.tasks.get(id);
    const activeSwarm=swarmMembers||task?.swarmMembers||null;
    const ids=[...new Set([...this.links(id,raw,activeSwarm),...knownIds.map(normalizeConversationId).filter(Boolean)])].filter(child=>child!==id);
    if(!ids.length&&!task){this.probeSwarm(scope,id,raw,saved,isCurrent);return safeTaskUsage(saved);}
    if(!task){
      while(this.tasks.size>=this.maxEntries){const oldest=this.tasks.keys().next().value;this.bytes-=this.tasks.get(oldest).bytes;this.tasks.delete(oldest);}
      task={id,scope,children:new Set(),sources:new Map(),failures:new Map(),staleSources:new Set(),attempted:new Map(),order:0,bytes:0,lastAt:-Infinity,requested:false,force:false,result:safeTaskUsage(saved),truncated:false,swarmMembers:activeSwarm};
      this.tasks.set(id,task);
    }else if(swarmMembers)task.swarmMembers=swarmMembers;
    this.tasks.delete(id);this.tasks.set(id,task);
    task.isCurrent=isCurrent;
    const oldSize=task.children.size;
    this.addChildren(task,ids);
    if(task.raw?.deref()!==raw){
      task.raw=new WeakRef(raw);
      const rows=taskRecords(raw,id,{isSwarmOrSubagent:Boolean(task.swarmMembers)});
      if(!this.put(task,id,rows,extractAgentContext(raw)))task.truncated=true;
      task.result=this.result(task,task.lastAt===-Infinity?'loading':task.result?.state||'loading');
    }
    if(force||!task.collecting&&(oldSize!==task.children.size||this.now()-task.lastAt>=this.refreshMs)){task.requested=true;task.force||=force;this.schedule();}
    return task.result||this.result(task,'loading');
  }
  addChildren(task,ids){
    for(const id of ids){
      if(id===task.id||task.children.has(id))continue;
      if(task.children.size>=this.maxAgents){task.truncated=true;break;}
      task.children.add(id);
    }
  }
  put(task,id,rows,context=null){
    const prev=task.sources.get(id);
    const merged=mergeTaskRecords(prev?.rows||[],rows);rows=merged.rows;
    if(merged.restored)task.staleSources.add(id);else task.staleSources.delete(id);
    const nextContext=context||prev?.context||null;
    const size=Buffer.byteLength(JSON.stringify(rows))+(nextContext?64:0),old=prev?.bytes||0;
    if(this.bytes-old+size>this.budgetBytes){
      for(const [key,other] of this.tasks){if(other===task)continue;this.bytes-=other.bytes;this.tasks.delete(key);if(this.bytes-old+size<=this.budgetBytes)break;}
    }
    if(this.bytes-old+size>this.budgetBytes)return false;
    this.bytes+=size-old;task.bytes+=size-old;task.sources.set(id,{rows,bytes:size,context:nextContext});return true;
  }
  result(task,state){
    const summaries=this.client.reader?.summaries||{};
    const selfSum=summaries[task.id]||Object.entries(summaries).find(([k])=>k.toLowerCase()===task.id)?.[1]||null;
    const selfMeta=selfSum?.trajectoryMetadata;
    const selfMember=task.swarmMembers?.byId?.get(task.id)||task.selfSwarmMember||null;
    const selfIsSub=Boolean(selfMeta?.parentConversationId||selfMeta?.subagentSpec||Number(selfMeta?.nestingDepth)>0);
    const rootDesc=agentDescriptor(task.id,{isRoot:!selfIsSub,isSubagent:selfIsSub,selfMember,summaries,swarmMembers:task.swarmMembers});
    const rootSource=task.sources.get(task.id);
    const childSets=[...task.children].filter(id=>task.sources.has(id)).map((id,idx)=>{
      const desc=agentDescriptor(id,{isRoot:false,summaries,swarmMembers:task.swarmMembers});
      const label=desc.label==='Worker'?`Worker #${idx+1}`:desc.label;
      const member=task.swarmMembers?.byId?.get(id)||null;
      const src=task.sources.get(id);
      return {rows:src.rows,role:desc.role,label,modelHint:desc.modelHint,
        ...(src.context?{context:src.context}:{}),
        ...(member?{workspaceMode:member.workspaceMode??null,killed:member.killed===true,
          ...(member.phase?{phase:member.phase}:{}),...(member.desiredModel?{desiredModel:member.desiredModel}:{})}:{})};
    });
    const result=aggregateTaskUsage(rootSource?.rows||[],childSets,{
      subagents:task.children.size,loadedSubagents:childSets.length,state:task.truncated||task.staleSources.size?'partial':state,
      rootRole:rootDesc.role,rootLabel:rootDesc.label,rootModelHint:rootDesc.modelHint,
      ...(rootSource?.context?{rootContext:rootSource.context}:{}),
      ...(selfMember?{rootWorkspaceMode:selfMember.workspaceMode??null,rootKilled:selfMember.killed===true,
        ...(selfMember.phase?{rootPhase:selfMember.phase}:{}),...(selfMember.desiredModel?{rootDesiredModel:selfMember.desiredModel}:{})}:{}),
      ...(task.swarmMembers?{isSwarm:true}:{}),
    });
    // On restart, numeric saved task totals remain visible until the first pass
    // can account for every known child. They are never treated as fresh/complete.
    const savedTotal=task.result?.tokens?.totalTokens;
    if(Number.isSafeInteger(savedTotal)&&(result.tokens?.totalTokens===null||savedTotal>result.tokens?.totalTokens))
      return {...task.result,tokens:{...task.result.tokens,complete:false},cache:{...task.result.cache,complete:false},subagents:Math.max(task.children.size,task.result.subagents),state:state==='loading'?'loading':'partial',complete:false};
    return result;
  }
  schedule(){
    if(this.running||this.disposed)return;
    this.running=Promise.resolve().then(async()=>{
      for(;;){
        const task=[...this.tasks.values()].find(t=>t.requested);if(!task||this.disposed||!this.owns())break;
        task.requested=false;const force=task.force;task.force=false;
        const epoch=this.epoch,current=()=>!this.disposed&&this.owns()&&epoch===this.epoch&&task.scope===this.scope&&this.tasks.get(task.id)===task&&task.isCurrent();
        task.collecting=true;try{await this.collect(task,force,current);}finally{task.collecting=false;}
      }
    }).finally(()=>{this.running=null;});
  }
  async collect(task,force,current){
    const deadline=this.now()+30000;let failed=false;
    try{
      const rootSummaries=this.client.reader?.summaries||{};
      const rootSum=rootSummaries[task.id]||Object.entries(rootSummaries).find(([k])=>k.toLowerCase()===task.id)?.[1];
      const rootMeta=rootSum?.trajectoryMetadata;
      const rootIsSub=Boolean(rootMeta?.parentConversationId||rootMeta?.subagentSpec||Number(rootMeta?.nestingDepth)>0);
      if(this.brainRoot){
        const swarmRootId=normalizeConversationId(rootMeta?.rootConversationId)||
          normalizeConversationId(rootMeta?.sourceMetadata?.rootConversationId)||
          normalizeConversationId(rootMeta?.parentConversationId)||task.id;
        let swarm=await readSwarmMembers(this.brainRoot,swarmRootId);
        if(!swarm&&swarmRootId!==task.id)swarm=await readSwarmMembers(this.brainRoot,task.id);
        if(!current())return;
        if(isSwarmOwner(swarm,task.id)){
          task.swarmMembers=swarm;
          this.addChildren(task,swarm.ids);
        }else if(swarm?.byId?.has(task.id)){
          task.selfSwarmMember=swarm.byId.get(task.id);
        }
      }
      if(!task.swarmMembers&&!rootIsSub&&typeof this.client?.listChildConversations==='function'&&(hasSwarmHint(task.raw?.deref(),rootSum)||task.children.size>0)){
        const fallbackIds=await this.listFallbackChildren(task.id);
        if(!current())return;
        if(fallbackIds.length)this.addChildren(task,fallbackIds);
      }
      // Resume oldest/unread sources first after a bounded pass. Starting from
      // the same first child every time can starve late children in a large task.
      const queue=[...task.children].sort((a,b)=>(task.attempted.get(a)||0)-(task.attempted.get(b)||0)),queued=new Set(queue);
      for(const id of queue){
        if(!current())return;
        if(this.now()>deadline){failed=true;break;}
        const failure=task.failures.get(id);
        if(!force&&failure?.retryAt>this.now()){failed=true;continue;}
        task.attempted.set(id,++task.order);
        try{
          const summaries=this.client.reader?.summaries||{};
          const summary=summaries[id]||Object.entries(summaries).find(([key])=>key.toLowerCase()===id)?.[1]||{};
          const raw=await this.client.trajectory(id,{summary,force,isCurrent:current});
          if(!current())return;
          if(!raw?.trajectory||!Array.isArray(raw.trajectory.generatorMetadata)||
            !raw.trajectory.generatorMetadata.length&&!raw.trajectory.steps?.length&&!Object.keys(summary).length)throw Error('Delegated statistics unavailable');
          this.addChildren(task,this.links(id,raw));
          for(const child of task.children)if(!queued.has(child)){queued.add(child);queue.push(child);}
          if(!this.put(task,id,taskRecords(raw,id,{isSwarmOrSubagent:true}),extractAgentContext(raw))){task.truncated=true;failed=true;break;}
          await this.onSource(task.scope,id,raw,{isCurrent:current,guardKey:task});
          if(!current())return;
          task.failures.delete(id);
        }catch{
          if(!current())return;failed=true;
          const failures=(failure?.failures||0)+1;
          task.failures.set(id,{failures,retryAt:this.now()+Math.min(300000,5000*2**Math.min(failures-1,6))});
        }
        await yieldLoop();
      }
      if(!current())return;
      task.lastAt=this.now();task.result=this.result(task,failed?'partial':'ready');
      await this.onUpdate(task.scope,task.id,task.result,[...task.children]);
    }catch{if(current()){task.lastAt=this.now();task.result=this.result(task,'partial');}}
  }
  async idle(){while(this.running||this.swarmProbes.size){if(this.swarmProbes.size)await Promise.allSettled([...this.swarmProbes.values()]);if(this.running)await this.running;}}
}
