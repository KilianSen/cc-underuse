'use strict';

const os = require('os');
const fs = require('fs');
const path = require('path');
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');

const SCRIPTS = path.join(__dirname, '..', 'scripts');
const DAY = 86400000;

function freshDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ccu-' + tag + '-'));
}

function run(script, { dir, input, env }) {
  return spawnSync(process.execPath, [path.join(SCRIPTS, script)], {
    input: input || '',
    encoding: 'utf8',
    env: Object.assign({}, process.env, { CC_UNDERUSE_DIR: dir }, env || {})
  });
}

function seedState(dir, state) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
}

test('statusline records rate_limits and renders them', () => {
  const dir = freshDir('sl');
  const payload = JSON.stringify({
    rate_limits: {
      five_hour: { used_percentage: 23, resets_at: 1738425600 },
      seven_day: { used_percentage: 41, resets_at: 1738857600 }
    }
  });
  const r = run('statusline.js', { dir, input: payload });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /23/);
  assert.match(r.stdout, /41/);

  const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(state.usage.seven_day.pct, 41);

  // Second render with no rate_limits should fall back to the cache.
  const r2 = run('statusline.js', { dir, input: '{}' });
  assert.equal(r2.status, 0);
  assert.match(r2.stdout, /41/);
});

test('prompt-guard speed-bumps once at confirm severity, then allows', () => {
  const dir = freshDir('pg');
  seedState(dir, {
    usage: {
      fetchedAt: Date.now(),
      source: 'test',
      seven_day: { pct: 97, resetsAt: Date.now() + 3 * DAY }
    },
    history: [],
    ack: {}
  });
  const env = { CC_UNDERUSE_PROFILE: 'coding' }; // coding seven_day confirm = 95

  const first = run('prompt-guard.js', { dir, input: '{"cwd":"C:/x"}', env });
  assert.equal(first.status, 2, 'first submission blocked');
  assert.match(first.stderr, /speed-bump/);

  const second = run('prompt-guard.js', { dir, input: '{"cwd":"C:/x"}', env });
  assert.equal(second.status, 0, 're-send proceeds (acknowledged)');
});

test('prompt-guard does not block at caution', () => {
  const dir = freshDir('pg2');
  seedState(dir, {
    usage: { fetchedAt: Date.now(), source: 'test', seven_day: { pct: 50, resetsAt: Date.now() + 3 * DAY } },
    history: [],
    ack: {}
  });
  const r = run('prompt-guard.js', { dir, input: '{"cwd":"C:/x"}', env: { CC_UNDERUSE_PROFILE: 'coding' } });
  assert.equal(r.status, 0);
  assert.equal(r.stderr.trim(), '');
});

test('CC_UNDERUSE_DISABLE makes prompt-guard a no-op', () => {
  const dir = freshDir('pg3');
  seedState(dir, {
    usage: { fetchedAt: Date.now(), source: 'test', seven_day: { pct: 99, resetsAt: Date.now() + 3 * DAY } },
    history: [],
    ack: {}
  });
  const r = run('prompt-guard.js', { dir, input: '{}', env: { CC_UNDERUSE_DISABLE: '1', CC_UNDERUSE_PROFILE: 'coding' } });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), '');
  assert.equal(r.stderr.trim(), '');
});

test('session-start emits a usage summary as additionalContext', () => {
  const dir = freshDir('ss');
  seedState(dir, {
    usage: { fetchedAt: Date.now(), source: 'test', five_hour: { pct: 20, resetsAt: Date.now() + 3600000 }, seven_day: { pct: 41, resetsAt: Date.now() + 3 * DAY } },
    history: [],
    ack: {}
  });
  const r = run('session-start.js', { dir, input: '{"cwd":"C:/x"}', env: { CC_UNDERUSE_PROFILE: 'coding' } });
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(out.hookSpecificOutput.additionalContext, /41/);
});
