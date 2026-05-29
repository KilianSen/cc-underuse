#!/usr/bin/env node
'use strict';

// Status line = data pump + renderer.
// Reads the Claude Code status-line stdin payload; if it carries rate_limits,
// it records them to the shared cache so the hooks can read them. Then prints a
// colored, compact usage bar. Never blocks on the network.

const lib = require('./lib.js');
const { readStdin } = require('./stdin.js');

(async () => {
  let cfg;
  try {
    cfg = lib.loadConfig();
  } catch (e) {
    cfg = lib.defaultConfig();
  }

  const data = await readStdin(800);

  let usage = null;
  if (data && data.rate_limits) {
    usage = lib.normalizeStatuslineRateLimits(data.rate_limits);
    if (usage) {
      try {
        lib.recordUsage(usage, cfg);
      } catch (e) {
        /* ignore */
      }
    }
  }
  if (!usage) usage = lib.readState().usage;

  const cwd = (data && (data.cwd || (data.workspace && data.workspace.current_dir))) || process.cwd();
  let name = '';
  let profile = null;
  if (!lib.isDisabled(cfg)) {
    const r = lib.resolveProfile(cfg, cwd);
    name = r.name;
    profile = r.profile;
  }

  process.stdout.write(lib.renderStatusline(usage, name, profile, cfg));
})();
