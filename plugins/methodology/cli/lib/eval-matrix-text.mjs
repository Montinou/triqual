// Pure text rewriting for replay cases: test commands, work-path placeholders, prompts and commit references. No I/O except the injected exists().
// The shell-word helpers, bashWritesOf, taskOf and planOf live in eval-role-transcripts.mjs; bashWritesOf, taskOf and planOf are
// re-exported from here. Transcript commands are untrusted input: they are read as text and never run here. node: built-ins and the eval
// libraries only.
import { posix } from 'node:path';
import { secretName } from './eval-matrix-grade.mjs';
import { ENV_WORD, separatorLength, splitOutsideQuotes, unquote, withoutHeredocBodies, words } from './eval-role-transcripts.mjs';

export { bashWritesOf, taskOf, planOf } from './eval-role-transcripts.mjs';

export const TEST_RUNNERS = ['node --test', 'npm test', 'npm run test', 'pnpm test', 'yarn test', 'bun test', 'vitest', 'jest', 'pytest', 'go test', 'cargo test'];

// Command substitution, backticks and redirections in the kept runner segment; fd duplications (2>&1) are allowed.
const UNSAFE_RUNNER = /`|\$\(|[<>]/;
const FD_DUP = /\d*>&\d+/g;
const SHELLS = new Set(['sh', 'bash', 'zsh']);
const SAFE_DIR = /^[\w@+./-]+$/;
const SEG = '\\.?[\\w@+-](?:[\\w@+.-]*[\\w@+-])?';
// An absolute path token; the lookbehind keeps it from starting inside a relative path or after a {{PLACEHOLDER}}.
const ABS_PATH = new RegExp(`(?<![\\w@+./}-])\\/(?:${SEG}\\/)*${SEG}`, 'g');
const WORK_PATH = new RegExp(`\\{\\{WORK\\}\\}((?:\\/${SEG})+)`, 'g');
// A URL that carries user information.
const URL_WITH_USER = /[a-z][\w+.-]*:\/\/[^/?#\s]*@/i;
const COMMIT_SHA = /\[[^\]\s]+(?: \([^)]*\))? ([0-9a-f]{7,40})\]/;

const isRunner = (text) => TEST_RUNNERS.some((runner) => text === runner || text.startsWith(`${runner} `));

// What a pnpm command runs once its workspace filters are passed (`--filter <package>`, `-F <package>`, `--filter=<package>`,
// any number of them): the script and its arguments. Null when the text is no pnpm command.
function pnpmTask(text) {
  const ws = words(text);
  if (ws[0]?.raw !== 'pnpm') return null;
  let i = 1;
  for (;;) {
    const w = ws[i]?.raw;
    if (w === '--filter' || w === '-F') i += 2;
    else if (w?.startsWith('--filter=')) i += 1;
    else break;
  }
  return ws[i] ? text.slice(ws[i].start) : '';
}

// True when the text starts with a test runner: one of TEST_RUNNERS, or pnpm asked for `test`, or for a runner through `exec`,
// in the workspace packages its filters name.
function startsWithRunner(text) {
  const rest = text.trim();
  if (isRunner(rest)) return true;
  const task = pnpmTask(rest);
  if (task === null) return false;
  return isRunner(`pnpm ${task}`) || (/^exec\s/.test(task) && isRunner(task.replace(/^exec\s+/, '')));
}

// Whether an env prefix word carries a credential. A command with one is not taken: the case would store it and a run use it.
const carriesCredential = (word) => ENV_WORD.test(word)
  && (secretName(word.slice(0, word.indexOf('='))) || URL_WITH_USER.test(word));

// The runner of one segment: its env prefix and the runner command, with a test-lock wrapper, a `timeout N` prefix and an
// `sh -c '<command>'` wrapper removed. Null when the segment holds no runner or a prefix carries a credential. `cd` is the
// directory of an inner `cd`.
function runnerOf(segment, workDirs) {
  const ws = words(segment);
  const env = [];
  let i = 0;
  for (;;) {
    const w = ws[i]?.raw;
    if (w === 'env' || (w !== undefined && ENV_WORD.test(w))) { env.push(w); i += 1; continue; }
    if (w === 'timeout' && /^\d+[smhd]?$/.test(ws[i + 1]?.raw ?? '')) { i += 2; continue; }
    break;
  }
  if (env.some(carriesCredential)) return null;
  const tail = ws[i] ? segment.slice(ws[i].start) : '';
  const withEnv = (runner) => (runner === null ? null : { ...runner, runner: [...env, runner.runner].join(' ') });
  const [head, second, third] = [ws[i]?.raw, ws[i + 1]?.raw, ws[i + 2]?.raw];
  if (head === 'node' && /(^|\/)test-lock$/.test(second ?? '') && third === '--') return withEnv(runnerOf(segment.slice(ws[i + 3]?.start ?? segment.length), workDirs));
  if (SHELLS.has(head) && second === '-c' && ws.length === i + 3) return withEnv(commandRunner(unquote(third), workDirs));
  return startsWithRunner(tail) ? { runner: [...env, tail].join(' '), cd: null } : null;
}

// What a `cd` segment keeps: false when the segment is no cd; null when the cd is dropped (not strictly below a work dir);
// the directory when kept; undefined when a directory below a work dir has characters a command cannot carry safely.
function cdTarget(segment, workDirs) {
  const ws = words(segment);
  if (ws[0]?.raw !== 'cd' || ws.length !== 2) return false;
  const dir = posix.normalize(unquote(ws[1].raw)).replace(/(.)\/$/, '$1');
  if (!posix.isAbsolute(dir) || !workDirs.some((w) => dir.startsWith(`${w.replace(/\/$/, '')}/`))) return null;
  return SAFE_DIR.test(dir) ? dir : undefined;
}

// The first runner of a compound command and the kept `cd` before it. Null when there is none or a kept cd is unsafe. The text
// of a here-document is no command: a line of it that starts with a runner's name is not taken.
function commandRunner(whole, workDirs) {
  const command = withoutHeredocBodies(whole);
  let cd = null;
  for (const segment of splitOutsideQuotes(command, (i) => separatorLength(command, i))) {
    const target = cdTarget(segment, workDirs);
    if (target === undefined) return null;
    if (target !== false) { cd = target; continue; }
    const found = runnerOf(segment, workDirs);
    if (found !== null) return { runner: found.runner, cd: found.cd ?? cd };
  }
  return null;
}

// The runner segment of a command with its env prefix; test-lock, `timeout N` and `sh -c` wrappers are removed first, and the
// `cd <dir> &&` before it stays when <dir> is below one of the work dirs. Null when none, or when that segment substitutes or redirects.
export function unwrapTestCommand(command, workDirs = []) {
  const found = commandRunner(String(command), workDirs.filter(Boolean));
  if (found === null || UNSAFE_RUNNER.test(found.runner.replace(FD_DUP, ''))) return null;
  return found.cd ? `cd ${found.cd} && ${found.runner}` : found.runner;
}

// The unwrapped command of the last successful bash whose unwrapped form is a test runner. Null when none.
export function testCommandOf(bashes, workDirs = []) {
  return bashes.filter((b) => b.ok).map((b) => unwrapTestCommand(b.command, workDirs)).filter((c) => c !== null).at(-1) ?? null;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Every absolute path under a work dir (longest dir first) becomes {{WORK}}/<rest>; the dir itself becomes {{WORK}}.
export function rewriteWorkPaths(text, workDirs) {
  const dirs = [...workDirs].filter(Boolean).sort((a, b) => b.length - a.length);
  if (dirs.length === 0) return text;
  const re = new RegExp(`(?<![\\w@+./-])(?:${dirs.map(escapeRe).join('|')})(?![\\w@+-]|\\.[\\w@+-])`, 'g');
  return text.replace(re, '{{WORK}}');
}

// The .md files a rewritten prompt names as {{WORK}} paths, relative to the repository.
export function briefPaths(prompt) {
  return [...new Set([...prompt.matchAll(WORK_PATH)].map((m) => m[1].slice(1)).filter((p) => p.endsWith('.md')))];
}

// The absolute .md paths a prompt names; a {{WORK}} or {{CASE}} path is not one.
export const mdPathsOf = (prompt) => [...prompt.matchAll(ABS_PATH)].map((m) => m[0]).filter((p) => p.endsWith('.md'));

// Maps report paths to {{WORK}}/replay-report.md, recovers .md briefs from their whole read, and flags the rest as lost; the work
// paths are rewritten last, so a brief under a work dir is judged by its real path. A .md path is lost when `excluded(p)` holds,
// or when it is outside the work dirs and `foreign(p)` holds: it belongs to another checkout.
// A path under a work dir exists in a clone only when it is tracked at the base commit (tracked(p)). A brief outside the work
// dirs that exists is recovered from the transcript's read when there is one; without one it is kept only when `readable(p)` (a
// file the replay sandbox opens as it is; the sandbox opens only the installed methodology plugin directory), else lost. A brief
// that does not exist is recovered from a read.
export function rewritePrompt(prompt, {
  workDirs, reads, exists, tracked = exists, excluded = () => false, readable = () => false, foreign = () => false,
}) {
  const dirs = workDirs.filter(Boolean).map((d) => d.replace(/(.)\/$/, '$1'));
  const underWork = (p) => dirs.some((d) => p === d || p.startsWith(`${d}/`));
  const files = new Map();
  const names = new Set();
  let lost = false;
  const text = prompt.replace(ABS_PATH, (p) => {
    if (posix.basename(p).endsWith('report.md')) return '{{WORK}}/replay-report.md';
    if (!p.endsWith('.md')) return p;
    if (excluded(p) || (!underWork(p) && foreign(p))) {
      lost = true;
      return p;
    }
    if (underWork(p) && tracked(p)) return p;
    const read = reads.find((r) => r.path === p);
    if (!read) {
      if (!underWork(p) && exists(p) && readable(p)) return p;
      lost = true;
      return p;
    }
    if (!files.has(p)) {
      // Case files are stored by name: another path with a used basename gets a numeric prefix. Names are compared without case,
      // because a case-insensitive disk (macOS) would hold only one of T7.md and t7.md.
      let name = posix.basename(p);
      for (let n = 2; names.has(name.toLowerCase()); n += 1) name = `${n}-${posix.basename(p)}`;
      names.add(name.toLowerCase());
      files.set(p, { name, content: rewriteWorkPaths(read.content, workDirs) });
    }
    return `{{CASE}}/files/${files.get(p).name}`;
  });
  return { prompt: rewriteWorkPaths(text, workDirs), files: [...files.values()], lost };
}

// The harness replaces a long Bash output with a preview behind one of these markers (never a whole file).
const TRUNCATED_OUTPUT = /<persisted-output>|^Output too large|\.\.\. \[\d+ (?:characters|chars|lines) truncated\] \.\.\./m;
const UNSAFE_PATH = /[*?[\]$`~{}!<>]/;

// A path a command names, absolute: null for a glob, a variable or a redirection, and for a relative one with no known directory.
function namedPath(path, base) {
  if (UNSAFE_PATH.test(path)) return null;
  if (posix.isAbsolute(path)) return posix.normalize(path);
  return typeof base === 'string' && posix.isAbsolute(base) ? posix.resolve(base, path) : null;
}

// The path a command prints whole: `cat <path>`, optionally after `cd <dir> &&`. Both may be relative (to dir, to cwd). Null for
// anything else: options, several files, a pipe, a redirection, a glob or a variable.
function catPath(command, cwd) {
  const segments = splitOutsideQuotes(command, (i) => separatorLength(command, i));
  if (segments.length === 0 || segments.length > 2) return null;
  let dir = cwd;
  if (segments.length === 2) {
    const cd = words(segments[0]);
    if (cd.length !== 2 || cd[0].raw !== 'cd') return null;
    dir = namedPath(unquote(cd[1].raw), cwd);
  }
  const cat = words(segments.at(-1));
  if (cat.length !== 2 || cat[0].raw !== 'cat' || cat[1].raw.startsWith('-')) return null;
  return namedPath(unquote(cat[1].raw), dir);
}

const SEQUENCE_JOINS = new Set([';', '&&', '\n']);
const ECHO_OPTION = /^-[neE]*$/;
const UNSAFE_ECHO = /[*?[\]$`~{}!<>\\'"]/;
// What a shell may not print as written when the word is not quoted: a comment from a `#` on, zsh's `=command`, a group or a glob.
const UNSAFE_BARE_ECHO = /^=|[#()^]/;

// The files a command prints one after another with a line between them: `cat <path>`, then `echo <text>` and `cat <path>` once
// or more, joined by `;`, `&&` or a newline, or all joined by `&&` after `cd <dir>` (any other join would let the files be read
// from another directory when the cd fails). Returns { files: [{ path, operand }], lines } with the echoed lines in order, or
// null for anything else. An echoed text is literal: no option, expansion, comment, escape or redirection.
function catSequence(command, cwd) {
  const joins = [];
  const segments = splitOutsideQuotes(command, (i) => {
    const length = separatorLength(command, i);
    if (length > 0) joins.push(command.slice(i, i + length));
    return length;
  }).map(words);
  if (!joins.every((join) => SEQUENCE_JOINS.has(join))) return null;
  let dir = cwd;
  if (segments[0]?.[0].raw === 'cd') {
    const cd = segments.shift();
    // Only `&&` all the way stops the rest when the cd fails: after a `;` or a newline it runs from another directory, and the
    // command still succeeds.
    if (cd.length !== 2 || joins.some((join) => join !== '&&')) return null;
    dir = namedPath(unquote(cd[1].raw), cwd);
  }
  if (segments.length < 3 || segments.length % 2 === 0) return null;
  const files = [];
  const lines = [];
  for (const [i, [head, ...rest]] of segments.entries()) {
    const args = rest.map((word) => unquote(word.raw));
    if (i % 2 === 0) {
      if (head.raw !== 'cat' || args.length !== 1 || rest[0].raw.startsWith('-')) return null;
      const path = namedPath(args[0], dir);
      if (path === null) return null;
      files.push({ path, operand: args[0] });
    } else {
      const line = args.join(' ');
      if (head.raw !== 'echo' || line.trim() === '' || ECHO_OPTION.test(args[0]) || args.some((arg) => UNSAFE_ECHO.test(arg))
        || rest.some((word) => !/^["']/.test(word.raw) && UNSAFE_BARE_ECHO.test(word.raw))) return null;
      lines.push(line);
    }
  }
  return { files, lines };
}

// The text of each file of a sequence, cut out of the command's output, or null when the output does not split in exactly one
// way: each echoed text is a whole line of it as many times as it was echoed, in the order of the command, and no cat reported a
// failure (joined by `;`, a failed cat does not fail the command, and its message would read as file text).
function splitSequence(output, { files, lines }) {
  const printed = output.split('\n');
  const count = (list, value) => list.filter((item) => item === value).length;
  if (lines.some((line) => count(printed, line) !== count(lines, line))) return null;
  // A file that does not end in a newline has the echoed line glued to its last one, and a line of a file equal to the echoed
  // text would then be counted in its place: a printed line that ends with an echoed text and is none of them leaves two readings.
  if (printed.some((text) => !lines.includes(text) && lines.some((line) => text.endsWith(line)))) return null;
  if (files.some(({ operand }) => printed.some((line) => line.startsWith(`cat: ${operand}: `)))) return null;
  const texts = [];
  let from = 0;
  for (const line of lines) {
    const at = printed.indexOf(line, from);
    if (at < 0) return null;
    texts.push(printed.slice(from, at).map((text) => `${text}\n`).join(''));
    from = at + 1;
  }
  return [...texts, printed.slice(from).join('\n')];
}

// The files the agent printed whole with `cat`: { path, content } of each file of a successful, untruncated call that printed one
// file, or several with an echoed line between them. A file in the call's `ownFiles`, which the dispatch had written before, is
// not one it was given, and neither is a file of several for which nothing was printed (empty, or a cat that failed in silence).
export function catReadsOf(bashes) {
  const reads = [];
  for (const b of bashes) {
    if (!b.ok || typeof b.output !== 'string' || b.output === '' || TRUNCATED_OUTPUT.test(b.output)) continue;
    const given = (path) => !b.ownFiles?.includes(path);
    const path = catPath(b.command, b.cwd);
    if (path !== null) {
      if (given(path)) reads.push({ path, content: b.output });
      continue;
    }
    const sequence = catSequence(b.command, b.cwd);
    const texts = sequence === null ? null : splitSequence(b.output, sequence);
    if (texts === null) continue;
    for (const [i, file] of sequence.files.entries()) {
      if (texts[i] !== '' && given(file.path)) reads.push({ path: file.path, content: texts[i] });
    }
  }
  return reads;
}

// A `git commit` call: `git`, any global options (-C <dir>, -c k=v, --no-pager...), `commit`; at the start of a command or after a separator.
const COMMIT_CALL = /(?:^|[;&|(]\s*|\n\s*)git(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--[\w-]+(?:=\S+)?))*\s+commit\b/g;
const MESSAGE_FLAG = /(?:^|\s)(?:-[a-zA-Z]*m|--message)(?:\s+|=)/;
const FILE_FLAG = /(?:^|\s)(?:-F|--file)(?:\s+|=)(\S+)/;
const HEREDOC_SUBSTITUTION = /^"?\$\(\s*cat\s*<<-?\s*['"]?(\w+)['"]?[^\n]*\n/;
const COMMIT_SHAS = new RegExp(COMMIT_SHA.source, 'g');

const firstLine = (text) => text.split('\n').map((l) => l.trim()).find(Boolean) ?? null;

// The message value that starts at `text`: a quoted string, a `$(cat <<EOF ... EOF)` substitution, or a bare word.
function messageValue(text) {
  const heredoc = HEREDOC_SUBSTITUTION.exec(text);
  if (heredoc) return firstLine(text.slice(heredoc[0].length));
  const quote = text[0];
  if (quote === '"' || quote === "'") {
    for (let i = 1; i < text.length; i += 1) {
      if (quote === '"' && text[i] === '\\') i += 1;
      else if (text[i] === quote) return firstLine(text.slice(1, i).replace(/\\(["\\$`])/g, '$1'));
    }
    return null;
  }
  return /^\S+/.exec(text)?.[0] ?? null;
}

// The subject of the commit call whose arguments are `args`: the first line of the message `-F -` reads from the heredoc that
// follows, else its first -m value, else the first line of the heredoc a command of the dispatch wrote to the -F file. Null when unknown.
function subjectOf(args, commands) {
  const nl = args.indexOf('\n');
  const file = FILE_FLAG.exec(nl >= 0 ? args.slice(0, nl) : args);
  if (file?.[1] === '-') return nl >= 0 ? firstLine(args.slice(nl + 1)) : null;
  const message = MESSAGE_FLAG.exec(args);
  if (message) return messageValue(args.slice(message.index + message[0].length));
  if (!file) return null;
  const path = file[1].replace(/^["']|["']$/g, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const writer = new RegExp(`>\\s*["']?${path}["']?\\s*<<-?\\s*['"]?(\\w+)['"]?[^\\n]*\\n`);
  for (const command of commands) {
    const written = writer.exec(command);
    if (written) return firstLine(command.slice(written.index + written[0].length));
  }
  return null;
}

// Per successful `git commit` command: the shas the commit's own output prints (`[branch abc1234] msg`), else the subject of the
// commit's message. A sha another command echoed (`git rev-parse HEAD`) is never taken: it may name another commit.
export function commitRefsOf(bashes) {
  const refs = [];
  const commands = bashes.filter((b) => b.ok).map((b) => b.command);
  for (const b of bashes) {
    if (!b.ok) continue;
    const calls = [...b.command.matchAll(COMMIT_CALL)];
    if (calls.length === 0) continue;
    const printed = [...(b.output ?? '').matchAll(COMMIT_SHAS)].map((m) => ({ sha: m[1] }));
    if (printed.length > 0) {
      refs.push(...printed);
      continue;
    }
    calls.forEach((call, n) => {
      const from = call.index + call[0].length;
      const subject = subjectOf(b.command.slice(from, calls[n + 1]?.index ?? b.command.length), commands);
      if (subject !== null) refs.push({ subject });
    });
  }
  return refs;
}

// The absolute directories the commands `cd` or `git -C` into, in first-use order. A directory the transcript's cwd never named
// (an agent's cwd is reset between commands) is still where the work happened.
const DIR_ARG = /(?:^|[;&|(]\s*|\n\s*)(?:cd|git\s+-C)\s+("[^"\n]+"|'[^'\n]+'|[^\s;&|)"']+)/g;
export function dirsOf(bashes) {
  const dirs = new Set();
  for (const b of bashes) {
    for (const m of b.command.matchAll(DIR_ARG)) {
      const dir = unquote(m[1]);
      if (posix.isAbsolute(dir)) dirs.add(dir.replace(/(.)\/$/, '$1'));
    }
  }
  return [...dirs];
}

// The directories the successful `git commit` calls ran in, in first-use order: its `git -C` target, else the last `cd` before it in
// the same command, else the cwd of the bash call. A relative directory is resolved against that cwd. One entry is null when the
// text of a command does not give a commit's directory in full, so that it counts as held by no repository.
const CD_ARG = /(?:^|[;&|(]\s*|\n\s*)cd\s+("[^"\n]+"|'[^'\n]+'|[^\s;&|)"']+)/g;
// pushd, popd and a `cd` with no argument: each moves to a directory the command does not name.
const HIDDEN_CD = /(?:^|[;&|(]\s*|\n\s*)(?:(?:pushd|popd)\b|cd[ \t]*(?=$|[;&|)\n]))/;

// The directory of one commit call, `before` being its command up to it: absolute, null when not given in full, or undefined
// when nothing names one and the cwd is unknown.
function commitDirOf(call, before, cwd) {
  if (/\s--git-dir\b/.test(call)) return null;
  const named = [...call.matchAll(/(?:^|\s)-C\s+("[^"]*"|'[^']*'|\S+)/g)].map((m) => unquote(m[1]));
  if (named.length > 1 || (named.length === 0 && HIDDEN_CD.test(before))) return null;
  const cds = [...before.matchAll(CD_ARG)].map((m) => unquote(m[1]));
  const dir = named[0] ?? cds.at(-1);
  if (dir === undefined) return cwd ?? undefined;
  if (UNSAFE_PATH.test(dir) || dir.startsWith('-')) return null;
  if (posix.isAbsolute(dir)) return posix.normalize(dir).replace(/(.)\/$/, '$1');
  // A relative path resolves against the cwd only when nothing in the command moved before it.
  const moved = named.length > 0 ? cds.length > 0 || HIDDEN_CD.test(before) : cds.length > 1;
  return moved || cwd === null ? null : posix.resolve(cwd, dir);
}

export function commitDirsOf(bashes) {
  const dirs = new Set();
  for (const b of bashes) {
    if (!b.ok) continue;
    const cwd = typeof b.cwd === 'string' && posix.isAbsolute(b.cwd) ? b.cwd : null;
    for (const call of b.command.matchAll(COMMIT_CALL)) {
      const dir = commitDirOf(call[0], b.command.slice(0, call.index), cwd);
      if (dir !== undefined) dirs.add(dir);
    }
  }
  return [...dirs];
}
