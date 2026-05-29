'use strict';

// cc-underuse shared core.
// Pure-ish logic + small IO helpers, kept dependency-free and unit-testable.
// Both the plugin hooks AND the settings.json-wired status line require this file,
// so paths are derived from a fixed home-relative location (never ${CLAUDE_PLUGIN_ROOT},
// which is ephemeral and not substituted for the status-line process).

const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = os.homedir();
// CC_UNDERUSE_DIR overrides the whole data dir (used by tests so we never touch real state).
const BASE_DIR = process.env.CC_UNDERUSE_DIR || path.join(HOME, '.claude', 'cc-underuse');
const CONFIG_PATH = process.env.CC_UNDERUSE_CONFIG || path.join(BASE_DIR, 'config.json');
const STATE_PATH = path.join(BASE_DIR, 'state.json');
const CREDENTIALS_PATH = path.join(HOME, '.claude', '.credentials.json');

const DAY_MS = 86400000;
const USAGE_ENDPOINT = 'https://api.anthropic.com/api/oauth/usage';
const BUCKETS = ['five_hour', 'seven_day'];

const SEVERITY = { none: 0, caution: 1, warn: 2, confirm: 3 };
const SEVERITY_NAMES = ['none', 'caution', 'warn', 'confirm'];

const ANSI = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  boldRed: '\x1b[1;31m',
  dim: '\x1b[2m'
};

// ---------------------------------------------------------------------------
// Defaults / config
// ---------------------------------------------------------------------------

function defaultConfig() {
  return {
    enabled: true,
    defaultProfile: 'coding',
    projects: {},
    cache: { ttlSeconds: 60, staleAfterSeconds: 600, endpointFallback: true, historyMax: 500 },
    statusline: {
      format: '⚡5h {five_hour}% · 📅wk {seven_day}%{pace}',
      icons: true,
      ascii: false,
      showResets: false,
      colors: true
    },
    profiles: {
      coding: {
        priority: 1,
        pace: { mode: 'none' },
        thresholds: {
          five_hour: { caution: 50, warn: 80, confirm: 95 },
          seven_day: { caution: 50, warn: 85, confirm: 95 }
        },
        reactions: {
          warn: { enabled: true },
          confirm: { enabled: true, blockOncePerWindow: true },
          sessionSummary: true
        }
      },
      hobby: {
        priority: 9,
        pace: {
          mode: 'lagging',
          trailingDays: 1,
          dailyBudgetPct: 100 / 7,
          granularity: 'day',
          warnMarginPct: 10,
          appliesTo: 'seven_day'
        },
        thresholds: {
          five_hour: { caution: 50, warn: 70, confirm: 85 },
          seven_day: { caution: 40, warn: 60, confirm: 80 }
        },
        reserve: { seven_day_maxPct: null },
        reactions: {
          warn: { enabled: true },
          confirm: { enabled: true, blockOncePerWindow: true },
          sessionSummary: true
        }
      }
    }
  };
}

function isObj(x) {
  return x && typeof x === 'object' && !Array.isArray(x);
}

function deepMerge(base, over) {
  if (!isObj(over)) return over === undefined ? base : over;
  if (!isObj(base)) return over;
  const out = Object.assign({}, base);
  for (const k of Object.keys(over)) {
    out[k] = isObj(base[k]) && isObj(over[k]) ? deepMerge(base[k], over[k]) : over[k];
  }
  return out;
}

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    return null;
  }
}

function loadConfig() {
  const user = readJsonSafe(CONFIG_PATH);
  return deepMerge(defaultConfig(), user || {});
}

// Seed config.json with defaults on first run. Returns true if it created the file.
function ensureConfig() {
  if (fs.existsSync(CONFIG_PATH)) return false;
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(defaultConfig(), null, 2));
  return true;
}

function isDisabled(cfg) {
  const d = process.env.CC_UNDERUSE_DISABLE;
  if (d && d !== '0' && d.toLowerCase() !== 'false') return true;
  return cfg && cfg.enabled === false;
}

// ---------------------------------------------------------------------------
// Profile resolution (layered): env > project file > path glob > default
// ---------------------------------------------------------------------------

function normPath(p) {
  return String(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else {
        re += '[^/]*';
      }
    } else if ('\\^$+?.()|{}[]'.indexOf(c) !== -1) {
      re += '\\' + c;
    } else {
      re += c;
    }
  }
  return new RegExp('^' + re + '$');
}

function matchGlob(glob, p) {
  return globToRegex(normPath(glob)).test(normPath(p));
}

function resolveProfileName(cfg, cwd) {
  if (process.env.CC_UNDERUSE_PROFILE) return process.env.CC_UNDERUSE_PROFILE;
  const projFile = readJsonSafe(path.join(cwd, '.cc-underuse.json'));
  if (projFile && projFile.profile) return projFile.profile;
  for (const [glob, name] of Object.entries(cfg.projects || {})) {
    if (matchGlob(glob, cwd)) return name;
  }
  return cfg.defaultProfile || 'coding';
}

// Returns { name, profile } where profile is the resolved (possibly null) profile object.
function resolveProfile(cfg, cwd) {
  const name = resolveProfileName(cfg, cwd);
  let profile = cfg.profiles && cfg.profiles[name] ? cfg.profiles[name] : null;
  const projFile = readJsonSafe(path.join(cwd, '.cc-underuse.json'));
  if (profile && projFile && isObj(projFile.overrides)) {
    profile = deepMerge(profile, projFile.overrides);
  }
  return { name, profile };
}

// ---------------------------------------------------------------------------
// State (cache) IO
// ---------------------------------------------------------------------------

function readState() {
  return readJsonSafe(STATE_PATH) || { usage: null, history: [], ack: {} };
}

function writeState(state) {
  try {
    fs.mkdirSync(BASE_DIR, { recursive: true });
    const tmp = STATE_PATH + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, STATE_PATH);
  } catch (e) {
    /* best effort; never throw from a status line / hook */
  }
}

function epochToMs(v) {
  if (v == null) return null;
  if (typeof v === 'number') return v < 1e12 ? v * 1000 : v; // seconds vs ms
  const t = Date.parse(v);
  return isNaN(t) ? null : t;
}

// status-line stdin shape: rate_limits.{bucket}.{used_percentage, resets_at}
function normalizeStatuslineRateLimits(rl) {
  if (!rl) return null;
  const out = { fetchedAt: Date.now(), source: 'statusline' };
  for (const k of BUCKETS) {
    if (rl[k] && typeof rl[k].used_percentage === 'number') {
      out[k] = { pct: rl[k].used_percentage, resetsAt: epochToMs(rl[k].resets_at) };
    }
  }
  return out.five_hour || out.seven_day ? out : null;
}

// endpoint shape: {bucket}.{utilization, resets_at(ISO)}
function normalizeEndpoint(j) {
  if (!j) return null;
  const out = { fetchedAt: Date.now(), source: 'endpoint' };
  for (const k of BUCKETS) {
    if (j[k] && typeof j[k].utilization === 'number') {
      out[k] = { pct: j[k].utilization, resetsAt: epochToMs(j[k].resets_at) };
    }
  }
  return out.five_hour || out.seven_day ? out : null;
}

function recordUsage(usage, cfg) {
  const state = readState();
  state.usage = usage;
  if (usage && usage.seven_day && typeof usage.seven_day.pct === 'number') {
    state.history = state.history || [];
    state.history.push({ t: usage.fetchedAt, seven_day: usage.seven_day.pct });
    const max = (cfg && cfg.cache && cfg.cache.historyMax) || 500;
    if (state.history.length > max) state.history = state.history.slice(-max);
  }
  writeState(state);
  return state;
}

async function fetchUsageFromEndpoint() {
  try {
    const creds = readJsonSafe(CREDENTIALS_PATH);
    const token = creds && creds.claudeAiOauth && creds.claudeAiOauth.accessToken;
    if (!token) return null;
    const res = await fetch(USAGE_ENDPOINT, {
      method: 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        'anthropic-beta': 'oauth-2025-04-20',
        'User-Agent': 'claude-code/' + (process.env.CC_UNDERUSE_UA_VERSION || '2.0.0'),
        'Content-Type': 'application/json'
      }
    });
    if (!res.ok) return null;
    return normalizeEndpoint(await res.json());
  } catch (e) {
    return null;
  }
}

// Returns the freshest usage we can get without ever throwing.
async function getUsage(cfg, opts) {
  opts = opts || {};
  const state = readState();
  const usage = state.usage;
  const ttlSec = opts.maxAgeSeconds != null ? opts.maxAgeSeconds : (cfg.cache && cfg.cache.ttlSeconds) || 60;
  const fresh = usage && usage.fetchedAt && Date.now() - usage.fetchedAt <= ttlSec * 1000;
  const allowFallback = opts.allowFallback && cfg.cache && cfg.cache.endpointFallback !== false;
  if (fresh || !allowFallback) return usage;
  const fetched = await fetchUsageFromEndpoint();
  if (fetched) {
    recordUsage(fetched, cfg);
    return fetched;
  }
  return usage; // stale fallback
}

// ---------------------------------------------------------------------------
// Pacing
// ---------------------------------------------------------------------------

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function weekStartMs(usage) {
  if (usage && usage.seven_day && usage.seven_day.resetsAt) {
    return usage.seven_day.resetsAt - 7 * DAY_MS;
  }
  return null;
}

// Returns the cumulative percentage cap implied by the profile's pace mode for
// `bucketKey`, or null when no pace applies. For "sliding" the returned value is
// the allowance for the trailing window (compare against windowed usage, not pct).
function paceCap(profile, bucketKey, usage, now) {
  const pace = profile && profile.pace;
  if (!pace || !pace.mode || pace.mode === 'none') return null;
  if ((pace.appliesTo || 'seven_day') !== bucketKey) return null;
  const daily = pace.dailyBudgetPct != null ? pace.dailyBudgetPct : 100 / 7;
  const trailing = pace.trailingDays != null ? pace.trailingDays : 1;
  const ws = weekStartMs(usage);
  if (ws == null) return null;
  const elapsedDays = (now - ws) / DAY_MS;

  if (pace.mode === 'lagging') {
    let cap;
    if (pace.granularity === 'continuous') {
      cap = Math.max(0, elapsedDays - trailing) * daily;
    } else {
      const dayIndex = Math.floor(elapsedDays) + 1; // 1-based day of week
      cap = Math.max(0, dayIndex - trailing) * daily;
    }
    return clamp(cap, 0, 100);
  }
  if (pace.mode === 'linear') {
    const frac = clamp(elapsedDays / 7, 0, 1);
    return clamp(frac * 100 + trailing * daily, 0, 100);
  }
  if (pace.mode === 'sliding') {
    return clamp(trailing * daily, 0, 100);
  }
  return null;
}

// Usage added within the trailing `days` window, estimated from history deltas.
function usedInLastDays(history, days, now) {
  if (!history || !history.length) return null;
  const cutoff = now - days * DAY_MS;
  let baseline = null;
  for (const h of history) {
    if (h.t >= cutoff) {
      baseline = h;
      break;
    }
  }
  if (baseline == null) baseline = history[0];
  const last = history[history.length - 1];
  if (!last) return null;
  return Math.max(0, last.seven_day - baseline.seven_day);
}

// ---------------------------------------------------------------------------
// Severity
// ---------------------------------------------------------------------------

function severityFor(profile, bucketKey, usage, now) {
  if (!profile || !usage || !usage[bucketKey]) return 'none';
  const pct = usage[bucketKey].pct;
  const th = (profile.thresholds && profile.thresholds[bucketKey]) || {};
  let sev = SEVERITY.none;

  if (th.confirm != null && pct >= th.confirm) sev = Math.max(sev, SEVERITY.confirm);
  else if (th.warn != null && pct >= th.warn) sev = Math.max(sev, SEVERITY.warn);
  else if (th.caution != null && pct >= th.caution) sev = Math.max(sev, SEVERITY.caution);

  const reserve = profile.reserve && profile.reserve[bucketKey + '_maxPct'];
  if (reserve != null && pct >= reserve) sev = Math.max(sev, SEVERITY.confirm);

  const pace = profile.pace;
  if (pace && pace.mode && pace.mode !== 'none' && (pace.appliesTo || 'seven_day') === bucketKey) {
    const cap = paceCap(profile, bucketKey, usage, now);
    if (cap != null) {
      let comparePct = pct;
      if (pace.mode === 'sliding') {
        const w = usedInLastDays(readState().history, pace.trailingDays != null ? pace.trailingDays : 1, now);
        if (w != null) comparePct = w;
      }
      const margin = pace.warnMarginPct != null ? pace.warnMarginPct : 10;
      if (comparePct >= cap) sev = Math.max(sev, SEVERITY.confirm);
      else if (cap - comparePct <= margin) sev = Math.max(sev, SEVERITY.warn);
    }
  }
  return SEVERITY_NAMES[sev];
}

function overallSeverity(profile, usage, now) {
  let worst = 'none';
  for (const k of BUCKETS) {
    const s = severityFor(profile, k, usage, now);
    if (SEVERITY[s] > SEVERITY[worst]) worst = s;
  }
  return worst;
}

function worstBucket(profile, usage, now) {
  let worst = 'none';
  let bucket = 'seven_day';
  for (const k of BUCKETS) {
    const s = severityFor(profile, k, usage, now);
    if (SEVERITY[s] >= SEVERITY[worst]) {
      worst = s;
      bucket = k;
    }
  }
  return bucket;
}

// ---------------------------------------------------------------------------
// Acknowledgement (one-time speed-bump per window)
// ---------------------------------------------------------------------------

function ackKey(usage, bucketKey) {
  return usage && usage[bucketKey] && usage[bucketKey].resetsAt ? String(usage[bucketKey].resetsAt) : 'na';
}

function isAcked(profileName, bucketKey, usage) {
  const state = readState();
  const a = state.ack && state.ack[profileName] && state.ack[profileName][bucketKey];
  return a === ackKey(usage, bucketKey);
}

function setAck(profileName, bucketKey, usage) {
  const state = readState();
  state.ack = state.ack || {};
  state.ack[profileName] = state.ack[profileName] || {};
  state.ack[profileName][bucketKey] = ackKey(usage, bucketKey);
  writeState(state);
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function pctStr(v) {
  return v == null ? '--' : String(Math.round(v));
}

function shortTime(ms) {
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function shortDate(ms) {
  const d = new Date(ms);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()] + ' ' + shortTime(ms);
}

function colorForSeverity(s) {
  if (s === 'confirm') return ANSI.boldRed;
  if (s === 'warn') return ANSI.red;
  if (s === 'caution') return ANSI.yellow;
  return ANSI.green;
}

function renderStatusline(usage, name, profile, cfg, now) {
  now = now || Date.now();
  const sl = (cfg && cfg.statusline) || {};
  const colors = sl.colors !== false;
  const wrap = (txt, code) => (colors ? code + txt + ANSI.reset : txt);

  if (!usage || (!usage.five_hour && !usage.seven_day)) {
    return wrap(sl.ascii ? '5h --% wk --%' : '⚡5h --% · 📅wk --%', ANSI.dim);
  }

  const five = usage.five_hour ? pctStr(usage.five_hour.pct) : '--';
  const seven = usage.seven_day ? pctStr(usage.seven_day.pct) : '--';

  let paceStr = '';
  if (profile && profile.pace) {
    const cap = paceCap(profile, profile.pace.appliesTo || 'seven_day', usage, now);
    if (cap != null) paceStr = ' /cap ' + Math.round(cap) + '%';
  }

  let tmpl = sl.ascii ? '5h {five_hour}% wk {seven_day}%{pace}' : sl.format || '⚡5h {five_hour}% · 📅wk {seven_day}%{pace}';
  let out = tmpl.split('{five_hour}').join(five).split('{seven_day}').join(seven).split('{pace}').join(paceStr);

  if (sl.showResets && usage.seven_day && usage.seven_day.resetsAt) {
    out += ' (wk resets ' + shortDate(usage.seven_day.resetsAt) + ')';
  }

  const sev = profile ? overallSeverity(profile, usage, now) : 'none';
  return wrap(out, colorForSeverity(sev));
}

function summaryLine(usage, name, profile, now) {
  now = now || Date.now();
  if (!usage || (!usage.five_hour && !usage.seven_day)) {
    return 'cc-underuse: usage data not available yet (status line populates it after the first response).';
  }
  const parts = [];
  if (usage.five_hour) {
    parts.push('5h ' + pctStr(usage.five_hour.pct) + '%' + (usage.five_hour.resetsAt ? ' (resets ' + shortTime(usage.five_hour.resetsAt) + ')' : ''));
  }
  if (usage.seven_day) {
    parts.push('weekly ' + pctStr(usage.seven_day.pct) + '%' + (usage.seven_day.resetsAt ? ' (resets ' + shortDate(usage.seven_day.resetsAt) + ')' : ''));
  }
  let s = 'Usage — ' + parts.join(' · ') + ' [profile: ' + name + ']';
  if (profile && profile.pace) {
    const cap = paceCap(profile, profile.pace.appliesTo || 'seven_day', usage, now);
    if (cap != null) s += ' (paced cap ' + Math.round(cap) + '%)';
  }
  return s;
}

function bucketLabel(k) {
  return k === 'five_hour' ? '5-hour' : 'weekly';
}

// Human message for warn (non-blocking) and confirm (blocking) reactions.
function warnText(profile, name, usage, now, blocking) {
  const k = worstBucket(profile, usage, now);
  const u = usage[k] || {};
  const cap = paceCap(profile, k, usage, now);
  let msg = (blocking ? '⚠️ cc-underuse speed-bump: ' : '') + "You're at " + pctStr(u.pct) + '% of your ' + bucketLabel(k) + ' limit';
  if (u.resetsAt) msg += ' (resets ' + (k === 'five_hour' ? shortTime(u.resetsAt) : shortDate(u.resetsAt)) + ')';
  if (cap != null) msg += "; the '" + name + "' paced cap is " + Math.round(cap) + '%';
  msg += '.';
  if (blocking) msg += " This submission was paused once — re-send to proceed (won't ask again until the window resets).";
  else msg += ' Consider wrapping up and keeping responses concise.';
  return msg;
}

module.exports = {
  // constants / paths
  BASE_DIR,
  CONFIG_PATH,
  STATE_PATH,
  CREDENTIALS_PATH,
  USAGE_ENDPOINT,
  BUCKETS,
  SEVERITY,
  SEVERITY_NAMES,
  DAY_MS,
  // config
  defaultConfig,
  deepMerge,
  loadConfig,
  ensureConfig,
  isDisabled,
  // profile
  normPath,
  matchGlob,
  resolveProfileName,
  resolveProfile,
  // state / usage
  readState,
  writeState,
  epochToMs,
  normalizeStatuslineRateLimits,
  normalizeEndpoint,
  recordUsage,
  fetchUsageFromEndpoint,
  getUsage,
  // pacing / severity
  paceCap,
  usedInLastDays,
  severityFor,
  overallSeverity,
  worstBucket,
  // ack
  ackKey,
  isAcked,
  setAck,
  // format
  renderStatusline,
  summaryLine,
  warnText
};
