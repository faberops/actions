import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'copy-lint.mjs');
const fixtures = path.join(here, 'fixtures');

const run = (args, env = {}) => {
  const clean = { ...process.env, GITHUB_ACTIONS: '' };
  for (const name of Object.keys(clean)) if (name.startsWith('COPYLINT_')) delete clean[name];
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...clean, ...env },
  });
  return { code: result.status, lines: result.stdout.split('\n').filter(Boolean), stderr: result.stderr };
};

const lint = (paths, extra = []) => run(['--root', fixtures, '--paths', ...paths, ...extra]);

test('clean fixture passes with exit 0', () => {
  const result = lint(['clean/clean.md']);
  assert.equal(result.code, 0);
  assert.match(result.lines.at(-1), /no violations in 1 file/);
});

test('place-name rule fires on city, country and demonym with columns', () => {
  const result = lint(['violations/place-name.md']);
  assert.equal(result.code, 1);
  assert.deepEqual(result.lines.slice(0, 3), [
    'violations/place-name.md:1:12:place-name',
    'violations/place-name.md:2:3:place-name',
    'violations/place-name.md:3:5:place-name',
  ]);
});

test('brand-faberops rule fires on the wrong spelling only', () => {
  assert.deepEqual(lint(['violations/brand-faberops.md']).lines[0], 'violations/brand-faberops.md:1:1:brand-faberops');
});

test('brand-cli-name rule fires', () => {
  assert.equal(lint(['violations/brand-cli-name.md']).lines[0], 'violations/brand-cli-name.md:1:5:brand-cli-name');
});

test('catalog-v2, catalogs-v2 and faber-v2 rules fire', () => {
  const rules = lint(['violations/labels.md']).lines.map((l) => l.split(':')[3]);
  assert.deepEqual(rules.slice(0, 3).sort(), ['catalog-v2', 'catalogs-v2', 'faber-v2']);
});

test('release versions such as Faber v2.4.7 are not labels', () => {
  const result = lint(['clean/versions.md']);
  assert.equal(result.code, 0);
});

test('old-domain rule fires bare and inside a URL', () => {
  const result = lint(['violations/old-domain.md']);
  assert.equal(result.code, 1);
  assert.equal(result.lines.filter((l) => l.endsWith(':old-domain')).length, 2);
});

test('em-dash, en-dash, ellipsis-character and three-dots rules fire', () => {
  const result = lint(['violations/punctuation.md']);
  assert.deepEqual(result.lines.slice(0, 4), [
    'violations/punctuation.md:1:6:em-dash',
    'violations/punctuation.md:2:8:en-dash',
    'violations/punctuation.md:3:5:ellipsis-character',
    'violations/punctuation.md:4:11:three-dots',
  ]);
});

test('three-dots rule is prose-only and skips code files', () => {
  const result = lint(['violations/code.ts'], ['--extensions', '.ts']);
  assert.deepEqual(result.lines.slice(0, 1), ['violations/code.ts:1:20:place-name']);
  assert.ok(!result.lines.some((l) => l.endsWith(':three-dots')));
});

test('code spans and fences are stripped, URLs are excluded', () => {
  const result = lint(['clean']);
  assert.equal(result.code, 0);
});

test('the escape comment suppresses only its own line', () => {
  const result = lint(['violations/escape.md']);
  assert.equal(result.code, 1);
  assert.deepEqual(result.lines.slice(0, 1), ['violations/escape.md:1:1:place-name']);
  assert.ok(!result.lines.some((l) => l.includes('escape.md:2:')));
});

test('exclude skips a path prefix and the exit code returns to 0', () => {
  const result = lint(['.'], ['--exclude', 'violations']);
  assert.equal(result.code, 0);
});

test('directory scan honours extensions and exits 1 on violations', () => {
  const result = lint(['violations']);
  assert.equal(result.code, 1);
  assert.ok(!result.lines.some((l) => l.includes('code.ts')));
});

test('environment variables configure the run and flags win', () => {
  const env = { COPYLINT_PATHS: 'violations/escape.md\nclean/clean.md' };
  const fromEnv = run(['--root', fixtures], env);
  assert.equal(fromEnv.code, 1);
  const overridden = run(['--root', fixtures, '--paths', 'clean/clean.md'], env);
  assert.equal(overridden.code, 0);
});

test('GITHUB_ACTIONS=true prints an error annotation per hit', () => {
  const result = run(['--root', fixtures, '--paths', 'violations/brand-faberops.md'], { GITHUB_ACTIONS: 'true' });
  assert.equal(result.code, 1);
  assert.ok(result.lines.some((l) => l.startsWith('::error file=violations/brand-faberops.md,line=1,col=1,title=copylint brand-faberops::')));
});

test('place-name rule fires on capitalised cities, countries and demonyms, not on ordinary words', () => {
  const result = lint(['violations/places.md']);
  assert.deepEqual(result.lines.slice(0, 4), [
    'violations/places.md:1:11:place-name',
    'violations/places.md:1:34:place-name',
    'violations/places.md:2:3:place-name',
    'violations/places.md:2:18:place-name',
  ]);
  assert.ok(!result.lines.some((l) => l.includes('places.md:3:')));
});

test('semicolon rule fires in prose, not in entities or code spans', () => {
  const result = lint(['violations/semicolon.md']);
  assert.deepEqual(result.lines.filter((l) => l.includes(':semicolon')), ['violations/semicolon.md:1:11:semicolon']);
});

test('semicolon rule is prose-only and skips code files', () => {
  const result = lint(['violations/code.ts'], ['--extensions', '.ts']);
  assert.ok(!result.lines.some((l) => l.endsWith(':semicolon')));
});

test('word-ai rule fires on the word AI, hyphenated too, not inside other words', () => {
  const result = lint(['violations/word-ai.md']);
  assert.deepEqual(result.lines.filter((l) => l.includes(':word-ai')), ['violations/word-ai.md:1:4:word-ai', 'violations/word-ai.md:1:20:word-ai']);
});

test('language-scope fires on the three as the whole list, product-v2 and capitals brand fire', () => {
  const result = lint(['violations/scope-and-names.md']);
  assert.deepEqual(result.lines.slice(0, 3), [
    'violations/scope-and-names.md:1:16:language-scope',
    'violations/scope-and-names.md:3:1:product-v2',
    'violations/scope-and-names.md:3:24:brand-faberops-caps',
  ]);
});

test('an unknown option exits 2', () => {
  assert.equal(run(['--nope']).code, 2);
});
