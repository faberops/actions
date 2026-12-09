import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkPullRequest, isConventionalHeader, parseNextLink } from '../commit-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'commit-check.mjs');

const makeCommit = (sha, message, { verified = true, reason = verified ? 'valid' : 'unsigned' } = {}) => ({
  sha,
  commit: {
    message,
    verification: { verified, reason },
  },
});

const runCli = (args, env = {}) => {
  const clean = { ...process.env, GITHUB_ACTIONS: '' };
  for (const name of ['GITHUB_REPOSITORY', 'GITHUB_EVENT_PATH', 'GITHUB_API_URL', 'GITHUB_TOKEN', 'COMMITCHECK_PR']) {
    delete clean[name];
  }
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...clean, ...env },
  });
  return {
    code: result.status,
    lines: result.stdout.split('\n').filter(Boolean),
    stderr: result.stderr,
  };
};

const runCliAsync = (args, env = {}) =>
  new Promise((resolve, reject) => {
    const clean = { ...process.env, GITHUB_ACTIONS: '' };
    for (const name of ['GITHUB_REPOSITORY', 'GITHUB_EVENT_PATH', 'GITHUB_API_URL', 'GITHUB_TOKEN', 'COMMITCHECK_PR']) {
      delete clean[name];
    }
    const child = spawn(process.execPath, [script, ...args], {
      env: { ...clean, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        code,
        lines: stdout.split('\n').filter(Boolean),
        stderr,
      });
    });
  });

test('passes a signed Conventional Commit PR such as fix(ci): ...', () => {
  const violations = checkPullRequest({
    title: 'fix(ci): enforce signed commits',
    commits: [
      makeCommit('1111111aaaaaaa', 'fix(ci): enforce signed commits\n\nBody paragraph here.'),
    ],
    expectedCommitCount: 1,
  });
  assert.deepEqual(violations, []);
});

test('passes Dependabot PRs signed by GitHub with chore(deps) prefix', () => {
  const violations = checkPullRequest({
    title: 'chore(deps): bump actions/checkout from 4 to 5',
    commits: [
      makeCommit('2222222bbbbbbb', 'chore(deps): bump actions/checkout from 4 to 5\n\nSigned-off-by: dependabot[bot]'),
      makeCommit('3333333ccccccc', 'chore(deps-dev): bump eslint from 9.0.0 to 9.1.0'),
    ],
    expectedCommitCount: 2,
  });
  assert.deepEqual(violations, []);
});

test('passes GitHub App API-signed commits with Conventional Commits', () => {
  const violations = checkPullRequest({
    title: 'feat(catalog): update playbook defaults',
    commits: [
      makeCommit('4444444ddddddd', 'feat(catalog): update playbook defaults', { verified: true, reason: 'valid' }),
    ],
    expectedCommitCount: 1,
  });
  assert.deepEqual(violations, []);
});

test('accepts standard Conventional Commit forms and rejects malformed headers', () => {
  const valid = [
    'feat: add check',
    'fix(ci): handle pagination',
    'feat!: drop legacy format',
    'refactor(api/v1)!: simplify response',
    'docs(README.md): document inputs',
    'chore(deps): bump action',
    'build(go_mod): update module',
    'revert: undo previous change',
  ];
  for (const header of valid) {
    assert.equal(isConventionalHeader(header), true, `expected valid: ${header}`);
  }

  const invalid = [
    'Update stuff',
    'Fix: capital type',
    'FEAT(ci): uppercase type',
    'feat:no space after colon',
    'feat(): empty scope',
    'feat(bad scope): space in scope',
    'feat:   ',
    ' fix: leading space',
    'unknown: not a standard type',
    '',
  ];
  for (const header of invalid) {
    assert.equal(isConventionalHeader(header), false, `expected invalid: ${header}`);
  }
});

test('fails on unsigned or unverified commits', () => {
  const violations = checkPullRequest({
    title: 'fix(ci): enforce signed commits',
    commits: [
      makeCommit('aaaaaaa1111111', 'fix(ci): signed commit', { verified: true }),
      makeCommit('bbbbbbb2222222', 'fix(ci): unsigned commit', { verified: false, reason: 'unsigned' }),
      makeCommit('ccccccc3333333', 'fix(ci): unknown key', { verified: false, reason: 'unknown_key' }),
    ],
    expectedCommitCount: 3,
  });
  assert.deepEqual(
    violations.map((v) => `${v.target}:${v.rule}`),
    ['bbbbbbb:unsigned-commit', 'ccccccc:unsigned-commit'],
  );
  assert.match(violations[0].message, /reason: unsigned/);
  assert.match(violations[1].message, /reason: unknown_key/);
});

test('fails on non-Conventional commit subject such as Update stuff', () => {
  const violations = checkPullRequest({
    title: 'fix(ci): enforce signed commits',
    commits: [makeCommit('ddddddd4444444', 'Update stuff', { verified: true })],
    expectedCommitCount: 1,
  });
  assert.deepEqual(
    violations.map((v) => `${v.target}:${v.rule}`),
    ['ddddddd:conventional-subject'],
  );
});

test('fails on non-Conventional PR title', () => {
  const violations = checkPullRequest({
    title: 'Update stuff',
    commits: [makeCommit('eeeeeee5555555', 'fix(ci): valid commit', { verified: true })],
    expectedCommitCount: 1,
  });
  assert.deepEqual(
    violations.map((v) => `${v.target}:${v.rule}`),
    ['pr-title:conventional-title'],
  );
});

test('fails when commit list is truncated or empty', () => {
  const truncated = checkPullRequest({
    title: 'fix(ci): big PR',
    commits: [makeCommit('fffffff6666666', 'fix(ci): one commit', { verified: true })],
    expectedCommitCount: 251,
  });
  assert.deepEqual(truncated.map((v) => v.rule), ['truncated-commits']);

  const empty = checkPullRequest({
    title: 'fix(ci): empty PR',
    commits: [],
    expectedCommitCount: 0,
  });
  assert.deepEqual(empty.map((v) => v.rule), ['no-commits']);
});

test('parseNextLink extracts the next page URL', () => {
  const header = '<https://api.github.com/repos/o/r/pulls/1/commits?page=2>; rel="next", <https://api.github.com/repos/o/r/pulls/1/commits?page=3>; rel="last"';
  assert.equal(parseNextLink(header), 'https://api.github.com/repos/o/r/pulls/1/commits?page=2');
  assert.equal(parseNextLink('<https://api.github.com/repos/o/r/pulls/1/commits?page=1>; rel="prev"'), null);
  assert.equal(parseNextLink(null), null);
});

test('CLI paginates GitHub API, reads event payload and emits Actions annotations', async () => {
  let seenAuth = '';
  const pages = {
    '1': [makeCommit('1111111aaaaaaa', 'fix(ci): first commit', { verified: true })],
    '2': [makeCommit('2222222bbbbbbb', 'Update stuff', { verified: false, reason: 'unsigned' })],
  };

  const server = http.createServer((req, res) => {
    seenAuth = req.headers.authorization || '';
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/repos/faberops/actions/pulls/42') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ title: 'fix(ci): add check', commits: 2 }));
      return;
    }
    if (url.pathname === '/repos/faberops/actions/pulls/42/commits') {
      const page = url.searchParams.get('page') || '1';
      const headers = { 'content-type': 'application/json' };
      if (page === '1') {
        const { port } = server.address();
        headers.link = `<http://127.0.0.1:${port}/repos/faberops/actions/pulls/42/commits?per_page=100&page=2>; rel="next"`;
      }
      res.writeHead(200, headers);
      res.end(JSON.stringify(pages[page] || []));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'Not Found' }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commitcheck-test-'));
  const eventPath = path.join(tmpDir, 'event.json');
  fs.writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 42 } }));

  try {
    const failed = await runCliAsync([], {
      GITHUB_ACTIONS: 'true',
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
      GITHUB_REPOSITORY: 'faberops/actions',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_TOKEN: 'test-token',
    });

    assert.equal(seenAuth, 'Bearer test-token');
    assert.equal(failed.code, 1);
    assert.ok(failed.lines.some((l) => l.startsWith('2222222:conventional-subject:')));
    assert.ok(failed.lines.some((l) => l.startsWith('2222222:unsigned-commit:')));
    assert.ok(failed.lines.some((l) => l.startsWith('::error title=commitcheck unsigned-commit::')));

    pages['2'] = [makeCommit('2222222bbbbbbb', 'chore(deps): bump actions/checkout', { verified: true })];
    const passed = await runCliAsync([], {
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
      GITHUB_REPOSITORY: 'faberops/actions',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_TOKEN: 'test-token',
    });
    assert.equal(passed.code, 0);
    assert.match(passed.lines.at(-1), /2 signed Conventional Commit\(s\), title valid/);

    const missing = await runCliAsync(['--pr', '999'], {
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
      GITHUB_REPOSITORY: 'faberops/actions',
    });
    assert.equal(missing.code, 2);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('exits 2 on unknown options or missing configuration', () => {
  assert.equal(runCli(['--nope']).code, 2);
  assert.equal(runCli([]).code, 2);
});
