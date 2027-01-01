// pnpm docs:check
//
// Checks that docs/codebase-map.html still matches the code. A map that names a
// function that was renamed or moved is quietly wrong, which is worse than no
// map, so this fails loudly instead. Same idea as the evals: check the doc
// against the repo, not against memory.
//
// What it checks:
//   1. Every file path the page mentions exists (short forms like
//      "ai/chat.ts" match the end of a real path, "tools/*.ts" matches a glob).
//   2. Every function or constant the page ties to a file is in that file.
//   3. Every bold name in the journey exists somewhere in the source.
//   4. Every pnpm command on the page is a real script.
//   5. The counts it quotes (questions, transactions) match the data.
//
// It does not check the prose is still true. That is what the end-of-milestone
// reread is for; this only catches the names drifting.
//
// No dependencies: plain Node. The page keeps its data in JS arrays and hands
// them over as window.codebaseMap, so we run that script here with a fake
// `document` instead of scraping HTML.

/* global process, console -- Node globals; the root ESLint config has no Node preset */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';

const ROOT = resolve(import.meta.dirname, '..');
// Optional argument: another copy of the page (used to test this check).
const MAP = process.argv[2] ?? 'docs/codebase-map.html';
const html = readFileSync(resolve(ROOT, MAP), 'utf8');
const problems = [];
let namesChecked = 0;

// --- 1. Load the page's data -------------------------------------------------

const dataScript = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map((m) => m[1])
  .find((s) => s.includes('window.codebaseMap'));
if (!dataScript) {
  console.error(`${MAP}: no script sets window.codebaseMap; cannot check it.`);
  process.exit(1);
}

// Just enough DOM for the page's script to run: it only sets innerHTML and adds
// one click listener.
const fakeElement = () => ({ innerHTML: '', addEventListener() {} });
const sandbox = {
  window: {},
  document: { getElementById: fakeElement, querySelector: fakeElement },
  navigator: {},
  setTimeout() {},
};
vm.runInNewContext(dataScript, sandbox);
const { S, J, F, G, L, K } = sandbox.window.codebaseMap;

// --- Repo helpers --------------------------------------------------------------

// Tracked files plus new ones not yet committed (but not ignored ones such as
// node_modules).
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
  cwd: ROOT,
  encoding: 'utf8',
})
  .split('\n')
  .filter((f) => f && existsSync(resolve(ROOT, f)));

const sourceFiles = files.filter(
  (f) => /^(apps|server|packages)\//.test(f) && /\.(ts|tsx)$/.test(f),
);
const contents = new Map();
const read = (f) => {
  if (!contents.has(f)) contents.set(f, readFileSync(resolve(ROOT, f), 'utf8'));
  return contents.get(f);
};

// A path ending in .ts, .tsx, .json, .md or .mjs, optionally with folders and a
// `*` for "any file here".
const PATH_RE = /(?:[\w@.-]+\/)*[\w.*-]+\.(?:tsx?|json|md|mjs)\b/g;
const IDENT_RE = /[A-Za-z_$][\w$]*/g;

// "ai/chat.ts" -> server/src/ai/chat.ts. A short path matches any real path it
// is the end of; "tools/*.ts" matches as a glob.
function resolvePath(p) {
  const pattern = p.includes('*')
    ? new RegExp(`(^|/)${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]+')}$`)
    : null;
  return files.filter((f) => (pattern ? pattern.test(f) : f === p || f.endsWith(`/${p}`)));
}

const hasWord = (text, word) =>
  new RegExp(`(^|[^\\w$])${word.replace(/\$/g, '\\$')}([^\\w$]|$)`).test(text);

// Is `name` written in (one of) the files `path` resolves to?
function checkNameInPath(name, path, where) {
  const matches = resolvePath(path);
  if (matches.length === 0) return; // reported by the path check
  namesChecked++;
  if (!matches.some((f) => hasWord(read(f), name))) {
    problems.push(`${where}: "${name}" is not in ${path} (${matches.join(', ')})`);
  }
}

// --- 1. Every path exists ------------------------------------------------------

// Paths from the page's text (tags and scripts stripped) and from its data.
const pageText = html
  .replace(/<script[\s\S]*?<\/script>/g, ' ')
  .replace(/<style[\s\S]*?<\/style>/g, ' ')
  .replace(/<[^>]+>/g, ' ');
const dataText = JSON.stringify([S, J, F, G, L]);
const paths = new Set([...pageText.matchAll(PATH_RE), ...dataText.matchAll(PATH_RE)].map((m) => m[0]));
for (const p of paths) {
  if (resolvePath(p).length === 0) problems.push(`path "${p}" matches no file in the repo`);
}

// --- 2. Names tied to a file are in that file ------------------------------------

// Functions table: [colour, "nameA, nameB → nameC", file, what it does].
for (const [, names, path] of F) {
  for (const [name] of names.matchAll(IDENT_RE)) checkNameInPath(name, path, 'functions table');
}

// Map stations: [x, y, name, file, ...]. Only stations named after code
// ("toModelHistory"), not places ("Chat screen"), and only when the label is a
// path ("ai/history.ts", not "AI SDK").
for (const [, , name, file] of S) {
  const path = file.match(PATH_RE)?.[0];
  if (path && /^[A-Za-z_$][\w$]*$/.test(name)) checkNameInPath(name, path, 'map station');
}

// Journey "where" lines: "server/src/ai/chat.ts · streamAnswer() → buildLoopSettings()".
// Each "path · name" pair is checked; a bare "name()" after → reuses the last path.
for (const [, stop, whereLine, what] of J) {
  let lastPath = null;
  for (const part of whereLine.split(/\s*→\s*/)) {
    const [pathPart, namePart] = part.split(/\s*·\s*/);
    const path = namePart ? pathPart.match(PATH_RE)?.[0] : null;
    const name = (namePart ?? pathPart).match(IDENT_RE)?.[0];
    if (path) lastPath = path;
    const bareCall = !namePart && /^[A-Za-z_$][\w$]*\(\)$/.test(part);
    if (name && (path || (bareCall && lastPath))) {
      checkNameInPath(name, path ?? lastPath, `journey "${stop}"`);
    }
  }
  // --- 3. Bold names in the journey text exist somewhere in the source.
  for (const [, bold] of what.matchAll(/<b>([^<]+)<\/b>/g)) {
    const name = bold.match(IDENT_RE)?.[0];
    if (name) namesChecked++;
    if (name && !sourceFiles.some((f) => hasWord(read(f), name))) {
      problems.push(`journey "${stop}": "${name}" is not in any source file`);
    }
  }
}

// Guards table "where": "ai/chat.ts MAX_STEPS, stopWhen". A segment starting
// with a path checks the names after it; a bare name reuses the last path.
for (const [guard, whereLine] of G) {
  let lastPath = null;
  for (const segment of whereLine.split(/\s*,\s*/)) {
    const clean = segment.replace(/\([^)]*\)/g, ''); // drop "(toolChoice: none)"
    const path = clean.match(PATH_RE)?.[0];
    if (path) lastPath = path;
    const rest = path ? clean.slice(clean.indexOf(path) + path.length) : clean;
    const names = [...rest.matchAll(IDENT_RE)].map((m) => m[0]);
    const bareName = !path && names.length === 1;
    if (path || (bareName && lastPath)) {
      for (const name of names) checkNameInPath(name, path ?? lastPath, `guard "${guard}"`);
    }
  }
}

// "Other lines" stops: [name, "lib/api.ts, parsed with …"].
for (const [, line, , stops] of L) {
  for (const [name, note] of stops) {
    const path = note.match(PATH_RE)?.[0];
    if (path && /^[A-Za-z_$][\w$]*$/.test(name)) checkNameInPath(name, path, `"${line}" line`);
  }
}

// --- 4. Every pnpm command is a real script ---------------------------------------

const scriptsOf = (dir) =>
  JSON.parse(readFileSync(resolve(ROOT, dir, 'package.json'), 'utf8')).scripts ?? {};
const FILTERS = { server: 'server', mobile: 'apps/mobile', shared: 'packages/shared' };
for (const [title, commands] of K) {
  for (const cmd of commands.split(/\n|&&/).map((c) => c.trim())) {
    const m = cmd.match(/^pnpm(?:\s+--filter\s+(\S+))?\s+(\S+)/);
    if (!m) continue;
    const [, filter, script] = m;
    const dir = filter ? FILTERS[filter] : '.';
    if (!dir) problems.push(`command "${cmd}": unknown package "${filter}"`);
    else if (!(script in scriptsOf(dir))) {
      problems.push(`command "${cmd}" (${title}): no "${script}" script in ${dir}/package.json`);
    }
  }
}

// --- 5. Quoted counts match the data ---------------------------------------------

// The page writes these as "evals/questions.json: 80 questions".
const countChecks = [
  ['questions', 'evals/questions.json', (d) => d.questions.length],
  ['transactions', 'fixtures/transactions.json', (d) => d.length],
];
for (const [noun, file, count] of countChecks) {
  const actual = count(JSON.parse(read(file)));
  for (const [, n] of html.matchAll(new RegExp(`: (\\d+) ${noun}`, 'g'))) {
    if (Number(n) !== actual) problems.push(`page says ${n} ${noun}, ${file} has ${actual}`);
  }
}

// --- Report ---------------------------------------------------------------------------

if (problems.length > 0) {
  console.error(`${MAP} is out of date (${problems.length}):`);
  for (const p of [...new Set(problems)]) console.error(`  - ${p}`);
  console.error('\nUpdate the map (or the names in it), then run pnpm docs:check again.');
  process.exit(1);
}
console.log(`${MAP}: ${paths.size} paths and ${namesChecked} names match the repo; commands and counts too.`);
