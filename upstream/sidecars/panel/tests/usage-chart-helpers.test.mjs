import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// The helpers live inside the usage-ui factory (the panel bundle only inlines
// the factory body), so tests extract the marked block directly from source.
const source = readFileSync(new URL('../../../compat/usage-ui.cjs', import.meta.url), 'utf8');
const markerStart = source.indexOf('// usage-chart-helpers:start');
const markerEnd = source.indexOf('// usage-chart-helpers:end');
assert.ok(markerStart > 0 && markerEnd > markerStart, 'usage-chart-helpers markers must exist in compat/usage-ui.cjs');
const {thinXLabels, presetRange, clampRange, chartBuckets, addDays, weekStart, addMonths, summarizeTooltipModels, placeTooltip, buildSmoothBezierPath} =
  new Function(source.slice(markerStart, markerEnd) + '; return usageChartHelpers;')();

test('thinXLabels keeps every label when they fit the available width', () => {
  assert.deepEqual(thinXLabels([40, 40, 40], 200), [true, true, true]);
  assert.deepEqual(thinXLabels([], 100), []);
});

test('thinXLabels skips labels by the smallest step that fits and always keeps the last', () => {
  // 5 x 50px = 250 > 200: step 2 keeps indices 0,2,4 = 150px.
  assert.deepEqual(thinXLabels([50, 50, 50, 50, 50], 200), [true, false, true, false, true]);
  // Very narrow budget: only the first and the last label survive.
  const thinned = thinXLabels([60, 60, 60, 60], 120);
  assert.equal(thinned.at(-1), true);
  assert.equal(thinned.filter(Boolean).length, 2);
  // Last label is never dropped even when it alone overflows the estimate.
  assert.equal(thinXLabels([10, 10, 500], 100).at(-1), true);
  // Penultimate label too close to the last label is dropped to prevent overlap.
  const noCollide = thinXLabels([50, 50, 50, 50, 50, 50], 220);
  assert.deepEqual(noCollide, [true, false, true, false, false, true]);
});

test('presetRange computes day-based presets inclusive of today', () => {
  assert.deepEqual(presetRange('7d', '2026-11-23'), {from: '2026-11-17', to: '2026-11-23'});
  assert.deepEqual(presetRange('30d', '2026-11-23'), {from: '2026-10-25', to: '2026-11-23'});
  assert.deepEqual(presetRange('90d', '2026-11-23'), {from: '2026-08-26', to: '2026-11-23'});
});

test('presetRange computes calendar presets including cross-month and cross-year', () => {
  assert.deepEqual(presetRange('thisMonth', '2026-11-23'), {from: '2026-11-01', to: '2026-11-23'});
  assert.deepEqual(presetRange('lastMonth', '2026-11-23'), {from: '2026-10-01', to: '2026-10-31'});
  // January rolls back into the previous year.
  assert.deepEqual(presetRange('lastMonth', '2026-01-15'), {from: '2025-12-01', to: '2025-12-31'});
  assert.equal(presetRange('nope', '2026-11-23'), null);
  assert.equal(presetRange('7d', 'not-a-date'), null);
});

test('clampRange clamps to [firstDate, today] and rejects inverted ranges', () => {
  assert.deepEqual(clampRange({from: '2024-01-01', to: '2026-12-31'}, '2026-10-01', '2026-11-23'),
    {from: '2026-10-01', to: '2026-11-23'});
  assert.deepEqual(clampRange({from: '2026-11-01', to: '2026-11-30'}, null, '2026-11-23'),
    {from: '2026-11-01', to: '2026-11-23'});
  assert.equal(clampRange({from: '2026-11-10', to: '2026-11-01'}, null, null), null);
  assert.equal(clampRange({from: '', to: '2026-11-01'}, null, null), null);
});

test('chartBuckets splits day ranges into one bucket per day', () => {
  assert.deepEqual(chartBuckets({from: '2026-11-22', to: '2026-11-24'}, 'day'),
    [{from: '2026-11-22', to: '2026-11-22'}, {from: '2026-11-23', to: '2026-11-23'}, {from: '2026-11-24', to: '2026-11-24'}]);
});

test('chartBuckets aligns week buckets to Monday and clips partial weeks', () => {
  // 2026-10-20 is a Tuesday; first and last buckets are clipped to the range.
  assert.deepEqual(chartBuckets({from: '2026-10-20', to: '2026-11-05'}, 'week'), [
    {from: '2026-10-20', to: '2026-10-25'},
    {from: '2026-10-26', to: '2026-11-01'},
    {from: '2026-11-02', to: '2026-11-05'},
  ]);
  assert.equal(weekStart('2026-11-25'), '2026-11-23');
});

test('chartBuckets splits month ranges across month boundaries', () => {
  assert.deepEqual(chartBuckets({from: '2026-10-20', to: '2026-12-05'}, 'month'), [
    {from: '2026-10-20', to: '2026-10-31'},
    {from: '2026-11-01', to: '2026-11-30'},
    {from: '2026-12-01', to: '2026-12-05'},
  ]);
});

test('chartBuckets handles single-day and empty/inverted ranges', () => {
  assert.deepEqual(chartBuckets({from: '2026-11-23', to: '2026-11-23'}, 'day'),
    [{from: '2026-11-23', to: '2026-11-23'}]);
  assert.deepEqual(chartBuckets({from: '2026-11-23', to: '2026-11-23'}, 'month'),
    [{from: '2026-11-23', to: '2026-11-23'}]);
  assert.deepEqual(chartBuckets({from: '2026-11-10', to: '2026-11-01'}, 'day'), []);
  assert.deepEqual(chartBuckets(null, 'day'), []);
});

test('date helpers round-trip across month and year boundaries', () => {
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
  // addMonths anchors on the first of the month, so overflow days clamp forward.
  assert.equal(addMonths('2026-01-31', 1), '2026-02-01');

  assert.equal(addMonths('2025-12-15', 1), '2026-01-01');
});

test('summarizeTooltipModels keeps up to limit+1 models and collapses larger buckets while pinning activeModel', () => {
  const mkEntries = n => Array.from({length: n}, (_, i) => [`Model-${i + 1}`, {total: (n - i) * 100}]);
  // 7 models (limit + 1) should not collapse a lone tail model into "Other 1".
  const seven = summarizeTooltipModels(mkEntries(7), null, 6);
  assert.equal(seven.visible.length, 7);
  assert.equal(seven.restCount, 0);
  assert.equal(seven.restTotal, 0);

  // 17 models collapses to top 6 + 11 remaining with exact sum.
  const entries17 = mkEntries(17);
  const fullSum = entries17.reduce((s, [, r]) => s + r.total, 0);
  const collapsed = summarizeTooltipModels(entries17, null, 6);
  assert.equal(collapsed.visible.length, 6);
  assert.equal(collapsed.restCount, 11);
  assert.equal(collapsed.visible.reduce((s, [, r]) => s + r.total, 0) + collapsed.restTotal, fullSum);

  // Hovering a tail segment (Model-12) promotes it into the visible list without changing total sum.
  const pinned = summarizeTooltipModels(entries17, 'Model-12', 6);
  assert.equal(pinned.visible.length, 6);
  assert.equal(pinned.visible.some(([m]) => m === 'Model-12'), true);
  assert.equal(pinned.restCount, 11);
  assert.equal(pinned.visible.reduce((s, [, r]) => s + r.total, 0) + pinned.restTotal, fullSum);
});

test('placeTooltip places beside target in wide bounds and falls back above/below in narrow bounds', () => {
  const tip = {width: 260, height: 220};
  const wideBounds = {left: 0, right: 820, top: 40, bottom: 720};
  // Left/mid bar -> right side, no overlap with bar.
  const rightPos = placeTooltip({left: 200, right: 260, top: 260, bottom: 410, width: 60, height: 150}, tip, wideBounds);
  assert.equal(rightPos.side, 'right');
  assert.equal(rightPos.fits, true);
  assert.ok(rightPos.left >= 270);

  // Right-side bar -> flips left, no overlap with bar.
  const leftPos = placeTooltip({left: 560, right: 620, top: 260, bottom: 410, width: 60, height: 150}, tip, wideBounds);
  assert.equal(leftPos.side, 'left');
  assert.equal(leftPos.fits, true);
  assert.ok(leftPos.left + tip.width <= 550);

  // Narrow viewport middle bar with room above -> top, no overlap with bar.
  const narrowBounds = {left: 0, right: 400, top: 40, bottom: 720};
  const topPos = placeTooltip({left: 170, right: 230, top: 320, bottom: 470, width: 60, height: 150}, tip, narrowBounds);
  assert.equal(topPos.side, 'top');
  assert.equal(topPos.fits, true);
  assert.ok(topPos.top + tip.height <= 310);

  // Narrow viewport middle bar scrolled near top -> flips below bar and x-label.
  const bottomPos = placeTooltip({left: 170, right: 230, top: 100, bottom: 250, width: 60, height: 150}, tip, narrowBounds);
  assert.equal(bottomPos.side, 'bottom');
  assert.equal(bottomPos.fits, true);
  assert.ok(bottomPos.top >= 280);

  // Cramped narrow viewport -> reports fits=false and exposes maxVertical budget for scroll cap.
  const crampedBounds = {left: 0, right: 380, top: 40, bottom: 540};
  const crampedPos = placeTooltip({left: 160, right: 220, top: 240, bottom: 390, width: 60, height: 150}, {width: 260, height: 245}, crampedBounds);
  assert.equal(crampedPos.fits, false);
  assert.equal(crampedPos.maxVertical, 182);
});

test('buildSmoothBezierPath generates monotonic cubic Bezier area paths and detects peak (#207)', () => {
  assert.deepEqual(buildSmoothBezierPath([], 150), {linePath: '', areaPath: '', peak: null});
  const single = buildSmoothBezierPath([{x: 50, y: 40, value: 1200, label: '12-01'}], 150);
  assert.match(single.linePath, /^M /);
  assert.match(single.areaPath, /Z$/);
  assert.equal(single.peak.value, 1200);

  const pts = [
    {x: 10, y: 150, value: 0, label: '12-01'},
    {x: 60, y: 30, value: 9000, label: '12-02'},
    {x: 110, y: 150, value: 0, label: '12-03'},
    {x: 160, y: 80, value: 4500, label: '12-04'},
  ];
  const res = buildSmoothBezierPath(pts, 150);
  assert.match(res.linePath, /^M 10 150 C /);
  assert.match(res.areaPath, /L 160 150 L 10 150 Z$/);
  assert.equal(res.peak.index, 1);
  assert.equal(res.peak.value, 9000);
  assert.equal(res.peak.label, '12-02');
  const cCoords = [...res.linePath.matchAll(/C ([\d.-]+) ([\d.-]+), ([\d.-]+) ([\d.-]+), ([\d.-]+) ([\d.-]+)/g)];
  assert.equal(cCoords.length, 3);
  for (const m of cCoords) {
    const [, , y1, , y2] = m.map(Number);
    assert.ok(y1 >= 30 && y1 <= 150, `cp1y out of monotonic bounds: ${y1}`);
    assert.ok(y2 >= 30 && y2 <= 150, `cp2y out of monotonic bounds: ${y2}`);
  }
});
