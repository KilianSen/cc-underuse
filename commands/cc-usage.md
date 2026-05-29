---
description: Show current Claude Code usage (5h + weekly) and the active cc-underuse profile
allowed-tools: Bash(node:*)
---

Run the cc-underuse usage report and show the user its output verbatim, with no extra commentary:

!`node "${CLAUDE_PLUGIN_ROOT}/scripts/usage-report.js"`
