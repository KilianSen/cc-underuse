#!/usr/bin/env node
'use strict';

// SessionStart hook: seed config on first run, then print a usage summary into
// Claude's context so the session starts informed. Refreshes via the endpoint
// fallback when the cache is stale (e.g. before the first API response).

const lib = require('./lib.js');
const { readStdin } = require('./stdin.js');

(async () => {
  let cfg;
  try {
    cfg = lib.loadConfig();
  } catch (e) {
    process.exit(0);
  }
  try {
    lib.ensureConfig();
  } catch (e) {
    /* ignore */
  }
  if (lib.isDisabled(cfg)) process.exit(0);

  const data = await readStdin();
  const cwd = (data && (data.cwd || (data.workspace && data.workspace.current_dir))) || process.cwd();
  const { name, profile } = lib.resolveProfile(cfg, cwd);
  if (!profile) process.exit(0);

  const reactions = profile.reactions || {};
  if (reactions.sessionSummary === false) process.exit(0);

  const staleAfter = (cfg.cache && cfg.cache.staleAfterSeconds) || 600;
  const usage = await lib.getUsage(cfg, { allowFallback: true, maxAgeSeconds: staleAfter });
  if (!usage) process.exit(0);

  const summary = lib.summaryLine(usage, name, profile);
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'cc-underuse — ' + summary }
    })
  );
  process.exit(0);
})();
