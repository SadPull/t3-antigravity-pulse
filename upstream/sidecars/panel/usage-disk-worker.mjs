// Only numeric usage records enter this worker. It never publishes ledger files.
import {parentPort,workerData} from 'node:worker_threads';
import {DatabaseSync} from 'node:sqlite';
import {createReadStream} from 'node:fs';
import {lstat,stat,readdir,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {TrajectoryJson} from './trajectory-json.mjs';
import {dateKey,weekStart,classifyQuotaGroupId,createUsageModelNormalizer,computeActiveDurationMs,deriveDailyWorkHours} from './usage.mjs';
const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:workerData.timeZone||'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const recordDate=time=>{const parts=formatter.formatToParts(time),get=k=>parts.find(p=>p.type===k).value;return get('year')+'-'+get('month')+'-'+get('day');};
const keys=['uncached','cacheRead','cacheWrite','output'],HASH=/^[a-f0-9]{64}$/;
const VALID_ROLES=new Set(['main','coordinator','worker','monitor','sidecar']);
const OPT_KEYS=['responseOutput','thinkingOutput','duration','ttft','stepIndex','role'];
const total=r=>keys.reduce((n,k)=>n+(r[k]??0),0);
const validOpt=r=>(r.responseOutput===undefined||r.responseOutput===null||Number.isSafeInteger(r.responseOutput)&&r.responseOutput>=0)
  &&(r.thinkingOutput===undefined||r.thinkingOutput===null||Number.isSafeInteger(r.thinkingOutput)&&r.thinkingOutput>=0)
  &&(r.stepIndex===undefined||r.stepIndex===null||Number.isSafeInteger(r.stepIndex)&&r.stepIndex>=0)
  &&(r.duration===undefined||r.duration===null||typeof r.duration==='number'&&Number.isFinite(r.duration)&&r.duration>=0&&r.duration<=86400)
  &&(r.ttft===undefined||r.ttft===null||typeof r.ttft==='number'&&Number.isFinite(r.ttft)&&r.ttft>=0&&r.ttft<=86400)
  &&(r.role===undefined||r.role===null||typeof r.role==='string'&&VALID_ROLES.has(r.role));
const valid=r=>r&&HASH.test(r.id)&&typeof r.model==='string'&&r.model.length<=120&&(r.at===null||Number.isSafeInteger(r.at)&&r.at>=0)&&keys.every(k=>r[k]===null||Number.isSafeInteger(r[k])&&r[k]>=0)&&validOpt(r);
const budget=256*1024*1024,cancel=new Int32Array(workerData.cancel),sleeper=new Int32Array(new SharedArrayBuffer(4));let operations=0;
function check(){if(Atomics.load(cancel,0))throw Error('Usage operation cancelled');if(++operations%1024===0)Atomics.wait(sleeper,0,0,2);}
function database(file,{trackAccount=false,trackTotal=false,ephemeral=false}={}){const db=new DatabaseSync(file);db.exec(`PRAGMA journal_mode=${ephemeral?'MEMORY':'DELETE'};PRAGMA synchronous=${ephemeral?'OFF':'FULL'};PRAGMA temp_store=FILE;PRAGMA cache_size=-2048;PRAGMA mmap_size=0;PRAGMA max_page_count=65536;CREATE TABLE records(id TEXT PRIMARY KEY,j TEXT NOT NULL${trackAccount?',acct INTEGER NOT NULL DEFAULT 0':''}${trackTotal?',tot INTEGER NOT NULL DEFAULT 0':''});CREATE TABLE meta(account TEXT NOT NULL);`);db.prepare('INSERT INTO meta VALUES(?)').run(workerData.scope);return db;}
// Retain StatementSync across the entire iteration so V8 GC cannot finalize it mid-stream in tight worker heaps.
function* iterateStmt(stmt){try{yield* stmt.iterate();}finally{if(stmt.sourceSQL==='')void 0;}}
async function rows(file,accept,{job=false,expectedAccount=workerData.scope}={}){
 check();if((await lstat(file)).isSymbolicLink())throw Error('Linked usage source rejected');const info=await stat(file);if(info.size>budget)throw Error('Usage source exceeds disk budget');
 if(file.endsWith('.json')){
  const fields=Object.fromEntries(['id','at','model',...keys,'partial','timeBasis',...OPT_KEYS].map(k=>[k,'scalar']));
  const parser=new TrajectoryJson({projection:{schema:'scalar',account:'scalar',records:{'*':fields}},recordKeys:['records'],onRecord:(kind,i,row)=>{check();if(!valid(row))throw Error('Invalid usage record');accept(row);}});
  for await(const chunk of createReadStream(file,{encoding:'utf8',highWaterMark:16384})){check();parser.write(chunk);}
  const value=parser.end();if(value.schema!==1||value.account!==expectedAccount)throw Error('Invalid usage account');
 }else{
  const db=new DatabaseSync(file,{readOnly:true});try{
   if(!job&&db.prepare('SELECT account FROM meta').get()?.account!==expectedAccount)throw Error('Invalid usage account');
   const stmt=db.prepare(job?'SELECT j FROM usage ORDER BY rowid':'SELECT j FROM records ORDER BY rowid');
   for(const row of iterateStmt(stmt)){check();const value=JSON.parse(row.j);if(!valid(value))throw Error('Invalid usage record');accept(value);}
  }finally{db.close();}
 }
}
// Apply precisely the same sparse-field merge used by the legacy JSON ledger.
function mergedRecord(row,old){const record={...old,...row,at:row.at??old?.at??null,timeBasis:row.at===null&&old?.at!==null&&old?.at!==undefined?old.timeBasis:row.timeBasis};for(const key of keys)record[key]=row[key]??old?.[key]??null;for(const key of OPT_KEYS){const val=row[key]??old?.[key];if(val!==undefined&&val!==null)record[key]=val;else delete record[key];}return record;}
async function unchangedDiskRows(){
 // A JSON predecessor still needs migration, even if its rows happen to match.
 // Streaming a full background job twice is intentionally avoided here; this
 // fast path is for the bounded normal-session row array on repeat polling.
 if(!workerData.previous?.endsWith('.sqlite')||!Array.isArray(workerData.records))return false;
 if((await lstat(workerData.previous)).isSymbolicLink())throw Error('Linked usage source rejected');
 const info=await stat(workerData.previous);if(info.size>budget)throw Error('Usage source exceeds disk budget');
 const previous=new DatabaseSync(workerData.previous,{readOnly:true});try{
  if(previous.prepare('SELECT account FROM meta').get()?.account!==workerData.scope)throw Error('Invalid usage account');
  const get=previous.prepare('SELECT j FROM records WHERE id=?');
  for(const row of workerData.records){check();if(!valid(row))throw Error('Invalid usage record');const saved=get.get(row.id);if(!saved)return false;const old=JSON.parse(saved.j);if(!valid(old))throw Error('Invalid usage record');if(JSON.stringify(mergedRecord(row,old))!==JSON.stringify(old))return false;}
  return true;
 }finally{previous.close();}
}
async function merge(){
 if(await unchangedDiskRows())return {changed:false};
 const db=database(workerData.staging);try{
  const put=db.prepare('INSERT INTO records VALUES(?,?) ON CONFLICT(id) DO UPDATE SET j=excluded.j'),get=db.prepare('SELECT j FROM records WHERE id=?');
  const mergeRow=row=>{check();const value=get.get(row.id),old=value?JSON.parse(value.j):null;put.run(row.id,JSON.stringify(mergedRecord(row,old)));};
  db.exec('BEGIN');
  if(workerData.previous)await rows(workerData.previous,mergeRow);
  if(workerData.jobDb)await rows(workerData.jobDb,mergeRow,{job:true});
  else for(const row of workerData.records||[]){if(!valid(row))throw Error('Invalid usage record');mergeRow(row);}
  check();db.exec('COMMIT');return {changed:true,records:db.prepare('SELECT count(*) n FROM records').get().n};
 }finally{db.close();}
}
async function summarize(){
 const allBuckets=workerData.scope==='all';
 const specs=Array.isArray(workerData.quotaWindowSpecs)?workerData.quotaWindowSpecs:[];
 const quotaGroups=Array.isArray(workerData.quotaGroups)?workerData.quotaGroups:[];
 const db=database(workerData.staging,{trackAccount:true,trackTotal:true,ephemeral:true});try{
  const put=db.prepare('INSERT INTO records VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET j=CASE WHEN excluded.tot>records.tot THEN excluded.j ELSE records.j END,tot=MAX(records.tot,excluded.tot),acct=MAX(records.acct,excluded.acct)');
  const sources=[];
  if(allBuckets&&Array.isArray(workerData.buckets)){
   for(const b of workerData.buckets){
    if(!HASH.test(b))continue;
    const dir=join(workerData.directory,b);
    try{const info=await lstat(dir);if(!info.isSymbolicLink()&&info.isDirectory())sources.push({dir,account:b});}catch{}
   }
  }else{
   sources.push({dir:workerData.directory,account:workerData.scope});
  }
  let unreadable=0,batchFiles=0,batchRows=0;const activeAccounts=new Set();
  db.exec('BEGIN');
  for(const src of sources){
   const names=(await readdir(src.dir)).filter(n=>/^[a-f0-9]{64}\.(json|sqlite)$/.test(n));const disks=new Set(names.filter(n=>n.endsWith('.sqlite')).map(n=>n.slice(0,-7)));
   const isAcct=src.account===workerData.quotaAccount?1:0;
   for(const name of names){
    if(name.endsWith('.json')&&disks.has(name.slice(0,-5)))continue;
    check();db.exec('SAVEPOINT source');
    try{
     let count=0;
     await rows(join(src.dir,name),row=>{count++;put.run(row.id,JSON.stringify(row),isAcct,total(row));},{expectedAccount:src.account});
     db.exec('RELEASE source');
     batchRows+=count;
     if(src.account!==workerData.localScope&&(count>0||name.endsWith('.sqlite')))activeAccounts.add(src.account);
    }catch(e){db.exec('ROLLBACK TO source;RELEASE source');check();unreadable++;}
    if(++batchFiles>=128||batchRows>=8192){db.exec('COMMIT;BEGIN');batchFiles=0;batchRows=0;}
   }
  }
  db.exec('COMMIT');
  db.exec('BEGIN;CREATE TABLE buckets(day TEXT,model TEXT,uncached INTEGER,cacheRead INTEGER,cacheWrite INTEGER,output INTEGER,total INTEGER,requests INTEGER,PRIMARY KEY(day,model));CREATE TABLE models(model TEXT PRIMARY KEY);CREATE TABLE times(day TEXT NOT NULL,at INTEGER NOT NULL);');
  const bucket=db.prepare('INSERT INTO buckets VALUES(?,?,?,?,?,?,?,1) ON CONFLICT(day,model) DO UPDATE SET uncached=uncached+excluded.uncached,cacheRead=cacheRead+excluded.cacheRead,cacheWrite=cacheWrite+excluded.cacheWrite,output=output+excluded.output,total=total+excluded.total,requests=requests+1');
  const putTime=db.prepare('INSERT INTO times VALUES(?,?)');
  const model=db.prepare('INSERT OR IGNORE INTO models VALUES(?)'),normalizeModel=createUsageModelNormalizer();let unknownTokens=0,unknownRequests=0,partialRequests=0;
  const quotaWindowCounts={};
  const recordStmt=db.prepare('SELECT j,acct FROM records ORDER BY rowid');
  for(const {j,acct} of iterateStmt(recordStmt)){
   check();const r=JSON.parse(j),name=normalizeModel(r.model);model.run(name);if(r.partial)partialRequests++;
   if(acct===1&&specs.length&&r.at!==null){
    const gid=classifyQuotaGroupId(quotaGroups,name);
    for(const spec of specs)if(spec.groupId===gid&&r.at>=spec.startAt&&r.at<=spec.endAt){const item=quotaWindowCounts[spec.id]||{observedTokens:0,requests:0};item.observedTokens+=total(r);item.requests++;quotaWindowCounts[spec.id]=item;}
   }
   if(r.at===null){unknownTokens+=total(r);unknownRequests++;continue;}
   const dayKey=recordDate(r.at);
   bucket.run(dayKey,name,...keys.map(k=>r[k]??0),total(r));
   putTime.run(dayKey,r.at);
  }
  db.exec('COMMIT');
  const days=[],models=[];let used=0;
  const bucketStmt=db.prepare('SELECT * FROM buckets ORDER BY day,model');
  for(const row of iterateStmt(bucketStmt)){check();used+=Buffer.byteLength(JSON.stringify(row));if(used>4*1024*1024)throw Error('Usage summary exceeds result budget');let day=days.at(-1);if(day?.date!==row.day){day={date:row.day,models:{}};days.push(day);}const {day:_,model,...values}=row;Object.defineProperty(day.models,model,{value:values,enumerable:true,configurable:true,writable:true});}
  const modelStmt=db.prepare('SELECT model FROM models ORDER BY model');
  for(const {model} of iterateStmt(modelStmt)){used+=Buffer.byteLength(model);if(used>4*1024*1024)throw Error('Usage summary exceeds result budget');models.push(model);}
  const now=workerData.now,today=dateKey(now,workerData.timeZone),sumDay=d=>Object.values(d.models).reduce((n,r)=>n+r.total,0);
  const readDayTimes=d=>db.prepare('SELECT at FROM times WHERE day=? ORDER BY at').all(d).map(x=>x.at);
  const todayActiveMs=computeActiveDurationMs(readDayTimes(today));
  const fallbackDayMs=todayActiveMs>0?[]:days.filter(d=>d.date<today).slice(-7).map(d=>computeActiveDurationMs(readDayTimes(d.date))).filter(ms=>ms>0);
  const {dailyWorkHours}=deriveDailyWorkHours(todayActiveMs,fallbackDayMs);
  return {accountKey:allBuckets?'all-local':workerData.scope,timeZone:workerData.timeZone,today,days,models,todayTokens:days.filter(d=>d.date===today).reduce((n,d)=>n+sumDay(d),0),weekTokens:days.filter(d=>d.date>=weekStart(today)&&d.date<=today).reduce((n,d)=>n+sumDay(d),0),monthTokens:days.filter(d=>d.date.slice(0,7)===today.slice(0,7)&&d.date<=today).reduce((n,d)=>n+sumDay(d),0),totalTokens:days.reduce((n,d)=>n+sumDay(d),0)+unknownTokens,unknownTokens,unknownRequests,partialRequests,unreadableFiles:unreadable,todayActiveMs,dailyWorkHours,requests:db.prepare('SELECT count(*) n FROM records').get().n,firstDate:days[0]?.date||null,updatedAt:new Date(now).toISOString(),source:workerData.source,...(allBuckets?{accountsCount:activeAccounts.size}:{}),...(specs.length?{quotaWindowCounts}:{})};
 }finally{db.close();await unlink(workerData.staging).catch(()=>{});}
}
async function queryRequests(){
 const allBuckets=workerData.scope==='all';
 const convHash=typeof workerData.conversationHash==='string'&&HASH.test(workerData.conversationHash)?workerData.conversationHash:null;
 const filterModel=typeof workerData.model==='string'?workerData.model:'';
 const filterRole=['all','main','worker'].includes(workerData.role)?workerData.role:'all';
 const convRoles=workerData.convRoles&&typeof workerData.convRoles==='object'?workerData.convRoles:null;
 const pageSize=Math.max(10,Math.min(100,Number.isInteger(workerData.pageSize)?workerData.pageSize:50));
 const reqPage=Math.max(1,Number.isInteger(workerData.page)?workerData.page:1);
 const db=new DatabaseSync(workerData.staging);
 try{
  db.exec('PRAGMA journal_mode=MEMORY;PRAGMA synchronous=OFF;PRAGMA temp_store=FILE;PRAGMA cache_size=-2048;PRAGMA mmap_size=0;PRAGMA max_page_count=65536;CREATE TABLE reqs(id TEXT PRIMARY KEY,at INTEGER,model TEXT NOT NULL,convHash TEXT NOT NULL,role TEXT,tot INTEGER NOT NULL DEFAULT 0,j TEXT NOT NULL);');
  const getExisting=db.prepare('SELECT j,tot,convHash FROM reqs WHERE id=?');
  const upsert=db.prepare('INSERT INTO reqs VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET at=excluded.at,model=excluded.model,convHash=excluded.convHash,role=excluded.role,tot=excluded.tot,j=excluded.j');
  const normalizeModel=createUsageModelNormalizer();
  const sources=[];
  if(allBuckets&&Array.isArray(workerData.buckets)){
   for(const b of workerData.buckets){
    if(!HASH.test(b))continue;
    const dir=join(workerData.directory,b);
    try{const info=await lstat(dir);if(!info.isSymbolicLink()&&info.isDirectory())sources.push({dir,account:b});}catch{}
   }
  }else{
   sources.push({dir:workerData.directory,account:workerData.scope});
  }
  let unreadable=0,batchFiles=0,batchRows=0;
  db.exec('BEGIN');
  for(const src of sources){
   let names=[];
   if(convHash){
    for(const ext of ['.sqlite','.json']){
     try{const info=await lstat(join(src.dir,convHash+ext));if(!info.isSymbolicLink()&&info.isFile()){names.push(convHash+ext);break;}}catch{}
    }
   }else{
    try{names=(await readdir(src.dir)).filter(n=>/^[a-f0-9]{64}\.(json|sqlite)$/.test(n));}catch{continue;}
   }
   const disks=new Set(names.filter(n=>n.endsWith('.sqlite')).map(n=>n.slice(0,-7)));
   for(const name of names){
    if(name.endsWith('.json')&&disks.has(name.slice(0,-5)))continue;
    const stem=name.slice(0,64);
    check();db.exec('SAVEPOINT source');
    try{
     let count=0;
     await rows(join(src.dir,name),row=>{
      count++;
      const prevRow=getExisting.get(row.id);
      const merged=prevRow?(total(row)>=prevRow.tot?mergedRecord(row,JSON.parse(prevRow.j)):mergedRecord(JSON.parse(prevRow.j),row)):row;
      const normModel=normalizeModel(merged.model);
      const stored={...merged,model:normModel};
      const rowConv=prevRow?.convHash||stem;
      const effRole=stored.role||(convRoles&&typeof convRoles[rowConv]==='string'?convRoles[rowConv]:null);
      upsert.run(stored.id,stored.at,normModel,rowConv,effRole,total(stored),JSON.stringify(stored));
     },{expectedAccount:src.account});
     db.exec('RELEASE source');
     batchRows+=count;
    }catch{db.exec('ROLLBACK TO source;RELEASE source');check();unreadable++;}
    if(++batchFiles>=128||batchRows>=8192){db.exec('COMMIT;BEGIN');batchFiles=0;batchRows=0;}
   }
  }
  db.exec('COMMIT');
  db.exec('CREATE INDEX reqs_sort ON reqs(at DESC,id DESC);CREATE INDEX reqs_model ON reqs(model);');
  const models=db.prepare('SELECT DISTINCT model FROM reqs ORDER BY model LIMIT 256').all().map(x=>x.model);
  const clauses=[],params=[];
  if(filterModel){clauses.push('model=?');params.push(filterModel);}
  if(filterRole==='main'){clauses.push("role IN ('main','coordinator')");}
  else if(filterRole==='worker'){clauses.push("role IN ('worker','monitor','sidecar')");}
  const where=clauses.length?'WHERE '+clauses.join(' AND '):'';
  const totalCount=db.prepare(`SELECT count(*) n FROM reqs ${where}`).get(...params).n;
  const totalPages=Math.max(1,Math.ceil(totalCount/pageSize));
  const page=Math.min(reqPage,totalPages);
  const offset=(page-1)*pageSize;
  const pageRows=db.prepare(`SELECT j,convHash FROM reqs ${where} ORDER BY (at IS NULL) ASC,at DESC,id DESC LIMIT ? OFFSET ?`).all(...params,pageSize,offset).map(r=>({...JSON.parse(r.j),convHash:r.convHash}));
  return {total:totalCount,page,pageSize,totalPages,models,rows:pageRows,unreadableFiles:unreadable};
 }finally{db.close();await unlink(workerData.staging).catch(()=>{});}
}
try{const result=workerData.action==='merge'?await merge():workerData.action==='requests'?await queryRequests():await summarize();parentPort.postMessage({ok:true,result});}catch{parentPort.postMessage({ok:false,error:'Usage disk processing failed'});}
