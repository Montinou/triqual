// `triqual eval slices capture [--role <R>]... [--bin <claude>]`: records the request template of each role's subagent dispatch.
// For every role it starts the loopback recorder (lib/eval-slices-recorder.mjs), spawns `claude -p` against it (the recorder
// is its API base, the key a dummy, so no request leaves the machine and no API cost is incurred), and stores the captured
// system prompt and tools as <evals>/slices/templates/<ccVersion>/<role>.json (lib/eval-slices-template.mjs, redacted).
// The child gets the credential-stripped environment of lib/eval-auth.mjs plus ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY=capture-dummy,
// CLAUDE_CONFIG_DIR and NO_PROXY/no_proxy extended with 127.0.0.1,localhost (so a proxied host cannot route the child around
// the loopback recorder), an empty temp directory as cwd and as config dir (both removed afterwards), and the roles plugin as
// --plugin-dir. Roles default to every *.md of the roles plugin's agents directory; a role body is its file without front matter.
// Prints `<role> <ccVersion> captured|missed` per role, then `captured <k> of <n>`; never prompt text, template content or a secret.
// Exit codes: 0 every role captured; 1 a role missed, no roles, or the claude version unreadable; 2 usage.
// node: built-ins only. main() is exported for tests and runs only when this file is the entry point.
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { childEnv } from './lib/eval-auth.mjs';
import { spawnCapture } from './lib/eval-judge.mjs';
import { evalsDir } from './lib/eval-paths.mjs';
import { startRecorder } from './lib/eval-slices-recorder.mjs';
import { buildTemplate, parseClaudeVersion, templateFile, writeTemplate } from './lib/eval-slices-template.mjs';
import { ROLE_NAME } from './lib/role-eval.mjs';

export const SUMMARY = 'capture the request template of each role dispatch (slices)';

const HERE = dirname(fileURLToPath(import.meta.url));
export const CAPTURE_TIMEOUT_MS = 120_000;
// The prompt of the main session: the recorder scripts the dispatch, so the wording only has to be a plain request.
const MAIN_PROMPT = 'Dispatch the requested subagent once with the Agent tool, then stop.';
const AGENT_PROMPT = 'Reply with the single word done.';
const DUMMY_KEY = 'capture-dummy';

const USAGE = [
  'usage:',
  '  triqual eval slices capture [--role <R>]... [--bin <claude>]',
  '      Records the request template (system prompt and tools) of the subagent dispatch of each role, through a loopback',
  '      recorder, with a dummy key: no API call is made. Roles default to every *.md of the roles plugin agents directory.',
  '      Writes <evals>/slices/templates/<claude version>/<role>.json. Prints `<role> <version> captured|missed` per role,',
  '      then `captured <k> of <n>`. --bin names the claude executable (default claude).',
  '      Exit 0 when every role is captured, 1 otherwise, 2 on a usage error.',
  '  triqual eval slices capture --help',
  '',
].join('\n');

// The value of NO_PROXY/no_proxy with the loopback hosts of the recorder added once (an existing entry is kept, in its place).
const LOOPBACK = ['127.0.0.1', 'localhost'];
const withLoopback = (value) => {
  const parts = typeof value === 'string' ? value.split(',').map((p) => p.trim()).filter((p) => p !== '') : [];
  return [...parts, ...LOOPBACK.filter((h) => !parts.includes(h))].join(',');
};

const clip = (s) => (s.length > 40 ? `${s.slice(0, 40)}...` : s);

function parseArgs(argv) {
  const roles = [];
  let bin = 'claude';
  for (let i = 0; i < argv.length; i += 1) {
    const m = /^--(role|bin)(?:=(.*))?$/s.exec(argv[i]);
    if (!m) return { error: `unknown argument ${clip(argv[i])}` };
    const value = m[2] ?? argv[++i];
    if (value === undefined || value === '' || (m[2] === undefined && value.startsWith('--'))) return { error: `--${m[1]} needs a value` };
    if (m[1] === 'bin') bin = value;
    else if (!roles.includes(value)) roles.push(value);
  }
  return { roles, bin };
}

// The role file without its front matter, trimmed.
const bodyOf = (text) => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();

const roleNames = (rolesDir) => {
  try {
    return readdirSync(rolesDir).filter((f) => f.endsWith('.md') && ROLE_NAME.test(f.slice(0, -3))).map((f) => f.slice(0, -3)).sort();
  } catch { return []; }
};

export async function main(argv, {
  env = process.env, home = homedir(), stdout = process.stdout, stderr = process.stderr, now = () => new Date(), spawn = spawnCapture,
  rolesDir = join(HERE, '..', '..', 'roles', 'agents'), captureTimeoutMs = CAPTURE_TIMEOUT_MS, tmp = tmpdir(),
} = {}) {
  const usage = (m) => { stderr.write(`triqual eval slices capture: ${m}\n${USAGE}`); return 2; };
  const fail = (m) => { stderr.write(`triqual eval slices capture: ${m}\n`); return 1; };
  if (argv.includes('--help') || argv.includes('-h')) { stdout.write(USAGE); return 0; }
  const { roles: asked, bin, error } = parseArgs(argv);
  if (error) return usage(error);
  const known = roleNames(rolesDir);
  for (const r of asked) {
    if (!ROLE_NAME.test(r)) return usage('--role is not a role name');
    if (!known.includes(r)) return usage(`--role ${clip(r)} is not a role of the roles plugin`);
  }
  const roles = asked.length > 0 ? asked : known;
  if (roles.length === 0) return fail('no roles to capture');

  const pluginDir = dirname(rolesDir);
  const base = childEnv({ name: 'capture', env: {} }, env);
  const evals = evalsDir(env, home);
  const work = mkdtempSync(join(tmp, 'slices-capture-'));
  const temp = () => mkdtempSync(join(work, 'd-'));
  try {
    let version = null;
    try {
      const out = await spawn(bin, ['--version'], { env: base, cwd: temp(), timeoutMs: captureTimeoutMs });
      version = parseClaudeVersion(String(out?.stdout ?? ''));
    } catch { /* an unstartable claude has no version */ }
    if (version === null) return fail('could not read the claude version');

    let captured = 0;
    for (const role of roles) {
      const roleBody = bodyOf(readFileSync(join(rolesDir, `${role}.md`), 'utf8'));
      const recorder = await startRecorder({ role, roleBody, agentPrompt: AGENT_PROMPT });
      try {
        const args = ['-p', MAIN_PROMPT, '--exclude-dynamic-system-prompt-sections', '--plugin-dir', pluginDir];
        const childEnvironment = {
          ...base, ANTHROPIC_BASE_URL: recorder.url, ANTHROPIC_API_KEY: DUMMY_KEY, CLAUDE_CONFIG_DIR: temp(),
          NO_PROXY: withLoopback(base.NO_PROXY), no_proxy: withLoopback(base.no_proxy),
        };
        try {
          await spawn(bin, args, { env: childEnvironment, cwd: temp(), timeoutMs: captureTimeoutMs, detached: true });
        } catch { /* a child that cannot run leaves the role missed */ }
        const got = recorder.captured();
        if (got) {
          writeTemplate(templateFile(evals, version, role), buildTemplate({ ccVersion: version, role, system: got.system, tools: got.tools, now }));
          captured += 1;
        }
        stdout.write(`${role} ${version} ${got ? 'captured' : 'missed'}\n`);
      } finally {
        await recorder.close();
      }
    }
    stdout.write(`captured ${captured} of ${roles.length}\n`);
    return captured === roles.length ? 0 : 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
