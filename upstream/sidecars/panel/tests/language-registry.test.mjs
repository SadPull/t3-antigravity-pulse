import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import vm from 'node:vm';
const create=createRequire(import.meta.url)('../../../compat/i18n.cjs');
const codes=['zh-CN','zh-TW','en','fr','ja','ko','de','es','ru','vi','pt-BR','tr'];

test('twelve named locales share one registry and keep English as the first-use default',()=>{
  assert.deepEqual(create().languages.map(item=>item.code),codes);
  assert.equal(create().language,'en');
  assert.equal(create('unknown').language,'en');
  for(const code of codes){
    const language=create(code);
    assert.equal(language.language,code);
    assert.equal(language.isLanguage(code),true);
    assert.equal(typeof language.locale,'string');
    language.setLanguage('en');language.setLanguage(code);
    assert.equal(language.language,code);
    if(code!=='en'){assert.equal(language.toggle(),'en');assert.equal(language.toggle(),code);}
  }
  assert.equal(create().isLanguage('__proto__'),false);
});

test('new locales save and restore through the serialized preference bridge',async()=>{
  for(const code of codes){
    let saved={language:null,revision:0};
    const language=create();
    const preferences=language.connectPreferences({read:async()=>saved,write:async update=>(saved={...saved,...update,revision:saved.revision+1})});
    await preferences.ready;
    await preferences.choose(code);
    assert.equal(language.language,code);
    assert.equal(preferences.error,false);
    assert.equal(saved.language,code);
    const restored=create();
    const bridge=restored.connectPreferences({read:async()=>saved,write:async update=>(saved={...saved,...update})});
    await bridge.ready;
    assert.equal(restored.language,code);
    await preferences.choose('invalid');
    assert.equal(saved.language,code);
    preferences.dispose();bridge.dispose();
  }
});

test('each locale formats UTC+8 dates and elapsed time without falling into Chinese',()=>{
  for(const code of codes){
    const language=create(code),date=new Date('2026-10-06T17:15:00Z');
    assert.equal(language.resetDate(date.toISOString()),new Intl.DateTimeFormat(language.locale,{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'Asia/Shanghai'}).format(date));
    assert.equal(language.resetDate('invalid'),'—');
    assert.equal(language.elapsed(NaN),'—');
    if(!['en','zh-CN','zh-TW'].includes(code)){
      const unit=(n,name,digits=0)=>new Intl.NumberFormat(language.locale,{style:'unit',unit:name,unitDisplay:'short',minimumFractionDigits:digits,maximumFractionDigits:digits}).format(n);
      assert.equal(language.elapsed(90),unit(1,'minute')+' '+unit(30,'second'));
      assert.equal(language.elapsed(0.25),unit(.25,'second',2));
      assert.equal(language.countdown('2026-10-06T08:00:30Z',Date.parse('2026-10-06T08:00:00Z')),'<'+unit(1,'minute'));
    }
  }
});

test('renderer factory remains self-contained without require, import or ambient locale globals',()=>{
  const serialized=vm.runInNewContext('('+create.toString()+')');
  for(const code of codes){
    const language=serialized(code);
    assert.equal(language.language,code);
    assert.equal(language.isLanguage(code),true);
    assert.ok(language.elapsed(90));
    assert.ok(language.t('dashboardLanguage'));
  }
});
