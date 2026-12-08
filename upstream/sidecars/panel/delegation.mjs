// Verified host relationship fields only. Never infer delegation from titles,
// prompts, tool-result text, workspace paths or an ordinary conversation fork.
export const conversationId=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const normalizeConversationId=value=>typeof value==='string'&&conversationId.test(value)?value.toLowerCase():null;

export function isSwarmOwner(swarmMembers,id){
 const parent=normalizeConversationId(id);
 if(!swarmMembers||typeof swarmMembers!=='object'||!parent)return false;
 const member=swarmMembers.byId?.get?.(parent);
 if(member)return member.role==='coordinator';
 return swarmMembers.swarmId===parent;
}

export function delegatedIds(id,raw,summaries={},swarmMembers=null){
 const parent=normalizeConversationId(id);if(!parent)return [];
 const ids=new Set(),add=value=>{const child=normalizeConversationId(value);if(child&&child!==parent)ids.add(child);};
 const steps=raw?.trajectory?.steps??raw?.steps;
 if(Array.isArray(steps))for(const step of steps){
  const invocation=step?.invokeSubagent;
  if(invocation&&typeof invocation==='object'&&!Array.isArray(invocation)){
   add(invocation.conversationId);
   if(Array.isArray(invocation.results))for(const result of invocation.results)add(result?.conversationId);
  }
  const swarmStep=step?.swarm;
  if(swarmStep&&typeof swarmStep==='object'&&!Array.isArray(swarmStep)){
   add(swarmStep.conversationId);
   if(Array.isArray(swarmStep.conversationIds))for(const cid of swarmStep.conversationIds)add(cid);
   if(Array.isArray(swarmStep.results))for(const result of swarmStep.results)add(result?.conversationId);
   if(Array.isArray(swarmStep.members))for(const member of swarmStep.members)add(member?.conversationId??member?.conversation_id);
  }
 }
 if(summaries&&typeof summaries==='object'&&!Array.isArray(summaries))for(const [child,summary]of Object.entries(summaries)){
  const metadata=summary?.trajectoryMetadata;
  if(normalizeConversationId(metadata?.parentConversationId)===parent||normalizeConversationId(metadata?.rootConversationId)===parent||normalizeConversationId(metadata?.sourceMetadata?.rootConversationId)===parent)add(child);
 }
 if(isSwarmOwner(swarmMembers,parent)&&Array.isArray(swarmMembers.ids))for(const mid of swarmMembers.ids)add(mid);
 return [...ids];
}

export function hasSwarmHint(raw,summary=null){
 if(summary?.hasActiveChildren||summary?.hasRunningSubagents)return true;
 const steps=raw?.trajectory?.steps??raw?.steps;
 if(Array.isArray(steps))for(const step of steps){
  if(!step||typeof step!=='object')continue;
  if(step.swarm||/SWARM/i.test(String(step.type||'')))return true;
  if(String(step.metadata?.toolCall?.name||'').trim().toLowerCase()==='swarm')return true;
 }
 return false;
}
