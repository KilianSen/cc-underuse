'use strict';

const os = require('os');
const fs = require('fs');
const path = require('path');

// Point the data dir at a throwaway temp dir BEFORE requiring lib (paths are
// resolved at module load), so we never touch the real ~/.claude/cc-underuse.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-lib-'));
process.env.CC_UNDERUSE_DIR = TMP;
delete process.env.CC_UNDERUSE_CONFIG;
delete process.env.CC_UNDERUSE_PROFILE;
delete process.env.CC_UNDERUSE_DISABLE;

const { test } = require('node:test');
const assert = require('node:assert');
const lib = require('../scripts/lib.js');

const DAY = 86400000;
const WEEK_START = Date.UTC(2026, 0, 5, 0, 0, 0); // arbitrary Monday-ish
function usageAt(sevenPct, fivePct) {
  return {
    fetchedAt: Date.now(),
    source: 'test',
    five_hour: fivePct == null ? undefined : { pct: fivePct, resetsAt: WEEK_START + 5 * 3600000 },
    seven_day: { pct: sevenPct, resetsAt: WEEK_START + 7 * DAY }
  };
}
function hobby() {
  return lib.defaultConfig().profiles.hobby;
}

test('profile resolution precedence', () => {
  const cfg = lib.defaultConfig();
  cfg.projects = { 'C:/play/**': 'hobby' };

  process.env.CC_UNDERUSE_PROFILE = 'hobby';
  assert.equal(lib.resolveProfileName(cfg, 'C:/anywhere'), 'hobby', 'env var wins');
  delete process.env.CC_UNDERUSE_PROFILE;

  assert.equal(lib.resolveProfileName(cfg, 'C:/play/toy'), 'hobby', 'glob map matches');
  assert.equal(lib.resolveProfileName(cfg, 'C:/work/api'), 'coding', 'falls back to default');
});

test('glob matching is case-insensitive and slash-agnostic', () => {
  assert.ok(lib.matchGlob('C:/play/**', 'C:\\Play\\Toy\\sub'));
  assert.ok(!lib.matchGlob('C:/play/**', 'C:/work/api'));
});

test('lagging pace cap matches the day-2 -> 14% example', () => {
  const p = hobby(); // trailingDays 1, dailyBudgetPct 100/7
  const u = usageAt(0);
  const tue = WEEK_START + 1 * DAY;
  const wed = WEEK_START + 2 * DAY;
  assert.ok(Math.abs(lib.paceCap(p, 'seven_day', u, tue) - 100 / 7) < 0.01, 'Tue ~14.29%');
  assert.ok(Math.abs(lib.paceCap(p, 'seven_day', u, wed) - (200 / 7)) < 0.01, 'Wed ~28.57%');

  const p2 = hobby();
  p2.pace.trailingDays = 2;
  assert.ok(Math.abs(lib.paceCap(p2, 'seven_day', u, wed) - 100 / 7) < 0.01, 'trailing 2 lags one more day');
});

test('pace cap returns null for mode none and wrong bucket', () => {
  const coding = lib.defaultConfig().profiles.coding;
  assert.equal(lib.paceCap(coding, 'seven_day', usageAt(50), Date.now()), null);
  assert.equal(lib.paceCap(hobby(), 'five_hour', usageAt(50, 50), WEEK_START + DAY), null);
});

test('severity is the worst of static thresholds and pace', () => {
  const p = hobby();
  const tue = WEEK_START + 1 * DAY; // cap ~14.29
  assert.equal(lib.severityFor(p, 'seven_day', usageAt(20), tue), 'confirm', 'over cap -> confirm');
  assert.equal(lib.severityFor(p, 'seven_day', usageAt(10), tue), 'warn', 'within margin -> warn');
  assert.equal(lib.severityFor(p, 'seven_day', usageAt(2), tue), 'none', 'well under -> none');
});

test('reserve ceiling forces confirm', () => {
  const p = hobby();
  p.pace = { mode: 'none' };
  p.reserve = { seven_day_maxPct: 30 };
  assert.equal(lib.severityFor(p, 'seven_day', usageAt(35), Date.now()), 'confirm');
});

test('overallSeverity takes the worst bucket', () => {
  const coding = lib.defaultConfig().profiles.coding; // 5h confirm 95, wk confirm 95
  const u = usageAt(10, 97);
  assert.equal(lib.overallSeverity(coding, u, Date.now()), 'confirm');
  assert.equal(lib.worstBucket(coding, u, Date.now()), 'five_hour');
});

test('ack re-arms on a new window', () => {
  const u = usageAt(90);
  assert.equal(lib.isAcked('hobby', 'seven_day', u), false);
  lib.setAck('hobby', 'seven_day', u);
  assert.equal(lib.isAcked('hobby', 'seven_day', u), true);
  const u2 = usageAt(90);
  u2.seven_day.resetsAt += 7 * DAY; // window rolled
  assert.equal(lib.isAcked('hobby', 'seven_day', u2), false);
});

test('normalize status-line rate_limits (epoch seconds)', () => {
  const out = lib.normalizeStatuslineRateLimits({
    five_hour: { used_percentage: 23, resets_at: 1738425600 },
    seven_day: { used_percentage: 41, resets_at: 1738857600 }
  });
  assert.equal(out.five_hour.pct, 23);
  assert.equal(out.five_hour.resetsAt, 1738425600 * 1000);
  assert.equal(out.seven_day.pct, 41);
});

test('normalize endpoint response (ISO timestamps)', () => {
  const out = lib.normalizeEndpoint({
    five_hour: { utilization: 33, resets_at: '2026-04-11T07:00:00.528743+00:00' },
    seven_day: { utilization: 13, resets_at: '2026-04-17T00:59:59.951713+00:00' },
    seven_day_opus: null
  });
  assert.equal(out.five_hour.pct, 33);
  assert.equal(out.seven_day.pct, 13);
  assert.equal(out.source, 'endpoint');
});

test('config seeding and disable flags', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-seed-'));
  const cfgPath = path.join(dir, 'config.json');
  process.env.CC_UNDERUSE_CONFIG = cfgPath;
  // ensureConfig uses lib.CONFIG_PATH (fixed at load), so test the merge path instead:
  delete process.env.CC_UNDERUSE_CONFIG;

  const merged = lib.deepMerge(lib.defaultConfig(), { enabled: false, profiles: { hobby: { priority: 5 } } });
  assert.equal(merged.enabled, false);
  assert.equal(merged.profiles.hobby.priority, 5);
  assert.equal(merged.profiles.hobby.pace.mode, 'lagging', 'deepMerge preserves untouched nested defaults');

  assert.equal(lib.isDisabled({ enabled: false }), true);
  process.env.CC_UNDERUSE_DISABLE = '1';
  assert.equal(lib.isDisabled({ enabled: true }), true);
  delete process.env.CC_UNDERUSE_DISABLE;
});

test('ensureConfig seeds once at the configured path', () => {
  // lib.CONFIG_PATH resolves to TMP/config.json for this process.
  const created = lib.ensureConfig();
  assert.equal(fs.existsSync(lib.CONFIG_PATH), true);
  // Already exists on a second call.
  assert.equal(lib.ensureConfig(), false);
  assert.ok(created === true || created === false);
});

test('getUsage returns fresh cache without fetching', async () => {
  const cfg = lib.defaultConfig();
  lib.recordUsage(usageAt(41, 23), cfg);
  const u = await lib.getUsage(cfg, {});
  assert.equal(u.seven_day.pct, 41);
});

test('renderStatusline shows both buckets and is non-empty', () => {
  const cfg = lib.defaultConfig();
  const out = lib.renderStatusline(usageAt(41, 23), 'hobby', hobby(), cfg, WEEK_START + DAY);
  assert.match(out, /23/);
  assert.match(out, /41/);
  assert.match(out, /cap/, 'paced profile shows a cap hint');
});
