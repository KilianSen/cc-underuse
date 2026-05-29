---
description: Seed the cc-underuse config and wire its status line into ~/.claude/settings.json
allowed-tools: Bash(node:*)
---

Set up cc-underuse: seed the default config (if missing) and configure the status line.
Run the command below and show the user its output verbatim:

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/setup.js" "${CLAUDE_PLUGIN_ROOT}"`

Then remind the user to run `/reload` or restart Claude Code so the status line takes effect,
and that they can edit `~/.claude/cc-underuse/config.json` to customize profiles and thresholds.
