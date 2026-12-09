import test from 'node:test';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import createI18n from '../../../compat/i18n.cjs';
import { PreferencesStore } from '../../../compat/preferences.mjs';
import { CdpConnection, RuntimeUi, validTarget, validatedInput, makeRendererSource } from '../../../compat/runtime-ui.mjs';

const target = (id = 'one', port = 9123) => ({ type: 'page', url: 'https://127.0.0.1:5000/c/chat', webSocketDebuggerUrl: 'ws://127.0.0.1:' + port + '/devtools/page/' + id });
class FakeConnection {
  constructor(options) { this.options = options; this.calls = []; this.closed = false; }
  async open() { return this; }
  async command(method, params = {}) {
    this.calls.push({ method, params });
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
    if (method === 'Runtime.enable') this.options.onEvent({ method: 'Runtime.executionContextCreated', params: { context: { id: 7, origin: this.origin || 'https://127.0.0.1:5000', auxData: { isDefault: true, frameId: 'main' } } } });
    if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'script' };
    if (method === 'Runtime.evaluate') return { result: { value: {mounted:true,installed:true,bridge:true} } };
    return {};
  }
  close() { this.closed = true; }
}
function fixture() {
  const connections = [], state = { targets: [target()], enabled: true, calls: 0 };
  const ui = new RuntimeUi({ snapshot: async input => { state.calls++; return { connection: 'live', groups: [], speed: null, input }; },
    source: 'safe-widget', discover: async () => state.targets, enabled: () => state.enabled,
    connect: (_, options) => { const c = new FakeConnection(options); connections.push(c); return c; } });
  return { ui, connections, state };
}

test('discovery rejects remote pages, iframe targets, wrong transports and ports', () => {
  assert.equal(validTarget(target(), 9123), true);
  for (const changed of [{ url: 'https://example.com/' }, { type: 'iframe' }, { webSocketDebuggerUrl: 'ws://example.com:9123/x' },
    { webSocketDebuggerUrl: 'wss://127.0.0.1:9123/x' }, { webSocketDebuggerUrl: 'ws://127.0.0.1:9999/x' }]) assert.equal(validTarget({ ...target(), ...changed }, 9123), false);
  assert.equal(validTarget({}, 9123), false);
});

test('binding requests allow historical sync only with an explicit boolean true', () => {
  assert.deepEqual(validatedInput({ conversationId: null, force: 1, apiKey: 'must-not-forward' }), { conversationId: null, force: false });
  assert.throws(() => validatedInput({ conversationId: "');fetch('https://example.com')" }));
  assert.throws(() => validatedInput([]));
  assert.deepEqual(validatedInput({conversationId:null,force:true,usageSync:true,quotaRefresh:true,extra:'discard'}),{conversationId:null,force:true,usageSync:true,quotaRefresh:true});
  assert.deepEqual(validatedInput({conversationId:null,composerModel:'  Claude\nSonnet\t4.5  '}),{conversationId:null,force:false,composerModel:'Claude Sonnet 4.5'});
  assert.deepEqual(validatedInput({conversationId:null,composerModel:'   \u0000\n'}),{conversationId:null,force:false});
  for(const usageSync of [false,1,'true',{},null])assert.deepEqual(validatedInput({conversationId:null,usageSync}),{conversationId:null,force:false});
  for(const quotaRefresh of [false,1,'true',{},null])assert.deepEqual(validatedInput({conversationId:null,quotaRefresh}),{conversationId:null,force:false});
  assert.deepEqual(validatedInput({conversationId:null,usageOnly:true,usageScope:'account'}),{conversationId:null,force:false,usageOnly:true,usageScope:'account'});
  assert.deepEqual(validatedInput({conversationId:null,usageOnly:'1',usageScope:'invalid'}),{conversationId:null,force:false});
});

test('app update replaces the renderer port and reconnects without archive edits', async () => {
  const { ui, connections, state } = fixture();
  await ui.tick(); await ui.tick(); assert.equal(connections.length, 1); assert.equal(ui.health.state, 'mounted');
  state.targets = [target('new-build', 9222)]; await ui.tick();
  assert.equal(connections.length, 2); assert.equal(connections[0].closed, true); assert.equal(ui.health.state, 'mounted');
  connections[1].closed = true; await ui.tick(); assert.equal(connections.length, 3);
  await ui.stop();
});

test('custom IDE origin stays connected across heartbeats instead of recycling pending bindings', async () => {
  const {ui,state,connections}=fixture();
  state.targets=[{...target(),url:'vscode-file://vscode-app/d:/IDE/out/vs/code/electron-browser/workbench/workbench.html'}];
  ui.targetOrigin=()=> 'vscode-file://vscode-app';
  await ui.tick();
  const c=connections[0];
  await ui.event(c,{method:'Runtime.executionContextCreated',params:{context:{id:9,origin:'vscode-file://vscode-app',auxData:{isDefault:true,frameId:'main'}}}});
  for(let i=0;i<8;i++)await ui.tick();
  assert.equal(connections.length,1);assert.equal(c.closed,false);assert.ok(c.contexts.has(9));
  assert.equal(c.calls.filter(x=>x.method==='Runtime.addBinding').length,1);
  await ui.event(c,{method:'Runtime.bindingCalled',params:{name:ui.binding,executionContextId:9,payload:JSON.stringify({id:1,type:'metrics',input:{conversationId:null}})}});
  assert.equal(state.calls,1);await ui.stop();
});

test('renderer absence and incompatible transport keep collection alive and recover', async () => {
  const { ui, state } = fixture(); state.targets = []; await ui.tick(); assert.equal(ui.health.state, 'waiting');
  ui.discover = async () => { throw new Error('updater is replacing files'); }; await ui.tick(); assert.equal(ui.health.state, 'reconnecting');
  ui.discover = async () => [target()]; await ui.tick(); assert.equal(ui.health.state, 'mounted'); await ui.stop();
});

test('a startup document replacement reinstalls missed hooks on the next heartbeat', async () => {
  const { ui, connections } = fixture(); await ui.tick(); const c = connections[0];
  const original = c.command.bind(c); let missing = true;
  c.command = async (method, params = {}) => {
    if (method === 'Runtime.evaluate' && params.returnByValue) return {result:{value:{mounted:!missing,installed:!missing,bridge:!missing}}};
    const result = await original(method, params);
    if (method === 'Runtime.evaluate' && params.expression === c.guardedSource) missing = false;
    return result;
  };
  const before = c.calls.filter(x=>x.params.expression === c.guardedSource).length;
  await ui.tick(); await ui.tick();
  assert.equal(c.calls.filter(x=>x.params.expression === c.guardedSource).length, before + 1);
  assert.equal(ui.health.state, 'mounted'); assert.equal(connections.length, 1);
  await ui.stop();
});

test('a top-frame swap adopts its context even when creation arrives before navigation',async()=>{
 const {ui,connections,state}=fixture();await ui.tick();const c=connections[0];
 await ui.event(c,{method:'Runtime.executionContextCreated',params:{context:{id:9,origin:c.origin,auxData:{isDefault:true,frameId:'replacement'}}}});
 await ui.event(c,{method:'Page.frameNavigated',params:{frame:{id:'replacement',url:c.origin+'/c/new'}}});
 const request=id=>({method:'Runtime.bindingCalled',params:{name:ui.binding,executionContextId:id,payload:JSON.stringify({id:1,type:'metrics',input:{}})}});
 await ui.event(c,request(7));assert.equal(state.calls,0,'Old top frame must lose access');
 await ui.event(c,request(9));assert.equal(state.calls,1,'New main context works without disable/enable');
 await ui.stop();
});

test('installed hooks with no tracked main context resynchronize Runtime events',async()=>{
 const {ui,connections,state}=fixture();await ui.tick();const c=connections[0];
 c.contexts.clear();const count=c.calls.filter(x=>x.method==='Runtime.enable').length;
 const bindings=c.calls.filter(x=>x.method==='Runtime.addBinding').length;
 await ui.tick();await new Promise(r=>setImmediate(r));
 assert.equal(c.calls.filter(x=>x.method==='Runtime.enable').length,count+1);
 assert.equal(c.calls.filter(x=>x.method==='Runtime.addBinding').length,bindings+1);
 await ui.event(c,{method:'Runtime.bindingCalled',params:{name:ui.binding,executionContextId:7,payload:JSON.stringify({id:1,type:'metrics',input:{}})}});
 assert.equal(state.calls,1);assert.equal(connections.length,1);
 await ui.stop();
});

test('top-frame navigation revokes old contexts before the destroy event arrives',async()=>{
 const {ui,connections,state}=fixture();await ui.tick();const c=connections[0];
 await ui.event(c,{method:'Page.frameNavigated',params:{frame:{id:'main',url:'https://example.com/'}}});
 await ui.event(c,{method:'Runtime.bindingCalled',params:{name:ui.binding,executionContextId:7,payload:JSON.stringify({id:1,type:'metrics',input:{}})}});
 assert.equal(state.calls,0);assert.equal(c.contexts.size,0);await ui.stop();
});

test('bridge resynchronization releases abandoned calls without disabling the widget or reusing replies',async()=>{
 const window={};window.top=window;const sent=[];
 window.__agPulseRuntimeCallV4=payload=>sent.push(JSON.parse(payload));
 const source=makeRendererSource('module.exports = function(){return {};};','module.exports = function(){};');
 runInNewContext(source,{window,setTimeout,clearTimeout});
 const abandoned=window.agPulseHost.getMetrics({conversationId:null});
 window.__agPulseRuntimeBridge.reconnect();const unavailable=await abandoned;
 assert.equal(unavailable.connection,'offline');assert.equal(unavailable.enabled,undefined);
 const resumed=window.agPulseHost.getMetrics({conversationId:null});
 window.__agPulseRuntimeBridge.resolve(sent[0].id,{connection:'stale',groups:[]});
 window.__agPulseRuntimeBridge.resolve(sent[1].id,{connection:'live',groups:[]});
 assert.equal((await resumed).connection,'live');window.__agPulseRuntimeBridge.dispose();
});

test('disable disposes UI, intervals and navigation hooks; reenable attaches once', async () => {
  const { ui, state, connections } = fixture(); await ui.tick(); state.enabled = false; await ui.tick();
  assert.equal(ui.sessions.size, 0); assert.equal(connections[0].closed, true); assert.equal(ui.health.state, 'disabled');
  assert.ok(connections[0].calls.some(c => c.method === 'Page.removeScriptToEvaluateOnNewDocument'));
  assert.ok(connections[0].calls.some(c => c.method === 'Runtime.removeBinding'));
  assert.ok(connections[0].calls.some(c => c.params.expression?.includes('__agPulseDispose')));
  state.enabled = true; await ui.tick(); assert.equal(connections.length, 2); await ui.stop();
});

test('iframe and malformed binding events never reach metric collection', async () => {
  const { ui, state, connections } = fixture(); await ui.tick(); const c = connections[0];
  const message = { method: 'Runtime.bindingCalled', params: { name: '__agPulseRuntimeCallV4', executionContextId: 8,
    payload: JSON.stringify({ id: 1, type: 'metrics', input: { conversationId: null } }) } };
  await ui.event(c, message); assert.equal(state.calls, 0);
  message.params.executionContextId = 7; message.params.payload = 'not-json'; await ui.event(c, message); assert.equal(state.calls, 0);
  message.params.payload = JSON.stringify({ id: 2, type: 'metrics', input: { conversationId: null } }); await ui.event(c, message); assert.equal(state.calls, 1);
  await ui.stop();
});

test('a sidecar left running before an update cannot answer the new protocol binding', async () => {
  const { ui, state, connections } = fixture(); await ui.tick(); const c = connections[0];
  const message = { method: 'Runtime.bindingCalled', params: { name: '__agPulseRuntimeCallV2', executionContextId: 7,
    payload: JSON.stringify({ id: 1, type: 'metrics', input: { conversationId: null } }) } };
  await ui.event(c, message); assert.equal(state.calls, 0);
  message.params.name = '__agPulseRuntimeCallV3'; await ui.event(c, message); assert.equal(state.calls, 0);
  message.params.name = '__agPulseRuntimeCallV4'; await ui.event(c, message); assert.equal(state.calls, 1);
  const source = makeRendererSource('module.exports = function(){return {};};', 'module.exports = function(){};');
  assert.ok(source.includes('"__agPulseRuntimeCallV4"'));
  assert.equal(source.includes('window.__agPulseRuntimeCallV2('), false);
  await ui.stop();
});

test('stopping during renderer discovery prevents a late attach', async () => {
  const { ui, connections } = fixture(); let release;
  ui.discover = () => new Promise(resolve => { release = resolve; });
  const tick = ui.tick(); await new Promise(resolve => setImmediate(resolve)); await ui.stop(); release([target()]); await tick;
  assert.equal(connections.length, 0); assert.equal(ui.sessions.size, 0);
});

test('only trusted preference requests can persist supported language settings',async()=>{
  const {ui,connections}=fixture();const writes=[];
  ui.preferences={get:async()=>({language:'zh-CN',revision:1}),set:async value=>{if(Object.hasOwn(value,'language')&&!createI18n().isLanguage(value.language)||Object.hasOwn(value,'languageGuideDismissed')&&value.languageGuideDismissed!==true||Object.hasOwn(value,'usageGuideDismissed')&&value.usageGuideDismissed!==true)throw new Error('Invalid preference');writes.push(value);return {language:'zh-CN',...value,revision:2};}};
  await ui.tick();const connection=connections[0];
  const request=(value,context=7)=>ui.event(connection,{method:'Runtime.bindingCalled',params:{name:'__agPulseRuntimeCallV4',executionContextId:context,payload:JSON.stringify({id:10,type:'preferences',input:value})}});
  await request({language:'en'},9);await request({language:'en',file:'other'});await request({language:'invalid'});assert.deepEqual(writes,[]);
  await request({language:'en'});assert.deepEqual(writes,[{language:'en'}]);
  await request({languageGuideDismissed:true},9);await request({languageGuideDismissed:false});assert.equal(writes.length,1);
  await request({languageGuideDismissed:true});assert.deepEqual(writes,[{language:'en'},{languageGuideDismissed:true}]);
  await request({usageGuideDismissed:true},9);await request({usageGuideDismissed:false});assert.equal(writes.length,2);
  await request({usageGuideDismissed:true});assert.deepEqual(writes.at(-1),{usageGuideDismissed:true});
  await request({});assert.ok(connection.calls.some(call=>call.params.expression?.includes('"language":"zh-CN"')));await ui.stop();
});

test('trusted runtime bindings persist all locales and forward handoff locales without collapsing to English',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'pulse-runtime-languages-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const {ui,connections}=fixture();t.after(()=>ui.stop());
  const file=join(directory,'preferences.json');ui.preferences=new PreferencesStore({file});
  const handoffs=[];ui.handoffSpawn=async value=>{handoffs.push(value);return {ok:true};};
  await ui.tick();const connection=connections[0];let id=100;
  const request=(type,input,context=7)=>ui.event(connection,{method:'Runtime.bindingCalled',params:{name:ui.binding,executionContextId:context,payload:JSON.stringify({id:++id,type,input})}});
  for(const {code} of createI18n().languages){
    await request('preferences',{language:code});
    assert.equal((await new PreferencesStore({file}).get()).language,code);
    await request('handoff-chat',{locale:code});assert.equal(handoffs.at(-1).locale,code);
  }
  const saved=await ui.preferences.get();
  for(const language of ['xx','__proto__','fr-FR',null]){
    await request('preferences',{language});assert.deepEqual(await ui.preferences.get(),saved);
  }
  await request('preferences',{language:'en'},9);assert.deepEqual(await ui.preferences.get(),saved);
  await request('handoff-chat',{locale:'xx'});assert.equal(handoffs.at(-1).locale,'en');
});

test('navigation to a remote origin cannot obtain metrics before the next discovery tick', async () => {
  const { ui, state, connections } = fixture(); await ui.tick(); const c = connections[0];
  await ui.event(c, { method: 'Runtime.executionContextsCleared' });
  await ui.event(c, { method: 'Runtime.executionContextCreated', params: { context: { id: 9, origin: 'https://example.com', auxData: { isDefault: true, frameId: 'main' } } } });
  await ui.event(c, { method: 'Runtime.bindingCalled', params: { name: '__agPulseRuntimeCallV4', executionContextId: 9,
    payload: JSON.stringify({ id: 1, type: 'metrics', input: { conversationId: null } }) } });
  assert.equal(state.calls, 0); assert.equal(c.contexts.size, 0); await ui.stop();
});

test('WebSocket disconnect rejects outstanding commands instead of hanging', async () => {
  class Socket extends EventEmitter {
    readyState = 1;
    constructor() { super(); Socket.last = this; queueMicrotask(() => this.emit('open')); }
    addEventListener(name, fn, options) { options?.once ? this.once(name, fn) : this.on(name, fn); }
    send() {}
    close() { this.readyState = 3; this.emit('close'); }
  }
  const c = await new CdpConnection('ws://127.0.0.1:1/', { WebSocketImpl: Socket }).open();
  const pending = c.command('Runtime.enable'); c.close(); await assert.rejects(pending, /disconnected/);
  assert.equal(c.pending.size, 0);
});

test('renderer injection does not depend on a particular host version or expose credentials', () => {
  const source = makeRendererSource('module.exports = function(){return {};};', 'module.exports = function(){};');
  assert.ok(source.includes('__agPulseRuntimeCallV4')); assert.ok(source.includes('window.top'));
  assert.equal(source.includes('csrf'), false); assert.equal(source.includes('access_token'), false);
  assert.throws(() => makeRendererSource('changed format', 'module.exports = function(){};'));
});

test('plugin source updates replace old hooks once and keep identical reinjections idempotent', () => {
  const window={};window.top=window;window.mounted=0;window.disposed=0;
  const i18n='module.exports = function(){return {};};';
  const widget='module.exports = function(){if(window.__agPulseInlineInstalled)return;window.__agPulseInlineInstalled=true;window.mounted++;window.__agPulseDispose=()=>{window.disposed++;window.__agPulseInlineInstalled=false;};};';
  const context={window,setTimeout,clearTimeout};
  const source=makeRendererSource(i18n,widget);runInNewContext(source,context);runInNewContext(source,context);
  assert.equal(window.mounted,1);assert.equal(window.disposed,0);
  runInNewContext(makeRendererSource(i18n,widget.replace('window.mounted++;','window.mounted++;window.updated=true;')),context);
  assert.equal(window.mounted,2);assert.equal(window.disposed,1);
});

test('palette-only updates replace the installed theme controller without stacking widgets', () => {
  const window={};window.top=window;window.mounted=0;window.disposed=0;
  const i18n='module.exports = function(){return {};};';
  const widget='module.exports = function(){window.mounted++;window.theme=window.__agPulseThemeFactory();window.__agPulseDispose=()=>{window.disposed++;};};';
  const context={window,setTimeout,clearTimeout};
  runInNewContext(makeRendererSource(i18n,widget,'module.exports = function(){return "old";};'),context);
  runInNewContext(makeRendererSource(i18n,widget,'module.exports = function(){return "new";};'),context);
  assert.equal(window.mounted,2);assert.equal(window.disposed,1);assert.equal(window.theme,'new');
});

test('RuntimeUi hot-reinjects updated sourceForTarget into live connections without restart', async () => {
  const { ui, connections } = fixture();
  let current = 'widget-v1()';
  ui.source = current;
  ui.sourceForTarget = () => current;
  await ui.tick();
  const c = connections[0];
  const initialPreloads = c.calls.filter(call => call.method === 'Page.addScriptToEvaluateOnNewDocument').length;
  assert.equal(initialPreloads, 1);
  current = 'widget-v2()';
  await ui.tick();
  assert.ok(c.calls.some(call => call.method === 'Page.removeScriptToEvaluateOnNewDocument'));
  assert.equal(c.calls.filter(call => call.method === 'Page.addScriptToEvaluateOnNewDocument').length, 2);
  assert.ok(c.calls.some(call => call.method === 'Runtime.evaluate' && call.params.expression?.includes('widget-v2()')));
  await ui.stop();
});

test('old delayed injections and shutdown cannot replace or dispose a newer renderer',async()=>{
  const window={};window.top=window;window.mounted=0;window.disposed=0;
  const i18n='module.exports = function(){return {};};';
  const widget='module.exports = function(){window.mounted++;window.__agPulseDispose=()=>{window.disposed++;};};';
  const context={window,setTimeout,clearTimeout};
  const newer=makeRendererSource(i18n,widget,'','new-owner',20);
  runInNewContext(newer,context);
  runInNewContext(makeRendererSource(i18n,widget,'','old-owner',10),context);
  assert.equal(window.mounted,1);assert.equal(window.__agPulseRuntimeOwner,'new-owner');
  const {ui,connections}=fixture();let owned=true;
  ui.owner='old-owner';ui.binding='__agPulseRuntimeCallV4_oldowner';ui.owns=async()=>owned;
  await ui.tick();const c=connections[0];owned=false;await ui.stop();
  assert.equal(c.closed,true);
  assert.ok(c.calls.some(call=>call.method==='Page.removeScriptToEvaluateOnNewDocument'));
  assert.equal(c.calls.some(call=>call.params.expression?.includes('__agPulseDispose')),false);
  assert.deepEqual(c.calls.filter(call=>call.method==='Runtime.removeBinding').map(call=>call.params.name),['__agPulseRuntimeCallV4_oldowner']);
  runInNewContext(ui.rendererGuard('window.__agPulseDispose();'),context);assert.equal(window.disposed,0);
});

test('takeover drops in-flight old metrics and rejects other instance bindings',async()=>{
  const {ui,connections,state}=fixture();let owned=true,release;
  ui.owner='old-owner';ui.binding='__agPulseRuntimeCallV4_oldowner';ui.owns=async()=>owned;
  await ui.tick();const c=connections[0];
  const request=name=>({method:'Runtime.bindingCalled',params:{name,executionContextId:7,payload:JSON.stringify({id:1,type:'metrics',input:{}})}});
  await ui.event(c,request('__agPulseRuntimeCallV4_newowner'));assert.equal(state.calls,0);
  ui.snapshot=()=>new Promise(resolve=>{release=resolve;});
  const event=ui.event(c,request(ui.binding));await new Promise(resolve=>setImmediate(resolve));
  owned=false;release({connection:'live'});await event;
  assert.equal(c.calls.some(call=>call.params.expression?.includes('?.resolve(')),false);
  await ui.stop();
});

test('takeover during attachment removes old preload and leaves no retained connection',async()=>{
  const {ui,connections}=fixture();let owned=true;
  ui.owner='old';ui.owns=async()=>owned;
  const connect=ui.connect;
  ui.connect=(url,options)=>{
    const c=connect(url,options),original=c.command.bind(c);
    c.command=async(method,params)=>{const result=await original(method,params);if(method==='Page.addScriptToEvaluateOnNewDocument')owned=false;return result;};return c;
  };
  await ui.tick();assert.equal(ui.sessions.size,0);assert.equal(connections[0].closed,true);
  assert.ok(connections[0].calls.some(call=>call.method==='Page.removeScriptToEvaluateOnNewDocument'));
  assert.equal(connections[0].calls.some(call=>call.method==='Runtime.evaluate'),false);
  await ui.stop();
});

test('runtime bridge samples host fonts into rendererTheme, allows usageScope and clears on detachAll',async()=>{
  const {ui,connections}=fixture();
  ui.preferences={get:async()=>({language:'en',usageScope:'local',revision:1}),set:async v=>({language:'en',...v,revision:2})};
  await ui.tick();const c=connections[0],orig=c.command.bind(c);
  c.command=async(method,params={})=>{
    const res=await orig(method,params);
    if(method==='Runtime.evaluate'&&params.returnByValue)return {result:{value:{mounted:true,installed:true,bridge:true,fontFamily:'"Inter", sans-serif',monoFontFamily:'JetBrains Mono'}}};
    return res;
  };
  await ui.tick();
  assert.deepEqual(ui.rendererTheme,{fontFamily:'"Inter", sans-serif',monoFontFamily:'JetBrains Mono'});
  await ui.event(c,{method:'Runtime.bindingCalled',params:{name:ui.binding,executionContextId:7,payload:JSON.stringify({id:20,type:'preferences',input:{usageScope:'account'}})}});
  assert.ok(c.calls.some(call=>call.params.expression?.includes('"usageScope":"account"')));
  await ui.stop();
  assert.deepEqual(ui.rendererTheme,{});
});

test('ENOENT during discovery marks missing-debug-port, invokes onMissingDebugPort when owned, and clears on recovery',async()=>{
  const {ui}=fixture();
  let calls=0,owned=true;
  ui.owns=async()=>owned;
  ui.onMissingDebugPort=()=>{calls++;};
  ui.discover=async()=>{throw Object.assign(new Error('missing DevToolsActivePort'),{code:'ENOENT'});};
  await ui.tick();
  assert.equal(ui.health.state,'reconnecting');
  assert.equal(ui.health.reason,'missing-debug-port');
  assert.equal(calls,1);
  ui.discover=async()=>{throw new Error('generic transient failure');};
  await ui.tick();
  assert.equal(ui.health.state,'reconnecting');
  assert.equal(Object.hasOwn(ui.health,'reason'),false);
  assert.equal(calls,1);
  owned=false;
  ui.discover=async()=>{throw Object.assign(new Error('missing again'),{code:'ENOENT'});};
  await ui.tick();
  assert.equal(calls,1,'must not invoke missing-port hook without ownership');
  owned=true;
  ui.diagnoseError=async()=>({reason:'debug-port-disabled',hostVersion:'2.33.0',launchConfigured:true,message:'Configured'});
  ui.discover=async()=>{throw Object.assign(new Error('missing after update'),{code:'ENOENT'});};
  await ui.tick();
  assert.equal(ui.health.reason,'debug-port-disabled');
  assert.equal(ui.health.hostVersion,'2.33.0');
  assert.equal(ui.health.launchConfigured,true);
  assert.equal(calls,2);
  ui.diagnoseError=null;
  ui.discover=async()=>[target()];
  await ui.tick();
  assert.equal(ui.health.state,'mounted');
  assert.equal(Object.hasOwn(ui.health,'reason'),false);
  await ui.stop();
});

test('runtime bridge allows autoRelaunchDebug boolean preference updates',async()=>{
  const {ui,connections}=fixture();
  const writes=[];
  ui.preferences={get:async()=>({language:'en',revision:1}),set:async v=>{writes.push(v);return {language:'en',...v,revision:2};}};
  await ui.tick();
  const c=connections[0];
  await ui.event(c,{method:'Runtime.bindingCalled',params:{name:ui.binding,executionContextId:7,payload:JSON.stringify({id:21,type:'preferences',input:{autoRelaunchDebug:true}})}});
  assert.deepEqual(writes,[{autoRelaunchDebug:true}]);
  assert.ok(c.calls.some(call=>call.params.expression?.includes('"autoRelaunchDebug":true')));
  await ui.stop();
});

test('rendererBridge transient failures must not return enabled: false', async () => {
  const window = {}; window.top = window;
  const sent = [];
  let shouldThrow = false;
  window.__agPulseRuntimeCallV4 = payload => {
    if (shouldThrow) throw new Error('binding temporarily unavailable');
    sent.push(JSON.parse(payload));
  };
  let nextTimer = 0;
  const timers = new Map();
  const fakeSetTimeout = (fn, ms) => {
    const id = ++nextTimer;
    timers.set(id, { fn, ms });
    return id;
  };
  const fakeClearTimeout = id => { timers.delete(id); };
  const source = makeRendererSource('module.exports = function(){return {};};', 'module.exports = function(){};');
  runInNewContext(source, { window, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });

  const pending = Array.from({ length: 8 }, (_, idx) => window.agPulseHost.getMetrics({ conversationId: `c-${idx}` }));
  assert.equal(sent.length, 8);
  const overflow = await window.agPulseHost.getMetrics({ conversationId: 'overflow' });
  assert.equal(overflow.connection, 'offline');
  assert.equal(overflow.enabled, undefined);

  const firstTimeout = [...timers.values()][0];
  assert.equal(firstTimeout.ms, 15000);
  firstTimeout.fn();
  const timedOut = await pending[0];
  assert.equal(timedOut.connection, 'offline');
  assert.equal(timedOut.enabled, undefined);

  shouldThrow = true;
  const threw = await window.agPulseHost.getMetrics({ conversationId: 'throw' });
  assert.equal(threw.connection, 'offline');
  assert.equal(threw.enabled, undefined);

  shouldThrow = false;
  const disposedTarget = pending[1];
  window.__agPulseRuntimeBridge.dispose();
  for (let i = 2; i < pending.length; i++) await pending[i];
  const disposed = await disposedTarget;
  assert.equal(disposed.connection, 'offline');
  assert.equal(disposed.enabled, false);
});

test('inflight >= 8 replies immediately instead of silently dropping renderer requests', async () => {
  const held = [];
  const { ui, connections, state } = fixture();
  ui.snapshot = async () => {
    state.calls++;
    const p = Promise.withResolvers();
    held.push(p);
    return p.promise;
  };
  await ui.tick();
  const c = connections[0];
  const req = (id, type = 'metrics', input = { conversationId: null }) =>
    ui.event(c, { method: 'Runtime.bindingCalled', params: { name: ui.binding, executionContextId: 7, payload: JSON.stringify({ id, type, input }) } });

  const inFlight = Array.from({ length: 8 }, (_, i) => req(i + 1));
  await new Promise(r => setImmediate(r));
  assert.equal(c.inflight, 8);
  assert.equal(state.calls, 8);

  await req(9, 'metrics', { conversationId: null });
  await req(10, 'preferences', { language: 'en' });
  assert.equal(state.calls, 8);

  const evals = c.calls.filter(call => call.method === 'Runtime.evaluate').map(call => call.params.expression || '');
  const reply9 = evals.find(expr => expr.includes('resolve(9,'));
  const reply10 = evals.find(expr => expr.includes('resolve(10,'));
  assert.ok(reply9, '9th metrics request must receive immediate reply instead of hanging');
  assert.match(reply9, /"connection":"offline"/);
  assert.equal(reply9.includes('"enabled":false'), false);
  assert.ok(reply10, '10th preferences request must receive immediate error reply');
  assert.match(reply10, /"error":/);

  for (const p of held) p.resolve({ connection: 'live', groups: [], speed: null });
  await Promise.all(inFlight);
  await ui.stop();
});

test('transient CDP heartbeat timeout tolerates hiccups and preserves live UI on reconnect', async () => {
  const { ui, connections, state } = fixture();
  await ui.tick();
  const c = connections[0];
  const orig = c.command.bind(c);
  let failHeartbeat = 0;
  c.command = async (method, params = {}) => {
    if (method === 'Runtime.evaluate' && params.returnByValue && failHeartbeat > 0) {
      failHeartbeat--;
      throw new Error('Renderer command timeout');
    }
    return orig(method, params);
  };

  failHeartbeat = 1;
  await ui.tick();
  assert.equal(connections.length, 1);
  assert.equal(c.closed, false);
  assert.equal(ui.health.state, 'mounted');
  assert.equal(c.calls.some(call => call.params.expression?.includes('__agPulseDispose')), false);

  failHeartbeat = 0;
  await ui.tick();
  assert.equal(connections.length, 1);
  assert.equal(c.closed, false);
  assert.equal(ui.health.state, 'mounted');

  failHeartbeat = 2;
  await ui.tick();
  assert.equal(c.closed, false);
  await ui.tick();
  assert.equal(c.closed, true);
  assert.ok(c.calls.some(call => call.method === 'Page.removeScriptToEvaluateOnNewDocument'));
  assert.ok(c.calls.some(call => call.params.expression?.includes('__agPulseRuntimeBridge?.reconnect?.()')));
  assert.equal(c.calls.some(call => call.params.expression?.includes('__agPulseDispose')), false);

  await ui.tick();
  assert.equal(connections.length, 2);
  assert.equal(ui.health.state, 'mounted');

  state.enabled = false;
  await ui.tick();
  assert.equal(connections[1].closed, true);
  assert.ok(connections[1].calls.some(call => call.params.expression?.includes('__agPulseDispose')));
  await ui.stop();
});

test('accounts binding routes sanitized actions and enforces plugin enabled guard', async () => {
  const received = [];
  let enabled = true;
  const connections = [];
  const ui = new RuntimeUi({
    snapshot: async () => ({ connection: 'live', groups: [], speed: null }),
    accounts: async payload => {
      received.push(payload);
      return { ok: true, supported: true, accounts: [], echo: payload.action };
    },
    source: 'safe-widget',
    discover: async () => [target()],
    enabled: () => enabled,
    connect: (_, options) => { const c = new FakeConnection(options); connections.push(c); return c; },
  });
  await ui.tick();
  const c = connections[0];
  await ui.event(c, {
    method: 'Runtime.bindingCalled',
    params: { name: ui.binding, executionContextId: 7, payload: JSON.stringify({ id: 41, type: 'accounts', input: { action: 'status' } }) },
  });
  assert.deepEqual(received, [{ action: 'status' }]);
  const okEval = c.calls.findLast(x => x.method === 'Runtime.evaluate' && x.params.expression.includes('resolve(41,'));
  assert.ok(okEval.params.expression.includes('"echo":"status"'));

  enabled = false;
  await ui.event(c, {
    method: 'Runtime.bindingCalled',
    params: { name: ui.binding, executionContextId: 7, payload: JSON.stringify({ id: 42, type: 'accounts', input: { action: 'switch', accountId: 'deadbeef00000001' } }) },
  });
  assert.equal(received.length, 1, 'disabled plugin must not invoke accounts handler');
  const disEval = c.calls.findLast(x => x.method === 'Runtime.evaluate' && x.params.expression.includes('resolve(42,'));
  assert.ok(disEval.params.expression.includes('"code":"PLUGIN_DISABLED"'));
  await ui.stop();
});

test('accounts binding enforces accountSwitcher preference gate at CDP boundary and fires onPreferencesSaved immediately', async () => {
  const received = [];
  const savedHooks = [];
  let prefs = { language: 'zh-CN', accountSwitcher: false, revision: 1 };
  const connections = [];
  const ui = new RuntimeUi({
    snapshot: async () => ({ connection: 'live', groups: [], speed: null }),
    preferences: {
      get: async () => prefs,
      set: async patch => {
        prefs = { ...prefs, ...patch, revision: prefs.revision + 1 };
        return prefs;
      },
    },
    onPreferencesSaved: saved => { savedHooks.push(saved.accountSwitcher); },
    accounts: async payload => {
      received.push(payload);
      return { ok: true, enabled: true, supported: true, accounts: [], echo: payload.action };
    },
    source: 'safe-widget',
    discover: async () => [target()],
    enabled: () => true,
    connect: (_, options) => { const c = new FakeConnection(options); connections.push(c); return c; },
  });
  await ui.tick();
  const c = connections[0];

  // 1. Default Off: neither status nor scan-local reaches this.accounts
  await ui.event(c, {
    method: 'Runtime.bindingCalled',
    params: { name: ui.binding, executionContextId: 7, payload: JSON.stringify({ id: 51, type: 'accounts', input: { action: 'status' } }) },
  });
  await ui.event(c, {
    method: 'Runtime.bindingCalled',
    params: { name: ui.binding, executionContextId: 7, payload: JSON.stringify({ id: 52, type: 'accounts', input: { action: 'scan-local' } }) },
  });
  assert.equal(received.length, 0, 'accounts handler must never be invoked while accountSwitcher is false');
  const offStatusEval = c.calls.findLast(x => x.method === 'Runtime.evaluate' && x.params.expression.includes('resolve(51,'));
  const offScanEval = c.calls.findLast(x => x.method === 'Runtime.evaluate' && x.params.expression.includes('resolve(52,'));
  assert.ok(offStatusEval.params.expression.includes('"enabled":false'));
  assert.ok(offScanEval.params.expression.includes('"code":"ACCOUNT_SWITCHER_DISABLED"'));

  // 2. Enable via preferences binding -> onPreferencesSaved fires -> accounts handler now reachable
  await ui.event(c, {
    method: 'Runtime.bindingCalled',
    params: { name: ui.binding, executionContextId: 7, payload: JSON.stringify({ id: 53, type: 'preferences', input: { accountSwitcher: true } }) },
  });
  assert.deepEqual(savedHooks, [true]);
  await ui.event(c, {
    method: 'Runtime.bindingCalled',
    params: { name: ui.binding, executionContextId: 7, payload: JSON.stringify({ id: 54, type: 'accounts', input: { action: 'status' } }) },
  });
  assert.equal(received.length, 1);

  // 3. Disable via preferences binding -> onPreferencesSaved fires immediately with false -> blocked again
  await ui.event(c, {
    method: 'Runtime.bindingCalled',
    params: { name: ui.binding, executionContextId: 7, payload: JSON.stringify({ id: 55, type: 'preferences', input: { accountSwitcher: false } }) },
  });
  assert.deepEqual(savedHooks, [true, false]);
  await ui.event(c, {
    method: 'Runtime.bindingCalled',
    params: { name: ui.binding, executionContextId: 7, payload: JSON.stringify({ id: 56, type: 'accounts', input: { action: 'import-local' } }) },
  });
  assert.equal(received.length, 1, 'blocked again immediately after toggling accountSwitcher back to false');
  await ui.stop();
});
