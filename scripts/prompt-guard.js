#!/usr/bin/env node
'use strict';

// UserPromptSubmit hook: soft enforcement.
//   - confirm severity -> one-time speed-bump per window (exit 2, blocks once)
//   - warn severity    -> non-blocking context note (exit 0)
// Anything else / disabled / no data -> silent exit 0 (never gets in the way).

const lib = require('./lib.js');
const { readStdin } = require('./stdin.js');

(async () => {
  let cfg;
  try {
    cfg = lib.loadConfig();
  } catch (e) {
    process.exit(0);
  }
  if (lib.isDisabled(cfg)) process.exit(0);

  const data = await readStdin();
  const cwd = (data && (data.cwd || (data.workspace && data.workspace.current_dir))) || process.cwd();
  const { name, profile } = lib.resolveProfile(cfg, cwd);
  if (!profile) process.exit(0);

  const usage = await lib.getUsage(cfg, { allowFallback: true });
  if (!usage) process.exit(0);

  const now = Date.now();
  const worst = lib.overallSeverity(profile, usage, now);
  const reactions = profile.reactions || {};

  // Confirm: block once per window unless already acknowledged.
  if (worst === 'confirm' && reactions.confirm && reactions.confirm.enabled !== false) {
    const bucket = lib.worstBucket(profile, usage, now);
    const blockOnce = reactions.confirm.blockOncePerWindow !== false;
    if (!blockOnce || !lib.isAcked(name, bucket, usage)) {
      if (blockOnce) lib.setAck(name, bucket, usage);
      process.stderr.write(lib.warnText(profile, name, usage, now, true));
      process.exit(2);
    }
    // already acknowledged -> fall through to the warn note below
  }

  // Warn (or acknowledged confirm): non-blocking context nudge.
  if ((worst === 'warn' || worst === 'confirm') && reactions.warn && reactions.warn.enabled !== false) {
    const note = lib.warnText(profile, name, usage, now, false);
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: '[cc-underuse] ' + note }
      })
    );
    process.exit(0);
  }

  process.exit(0);
})();
