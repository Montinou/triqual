// Opens a draft pull request that changes the `effort:` of one role file, citing the slices report that justifies it.
// Everything runs in a temporary git worktree of origin's default branch, so the user's working tree is never touched; the
// worktree is removed in every outcome. `run(cmd, args, { cwd }) -> { status, stdout, stderr }` is injected (git and gh).
// It never merges. Files: plugins/roles/agents/<role>.md (in the temporary worktree only). node: built-ins only.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const roleFile = (role) => join('plugins', 'roles', 'agents', `${role}.md`);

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

// Branch, commit, push and open a draft PR for `role` effort from -> to. -> { branch, url } | { error } (step name and exit status only).
export function proposeEffort({ checkout, role, from, to, reportFile, rows, run, now }) {
  const step = (cmd, args, cwd) => {
    const r = run(cmd, args, { cwd });
    return r && r.status === 0 ? r : null;
  };
  const fail = (what, r) => ({ error: `${what} failed${r && r.status != null ? ` (exit ${r.status})` : ''}` });
  const sym = run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: checkout });
  const base = (sym && sym.status === 0 ? String(sym.stdout).trim().replace(/^origin\//, '') : '') || 'main';
  const branch = `eval-slices/${role}-effort-${to}-${stamp(now)}`;
  const title = `perf(roles): ${role} effort ${from} -> ${to}`;
  const tmp = mkdtempSync(join(tmpdir(), 'triqual-effort-'));
  try {
    const add = run('git', ['worktree', 'add', '-b', branch, tmp, `origin/${base}`], { cwd: checkout });
    if (!add || add.status !== 0) return fail('git worktree add', add);
    const file = join(tmp, roleFile(role));
    try {
      writeFileSync(file, setEffort(readFileSync(file, 'utf8'), to));
    } catch (err) {
      return { error: `role file: ${err.message}` };
    }
    if (!step('git', ['-C', tmp, 'commit', '-am', title], checkout)) return fail('git commit');
    if (!step('git', ['-C', tmp, 'push', '-u', 'origin', branch], checkout)) return fail('git push');
    const pr = step('gh', ['pr', 'create', '--draft', '--base', base, '--head', branch, '--title', title, '--body', prBody({ reportFile, rows })], checkout);
    if (!pr) return fail('gh pr create');
    return { branch, url: String(pr.stdout).trim().split('\n').pop() };
  } finally {
    try { run('git', ['worktree', 'remove', '--force', tmp], { cwd: checkout }); } catch { /* the temp dir is removed below */ }
    rmSync(tmp, { recursive: true, force: true });
  }
}
