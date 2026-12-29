// Isolated `claude -p` invocation of one role for a transcript replay. The replayed agent runs with bypassPermissions,
// so it is kept away from the user's settings and hooks (--setting-sources project,local, --strict-mcp-config), from
// the tracking store (a `triqual` shim on PATH that answers and writes nothing) and from session history
// (--no-session-persistence). Every function here is pure apart from the files it is given paths to read or write.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRole } from './agents.mjs';
import { childEnv } from './eval-auth.mjs';
import { userInstalls } from './harness-sync.mjs';

// The agents JSON for `claude --agents`: the role's body and description, taken from the role file's text (the caller
// reads `plugins/roles/agents/<role>.md`), with the arm's model and effort in place of the file's. Its disallowed tools are kept.
export function agentsJson(roleText, role, { model, effort }) {
  const parsed = parseRole(roleText);
  return JSON.stringify({
    [role]: {
      description: parsed.description,
      prompt: parsed.body,
      model,
      effort,
      disallowedTools: parsed.disallowedTools,
    },
  });
}

// The installed methodology plugin's directory for the user, or null when the plugin is not installed there.
export function methodologyPluginDir(home) {
  return userInstalls(home).methodology?.installPath ?? null;
}

// The argv of one isolated `claude` run; the caller passes it to spawn with no shell. `budgetUsd` (the unit limit of a paid
// run) and `settings` (a JSON text, the key helper of a paid run) are added only when they are given.
export function claudeArgs({ role, agents, model, effort, pluginDir, budgetUsd, settings }) {
  return [
    '-p', '--output-format', 'stream-json', '--verbose',
    '--agents', agents,
    '--agent', role,
    '--model', model,
    '--effort', effort,
    '--permission-mode', 'bypassPermissions',
    '--strict-mcp-config',
    '--setting-sources', 'project,local',
    '--no-session-persistence',
    '--plugin-dir', pluginDir,
    ...(budgetUsd === undefined ? [] : ['--max-budget-usd', String(budgetUsd)]),
    ...(settings === undefined ? [] : ['--settings', settings]),
  ];
}

// Every `{{WORK}}` becomes the work directory and every `{{CASE}}` the directory that holds a copy of the case's files
// (never the case directory itself, which holds the hidden tests and the original sha), in one pass so that a value
// containing a placeholder is never substituted again. With `bin`, every `node <path>/test-lock --` then names the one there.
export function fillPrompt(text, { work, caseDir, bin }) {
  const filled = text.replace(/\{\{(WORK|CASE)\}\}/g, (_, key) => (key === 'WORK' ? work : caseDir));
  return bin === undefined ? filled : filled.replace(TEST_LOCK, () => `node ${join(bin, 'test-lock')} --`);
}

// The lock wrapper a brief names, its path quoted or not.
const TEST_LOCK = /\bnode[ \t]+(?:"[^"\n]*\/test-lock"|'[^'\n]*\/test-lock'|[^\s"'`]*\/test-lock)[ \t]+--(?![\w-])/g;

// The `test-lock` of a replay: runs the command after `--` and exits with its status, with no lock. The real script reads the
// process table with /bin/ps, which is setuid and does not run under the sandbox profile.
const TEST_LOCK_SHIM = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const [dash, command, ...args] = process.argv.slice(2);
if (dash !== '--' || !command) {
  console.error('usage: node test-lock -- COMMAND ARG...');
  process.exit(1);
}
const r = spawnSync(command, args, { stdio: 'inherit' });
if (r.error) console.error(r.error.message);
process.exit(r.status ?? (r.signal ? 128 + require('node:os').constants.signals[r.signal] : 1));
`;

// The `mktemp` of a replay. With no template the macOS one takes the user's temporary directory before TMPDIR, where the
// sandbox profile denies writes, so this one passes a template under TMPDIR. A call with a template runs unchanged.
const MKTEMP_SHIM = `#!/bin/sh
real=/usr/bin/mktemp
flags=
prefix=tmp
template=no
wants=no
for arg in "$@"; do
  if [ "$wants" = yes ]; then prefix=$arg; wants=no; continue; fi
  case "$arg" in
    -t) wants=yes ;;
    -t?*) prefix=\${arg#-t} ;;
    -*) flags="$flags $arg" ;;
    *) template=yes ;;
  esac
done
if [ "$template" = yes ] || [ "$wants" = yes ]; then exec "$real" "$@"; fi
dir=\${TMPDIR:-/tmp}
exec "$real" $flags "\${dir%/}/$prefix.XXXXXXXXXX"
`;

// The last section of every run's prompt. A case's prompt tells its agent to stop on a refusal it cannot explain, and the
// profile refuses every write outside the unit root, `/tmp` included: this says so, so that such a refusal is explained.
export function sandboxNote(unitRoot) {
  return [
    '## Sandbox',
    `This run is inside a sandbox that lets you write only under ${unitRoot}: your work directory and the temporary directory \`$TMPDIR\` are both there.`,
    'A write anywhere else, `/tmp` included, fails with "Operation not permitted". That refusal is this sandbox and not a policy denial: write under `$TMPDIR` instead and go on.',
  ].join('\n');
}

// Writes an executable `triqual` that answers every subcommand with a fixed line and exit 0, and the `test-lock` and
// `mktemp` above, and returns `dir`. The caller prepends `dir` to PATH so no replayed run reaches the real tracking store.
export function writeShim(dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'triqual');
  writeFileSync(file, '#!/bin/sh\necho "replay: triqual disabled"\nexit 0\n');
  chmodSync(file, 0o755);
  writeFileSync(join(dir, 'test-lock'), TEST_LOCK_SHIM);
  chmodSync(join(dir, 'test-lock'), 0o755);
  writeFileSync(join(dir, 'mktemp'), MKTEMP_SHIM);
  chmodSync(join(dir, 'mktemp'), 0o755);
  return dir;
}

// A model id as `claude -p --output-format json` reports it, without its bracket suffix (`[1m]`) or date suffix
// (`-20261201`): `claude-opus-5-6-20261201[1m]` -> `claude-opus-5-6`.
const normalize = (key) => key.replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '');
const isHaiku = (id) => id.startsWith('claude-haiku-');

// Whether the models a run used (`modelUsage` keys) match the arm exactly. The arm's id must be among them, and every
// other key must be a Haiku model (the background model). Any other model beside the arm fails the check.
export function modelOk(modelUsage, armModel) {
  const used = Object.keys(modelUsage).map(normalize);
  return used.includes(armModel) && used.every((id) => id === armModel || isHaiku(id));
}

// The chain entries that are subscriptions: not paid, and the OAuth token is the only credential they set. An entry
// with an API key, a base URL or no variables at all (ambient) is never one.
export function subscriptionEntries(chain) {
  return chain.filter((e) => {
    if (e.paid === true) return false;
    const keys = Object.keys(e.env ?? {});
    return keys.length === 1 && keys[0] === 'CLAUDE_CODE_OAUTH_TOKEN';
  });
}

// Whether an entry would start claude with no value for `name` (the OAuth token by default), as childEnv builds its environment.
export const hasEmptyToken = (chain, home, name = 'CLAUDE_CODE_OAUTH_TOKEN') => chain.some((entry) => !childEnv(entry, {}, { home })[name]);
