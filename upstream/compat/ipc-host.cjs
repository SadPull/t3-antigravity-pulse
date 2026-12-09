// Serialized into Antigravity's main process. Only the app's own local renderer
// can obtain sanitized Antigravity Dashboard metrics; no API credentials enter the renderer.
module.exports = function installAgPulseIpc(electron, authorities) {
  const http = require('node:http');
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const local = process.platform === 'win32' ? process.env.LOCALAPPDATA || path.join(os.homedir(),'AppData','Local')
    : process.platform === 'darwin' ? path.join(os.homedir(),'Library','Application Support')
    : process.env.XDG_DATA_HOME || path.join(os.homedir(),'.local','share');
  const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const offline = message => ({ connection:'offline', error:message, groups:[],speed:null,serverTime:new Date().toISOString() });
  const MAX_WIDGET_LOG_BYTES = 2 * 1024 * 1024;
  const CONFIG_FILES = [
    [path.join(local,'AntigravityPulse','settings.json'),s=>s.enabled===false],
    [path.join(os.homedir(),'.gemini','config','config.json'),s=>s.plugins?.['antigravity-pulse']?.enabled===false],
  ];
  let configCheckedAt = 0;
  let configStatStamp = '';
  let configDisabled = false;
  function isPluginDisabled() {
    const now = Date.now();
    if (now - configCheckedAt < 1000) return configDisabled;
    const stamp = CONFIG_FILES.map(([file]) => {
      try {
        const st = fs.statSync(file, { bigint: true });
        return `${st.mtimeNs ?? st.mtimeMs}:${st.ctimeNs ?? st.ctimeMs}:${st.size}`;
      } catch {
        return 'missing';
      }
    }).join('|');
    if (stamp === configStatStamp) {
      configCheckedAt = now;
      return configDisabled;
    }
    let nextDisabled = false;
    for (const [file, disabled] of CONFIG_FILES) {
      try {
        if (disabled(JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')))) {
          nextDisabled = true;
          break;
        }
      } catch {}
    }
    configStatStamp = stamp;
    configCheckedAt = now;
    configDisabled = nextDisabled;
    return configDisabled;
  }
  function readTailUtf8(file, maxBytes = 262144) {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, maxBytes);
      if (len <= 0) return '';
      const buf = Buffer.allocUnsafe(len);
      let offset = 0;
      const start = size - len;
      while (offset < len) {
        const n = fs.readSync(fd, buf, offset, len - offset, start + offset);
        if (!n) break;
        offset += n;
      }
      return buf.subarray(0, offset).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  }
  let preferenceStore;
  electron.ipcMain.handle('ag-pulse:preferences',async(event,input={})=>{
    try {
      const origin=new URL(event.senderFrame?.url||event.sender.getURL());
      if(!['127.0.0.1','localhost','[::1]'].includes(origin.hostname)||!['http:','https:'].includes(origin.protocol))throw new Error('Invalid preference origin');
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['language','usageScope','speedStyle','quotaDisplay','hostUiLocalization','inlineCacheHit','cacheChipMode','barColors','themeMode','panelTheme','panelWallpaper','cacheHitTone','cacheHitTiers','barOrder','barHidden','contextChipMode','stripMode','barPlacement','barVisualStyle','barGithub','turnFooter','sidebarDashboard','quotaFetch','liveSessions','quotaForecast','handoff','handoffSkill','accountSwitcher'].includes(key)))throw new Error('Invalid preference input');
      if(!preferenceStore){
        const file=path.join(os.homedir(),'.gemini','config','plugins','antigravity-pulse','compat','preferences.mjs');
        preferenceStore=import(require('node:url').pathToFileURL(file).href).then(({PreferencesStore})=>new PreferencesStore());
      }
      const store=await preferenceStore;
      return Object.keys(input).length?await store.set(input):await store.get();
    }catch{preferenceStore=null;return {error:'Language preference could not be saved or read'};}
  });
  electron.ipcMain.on('ag-pulse:diagnostic',(event,state={})=>{
    try {
      const origin=new URL(event.senderFrame?.url||event.sender.getURL());
      if(!['127.0.0.1','localhost','[::1]'].includes(origin.hostname))return;
      if(!['boot','mounted','mount-error'].includes(state.stage))return;
      const dir=path.join(os.homedir(),'.gemini','antigravity','sidecar_data','antigravity-pulse','panel','logs');
      fs.mkdirSync(dir,{recursive:true});
      const safe={stage:state.stage,hostFound:state.hostFound===true,editorFound:state.editorFound===true,composerFound:state.composerFound===true};
      const logFile=path.join(dir,'widget.log');
      const line=`${new Date().toISOString()} ${JSON.stringify(safe)}\n`;
      let truncate=false;
      try{truncate=fs.statSync(logFile).size>=MAX_WIDGET_LOG_BYTES;}catch{}
      if(truncate)fs.writeFileSync(logFile,line);
      else fs.appendFileSync(logFile,line);
    }catch{}
  });
  electron.ipcMain.handle('ag-pulse:metrics', async (event, input={}) => {
    let origin;
    try { origin = new URL(event.senderFrame?.url || event.sender.getURL()); } catch { return offline('来源不可用'); }
    if (!['127.0.0.1','localhost','[::1]'].includes(origin.hostname) || !['http:','https:'].includes(origin.protocol)) return offline('仅允许 Antigravity 本地界面');
    if (isPluginDisabled()) return {...offline('Antigravity Dashboard 已停用'),enabled:false};
    if (input.conversationId && !GUID.test(input.conversationId)) return offline('会话标识无效');
    let endpoint = [...authorities].find(([key])=>key.startsWith('antigravity-pulse--panel-'))?.[1];
    if (!endpoint) {
      // The native UI feature may be hidden, but the installed plugin process
      // still runs. Its own SDK log announces the loopback port.
      try {
        const file=path.join(os.homedir(),'.gemini','antigravity','sidecar_data','antigravity-pulse','panel','logs','sidecar.log');
        const log=readTailUtf8(file,262144);
        const port=[...log.matchAll(/\[sidecar\] listening on 127\.0\.0\.1:(\d+)/g)].at(-1)?.[1];
        if(port)endpoint=`http://127.0.0.1:${port}/`;
      } catch {}
    }
    if (!endpoint) return offline('等待 Antigravity Dashboard 后台启动');
    const url=new URL(endpoint);
    if (!['127.0.0.1','localhost','[::1]'].includes(url.hostname) || url.protocol!=='http:') return offline('控件接口地址无效');
    url.hostname='127.0.0.1'; url.pathname='/api/metrics';url.search='';
    if(input.conversationId)url.searchParams.set('conversationId',input.conversationId);
    if(input.force===true)url.searchParams.set('force','1');
    if(input.quotaRefresh===true)url.searchParams.set('quotaRefresh','1');
    if(input.contextDetail===true)url.searchParams.set('contextDetail','1');
    if(input.includeLiveSessions===true)url.searchParams.set('includeLiveSessions','1');
    if(input.usageOnly===true)url.searchParams.set('usageOnly','1');
    if(input.usageScope==='local'||input.usageScope==='account')url.searchParams.set('usageScope',input.usageScope);
    return await new Promise(resolve=>{
      const req=http.get(url,res=>{
        let body='';res.setEncoding('utf8');
        res.on('data',chunk=>{body+=chunk;if(body.length>1048576)req.destroy(new Error('Metrics too large'));});
        res.on('end',()=>{try{if(res.statusCode!==200)throw new Error();const metrics=JSON.parse(body);if(!['live','stale','offline'].includes(metrics.connection))throw new Error();resolve(metrics);}catch{resolve(offline('控件暂时不可用'));}});
      });
      req.on('error',()=>resolve(offline('等待 Antigravity Dashboard 重新连接')));
      req.setTimeout(15000,()=>req.destroy(new Error('Metrics timeout')));
    });
  });
};
