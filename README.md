# cc-underuse

A Claude Code plugin that enforces a **soft** quota on your subscription usage. It gives
ambient awareness of your **5-hour rolling window** and **weekly limit**, and gently
discourages burning through them — it never hard-blocks. It surfaces, nudges, and adds a
single speed-bump near the top.

It also supports **per-instance pacing profiles**: run one Claude Code instance for real
work unrestricted, and another for hobby tinkering on a strict *trailing/lagging budget*
so it backs off and leaves weekly headroom for the important instance. Because the weekly
counter is account-wide and shared, a low-priority instance self-throttles just by watching
the shared number — no cross-process coordination.

Pure Node.js, zero dependencies.

## How it works

| Surface | Behavior |
| --- | --- |
| **Status line** | Live `⚡5h 23% · 📅wk 41%` bar, colored green/yellow/red by severity. Also the **data pump** — it writes the latest numbers to a shared cache the hooks read. |
| **Session start** | Injects a usage summary (with reset times + active profile) so the session starts informed. |
| **Before each prompt** | At `warn` severity, adds a non-blocking note nudging Claude to be concise. At `confirm` severity, blocks the submission **once per window** (a speed-bump) — re-send to proceed. |

### Where the numbers come from (hybrid)

1. **Primary (documented, free):** the status-line stdin payload includes
   `rate_limits.{five_hour,seven_day}` (Pro/Max, after the first response). The status line
   writes these to the cache on every render.
2. **Fallback (only when the cache is missing/stale):** `GET /api/oauth/usage` using the
   token in `~/.claude/.credentials.json`. Any failure degrades silently to the last cached
   value.

## Install (from a clone)

Plugin commands are namespaced under the plugin name, so they are
`/cc-underuse:cc-usage` and `/cc-underuse:cc-underuse-setup`.

### Option A — `--plugin-dir` (recommended for a clone)

Loads the plugin straight from your checkout. Best for iteration, and the status-line path
stays stable (your clone, not the ephemeral plugin cache).

```sh
claude --plugin-dir /path/to/cc-underuse
```

To avoid passing the flag every time, wrap it in a shell alias/function.

### Option B — permanent install via the bundled marketplace

The repo ships a `.claude-plugin/marketplace.json` declaring itself as a single-plugin
marketplace, so it can be installed persistently:

```
/plugin marketplace add /path/to/cc-underuse
/plugin install cc-underuse@cc-underuse
```

> Caveat: a marketplace install copies the plugin into `~/.claude/plugins/cache/...`, and
> that path changes on every update. Because setup writes an **absolute** status-line path,
> re-run `/cc-underuse:cc-underuse-setup` after each plugin update. Option A avoids this.

### Then, with either option

1. Run **`/cc-underuse:cc-underuse-setup`**. It seeds `~/.claude/cc-underuse/config.json` and
   adds the status line to `~/.claude/settings.json`:
   ```json
   "statusLine": { "type": "command", "command": "node \"<plugin>/scripts/statusline.js\"", "padding": 0 }
   ```
   (An absolute path is used because the status line is not a plugin-managed process.)
2. Run `/reload` (or restart Claude Code) so the status line takes effect.

Use **`/cc-underuse:cc-usage`** any time to print current usage, the active profile, and
per-bucket severity.

## Profiles & assignment

Each instance resolves its profile in this order (first match wins):

1. `CC_UNDERUSE_PROFILE` env var — `$env:CC_UNDERUSE_PROFILE="hobby"; claude`
2. `<project>/.cc-underuse.json` → `{ "profile": "hobby" }`
3. `projects` glob map in config → `"C:/play/**": "hobby"`
4. `defaultProfile` in config

## Pacing models (`profiles.<name>.pace.mode`)

- **`none`** — no pacing (default for `coding`).
- **`lagging`** (default for `hobby`) — spreads the weekly limit as `dailyBudgetPct`
  (`100/7 ≈ 14.28`/day) and keeps your cumulative usage one `trailingDays` behind full
  pace: `cap = max(0, dayIndex − trailingDays) × dailyBudgetPct`. With `trailingDays: 1`,
  the cap is 14% on day 2, 29% on day 3, … 86% by day 7 — always a day of buffer.
- **`linear`** — even pace line plus `trailingDays` of slack (sprint then throttle).
- **`sliding`** — caps usage *within* the trailing window (burn-rate limit); uses the
  sampled usage history.

When usage reaches the pace cap it is treated as `confirm`; within `warnMarginPct` of it,
`warn`. Static `thresholds` and the optional `reserve` ceiling also apply — the worst wins.

## Configuration (`~/.claude/cc-underuse/config.json`)

```jsonc
{
  "enabled": true,
  "defaultProfile": "coding",
  "projects": { "C:/play/**": "hobby" },
  "cache": { "ttlSeconds": 60, "staleAfterSeconds": 600, "endpointFallback": true, "historyMax": 500 },
  "statusline": { "format": "⚡5h {five_hour}% · 📅wk {seven_day}%{pace}", "icons": true, "ascii": false, "showResets": false, "colors": true },
  "profiles": {
    "coding": {
      "priority": 1,
      "pace": { "mode": "none" },
      "thresholds": { "five_hour": { "caution": 50, "warn": 80, "confirm": 95 }, "seven_day": { "caution": 50, "warn": 85, "confirm": 95 } },
      "reactions": { "warn": { "enabled": true }, "confirm": { "enabled": true, "blockOncePerWindow": true }, "sessionSummary": true }
    },
    "hobby": {
      "priority": 9,
      "pace": { "mode": "lagging", "trailingDays": 1, "dailyBudgetPct": 14.285, "granularity": "day", "warnMarginPct": 10, "appliesTo": "seven_day" },
      "thresholds": { "five_hour": { "caution": 50, "warn": 70, "confirm": 85 }, "seven_day": { "caution": 40, "warn": 60, "confirm": 80 } },
      "reserve": { "seven_day_maxPct": null },
      "reactions": { "warn": { "enabled": true }, "confirm": { "enabled": true, "blockOncePerWindow": true }, "sessionSummary": true }
    }
  }
}
```

Status-line format tokens: `{five_hour}`, `{seven_day}`, `{pace}`. Set `statusline.ascii: true`
for a no-emoji bar. Per-project `.cc-underuse.json` may also carry an `overrides` object that
is deep-merged over the named profile.

### Environment variables

| Var | Effect |
| --- | --- |
| `CC_UNDERUSE_PROFILE` | Force this instance's profile. |
| `CC_UNDERUSE_DISABLE` | `1`/`true` → plugin no-ops (status line still shows raw usage). |
| `CC_UNDERUSE_CONFIG` | Path to an alternate config file. |
| `CC_UNDERUSE_DIR` | Override the whole data dir (config + state); used by tests. |

## Development

```sh
npm test   # node --test
```

## Out of scope

macOS-keychain credential fallback, OAuth token refresh, historical/cost dashboards
(use [ccusage](https://ccusage.com)), background push alerts.
