import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const create=createRequire(import.meta.url)('../../../compat/i18n.cjs');

test('all locales have matching translation keys and interpolation parameters',()=>{
  const dictionaries=Function('return ('+create.toString().replace('let language=', 'return dictionary; let language=')+')')()();
  const keys=Object.keys(dictionaries.en).sort();
  const parameters=text=>[...text.matchAll(/\{(\w+)\}/g)].map(x=>x[1]).sort();
  const expected=['en','zh-CN','zh-TW','fr','ja','ko','de','es','ru','vi','pt-BR','tr'];
  assert.deepEqual(Object.keys(dictionaries).sort(),[...expected].sort());
  for(const locale of expected){
    assert.deepEqual(Object.keys(dictionaries[locale]).sort(),keys);
    for(const key of keys){
      assert.equal(typeof dictionaries[locale][key],'string',locale+':'+key);
      assert.notEqual(dictionaries[locale][key].trim(),'',locale+':'+key);
      assert.deepEqual(parameters(dictionaries[locale][key]),parameters(dictionaries.en[key]),locale+':'+key);
    }
  }
});

test('Traditional locale has safe error fallback, valid remembered toggle and UTC+8 display',()=>{
  const language=create('zh-TW');
  assert.equal(language.errorMessage('未知错误'),language.t('panelUnavailable'));
  assert.equal(language.t('not-a-translation-key'),'not-a-translation-key');
  assert.equal(language.resetDate('2026-10-06T17:15:00Z'),new Intl.DateTimeFormat('zh-TW',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'Asia/Shanghai'}).format(new Date('2026-10-06T17:15:00Z')));
  language.setLanguage('invalid');assert.equal(language.language,'en');assert.equal(language.toggle(),'zh-TW');
});

test('English is the first-use default, regardless of browser/host language',()=>{
  for(const initial of [undefined,null,'','zh','invalid']){
    const language=create(initial);assert.equal(language.language,'en');assert.equal(language.t('cacheTitle'),'Token usage');
  }
});
test('saved Chinese selection is restored and toggling translates text and countdowns immediately',()=>{
  const language=create('zh-CN'),now=Date.parse('2026-10-06T08:00:00Z');
  assert.equal(language.t('cacheTitle'),'Token 用量');
  assert.equal(language.countdown('2026-10-08T10:00:00Z',now),'2d 2h 0m');
  const saved=language.toggle();assert.equal(saved,'en');assert.equal(create(saved).t('cacheTitle'),'Token usage');
  assert.equal(language.countdown('2026-10-08T10:00:00Z',now),'2d 2h 0m');
  assert.equal(language.countdown('2026-10-06T09:05:30Z',now),'1h 5m');
  assert.equal(language.countdown('2026-10-06T08:45:00Z',now),'45m');
  assert.equal(language.countdown('2026-10-06T08:00:30Z',now),'<1m');
  assert.equal(language.t('sample',{rounds:2,steps:6,requests:3}),'2 turns · 6 steps · 3 samples');
  assert.equal(language.t('contextTurnsCount',{n:12}),'12 turns');
  assert.equal(language.t('contextTurnsSteps',{rounds:12,steps:48}),'12 turns · 48 steps');
  assert.match(language.t('contextTurnsTitle',{rounds:12,steps:48}),/12 user turns · 48 trajectory steps/);
  assert.equal(language.t('stepBreakdownTitle',{n:48}),'Step breakdown · 48 steps');
  assert.equal(language.t('contextChipRounds',{n:12}),'· 12T');
  language.toggle();assert.equal(language.t('sample',{rounds:2,steps:6,requests:3}),'2轮 6步 · 3 次采样');
  assert.equal(language.t('contextTurnsCount',{n:12}),'12 轮');
  assert.equal(language.t('contextTurnsSteps',{rounds:12,steps:48}),'12 轮 · 48 步');
  assert.match(language.t('contextTurnsTitle',{rounds:12,steps:48}),/12 轮用户输入 · 48 个轨迹步骤/);
  assert.equal(language.t('stepBreakdownTitle',{n:48}),'步数构成 · 共 48 步');
  assert.equal(language.t('contextChipRounds',{n:12}),'· 12轮');
});
test('expired resets do not imply refilled quota in either language',()=>{
  const language=create();const now=Date.parse('2026-10-06T08:00:00Z');
  assert.equal(language.countdown('2026-10-06T08:00:00Z',now),'Waiting for refresh');
  language.toggle();assert.equal(language.countdown('2026-10-06T08:00:00Z',now),'等待刷新');
  assert.equal(language.countdown(null,now),'—');
});
test('English errors do not leak untranslated Chinese backend messages',()=>{
  const language=create();assert.equal(language.errorMessage('请先打开 Antigravity'),'Open Antigravity to connect.');
  assert.equal(language.errorMessage('Antigravity 接口 GetUserStatus 返回 401'),'Antigravity GetUserStatus returned HTTP 401.');
  assert.equal(language.errorMessage('未知错误'),'Statistics are temporarily unavailable.');
  language.toggle();assert.equal(language.errorMessage('请先打开 Antigravity'),'请先打开 Antigravity');
  assert.equal(language.errorMessage('Waiting to reconnect'),'等待控件重新连接');
});
test('Traditional Chinese (zh-TW) provides accurate localized terminology and toggle support',()=>{
  const language=create('zh-TW'),now=Date.parse('2026-10-06T08:00:00Z');
  assert.equal(language.language,'zh-TW');
  assert.equal(language.t('cache'),'快取命中');
  assert.equal(language.t('cacheRate'),'快取命中率');
  assert.equal(language.t('cacheMiss'),'未快取輸入');
  assert.equal(language.t('panelSpeed'),'速率');
  assert.equal(language.t('panelCache'),'本對話 Token · 快取');
  assert.equal(language.t('panelQuota'),'配額');
  assert.equal(language.t('tokenBaseDrilldown'),'規則與技能設定');
  assert.equal(language.t('tokenBaseCustomBudget'),'設定總預算');
  assert.equal(language.t('compositionRules'),'規則');
  assert.equal(language.t('compositionSkills'),'技能');
  assert.equal(language.t('drilldownShowMore',{n:53}),'展開其餘 53 項');
  assert.equal(language.t('panelSharedQuota'),'配額');
  assert.equal(language.t('argonWeek'),'Argon 每週配額');
  assert.equal(language.t('sample',{rounds:2,steps:6,requests:3}),'2 輪 6 步 · 3 次取樣');
  assert.equal(language.t('contextTurnsCount',{n:12}),'12 輪');
  assert.equal(language.t('contextTurnsSteps',{rounds:12,steps:48}),'12 輪 · 48 步');
  assert.match(language.t('contextTurnsTitle',{rounds:12,steps:48}),/12 輪使用者輸入 · 48 個軌跡步驟/);
  assert.equal(language.t('stepBreakdownTitle',{n:48}),'步數構成 · 共 48 步');
  assert.equal(language.t('contextChipRounds',{n:12}),'· 12輪');
  assert.equal(language.countdown('2026-10-08T10:00:00Z',now),'2d 2h 0m');
  assert.equal(language.elapsed(90),'1 分 30 秒');
  assert.equal(language.errorMessage('请先打开 Antigravity'),'請先開啟 Antigravity');
  assert.equal(language.errorMessage('未找到 Antigravity 桌面后台'),'找不到 Antigravity 桌面背景程式');
  assert.equal(language.errorMessage('会话统计数据超过内存预算'),'對話統計資料超出記憶體預算');
  assert.equal(language.errorMessage('Antigravity 接口 GetUserStatus 返回 401'),'Antigravity API GetUserStatus 回傳 HTTP 401');
  const saved=language.toggle();assert.equal(saved,'en');
  assert.equal(language.t('tokenBaseDrilldown'),'Rules & skills config');
  assert.equal(language.t('tokenBaseCustomBudget'),'Total config budget');
  assert.equal(language.toggle(),'zh-TW');
});

test('compaction metric clarification and peak annotation keys exist in all locales (issue #80)',()=>{
  const dictionaries=Function('return ('+create.toString().replace('let language=', 'return dictionary; let language=')+')')()();
  for(const key of ['compactionMetricsBasis','trendPeakShare','trendPeakTrigger']){
    for(const locale of ['en','zh-CN','zh-TW']){
      assert.equal(typeof dictionaries[locale][key],'string',locale+':'+key);
      assert.ok(dictionaries[locale][key].length>0);
    }
  }
  const language=create('en');
  assert.equal(language.t('trendPeakShare',{pct:95}),'▲ 95% of window');
  assert.ok(language.t('compactionMetricsBasis').includes('cumulative'));
  const zh=create('zh-CN');
  assert.equal(zh.t('trendPeakTrigger'),'阈值触发峰值');
});

test('status messages normalize legacy AG Pulse and Antigrative Dashboard names (issue #167)',()=>{
  const pairs=[
    ['等待 Antigravity Dashboard 后台启动','等待 Antigravity Dashboard 后台启动','等待 Antigravity Dashboard 背景程式啟動','Waiting for the dashboard background process.'],
    ['等待 Antigrative Dashboard 后台启动','等待 Antigravity Dashboard 后台启动','等待 Antigravity Dashboard 背景程式啟動','Waiting for the dashboard background process.'],
    ['等待 AG Pulse 后台启动','等待 Antigravity Dashboard 后台启动','等待 Antigravity Dashboard 背景程式啟動','Waiting for the dashboard background process.'],
    ['等待 Antigravity Dashboard 重新连接','等待 Antigravity Dashboard 重新连接','等待 Antigravity Dashboard 重新連線','Waiting for the dashboard to reconnect.'],
    ['等待 Antigrative Dashboard 重新连接','等待 Antigravity Dashboard 重新连接','等待 Antigravity Dashboard 重新連線','Waiting for the dashboard to reconnect.'],
    ['等待 AG Pulse 重新连接','等待 Antigravity Dashboard 重新连接','等待 Antigravity Dashboard 重新連線','Waiting for the dashboard to reconnect.'],
  ];
  const zhCn=create('zh-CN'),zhTw=create('zh-TW'),en=create('en');
  for(const [input,expectedCn,expectedTw,expectedEn] of pairs){
    const outCn=zhCn.errorMessage(input),outTw=zhTw.errorMessage(input),outEn=en.errorMessage(input);
    assert.equal(outCn,expectedCn);
    assert.equal(outTw,expectedTw);
    assert.equal(outEn,expectedEn);
    for(const out of [outCn,outTw,outEn]){
      assert.doesNotMatch(out,/AG Pulse|Antigrative/);
    }
  }
});

test('quota cycle remaining is the share of the 5h/weekly window still ahead and null when unknown or elapsed',()=>{
  const language=create('en'),now=Date.parse('2026-10-06T08:00:00Z');
  assert.equal(language.quotaCycleRemaining({resetAt:'2026-10-06T10:30:00Z'},'5h',now),0.5);
  assert.equal(language.quotaCycleRemaining({resetAt:'2026-10-09T20:00:00Z'},'weekly',now),0.5);
  assert.equal(language.quotaCycleRemaining({resetTime:'2026-10-06T08:30:00Z'},'5h',now),0.1);
  assert.equal(language.quotaCycleRemaining({resetAt:'2026-10-07T08:00:00Z'},'5h',now),1);
  assert.equal(language.quotaCycleRemaining({resetAt:'2026-10-06T07:59:00Z'},'5h',now),null);
  assert.equal(language.quotaCycleRemaining({},'weekly',now),null);
  assert.equal(language.quotaCycleRemaining(undefined,'5h',now),null);
});
