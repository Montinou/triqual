// `triqual eval matrix screen --role <R>`: screens the role's replay cases (cli/lib/eval-matrix-screen.mjs) and prints counts
// and case ids. node: built-ins only. main() is exported for tests and runs only when this file is the entry point.
import { realpathSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { pathToFileURL } from 'node:url';
import { authPath, loadChain } from './lib/eval-auth.mjs';
import { loadReplayRepos, replayReposPath } from './lib/eval-matrix-repos.mjs';
import { screenCases } from './lib/eval-matrix-screen.mjs';
import { evalsDir } from './lib/eval-paths.mjs';

export const SUMMARY = 'check the replay cases of a role and whether each brief states what its tests check';

const USAGE = [
  'usage: triqual eval matrix screen --role <R>',
  '      Checks every case of the role that has not passed: the original solution must pass the hidden tests and the',
  '      untouched base must fail them, both under sandbox-exec (required). Then claude-fable-5-2, on a subscription entry',
  '      of the eval-auth chain (a paid one is never used), says whether each checked case without `fair` is fair.',
  '      The repositories are those of ~/.config/triqual/replay-repos.json. Its `exclude` entries are literal paths, and',
  '      one that is mistyped or differs in case matches nothing. Output is counts and case ids.',
  '',
].join('\n');

// `home` is what the sandbox profile denies: the account's home, not $HOME, or the stored preferences stay readable.
export async function main(argv, {
  env = process.env, home = userInfo().homedir, stdout = process.stdout, stderr = process.stderr, spawn, sandbox,
} = {}) {
  if (argv.includes('--help') || argv.includes('-h')) { stdout.write(USAGE); return 0; }
  const [flag, value, ...extra] = argv.flatMap((a) => (a.startsWith('--role=') ? ['--role', a.slice('--role='.length)] : [a]));
  if (flag !== '--role' || !value || value.startsWith('--') || extra.length > 0) {
    stderr.write(`triqual eval matrix screen: --role <R> is the only argument\n${USAGE}`);
    return 2;
  }
  const configHome = env.HOME || homedir();
  try {
    const out = await screenCases({
      role: value, evals: evalsDir(env, configHome), repos: loadReplayRepos(replayReposPath(env, configHome)),
      chain: loadChain(authPath(env, configHome)), env, home, spawn, sandbox,
    });
    for (const [name, ids] of Object.entries(out)) {
      stdout.write(`${name} ${ids.length}${ids.length > 0 ? `: ${ids.join(', ')}` : ''}\n`);
    }
    return 0;
  } catch (err) {
    stderr.write(`triqual eval matrix screen: ${err.message}\n`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
