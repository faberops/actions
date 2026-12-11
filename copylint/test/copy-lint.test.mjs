import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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
  const output = result.stdout.split('\n').filter(Boolean);
  const lines = output.map((line) => /^(.*:\d+:\d+:[a-z0-9-]+) /.exec(line)?.[1] ?? line);
  return { code: result.status, lines, output, stderr: result.stderr };
};

const lint = (paths, extra = []) => run(['--root', fixtures, '--paths', ...paths, ...extra]);

const lintInline = (content, env) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copylint-'));
  try {
    fs.writeFileSync(path.join(dir, 'sample.md'), content);
    return run(['--root', dir, '--paths', 'sample.md'], env);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const lintMarkdown = (text) => lintInline(`${text}\n`);

test('clean fixture passes with exit 0', () => {
  const result = lint(['clean/clean.md']);
  assert.equal(result.code, 0);
  assert.match(result.lines.at(-1), /no violations in 1 file/);
});

test('place-name rule fires on cities and countries, not on languages', () => {
  const result = lint(['violations/place-name.md']);
  assert.equal(result.code, 1);
  assert.deepEqual(result.lines.slice(0, 2), [
    'violations/place-name.md:1:12:place-name',
    'violations/place-name.md:2:3:place-name',
  ]);
  assert.ok(!result.lines.some((l) => l.includes('place-name.md:3:')), 'Polish is a language');
});

test('place-name skips time zones, locales, standards, hosts, languages and code', () => {
  for (const file of ['violations/places.md', 'violations/places.astro']) {
    const result = lint([file], ['--extensions', '.md,.astro']);
    assert.deepEqual(
      result.lines.filter((l) => l.endsWith(':place-name')),
      [`${file}:1:11:place-name`, `${file}:1:34:place-name`],
    );
  }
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

test('local output includes guidance and the matched text', () => {
  const result = lint(['violations/brand-faberops.md']);
  assert.equal(result.code, 1);
  assert.deepEqual(result.output, [
    'violations/brand-faberops.md:1:1:brand-faberops write FaberOps (matched "Faberops")',
  ]);
});

test('multiline matches stay on one line locally and in GitHub Actions annotations', () => {
  const result = lintInline('New\t\nYork\n', { GITHUB_ACTIONS: 'true' });
  assert.equal(result.code, 1);
  const detail = 'city and country names are not allowed, use EU where a region is needed (matched "New\\t\\nYork")';
  assert.deepEqual(result.output, [
    `sample.md:1:1:place-name ${detail}`,
    `::error file=sample.md,line=1,col=1,title=copylint place-name::${detail}`,
  ]);
});

test('semicolon rule fires in prose, not in entities or code spans', () => {
  const result = lint(['violations/semicolon.md']);
  assert.deepEqual(
    result.lines.filter((l) => l.includes(':semicolon')),
    ['violations/semicolon.md:1:11:semicolon'],
  );
});

test('semicolon rule is prose-only and skips code files', () => {
  const result = lint(['violations/code.ts'], ['--extensions', '.ts']);
  assert.ok(!result.lines.some((l) => l.endsWith(':semicolon')));
});

test('product-v2 and the capitals brand rule fire', () => {
  const result = lint(['violations/names.md']);
  assert.deepEqual(result.lines.slice(0, 2), [
    'violations/names.md:1:1:product-v2',
    'violations/names.md:1:24:brand-faberops-caps',
  ]);
});

// One line per phrase in violations/company-size.md, in the same order. The first six
// fire wherever they appear, the rest only when the sentence frames them as us.
const companySizePhrases = [
  'solo founder',
  'single founder',
  'sole founder',
  'one-man company',
  'one-person company',
  'ONE-PERSON COMPANY',
  'we are a small team',
  "we're a small-team shop",
  'our tiny team',
  'FaberOps is a one-person shop',
  'we are one-man',
  'our single-person outfit',
];

for (const [index, phrase] of companySizePhrases.entries()) {
  test(`company-size rule fires on "${phrase}"`, () => {
    const result = lint(['violations/company-size.md']);
    assert.equal(result.code, 1);
    const hits = result.lines.filter((line) => line.endsWith(':company-size'));
    assert.equal(hits.length, companySizePhrases.length);
    const line = `violations/company-size.md:${index + 1}:`;
    assert.equal(
      hits.filter((hit) => hit.startsWith(line)).length,
      1,
      `expected one company-size hit on line ${index + 1} for "${phrase}"`,
    );
  });
}

const companySizePassing = fs
  .readFileSync(path.join(fixtures, 'clean/company-size.md'), 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);

for (const sentence of companySizePassing) {
  test(`company-size rule passes "${sentence}"`, () => {
    const result = lintMarkdown(sentence);
    assert.equal(result.code, 0, result.lines.join('\n'));
  });
}

test('faber-mention fixtures fail on violations and pass on clean examples', () => {
  const bad = lint(['violations/faber-mention.md']);
  assert.equal(bad.code, 1);
  assert.deepEqual(bad.lines, [
    'violations/faber-mention.md:1:9:faber-mention',
    'violations/faber-mention.md:3:6:faber-mention',
    'violations/faber-mention.md:6:1:faber-mention',
    'violations/faber-mention.md:9:1:faber-mention',
  ]);
  const good = lint(['clean/faber-mention.md']);
  assert.equal(good.code, 0);
});

const faberMentionViolations = [
  { label: 'comment @faber review', content: 'comment @faber review\n', location: 'sample.md:1:9:faber-mention' },
  {
    label: '`@faber fix <instruction>` in a code span',
    content: '`@faber fix <instruction>`\n',
    location: 'sample.md:1:2:faber-mention',
  },
  {
    label: '@faber fix in a fenced block',
    content: '```sh\n@faber fix\n```\n',
    location: 'sample.md:2:1:faber-mention',
  },
  { label: '@Faber review', content: '@Faber review\n', location: 'sample.md:1:1:faber-mention' },
];

for (const { label, content, location } of faberMentionViolations) {
  test(`faber-mention rule fires on ${label}`, () => {
    const result = lintInline(content);
    assert.equal(result.code, 1);
    assert.deepEqual(result.lines, [location]);
  });
}

const faberMentionPassing = ['@faberops-bot review', 'noreply@faberops.dev', 'user@faber.example', '@faberops'];

for (const sample of faberMentionPassing) {
  test(`faber-mention rule passes "${sample}"`, () => {
    const result = lintInline(`${sample}\n`);
    assert.equal(result.code, 0);
    assert.match(result.lines.at(-1), /no violations in 1 file/);
  });
}

test('missing CLI paths exit 2 before scanning any valid paths', () => {
  const result = lint(['missing.md', 'violations', 'another-missing']);
  assert.equal(result.code, 2);
  assert.deepEqual(result.output, []);
  assert.match(result.stderr, /paths not found: "missing\.md", "another-missing"/);
});

test('a missing environment path exits 2', () => {
  const result = run(['--root', fixtures], { COPYLINT_PATHS: 'not-present' });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /paths not found: "not-present"/);
});

test('a missing root exits 2', () => {
  const result = run(['--root', path.join(fixtures, 'not-present')]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /root is not a directory: .*not-present/);
});

test('an empty --paths list exits 2', () => {
  assert.equal(run(['--paths']).code, 2);
});

test('an unknown option exits 2', () => {
  assert.equal(run(['--nope']).code, 2);
});
