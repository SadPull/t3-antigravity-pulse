import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import createI18n from '../../../compat/i18n.cjs';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');
const usage=read('compat/usage-ui.cjs'),update=read('compat/update-ui.cjs');
const locales=['en','zh-CN','zh-TW'];
const additions=Object.fromEntries(locales.map(locale=>[locale,JSON.parse(read(`compat/locales/${locale}.json`))]));
const placeholders=text=>[...text.matchAll(/\{(\w+)\}/g)].map(m=>m[1]).sort();
// Model the parent's dictionary merge without modifying its self-contained factory.
function languageFixture(locale){
  const shared=createI18n(locale);
  return {
    get language(){return shared.language;},
    get locale(){return shared.locale;},
    setLanguage:locale=>shared.setLanguage(locale),
    t(key,args={}){
      if(!Object.hasOwn(additions[shared.language]||{},key)){
        const value=shared.t(key,args);
        assert.notEqual(value,key,`Missing shared key: ${key}`);
        return value;
      }
      return additions[shared.language][key].replace(/\{(\w+)\}/g,(_,name)=>{
        assert.ok(Object.hasOwn(args,name),`Missing ${key}.${name}`);
        return String(args[name]);
      });
    },
  };
}
const extract=(source,start,end)=>{
  const from=source.indexOf(start),to=source.indexOf(end,from+start.length);
  assert.ok(from>=0&&to>from,`Missing extraction boundary ${start}`);
  return source.slice(from,to);
};
function dateHelpers(language){
  const code=extract(usage,'  const dateFormatters=','  const compact=');
  const axis=extract(usage,'  function monthAxisLabel(','  let rangePreset=');
  const today=extract(usage,'  const safeToday=','  const syncDateState=');
  return new Function('language',code+axis+today+';return {dateText,dateRangeText,monthAxisLabel,safeToday};')(language);
}

test('modal additions have identical keys and named parameters in all three locales',()=>{
  const keys=Object.keys(additions.en).sort();
  assert.ok(keys.length>100);
  for(const locale of locales){
    assert.deepEqual(Object.keys(additions[locale]).sort(),keys);
    for(const key of keys){
      assert.equal(typeof additions[locale][key],'string');
      assert.ok(additions[locale][key].trim(),`${locale}.${key} is empty`);
      assert.deepEqual(placeholders(additions[locale][key]),placeholders(additions.en[key]),`${locale}.${key}`);
    }
  }
  for(const source of [usage,update]){
    assert.doesNotMatch(source,/\bw\(/,'No inline translation triples');
    assert.doesNotMatch(source,/\b(?:zh|tw)\(\)/,'No UI-language branching helpers');
    for(const match of source.matchAll(/language\.t\('([^']+)'/g)){
      assert.ok(Object.hasOwn(additions.en,match[1])||createI18n('en').t(match[1])!==match[1],`Unknown key ${match[1]}`);
    }
  }
  assert.doesNotMatch(usage,/language\.language\s*===/,'Usage labels use the language contract');
  assert.equal([...update.matchAll(/language\.language===/g)].length,2,'Only bilingual release-note selection branches on language');
});

test('named parameters preserve counts, hosts and optional coverage without partial sentences',()=>{
  for(const locale of locales){
    const language=languageFixture(locale);
    const cases={
      usageOtherModels:{count:7},usageLegendMore:{count:19},usageTierCount:{count:3},
      usageHeatDaysWindow:{weeks:12},usageHeatWeeksWindow:{weeks:26},usageAnnualTotal:{year:2026,tokens:'123,456'},
      usageSubtitleLocal:{host:'Custom <Host> $&'},usageSubtitleAccount:{host:'Custom <Host> $&'},
      usageCoverage:{requests:'9,876'},usageCoverageSince:{requests:'9,876',date:'2026-12-31'},
      usageUndatedRequests:{requests:4,tokens:'1.2M'},usagePartialRequests:{requests:'2,345'},
    };
    for(const [key,args]of Object.entries(cases)){
      const text=language.t(key,args);
      for(const value of Object.values(args))assert.ok(text.includes(String(value)),`${locale}.${key}`);
      assert.doesNotMatch(text,/\{\w+\}|undefined/);
    }
    assert.equal(language.t('trendSample',{n:32}),{en:'32 requests','zh-CN':'32 次请求','zh-TW':'32 次請求'}[locale]);
  }
  assert.equal(languageFixture('en').t('usageCoverage',{requests:0}),'0 requests recorded');
  assert.equal(languageFixture('zh-TW').t('usageCoverageSince',{requests:2,date:'DATE'}),'已記錄 2 次請求 · 起始於 DATE');
});

test('dates, months and weekdays follow the selected locale while keeping UTC+8 date keys',()=>{
  const language=languageFixture('en'),helpers=dateHelpers(language);
  const instant=new Date('2026-01-01T00:00:00+08:00');
  for(const locale of ['en','zh-CN','zh-TW','fr','de','ja','ko']){
    language.setLanguage(locale);
    for(const options of [{year:'numeric',month:'short',day:'numeric'},{month:'short'},{weekday:'narrow'},{day:'numeric'}]){
      assert.equal(helpers.dateText('2026-01-01',options),new Intl.DateTimeFormat(language.locale,{...options,timeZone:'Asia/Shanghai'}).format(instant));
    }
    assert.equal(helpers.monthAxisLabel('2026-01',1,'2026',true),helpers.dateText('2026-01-01',{month:'short',year:'2-digit'}));
    assert.equal(helpers.monthAxisLabel('2026-06',1,'2026',true),helpers.dateText('2026-06-01',{month:'short'}));
    assert.equal(helpers.monthAxisLabel('2025-12',2,'2026',true),helpers.dateText('2025-12-01',{month:'short',year:'2-digit'}));
  }
  language.setLanguage('en');
  assert.equal(helpers.dateText('2026-01-01'),'1 Jan 2026');
  assert.equal(helpers.dateText('2026-01-04',{weekday:'narrow'}),'S');
  assert.equal(helpers.safeToday({today:'2025-12-31'}),'2025-12-31');
  const safeTodayCode=extract(usage,'  const safeToday=','  const syncDateState=');
  for(const [now,expected]of [['2025-12-31T15:59:59Z','2025-12-31'],['2025-12-31T16:00:00Z','2026-01-01']]){
    class Clock extends Date{static now(){return Date.parse(now);}}
    assert.equal(runInNewContext(safeTodayCode+';safeToday(null)',{Date:Clock}),expected);
  }
});

test('usage selection renders localized dates and named request counts from production code',()=>{
  const fn=extract(usage,'  function showSelection()','  let renderedHeatCols=');
  for(const locale of locales){
    const language=languageFixture(locale),dates=dateHelpers(language),output={};
    const selected={from:'2026-01-01',to:'2026-01-07',total:12000,requests:42};
    new Function('language','dateRangeText','selected','text','full',
      'const value=null,safeToday=()=>"2026-01-01";'+fn+';showSelection();')(
      language,dates.dateRangeText,selected,(id,value)=>{output[id]=value;},n=>String(n));
    assert.equal(output['selection-title'],dates.dateRangeText(selected.from,selected.to));
    assert.equal(output['selection-value'],'12000 Token · '+language.t('trendSample',{n:42}));
  }
});

// Small text/event DOM for the production update factory, with no browser or network.
class Element{
  constructor(tag='div'){
    this.tag=tag;this.children=[];this.attributes=new Map();this.listeners=new Map();this.dataset={};this.hidden=false;
    this.style={removeProperty(name){delete this[name];}};
  }
  append(...children){for(const child of children){child.parent=this;this.children.push(child);}}
  replaceChildren(...children){this.children=[];this._text='';this.append(...children);}
  set textContent(value){this.children=[];this._text=String(value);}
  get textContent(){return (this._text||'')+this.children.map(child=>child.textContent).join('');}
  setAttribute(name,value){this.attributes.set(name,String(value));if(name==='id')this.id=value;}
  getAttribute(name){return this.attributes.get(name)??null;}
  removeAttribute(name){this.attributes.delete(name);}
  querySelector(selector){
    for(const child of this.children){if(selector==='#'+child.id)return child;const match=child.querySelector?.(selector);if(match)return match;}
    return null;
  }
  addEventListener(name,fn){this.listeners.set(name,fn);}
  async click(){this.listeners.get('click')?.();await new Promise(resolve=>setImmediate(resolve));}
  showModal(){this.open=true;}
  close(){this.open=false;}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(child=>child!==this);}
}
function updateFixture(language){
  const root=new Element(),row=new Element(),calls=[];let result={state:'current',currentVersion:'1.0.0',latestVersion:'1.0.0'};
  const document={createElement:tag=>new Element(tag),createTextNode:text=>{const node=new Element('#text');node.textContent=text;return node;}};
  const setMarkup=(target,markup)=>{
    target.replaceChildren();
    for(const match of markup.matchAll(/<([\w-]+)[^>]*\bid="([^"]+)"[^>]*>/g)){
      const node=new Element(match[1]);node.id=match[2];node.hidden=/\bhidden\b/.test(match[0]);target.append(node);
    }
  };
  const factory=runInNewContext(update+';module.exports',{
    module:{exports:{}},document,window:{innerWidth:1000,addEventListener(){},removeEventListener(){}},
    requestAnimationFrame:()=>1,cancelAnimationFrame(){},setTimeout:()=>1,clearTimeout(){},
  });
  const menu=factory({root,row,language,setMarkup,request:async input=>{calls.push(input);return result;}});
  return {menu,calls,$:id=>root.querySelector('#'+id)||row.querySelector('#'+id),setResult:value=>{result=value;}};
}

test('update states, error details and actions remain localized and click-only',async()=>{
  for(const locale of locales){
    const language=languageFixture(locale),ui=updateFixture(language);
    assert.equal(ui.calls.length,0,'Mount must never request an update');
    assert.equal(ui.$('check-update-label').textContent,language.t('checkUpdate'));
    assert.equal(ui.$('update-close').getAttribute('aria-label'),language.t('settingsClose'));
    for(const [state,key]of Object.entries({checking:'updateChecking',current:'updateCurrent',available:'updateAvailable',installing:'updateInstalling',installed:'updateInstalled',reloading:'updateReloading',error:'updateIncomplete'})){
      ui.setResult({state,currentVersion:'1.0.0',latestVersion:'1.1.0',error:'network',progress:{phase:'download',received:524288,total:1048576}});
      await ui.$('check-update').click();
      assert.equal(ui.$('update-status').textContent,language.t(key));
      assert.equal(ui.$('update-action').hidden,!['available','installed','error'].includes(state));
      if(state==='installing'){
        assert.equal(ui.$('update-progress-track').getAttribute('aria-valuenow'),'50');
        assert.equal(ui.$('update-progress-label').textContent,language.t('updatePhaseDownload'));
        assert.equal(ui.$('update-progress-value').textContent,'0.5 / 1.0 MB · 50%');
      }
      if(state==='available'){
        assert.equal(ui.$('update-feedback').textContent,language.t('updateRetained'));
        await ui.$('update-action').click();
        assert.equal(ui.calls.at(-1).action,'apply');assert.equal(ui.calls.at(-1).version,'1.1.0');
      }
      if(state==='installed'){
        assert.equal(ui.$('update-action').textContent,language.t('updateReload'));
        await ui.$('update-action').click();assert.equal(ui.calls.at(-1).action,'reload');
      }
    }
    const errors={network:'updateErrorNetwork',python:'updateErrorPython',verification:'updateErrorVerification',location:'updateErrorLocation',busy:'updateErrorBusy',install:'updateErrorInstall',rollback:'updateErrorRollback'};
    for(const [error,key]of Object.entries(errors)){
      ui.setResult({state:'error',error});await ui.$('check-update').click();
      assert.equal(ui.$('update-feedback').textContent,language.t(key));
      assert.equal(ui.$('update-action').textContent,language.t('updateRetry'));
    }
    const details={timeout:'updateDetailTimeout',dns:'updateDetailDns',certificate:'updateDetailCertificate',proxy:'updateDetailProxy',http:'updateDetailHttp',connection:'updateDetailConnection',permission:'updateDetailPermission','python-version':'updateDetailPythonVersion','python-missing':'updateDetailPythonMissing','install-location':'updateErrorLocation','plugin-conflict':'updateDetailPluginConflict','non-native-location':'updateDetailNonNativeLocation','linked-location':'updateDetailLinkedLocation','runtime-missing':'updateDetailRuntimeMissing','plan-expired':'updateDetailPlanExpired'};
    for(const [errorDetail,key]of Object.entries(details)){
      ui.setResult({state:'error',error:'network',errorDetail});await ui.$('check-update').click();
      assert.equal(ui.$('update-feedback').textContent,language.t(key));
    }
    const phases={check:'updatePhaseCheck',download:'updatePhaseDownload',verify:'updatePhaseVerify',extract:'updatePhaseExtract',backup:'updatePhaseBackup',install:'updatePhaseInstall',recover:'updatePhaseRecover',complete:'updatePhaseComplete'};
    for(const [phase,key]of Object.entries(phases)){
      ui.setResult({state:'installing',progress:{phase}});await ui.$('check-update').click();
      assert.equal(ui.$('update-progress-label').textContent,language.t(key));
      assert.equal(ui.$('update-progress-track').getAttribute('aria-valuenow'),null);
    }
    ui.menu.dispose();
  }
});

test('update UI delegates new languages to t while release notes default to English',async()=>{
  const language={language:'fr',locale:'fr',t:(key)=>`FR:${key}`};
  const ui=updateFixture(language);
  const notes="# What’s new\n- English **change**\n# 更新内容\n- 中文更新";
  ui.setResult({state:'available',latestVersion:'1.1.0',notes});await ui.$('check-update').click();
  assert.equal(ui.$('update-title').textContent,'FR:updateTitle');
  assert.equal(ui.$('update-status').textContent,'FR:updateAvailable');
  assert.equal(ui.$('update-notes').textContent,'English change');
  language.language='zh-TW';language.t=key=>`TW:${key}`;ui.menu.localize();
  assert.equal(ui.$('update-title').textContent,'TW:updateTitle');
  assert.equal(ui.$('update-notes').textContent,'中文更新');
  assert.equal(ui.calls.length,1,'Relocalization must not request an update');
  ui.menu.dispose();
});
