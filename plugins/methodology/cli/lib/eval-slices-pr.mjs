// Opens a draft pull request that changes the `effort:` of one role file, citing the slices report that justifies it.
// Before anything is created it fetches origin's default branch and skips (`{ skipped }`) a change origin already has
// ("already applied") or a branch an earlier round pushed for it ("already proposed"), so a round never repeats a proposal.
// Everything runs in a temporary git worktree of origin's default branch, so the user's working tree is never touched; the
// worktree is removed in every outcome, and the local branch too when the push did not succeed. `run(cmd, args, { cwd }) ->
// { status, stdout, stderr }` is injected (git and gh). It never merges. Files: plugins/roles/agents/<role>.md (in the temporary worktree only). node: built-ins only.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const roleFile = (role) => join('plugins', 'roles', 'agents', `${role}.md`);

// The value of the frontmatter `effort:` line of `text`, or null when there is none.
function getEffort(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/.exec(text);
  const line = m && /^effort:[ \t]*([^\r\n]*)/m.exec(m[1]);
  return line ? line[1].trim() : null;
}

// `text` with the value of the frontmatter `effort:` line replaced by `effort`; throws when the frontmatter has none.
export function setEffort(text, effort) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/.exec(text);
  const line = m && /^(effort:[ \t]*)[^\r\n]*/m.exec(m[1]);
  if (!line) throw new Error('role file has no frontmatter effort line');
  const start = m[0].indexOf(m[1]) + line.index;
  return text.slice(0, start) + line[1] + effort + text.slice(start + line[0].length);
}

const num = (v, digits = 3) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : 'n/a');

// The pull request body: the report file and, per row, the numbers the decision used.
export function prBody({ reportFile, rows }) {
  const lines = [`Slices report: \`${reportFile}\``, '', 'Per row, the numbers the decision used:', ''];
  for (const r of rows) {
    const ci = Array.isArray(r.worseCI) ? `[${num(r.worseCI[0])}, ${num(r.worseCI[1])}]` : '[n/a]';
    const decision = r.decision ? `, decision ${r.decision}` : '';
    lines.push(`- \`${r.id}\`: pairs ${num(r.pairs, 0)}, worse ${num(r.worse)} ${ci}, floor ${num(r.floor)}, newDefect ${num(r.newDefect)}, usd/slice ${num(r.usdPerSlice, 4)}${decision}`);
  }
  return lines.join('\n') + '\n';
}

const stamp = (now) => new Date(typeof now === 'function' ? now() : now).toISOString().slice(0, 10).replace(/-/g, '');

// Branch, commit, push and open a draft PR for `role` effort from -> to. -> { branch, url } | { skipped } | { error } (step name and
// exit status only, never stderr text).
export function proposeEffort({ checkout, role, from, to, reportFile, rows, run, now }) {
  const at = (r) => (r && r.status != null ? r.status : 'none');
  const fail = (what, r) => ({ error: `${what} failed (exit ${at(r)})` });
  const ok = (r) => r && r.status === 0;
  const sym = run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: checkout });
  const base = (ok(sym) ? String(sym.stdout).trim().replace(/^origin\//, '') : '') || 'main';
  const fetched = run('git', ['fetch', 'origin', base], { cwd: checkout });
  if (!ok(fetched)) return fail('git fetch', fetched);
  const shown = run('git', ['show', `origin/${base}:plugins/roles/agents/${role}.md`], { cwd: checkout });
  if (!ok(shown)) return fail('git show', shown);
  if (getEffort(String(shown.stdout)) === to) return { skipped: 'already applied' };
  const remote = run('git', ['ls-remote', '--heads', 'origin', `eval-slices/${role}-effort-${to}-*`], { cwd: checkout });
  if (!ok(remote)) return fail('git ls-remote', remote);
  if (String(remote.stdout).trim() !== '') return { skipped: 'already proposed' };
  const branch = `eval-slices/${role}-effort-${to}-${stamp(now)}`;
  const title = `perf(roles): ${role} effort ${from} -> ${to}`;
  const tmp = mkdtempSync(join(tmpdir(), 'triqual-effort-'));
  let created = false;
  let pushed = false;
  try {
    const add = run('git', ['worktree', 'add', '-b', branch, tmp, `origin/${base}`], { cwd: checkout });
    if (!ok(add)) return fail('git worktree add', add);
    created = true;
    const file = join(tmp, roleFile(role));
    try {
      writeFileSync(file, setEffort(readFileSync(file, 'utf8'), to));
    } catch (err) {
      return { error: `role file: ${err.message}` };
    }
    const commit = run('git', ['-C', tmp, 'commit', '-am', title], { cwd: checkout });
    if (!ok(commit)) return fail('git commit', commit);
    const push = run('git', ['-C', tmp, 'push', '-u', 'origin', branch], { cwd: checkout });
    if (!ok(push)) return fail('git push', push);
    pushed = true;
    const pr = run('gh', ['pr', 'create', '--draft', '--base', base, '--head', branch, '--title', title, '--body', prBody({ reportFile, rows })], { cwd: checkout });
    if (!ok(pr)) return fail('gh pr create', pr);
    return { branch, url: String(pr.stdout).trim().split('\n').pop() };
  } finally {
    try { run('git', ['worktree', 'remove', '--force', tmp], { cwd: checkout }); } catch { /* the temp dir is removed below */ }
    rmSync(tmp, { recursive: true, force: true });
    try { run('git', ['worktree', 'prune'], { cwd: checkout }); } catch { /* nothing to prune */ }
    // A branch that never reached origin is ours alone: delete it so the next round can create it again.
    if (created && !pushed) try { run('git', ['branch', '-D', branch], { cwd: checkout }); } catch { /* left behind */ }
  }
}
