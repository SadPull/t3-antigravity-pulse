import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { QuotaSnapshotStore, maskAccountEmail, extractAccountPlanTag, safeAccountQuotaEntry } from '../quota-snapshots.mjs';
import { MetricsStore } from '../store.mjs';
import { SessionHistory } from '../history.mjs';

const hash = s => createHash('sha256').update(s).digest('hex');

test('maskAccountEmail masks local part and rejects control characters without exposing raw emails', () => {
  assert.equal(maskAccountEmail('alice.smith@gmail.com'), 'a***@gmail.com');
  assert.equal(maskAccountEmail('x@example.org'), 'x***@example.org');
  assert.equal(maskAccountEmail('  bob@corp.dev\n'), 'b***@corp.dev');
  assert.equal(maskAccountEmail(''), null);
  assert.equal(maskAccountEmail(null), null);
});

test('extractAccountPlanTag normalizes Pro, Ultra, Team, Enterprise, and Free tiers cleanly', () => {
  assert.equal(extractAccountPlanTag({ tierName: 'Google AI Ultra' }), 'Ultra');
  assert.equal(extractAccountPlanTag({ planName: 'Antigravity Pro' }), 'Pro');
  assert.equal(extractAccountPlanTag({ planName: 'Teams Enterprise' }), 'Enterprise');
  assert.equal(extractAccountPlanTag({ planName: 'Free' }), 'Free');
  assert.equal(extractAccountPlanTag(null), null);
});

test('safeAccountQuotaEntry rejects raw unmasked emails and invalid timestamps', () => {
  const key = hash('secret.user@gmail.com');
  const validGroups = [{ id: 'gemini', name: 'Gemini', windows: { '5h': { available: true, remaining: 0.72, resetAt: '2026-12-04T15:00:00Z', disabled: false }, weekly: { available: true, remaining: 0.85, resetAt: '2026-12-10T00:00:00Z', disabled: false } } }];
  const withRawEmail = safeAccountQuotaEntry({ key, label: 'secret.user@gmail.com', quotaUpdatedAt: '2026-12-04T10:00:00Z', groups: validGroups });
  assert.equal(withRawEmail.label, null, 'unmasked email must be stripped');
  assert.equal(safeAccountQuotaEntry({ key: 'bad-key', label: 's***@gmail.com', quotaUpdatedAt: '2026-12-04T10:00:00Z', groups: validGroups }), null);
  assert.equal(safeAccountQuotaEntry({ key, label: 's***@gmail.com', quotaUpdatedAt: 'not-a-date', groups: validGroups }), null);
});

test('QuotaSnapshotStore persists multi-account snapshots across restarts without storing raw emails (#130)', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ag-quota-snap-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const history = new SessionHistory(join(dir, 'history'));

  let activeEmail = 'alpha.pro@gmail.com';
  let activeTier = 'Google AI Pro';
  let activeFiveRem = 0.65;
  let activeWeekRem = 0.80;

  const client = {
    discover: async () => ({ pid: 101 }),
    call: async method => {
      if (method === 'GetUserStatus') {
        return {
          userStatus: {
            email: activeEmail,
            userTier: { name: activeTier },
            planStatus: { availablePromptCredits: 1200, availableFlowCredits: 400 },
          },
        };
      }
      if (method === 'RetrieveUserQuotaSummary') {
        return {
          response: {
            groups: [{
              displayName: 'Gemini',
              buckets: [
                { bucketId: 'gemini-5h', remainingFraction: activeFiveRem, resetTime: '2026-12-04T18:00:00Z' },
                { bucketId: 'gemini-weekly', remainingFraction: activeWeekRem, resetTime: '2026-12-10T00:00:00Z' },
              ],
            }],
          },
        };
      }
      return {};
    },
    resetTrajectories: () => {},
    reader: { summaries: {} },
  };

  const store = new MetricsStore(client, { history, transcripts: null });
  t.after(() => store.dispose());

  // 1. Observe Account A (Pro)
  const snapA = await store.snapshot({ selectLatest: false });
  assert.equal(snapA.account.label, 'a***@gmail.com');
  assert.equal(snapA.account.planTag, 'Pro');
  assert.equal(snapA.accountQuotas.length, 1);
  assert.equal(snapA.accountQuotas[0].active, true);
  assert.equal(snapA.accountQuotas[0].groups[0].windows['5h'].remaining, 0.65);

  // 2. Switch to Account B (Ultra)
  activeEmail = 'beta.ultra@gmail.com';
  activeTier = 'Google AI Ultra';
  activeFiveRem = 0.92;
  activeWeekRem = 0.96;
  const snapB = await store.snapshot({ selectLatest: false, force: true });
  await store.quotaSnapshots.writeQueue;

  assert.equal(snapB.account.label, 'b***@gmail.com');
  assert.equal(snapB.account.planTag, 'Ultra');
  assert.equal(snapB.accountQuotas.length, 2);
  assert.equal(snapB.accountQuotas[0].active, true);
  assert.equal(snapB.accountQuotas[0].label, 'b***@gmail.com');
  assert.equal(snapB.accountQuotas[0].planTag, 'Ultra');
  assert.equal(snapB.accountQuotas[1].active, false);
  assert.equal(snapB.accountQuotas[1].label, 'a***@gmail.com');
  assert.equal(snapB.accountQuotas[1].planTag, 'Pro');
  assert.equal(snapB.accountQuotas[1].groups[0].windows['5h'].remaining, 0.65);

  // 3. Raw email addresses must never touch disk
  const rawDisk = await readFile(join(dir, 'quota-snapshots-v1.json'), 'utf8');
  assert.equal(rawDisk.includes('alpha.pro'), false);
  assert.equal(rawDisk.includes('beta.ultra'), false);
  assert.ok(rawDisk.includes('a***@gmail.com'));
  assert.ok(rawDisk.includes('b***@gmail.com'));

  // 4. Reload from disk into a fresh QuotaSnapshotStore
  const reloaded = new QuotaSnapshotStore({ directory: dir });
  const list = await reloaded.list(hash('beta.ultra@gmail.com'));
  assert.equal(list.length, 2);
  assert.equal(list[0].active, true);
  assert.equal(list[1].label, 'a***@gmail.com');
});
