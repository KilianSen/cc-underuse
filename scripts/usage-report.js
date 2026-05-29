#!/usr/bin/env node
'use strict';

// Backs the /cc-usage command. Prints current usage, active profile, per-bucket
// severity, and (if paced) the current cap.

const lib = require('./lib.js');

(async () => {
  const cfg = lib.loadConfig();
  const { name, profile } = lib.resolveProfile(cfg, process.cwd());
  const usage = await lib.getUsage(cfg, { allowFallback: true, maxAgeSeconds: 30 });
  const now = Date.now();

  console.log(lib.summaryLine(usage, name, profile || {}, now));
  if (usage && profile) {
    for (const k of lib.BUCKETS) {
      if (usage[k]) {
        console.log('  ' + k + ': ' + Math.round(usage[k].pct) + '%  severity=' + lib.severityFor(profile, k, usage, now));
      }
    }
  }
  if (lib.isDisabled(cfg)) console.log('  (cc-underuse is currently disabled)');
  if (!profile) console.log("  (profile '" + name + "' is not defined in config.json)");
})();
