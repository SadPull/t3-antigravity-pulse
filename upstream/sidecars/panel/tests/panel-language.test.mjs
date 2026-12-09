import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import createI18n from '../../../compat/i18n.cjs';

const source = readFileSync(new URL('../app.js', import.meta.url), 'utf8');

test('panel preference bridge accepts every shared locale and discards unsupported values', () => {
  const start = source.indexOf('const BRIDGE_PANEL_THEMES=');
  const end = source.indexOf('const syncUsageGuide=', start);
  assert.ok(start >= 0 && end > start);
  const extract = runInNewContext(`${source.slice(start, end)}\nextractBridgeablePreferences`, { language: createI18n() });
  for (const { code } of createI18n().languages) {
    const value = extract({ language: code, speedStyle: 'bolt', usageGuideDismissed: true });
    assert.equal(value.language, code);
    assert.equal(value.speedStyle, 'bolt');
    assert.equal(value.usageGuideDismissed, true);
  }
  for (const language of ['zh', 'pt', 'fr-FR', 'EN', '__proto__', '', null, undefined, {}, []]) {
    assert.equal(Object.hasOwn(extract({ language, speedStyle: 'bolt' }), 'language'), false);
    assert.equal(extract({ language, speedStyle: 'bolt' }).speedStyle, 'bolt');
  }
});

test('panel age and sub-minute TTFT use the selected locale for every language', () => {
  const ageStart = source.indexOf('function formatRelativeAge(');
  const ageEnd = source.indexOf('\nfunction renderAccountQuotas(', ageStart);
  const ttftStart = source.indexOf('  const ttftDigits =');
  const ttftEnd = source.indexOf("  $('ttft').textContent", ttftStart);
  assert.ok(ageStart >= 0 && ageEnd > ageStart && ttftStart >= 0 && ttftEnd > ttftStart);
  const now = Date.UTC(2026, 0, 10);
  for (const { code, locale } of createI18n().languages) {
    const language = createI18n(code);
    const age = runInNewContext(`${source.slice(ageStart, ageEnd)}\nformatRelativeAge`, { language });
    assert.equal(age('invalid', now), '—');
    for (const [minutes, unit, count, prefix] of [[0, 'minute', 1, '<'], [5, 'minute', 5, ''], [180, 'hour', 3, ''], [4320, 'day', 3, '']]) {
      const expected = prefix + new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'narrow' }).format(count);
      assert.equal(age(new Date(now - minutes * 60000).toISOString(), now), expected, `${code}: age`);
    }
    for (const ttftLast of [0, 1.25, 12.34, 65, null]) {
      const actual = runInNewContext(`${source.slice(ttftStart, ttftEnd)}\nttftLastText`, {
        language, ttftLast, isFiniteRate: value => typeof value === 'number' && Number.isFinite(value),
      });
      const digits = ttftLast >= 10 ? 1 : 2;
      const expected = ttftLast === null ? '' : ttftLast >= 60 ? language.elapsed(ttftLast) : new Intl.NumberFormat(locale, {
        style: 'unit', unit: 'second', unitDisplay: 'narrow', minimumFractionDigits: digits, maximumFractionDigits: digits,
      }).format(ttftLast);
      assert.equal(actual, expected, `${code}: TTFT ${ttftLast}`);
    }
  }
  assert.ok(source.includes('toLocaleTimeString(language.locale,'));
});
