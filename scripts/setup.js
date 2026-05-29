#!/usr/bin/env node
'use strict';

// Backs the /cc-underuse-setup command. Seeds config.json (if absent) and wires
// the status line into ~/.claude/settings.json with an ABSOLUTE path (the status
// line is not a plugin-managed process, so ${CLAUDE_PLUGIN_ROOT} isn't substituted
// for it). The plugin root is passed as argv[2] by the command.

const fs = require('fs');
const os = require('os');
const path = require('path');
const lib = require('./lib.js');

const root = process.argv[2] || path.resolve(__dirname, '..');
const created = lib.ensureConfig();

const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
let settings = {};
try {
  settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
} catch (e) {
  settings = {};
}

const cmd = 'node "' + path.join(root, 'scripts', 'statusline.js') + '"';
const already = settings.statusLine && settings.statusLine.command === cmd;
const hadOther = settings.statusLine && settings.statusLine.command && !already;

settings.statusLine = { type: 'command', command: cmd, padding: 0 };
fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));

console.log(created ? 'Seeded config at ' + lib.CONFIG_PATH : 'Config already present at ' + lib.CONFIG_PATH);
if (already) console.log('Status line already pointed at cc-underuse.');
else if (hadOther) console.log('Replaced existing statusLine with cc-underuse. Previous command was overwritten.');
else console.log('Status line configured: ' + cmd);
console.log('Run /reload (or restart Claude Code) for the status line to take effect.');
