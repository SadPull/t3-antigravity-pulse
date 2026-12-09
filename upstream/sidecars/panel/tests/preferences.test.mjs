import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {PreferencesStore,syncBundledHandoffSkill} from '../../../compat/preferences.mjs';
const create=createRequire(import.meta.url)('../../../compat/i18n.cjs');
async function fixture(t) {
  const directory=await mkdtemp(join(tmpdir(),'pulse-preferences-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'preferences.json');return {directory,file,store:new PreferencesStore({file})};
}
const connect=(language,store,extra={})=>language.connectPreferences({read:()=>store.get(),write:input=>store.set(input),...extra});

test('every registered locale survives unrelated writes, restart and stale renderer cache',async t=>{
  const {file,store,directory}=await fixture(t);
  const languages=create().languages.map(item=>item.code);
  assert.equal(languages.length,12);
  assert.equal(create().language,'en');
  for(const code of languages){
    const language=create('en'),controller=connect(language,store);
    await controller.ready;await controller.choose(code);controller.dispose();
    await store.set({speedStyle:'bolt'});
    await store.set({usageGuideDismissed:true});
    const saved=await new PreferencesStore({file}).get();
    assert.equal(saved.language,code);assert.equal(saved.speedStyle,'bolt');
    const restarted=create('zh-CN'),restored=connect(restarted,new PreferencesStore({file}));
    await restored.ready;assert.equal(restarted.language,code);
    restored.sync({language:'en',revision:0});assert.equal(restarted.language,code);restored.dispose();
    assert.equal(JSON.parse(await readFile(file,'utf8')).language,code);
  }
  const before=await readFile(file,'utf8');
  for(const language of ['zh','fr-FR','pt','TR','__proto__','constructor','../en',null,{},[],12])await assert.rejects(store.set({language}));
  assert.equal(await readFile(file,'utf8'),before);
  assert.deepEqual(await readdir(directory),['preferences.json']);
});

test('Traditional choice survives fresh storage, independent guide writes and stale replies',async t=>{
  const {file,store}=await fixture(t),language=create(null),controller=connect(language,store);
  await controller.ready;await controller.choose('zh-TW');
  await store.set({languageGuideDismissed:true});await store.set({usageGuideDismissed:true});
  const saved=await new PreferencesStore({file}).get();assert.equal(saved.language,'zh-TW');
  controller.sync({language:'en',revision:0});assert.equal(language.language,'zh-TW');controller.dispose();
  const restarted=create('en'),restored=connect(restarted,new PreferencesStore({file}));await restored.ready;
  assert.equal(restarted.language,'zh-TW');assert.equal(saved.usageGuideDismissed,true);assert.equal(saved.languageGuideDismissed,true);restored.dispose();
});

test('guide dismissal survives a fresh backend without selecting a language; older preference files migrate',async t=>{
  const {file,store}=await fixture(t);
  await store.set({languageGuideDismissed:true});
  assert.deepEqual((await new PreferencesStore({file}).get()).language,null);
  assert.equal((await store.get()).languageGuideDismissed,true);
  await writeFile(file,JSON.stringify({schema:1,language:'zh-CN',revision:1}));
  assert.equal((await store.get()).languageGuideDismissed,false);
  await Promise.all([store.set({languageGuideDismissed:true}),store.set({language:'en'})]);
  assert.equal((await store.get()).language,'en');assert.equal((await store.get()).languageGuideDismissed,true);
  await assert.rejects(store.set({languageGuideDismissed:false}));
});

test('Chinese and English survive a new backend and a renderer with empty origin storage',async t=>{
  const {file,store}=await fixture(t);assert.deepEqual(await store.get(),{language:null,languageGuideDismissed:false,usageGuideDismissed:false,speedStyle:null,quotaDisplay:null,revision:0});
  const first=create(null),controller=connect(first,store);await controller.ready;await controller.toggle();
  assert.equal(first.language,'zh-CN');controller.dispose();
  const afterRestart=create(null),restored=connect(afterRestart,new PreferencesStore({file}));await restored.ready;
  assert.equal(afterRestart.language,'zh-CN');await restored.toggle();restored.dispose();
  const again=create(null);await connect(again,new PreferencesStore({file})).ready;assert.equal(again.language,'en');
  const json=JSON.parse(await readFile(file,'utf8'));assert.deepEqual(Object.keys(json).sort(),['language','languageGuideDismissed','quotaDisplay','revision','schema','speedStyle','usageGuideDismissed']);
});

test('usage onboarding completion persists independently of language and language onboarding',async t=>{
  const {file,store}=await fixture(t);
  await writeFile(file,JSON.stringify({schema:1,language:'zh-CN',languageGuideDismissed:true,revision:1}));
  assert.equal((await store.get()).usageGuideDismissed,false,'Existing users also receive the new usage explanation');
  await store.set({usageGuideDismissed:true});await store.set({language:'en'});
  const saved=await new PreferencesStore({file}).get();assert.equal(saved.usageGuideDismissed,true);assert.equal(saved.languageGuideDismissed,true);assert.equal(saved.language,'en');
  await assert.rejects(store.set({usageGuideDismissed:false}));await assert.rejects(store.set({usageGuideDismissed:'true'}));
  const fresh=await fixture(t);await fresh.store.set({usageGuideDismissed:true});const first=await fresh.store.get();assert.equal(first.language,null);assert.equal(first.languageGuideDismissed,false);
});

test('speed card style persists independently, defaults to minimal and rejects unknown styles',async t=>{
  const {file,store}=await fixture(t);
  await writeFile(file,JSON.stringify({schema:1,language:'zh-CN',languageGuideDismissed:true,revision:1}));
  const legacy=await store.get();assert.equal(legacy.speedStyle,null,'Older files have no style; renderers treat that as minimal');
  const language=create(null);assert.equal(language.normalizeSpeedStyle(legacy.speedStyle),'minimal');assert.equal(language.normalizeSpeedStyle('neon'),'minimal');assert.equal(language.normalizeSpeedStyle('cat'),'minimal');
  await store.set({speedStyle:'bolt'});await store.set({language:'en'});
  let saved=await new PreferencesStore({file}).get();assert.equal(saved.speedStyle,'bolt');assert.equal(saved.language,'en');assert.equal(saved.languageGuideDismissed,true);
  await store.set({speedStyle:'minimal'});saved=await store.get();assert.equal(saved.speedStyle,'minimal');assert.equal(saved.language,'en');
  for(const input of [{speedStyle:'neon'},{speedStyle:'cat'},{speedStyle:null},{speedStyle:''},{speedStyle:'bolt',theme:'x'}])await assert.rejects(store.set(input));
  await writeFile(file,JSON.stringify({schema:1,language:'en',speedStyle:'<script>',revision:3}));assert.equal((await store.get()).speedStyle,null,'Unknown stored styles are ignored, not trusted');
});

test('speed style controller saves choices, ignores stale polls and keeps a failed choice visible',async()=>{
  let fail=false,revision=1;const cached=[],changes=[];const language=create(null);
  const controller=language.connectSpeedStyle({initial:'bolt',cache:value=>cached.push(value),changed:value=>changes.push(value),write:async input=>{
    await new Promise(resolve=>setTimeout(resolve,2));if(fail)throw new Error('Disk unavailable');return {language:null,speedStyle:input.speedStyle,revision:++revision};
  }});
  assert.equal(controller.style,'bolt','A cached choice paints before the first preference read');
  controller.sync({language:null,speedStyle:null,revision:1});assert.equal(controller.style,'minimal');
  await controller.choose('bolt');assert.equal(controller.style,'bolt');assert.equal(controller.error,false);
  controller.sync({language:null,speedStyle:'minimal',revision:1});assert.equal(controller.style,'bolt','A stale poll cannot undo a newer choice');
  fail=true;await controller.choose('minimal');assert.equal(controller.style,'minimal');assert.equal(controller.error,true);
  controller.sync({language:null,speedStyle:'bolt',revision:99});assert.equal(controller.style,'minimal','An unsaved choice stays visible with its warning');
  fail=false;await controller.choose('minimal');assert.equal(controller.error,false);
  await controller.choose('neon');assert.equal(controller.style,'minimal');
  assert.deepEqual(cached.at(-1),'minimal');assert.ok(changes.length>=4);controller.dispose();
});

test('minimal sparkline geometry is right-aligned, bounded and ends on the latest sample',()=>{
  const language=create(null);
  assert.equal(language.minimalTrail([],{width:140,height:54}),null);
  const shape=language.minimalTrail([10,40,20,30],{width:140,height:54,top:6,bottom:2,right:4});
  assert.match(shape.line,/^M[\d.]+ [\d.]+(L[\d.]+ [\d.]+){3}$/);assert.ok(shape.area.startsWith(shape.line)&&shape.area.endsWith('Z'));
  assert.equal(shape.end[0],136);
  const ys=[...shape.line.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map(m=>Number(m[2]));
  assert.ok(ys.every(y=>y>=6&&y<=52));assert.ok(ys[1]<ys[0],'Higher speed is drawn higher');assert.equal(shape.end[1],ys.at(-1));
  const single=language.minimalTrail([25],{width:120,height:44});assert.equal(single.line,'M105.5 22.2L116 22.2','A single sample draws a short flat segment ending at the latest point');
});

test('existing browser choice migrates once; durable preference overrides stale browser storage',async t=>{
  const {store}=await fixture(t);const old=create('zh-CN');await connect(old,store).ready;
  assert.equal((await store.get()).language,'zh-CN');await store.set({language:'en'});
  const stale=create('zh-CN');await connect(stale,store).ready;assert.equal(stale.language,'en');
});

test('atomic rapid writes persist the final choice and reject unrecognized values/keys',async t=>{
  const {store,directory}=await fixture(t);
  const values=await Promise.all(['zh-CN','en','zh-CN'].map(language=>store.set({language})));
  assert.ok(values[0].revision<values[1].revision&&values[1].revision<values[2].revision);
  for(const input of [{language:'zh'},{language:'../../other'},{language:'en',file:'other'},null,[]])await assert.rejects(store.set(input));
  assert.equal((await store.get()).language,'zh-CN');assert.deepEqual(await readdir(directory),['preferences.json']);
});

test('invalid files surface errors; failed replacement leaves the existing target intact',async t=>{
  const {store,file,directory}=await fixture(t);await writeFile(file,'not JSON');await assert.rejects(store.get());
  assert.ok((await store.snapshot()).error);assert.equal(await readFile(file,'utf8'),'not JSON');
  await store.set({language:'zh-CN'});assert.equal((await store.get()).language,'zh-CN');
  const blocked=join(directory,'blocked.json');await mkdir(blocked);const failed=new PreferencesStore({file:blocked});
  await assert.rejects(failed.set({language:'en'}));assert.deepEqual(await readdir(blocked),[]);
  assert.equal((await readdir(directory)).some(name=>name.endsWith('.tmp')),false);
});

test('a delayed startup read and stale polling response cannot undo a newer selection',async()=>{
  let resolve;const language=create(null);const pending=new Promise(done=>resolve=done);
  const controller=language.connectPreferences({read:()=>pending,write:async()=>({language:'zh-CN',revision:20})});
  await controller.choose('zh-CN');resolve({language:'en',revision:1});await controller.ready;
  controller.sync({language:'en',revision:1});assert.equal(language.language,'zh-CN');
  controller.sync({language:'en',revision:21});assert.equal(language.language,'en');controller.dispose();
});

test('rapid renderer toggles serialize writes; failed save is visible and can be retried',async()=>{
  let saved=null,revision=0,fail=false;const writes=[];const language=create(null);
  const controller=language.connectPreferences({read:async()=>({language:saved,revision}),cache:()=>{throw new Error('Storage blocked');},write:async input=>{
    await new Promise(resolve=>setTimeout(resolve,5));if(fail)throw new Error('Disk unavailable');
    saved=input.language;writes.push(saved);return {language:saved,revision:++revision};
  }});await controller.ready;
  const first=controller.toggle(),second=controller.toggle(),third=controller.toggle();
  controller.sync({language:'en',revision:100});await Promise.all([first,second,third]);
  assert.deepEqual(writes,['zh-CN','en','zh-CN']);assert.equal(saved,'zh-CN');assert.equal(language.language,'zh-CN');
  fail=true;await controller.choose('en');assert.equal(language.language,'en');assert.equal(controller.error,true);assert.equal(saved,'zh-CN');
  controller.sync({language:saved,revision});assert.equal(language.language,'en');assert.equal(controller.error,true);
  fail=false;await controller.choose('en');assert.equal(controller.error,false);assert.equal(saved,'en');
});

test('usageScope persists independently, defaults cleanly and validates choices',async t=>{
  const {file,store}=await fixture(t);
  const language=create(null);assert.equal(language.normalizeUsageScope(undefined),'local');assert.equal(language.normalizeUsageScope('account'),'account');assert.equal(language.normalizeUsageScope('bad'),'local');
  await store.set({usageScope:'account'});
  let saved=await new PreferencesStore({file}).get();assert.equal(saved.usageScope,'account');assert.equal(saved.language,null);
  await store.set({language:'zh-CN'});await store.set({usageScope:'local'});
  saved=await new PreferencesStore({file}).get();assert.equal(saved.usageScope,'local');assert.equal(saved.language,'zh-CN');
  for(const bad of [{usageScope:'all'},{usageScope:null},{usageScope:''},{usageScope:'local',extra:'x'}])await assert.rejects(store.set(bad));
  let revision=1,fail=false;
  const scopeCtrl=language.connectUsageScope({initial:'account',write:async input=>{if(fail)throw Error('io');return {language:null,usageScope:input.usageScope,revision:++revision};}});
  assert.equal(scopeCtrl.scope,'account');
  await scopeCtrl.choose('local');assert.equal(scopeCtrl.scope,'local');assert.equal(scopeCtrl.error,false);
  scopeCtrl.sync({language:null,usageScope:'account',revision:1});assert.equal(scopeCtrl.scope,'local');
  fail=true;await scopeCtrl.choose('account');assert.equal(scopeCtrl.scope,'account');assert.equal(scopeCtrl.error,true);
  scopeCtrl.dispose();
});

test('autoRelaunchDebug is omitted when unset, validates booleans, and persists independently',async t=>{
  const {file,store}=await fixture(t);
  const initial=await store.get();
  assert.equal(Object.hasOwn(initial,'autoRelaunchDebug'),false);
  await store.set({language:'en'});
  assert.equal(Object.hasOwn(JSON.parse(await readFile(file,'utf8')),'autoRelaunchDebug'),false);
  for(const bad of [{autoRelaunchDebug:'true'},{autoRelaunchDebug:1},{autoRelaunchDebug:null},{autoRelaunchDebug:{}}])await assert.rejects(store.set(bad));
  await store.set({autoRelaunchDebug:true});
  assert.equal((await new PreferencesStore({file}).get()).autoRelaunchDebug,true);
  await store.set({language:'zh-CN'});
  assert.equal((await store.get()).autoRelaunchDebug,true);
  await store.set({autoRelaunchDebug:false});
  assert.equal((await new PreferencesStore({file}).get()).autoRelaunchDebug,false);
  await writeFile(file,JSON.stringify({schema:1,language:'en',autoRelaunchDebug:'yes',revision:5}));
  assert.equal(Object.hasOwn(await store.get(),'autoRelaunchDebug'),false);
});

test('stripMode persists independently, defaults to full and validates choices',async t=>{
  const {file,store}=await fixture(t);
  const language=create(null);assert.equal(language.normalizeStripMode(undefined),'full');assert.equal(language.normalizeStripMode('minimal'),'minimal');assert.equal(language.normalizeStripMode('bad'),'full');
  await store.set({stripMode:'minimal'});
  let saved=await new PreferencesStore({file}).get();assert.equal(saved.stripMode,'minimal');assert.equal(saved.language,null);
  await store.set({language:'zh-CN'});await store.set({stripMode:'full'});
  saved=await new PreferencesStore({file}).get();assert.equal(saved.stripMode,'full');assert.equal(saved.language,'zh-CN');
  for(const bad of [{stripMode:'compact'},{stripMode:null},{stripMode:''},{stripMode:'minimal',extra:'x'}])await assert.rejects(store.set(bad));
  let revision=1,fail=false;
  const ctrl=language.connectStripMode({initial:'minimal',write:async input=>{if(fail)throw Error('io');return {language:null,stripMode:input.stripMode,revision:++revision};}});
  assert.equal(ctrl.mode,'minimal');
  await ctrl.choose('full');assert.equal(ctrl.mode,'full');assert.equal(ctrl.error,false);
  ctrl.sync({language:null,stripMode:'minimal',revision:1});assert.equal(ctrl.mode,'full');
  fail=true;await ctrl.choose('minimal');assert.equal(ctrl.mode,'minimal');assert.equal(ctrl.error,true);
  ctrl.dispose();
});

test('barPlacement persists independently, defaults to inline and validates choices',async t=>{
  const {file,store}=await fixture(t);
  const language=create(null);assert.equal(language.normalizeBarPlacement(undefined),'inline');assert.equal(language.normalizeBarPlacement('footer'),'footer');assert.equal(language.normalizeBarPlacement('top'),'inline');
  const initial=await store.get();
  assert.equal(Object.hasOwn(initial,'barPlacement'),false);
  await store.set({barPlacement:'footer'});
  let saved=await new PreferencesStore({file}).get();assert.equal(saved.barPlacement,'footer');assert.equal(saved.language,null);
  await store.set({barPlacement:'topbar'});
  saved=await new PreferencesStore({file}).get();assert.equal(saved.barPlacement,'topbar');
  await store.set({language:'zh-CN'});await store.set({barPlacement:'inline'});
  saved=await new PreferencesStore({file}).get();assert.equal(saved.barPlacement,'inline');assert.equal(saved.language,'zh-CN');
  for(const bad of [{barPlacement:'top'},{barPlacement:null},{barPlacement:''},{barPlacement:'footer',extra:'x'}])await assert.rejects(store.set(bad));
  let revision=1,fail=false;
  const ctrl=language.connectBarPlacement({initial:'footer',write:async input=>{if(fail)throw Error('io');return {language:null,barPlacement:input.barPlacement,revision:++revision};}});
  assert.equal(ctrl.placement,'footer');
  await ctrl.choose('topbar');assert.equal(ctrl.placement,'topbar');assert.equal(ctrl.error,false);
  await ctrl.choose('inline');assert.equal(ctrl.placement,'inline');assert.equal(ctrl.error,false);
  ctrl.sync({language:null,barPlacement:'footer',revision:1});assert.equal(ctrl.placement,'inline');
  fail=true;await ctrl.choose('footer');assert.equal(ctrl.placement,'footer');assert.equal(ctrl.error,true);
  ctrl.dispose();
});

test('barVisualStyle persists independently, defaults to pill and validates choices',async t=>{
  const {file,store}=await fixture(t);
  const language=create(null);assert.equal(language.normalizeBarVisualStyle(undefined),'pill');assert.equal(language.normalizeBarVisualStyle('classic'),'classic');assert.equal(language.normalizeBarVisualStyle('flat'),'pill');
  const initial=await store.get();
  assert.equal(Object.hasOwn(initial,'barVisualStyle'),false);
  await store.set({barVisualStyle:'classic'});
  let saved=await new PreferencesStore({file}).get();assert.equal(saved.barVisualStyle,'classic');assert.equal(saved.language,null);
  await store.set({language:'zh-CN'});await store.set({barVisualStyle:'pill'});
  saved=await new PreferencesStore({file}).get();assert.equal(saved.barVisualStyle,'pill');assert.equal(saved.language,'zh-CN');
  for(const bad of [{barVisualStyle:'flat'},{barVisualStyle:null},{barVisualStyle:''},{barVisualStyle:'pill',extra:'x'}])await assert.rejects(store.set(bad));
  let revision=1,fail=false;
  const ctrl=language.connectBarVisualStyle({initial:'classic',write:async input=>{if(fail)throw Error('io');return {language:null,barVisualStyle:input.barVisualStyle,revision:++revision};}});
  assert.equal(ctrl.style,'classic');
  await ctrl.choose('pill');assert.equal(ctrl.style,'pill');assert.equal(ctrl.error,false);
  ctrl.sync({language:null,barVisualStyle:'classic',revision:1});assert.equal(ctrl.style,'pill');
  fail=true;await ctrl.choose('classic');assert.equal(ctrl.style,'classic');assert.equal(ctrl.error,true);
  ctrl.dispose();
});

test('turnFooter is omitted when unset, defaults to true and validates booleans',async t=>{
  const {file,store}=await fixture(t);
  const language=create(null);assert.equal(language.normalizeTurnFooter(undefined),true);assert.equal(language.normalizeTurnFooter(false),false);assert.equal(language.normalizeTurnFooter('no'),true);
  const initial=await store.get();
  assert.equal(Object.hasOwn(initial,'turnFooter'),false);
  await store.set({turnFooter:false});
  let saved=await new PreferencesStore({file}).get();assert.equal(saved.turnFooter,false);assert.equal(saved.language,null);
  await store.set({language:'zh-CN'});await store.set({turnFooter:true});
  saved=await new PreferencesStore({file}).get();assert.equal(saved.turnFooter,true);assert.equal(saved.language,'zh-CN');
  for(const bad of [{turnFooter:'false'},{turnFooter:0},{turnFooter:null},{turnFooter:false,extra:'x'}])await assert.rejects(store.set(bad));
  let revision=1,fail=false;
  const ctrl=language.connectTurnFooter({initial:false,write:async input=>{if(fail)throw Error('io');return {language:null,turnFooter:input.turnFooter,revision:++revision};}});
  assert.equal(ctrl.enabled,false);
  await ctrl.choose(true);assert.equal(ctrl.enabled,true);assert.equal(ctrl.error,false);
  ctrl.sync({language:null,turnFooter:false,revision:1});assert.equal(ctrl.enabled,true);
  fail=true;await ctrl.choose(false);assert.equal(ctrl.enabled,false);assert.equal(ctrl.error,true);
  ctrl.dispose();
});

test('barGithub is omitted when unset, defaults to true and validates booleans',async t=>{
  const {file,store}=await fixture(t);
  const language=create(null);assert.equal(language.normalizeBarGithub(undefined),true);assert.equal(language.normalizeBarGithub(false),false);assert.equal(language.normalizeBarGithub('no'),true);
  const initial=await store.get();
  assert.equal(Object.hasOwn(initial,'barGithub'),false);
  await store.set({barGithub:false});
  let saved=await new PreferencesStore({file}).get();assert.equal(saved.barGithub,false);assert.equal(saved.language,null);
  await store.set({language:'zh-CN'});await store.set({barGithub:true});
  saved=await new PreferencesStore({file}).get();assert.equal(saved.barGithub,true);assert.equal(saved.language,'zh-CN');
  for(const bad of [{barGithub:'false'},{barGithub:0},{barGithub:null},{barGithub:false,extra:'x'}])await assert.rejects(store.set(bad));
  let revision=1,fail=false;
  const ctrl=language.connectBarGithub({initial:false,write:async input=>{if(fail)throw Error('io');return {language:null,barGithub:input.barGithub,revision:++revision};}});
  assert.equal(ctrl.enabled,false);
  await ctrl.choose(true);assert.equal(ctrl.enabled,true);assert.equal(ctrl.error,false);
  ctrl.sync({language:null,barGithub:false,revision:1});assert.equal(ctrl.enabled,true);
  fail=true;await ctrl.choose(false);assert.equal(ctrl.enabled,false);assert.equal(ctrl.error,true);
  ctrl.dispose();
});

test('quotaFetch is omitted when unset, defaults to true, validates booleans and syncs controller',async t=>{
  const {file,store}=await fixture(t);
  const language=create(null);assert.equal(language.normalizeQuotaFetch(undefined),true);assert.equal(language.normalizeQuotaFetch(false),false);assert.equal(language.normalizeQuotaFetch('no'),true);
  const initial=await store.get();
  assert.equal(Object.hasOwn(initial,'quotaFetch'),false);
  await store.set({quotaFetch:false});
  let saved=await new PreferencesStore({file}).get();assert.equal(saved.quotaFetch,false);assert.equal(saved.language,null);
  await store.set({language:'zh-CN'});await store.set({quotaFetch:true});
  saved=await new PreferencesStore({file}).get();assert.equal(saved.quotaFetch,true);assert.equal(saved.language,'zh-CN');
  for(const bad of [{quotaFetch:'false'},{quotaFetch:0},{quotaFetch:null},{quotaFetch:false,extra:'x'}])await assert.rejects(store.set(bad));
  let revision=1,fail=false;
  const ctrl=language.connectQuotaFetch({initial:false,write:async input=>{if(fail)throw Error('io');return {language:null,quotaFetch:input.quotaFetch,revision:++revision};}});
  assert.equal(ctrl.enabled,false);
  await ctrl.choose(true);assert.equal(ctrl.enabled,true);assert.equal(ctrl.error,false);
  ctrl.sync({language:null,quotaFetch:false,revision:1});assert.equal(ctrl.enabled,true);
  fail=true;await ctrl.choose(false);assert.equal(ctrl.enabled,false);assert.equal(ctrl.error,true);
  ctrl.dispose();
});

test('runtime preference bridges whitelist sidebarDashboard and quotaFetch alongside PreferencesStore',async t=>{
  const {file,store}=await fixture(t);
  await store.set({sidebarDashboard:false,quotaFetch:false});
  const saved=await new PreferencesStore({file}).get();
  assert.equal(saved.sidebarDashboard,false);assert.equal(saved.quotaFetch,false);

  for(const rel of ['../../../compat/ipc-host.cjs','../../../compat/runtime-ui.mjs','../../../compat/preferences.mjs']){
    const src=await readFile(new URL(rel,import.meta.url),'utf8');
    for(const key of ['sidebarDashboard','quotaFetch']){
      assert.ok(src.includes(`'${key}'`),`${rel} should whitelist ${key}`);
    }
  }
  const inlineSrc=await readFile(new URL('../../../compat/inline-widget.cjs',import.meta.url),'utf8');
  assert.ok(inlineSrc.includes("sidebarDashboard.error?t('sidebarDashboardSaveFailed')"));
});

test('PreferencesStore ignores legacy compactAdvisor field on disk and preserves backward compatibility',async t=>{
  const {file,store}=await fixture(t);
  const {writeFile}=await import('node:fs/promises');
  await writeFile(file,JSON.stringify({schema:1,language:'zh-CN',compactAdvisor:true,revision:5})+'\n','utf8');
  const loaded=await new PreferencesStore({file}).get();
  assert.equal(loaded.language,'zh-CN');
  assert.equal(loaded.revision,5);
  assert.equal(Object.hasOwn(loaded,'compactAdvisor'),false);
  const updated=await store.set({quotaFetch:false});
  assert.equal(updated.quotaFetch,false);
  assert.equal(updated.language,'zh-CN');
  assert.equal(Object.hasOwn(updated,'compactAdvisor'),false);
  const savedOnDisk=JSON.parse(await readFile(file,'utf8'));
  assert.equal(Object.hasOwn(savedOnDisk,'compactAdvisor'),false);
});

test('removed thinkingStatus, thinkingLoader, and activityMiniGame keys are rejected on write and ignored in legacy files',async t=>{
  const {file,store}=await fixture(t);
  await writeFile(file,JSON.stringify({schema:1,language:'zh-CN',thinkingStatus:true,thinkingLoader:'fish',activityMiniGame:'blocks',revision:1}));
  const loaded=await new PreferencesStore({file}).get();
  assert.equal(loaded.language,'zh-CN');
  for(const key of ['thinkingStatus','thinkingLoader','activityMiniGame']){
    assert.equal(Object.hasOwn(loaded,key),false);
  }
  for(const bad of [
    {thinkingStatus:true},
    {thinkingLoader:'fish'},
    {activityMiniGame:'blocks'},
  ])await assert.rejects(store.set(bad));
  for(const rel of ['../../../compat/ipc-host.cjs','../../../compat/runtime-ui.mjs','../../../compat/preferences.mjs']){
    const src=await readFile(new URL(rel,import.meta.url),'utf8');
    for(const key of ['thinkingStatus','thinkingLoader','activityMiniGame']){
      assert.equal(src.includes(`'${key}'`),false,`${rel} should not whitelist removed key ${key}`);
    }
  }
});

test('Issue 214 handoff and handoffSkill both default off (opt-in), validate strictly, whitelist across bridges, and toggle SKILL.md safely',async t=>{
  const {directory,file}=await fixture(t);
  const pluginRoot=join(directory,'installed-plugin');
  const skillDir=join(pluginRoot,'skills','agy-handoff');
  const activeSkill=join(skillDir,'SKILL.md');
  const disabledSkill=join(skillDir,'SKILL.md.disabled');
  await mkdir(skillDir,{recursive:true});
  await writeFile(activeSkill,'# v1 skill\n','utf8');

  const store=new PreferencesStore({file,pluginRoot});
  const language=create('zh-CN');
  const initial=await store.get();
  assert.equal(Object.hasOwn(initial,'handoff'),false);
  assert.equal(Object.hasOwn(initial,'handoffSkill'),false);
  assert.equal(Object.hasOwn(initial,'accountSwitcher'),false);
  assert.equal(language.normalizeHandoff(undefined),false);
  assert.equal(language.normalizeHandoff(true),true);
  assert.equal(language.normalizeHandoff(false),false);
  assert.equal(language.normalizeHandoffSkill(undefined),false);
  assert.equal(language.normalizeHandoffSkill(true),true);
  assert.equal(language.normalizeHandoffSkill(false),false);
  assert.equal(language.normalizeAccountSwitcher(undefined),false);
  assert.equal(language.normalizeAccountSwitcher(true),true);
  assert.equal(language.normalizeAccountSwitcher(false),false);
  const handoffCtrl=language.connectHandoff({initial:null,write:async input=>({...input,revision:1})});
  const handoffSkillCtrl=language.connectHandoffSkill({initial:null,write:async input=>({...input,revision:1})});
  assert.equal(handoffCtrl.enabled,false);
  assert.equal(handoffSkillCtrl.enabled,false);
  await handoffCtrl.choose(null);
  await handoffSkillCtrl.choose(null);
  assert.equal(handoffCtrl.enabled,false);
  assert.equal(handoffSkillCtrl.enabled,false);
  handoffCtrl.dispose();
  handoffSkillCtrl.dispose();

  // Default sync disables SKILL.md so fresh installs add 0 unsolicited skills
  assert.deepEqual(await store.syncBundledHandoffSkill(),{changed:true,enabled:false});
  assert.deepEqual((await readdir(skillDir)).sort(),['SKILL.md.disabled']);

  for(const bad of [{handoff:'false'},{handoff:0},{handoffSkill:'off'},{handoffSkill:null},{accountSwitcher:'on'},{accountSwitcher:1}]){
    await assert.rejects(store.set(bad));
  }

  await store.set({handoff:false,handoffSkill:false,accountSwitcher:true});
  const saved=await new PreferencesStore({file,pluginRoot}).get();
  assert.equal(saved.handoff,false);
  assert.equal(saved.handoffSkill,false);
  assert.equal(saved.accountSwitcher,true);
  assert.deepEqual((await readdir(skillDir)).sort(),['SKILL.md.disabled']);
  assert.equal(await readFile(disabledSkill,'utf8'),'# v1 skill\n');

  // Idempotent when already disabled
  assert.deepEqual(await syncBundledHandoffSkill(false,{pluginRoot}),{changed:false,enabled:false});

  // Upgrade drops fresh SKILL.md next to SKILL.md.disabled while user keeps skill disabled
  await writeFile(activeSkill,'# v2 skill\n','utf8');
  assert.deepEqual(await syncBundledHandoffSkill(false,{pluginRoot}),{changed:true,enabled:false});
  assert.deepEqual((await readdir(skillDir)).sort(),['SKILL.md.disabled']);
  assert.equal(await readFile(disabledSkill,'utf8'),'# v2 skill\n');

  // Re-enabling restores SKILL.md cleanly
  await store.set({handoffSkill:true});
  assert.deepEqual((await readdir(skillDir)).sort(),['SKILL.md']);
  assert.equal(await readFile(activeSkill,'utf8'),'# v2 skill\n');

  // If both exist when re-enabled, keep fresh SKILL.md and clean stale .disabled
  await writeFile(disabledSkill,'# stale\n','utf8');
  assert.deepEqual(await syncBundledHandoffSkill(true,{pluginRoot}),{changed:true,enabled:true});
  assert.deepEqual((await readdir(skillDir)).sort(),['SKILL.md']);
  assert.equal(await readFile(activeSkill,'utf8'),'# v2 skill\n');

  // Source checkout guard: never rename inside a git repository/worktree
  const gitRoot=join(directory,'source-checkout');
  const gitSkillDir=join(gitRoot,'skills','agy-handoff');
  await mkdir(gitSkillDir,{recursive:true});
  await writeFile(join(gitRoot,'.git'),'gitdir: /tmp/fake\n','utf8');
  await writeFile(join(gitSkillDir,'SKILL.md'),'# repo skill\n','utf8');
  assert.deepEqual(await syncBundledHandoffSkill(false,{pluginRoot:gitRoot}),{changed:false,skipped:'source-repo'});
  assert.deepEqual((await readdir(gitSkillDir)).sort(),['SKILL.md']);

  for(const rel of ['../../../compat/ipc-host.cjs','../../../compat/runtime-ui.mjs','../../../compat/preferences.mjs']){
    const src=await readFile(new URL(rel,import.meta.url),'utf8');
    for(const key of ['handoff','handoffSkill','accountSwitcher']){
      assert.ok(src.includes(`'${key}'`),`${rel} should whitelist ${key}`);
    }
  }
});
