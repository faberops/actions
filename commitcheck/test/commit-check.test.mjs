import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkMergeGroup,
  checkPullRequest,
  extractMergeGroupPrNumbers,
  isConventionalHeader,
  parseNextLink,
} from '../commit-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'commit-check.mjs');

const sha = (prefix) => prefix.padEnd(40, '0');

const makeCommit = (
  commitSha,
  message,
  { verified = true, reason = verified ? 'valid' : 'unsigned', parents = [{ sha: sha('9999999') }] } = {},
) => ({
  sha: commitSha,
  parents,
  commit: {
    message,
    verification: { verified, reason },
  },
});

const CLEAN_ENV_KEYS = [
  'GITHUB_REPOSITORY',
  'GITHUB_EVENT_PATH',
  'GITHUB_API_URL',
  'GITHUB_TOKEN',
  'GITHUB_SERVER_URL',
  'GITHUB_RUN_ID',
  'COMMITCHECK_PR',
  'COMMITCHECK_HEAD_SHA',
  'COMMITCHECK_STATUS_CONTEXT',
];

const buildEnv = (env = {}) => {
  const clean = { ...process.env, GITHUB_ACTIONS: '' };
  for (const name of CLEAN_ENV_KEYS) delete clean[name];
  return { ...clean, ...env };
};

const runCli = (args, env = {}) => {
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: buildEnv(env),
  });
  return {
    code: result.status,
    lines: result.stdout.split('\n').filter(Boolean),
    stderr: result.stderr,
  };
};

const runCliAsync = (args, env = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: buildEnv(env),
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

const readRequestBody = (req) =>
  new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => resolve(body));
  });

test('passes a signed Conventional Commit PR such as fix(ci): ...', () => {
  const head = sha('1111111a');
  const violations = checkPullRequest({
    title: 'fix(ci): enforce signed commits',
    commits: [makeCommit(head, 'fix(ci): enforce signed commits\n\nBody paragraph here.')],
    expectedCommitCount: 1,
    expectedHeadSha: head,
  });
  assert.deepEqual(violations, []);
});

test('passes Dependabot PRs signed by GitHub with chore(deps) prefix', () => {
  const head = sha('3333333c');
  const violations = checkPullRequest({
    title: 'chore(deps): bump actions/checkout from 4 to 5',
    commits: [
      makeCommit(sha('2222222b'), 'chore(deps): bump actions/checkout from 4 to 5\n\nSigned-off-by: dependabot[bot]'),
      makeCommit(head, 'chore(deps-dev): bump eslint from 9.0.0 to 9.1.0'),
    ],
    expectedCommitCount: 2,
    expectedHeadSha: head,
  });
  assert.deepEqual(violations, []);
});

test('passes GitHub App API-signed commits with Conventional Commits', () => {
  const head = sha('4444444d');
  const violations = checkPullRequest({
    title: 'feat(catalog): update playbook defaults',
    commits: [makeCommit(head, 'feat(catalog): update playbook defaults', { verified: true, reason: 'valid' })],
    expectedCommitCount: 1,
    expectedHeadSha: head,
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
  const head = sha('ccccccc3');
  const violations = checkPullRequest({
    title: 'fix(ci): enforce signed commits',
    commits: [
      makeCommit(sha('aaaaaaa1'), 'fix(ci): signed commit', { verified: true }),
      makeCommit(sha('bbbbbbb2'), 'fix(ci): unsigned commit', { verified: false, reason: 'unsigned' }),
      makeCommit(head, 'fix(ci): unknown key', { verified: false, reason: 'unknown_key' }),
    ],
    expectedCommitCount: 3,
    expectedHeadSha: head,
  });
  assert.deepEqual(
    violations.map((v) => `${v.target}:${v.rule}`),
    ['bbbbbbb:unsigned-commit', 'ccccccc:unsigned-commit'],
  );
  assert.match(violations[0].message, /reason: unsigned/);
  assert.match(violations[1].message, /reason: unknown_key/);
});

test('fails on non-Conventional commit subject such as Update stuff', () => {
  const head = sha('ddddddd4');
  const violations = checkPullRequest({
    title: 'fix(ci): enforce signed commits',
    commits: [makeCommit(head, 'Update stuff', { verified: true })],
    expectedCommitCount: 1,
    expectedHeadSha: head,
  });
  assert.deepEqual(
    violations.map((v) => `${v.target}:${v.rule}`),
    ['ddddddd:conventional-subject'],
  );
});

test('fails on non-Conventional PR title', () => {
  const head = sha('eeeeeee5');
  const violations = checkPullRequest({
    title: 'Update stuff',
    commits: [makeCommit(head, 'fix(ci): valid commit', { verified: true })],
    expectedCommitCount: 1,
    expectedHeadSha: head,
  });
  assert.deepEqual(
    violations.map((v) => `${v.target}:${v.rule}`),
    ['pr-title:conventional-title'],
  );
});

test('fails when commit list is truncated, empty, duplicated or mismatched with expected head SHA', () => {
  const head = sha('fffffff6');
  const other = sha('aaaaaaa9');

  const truncated = checkPullRequest({
    title: 'fix(ci): big PR',
    commits: [makeCommit(head, 'fix(ci): one commit', { verified: true })],
    expectedCommitCount: 251,
    expectedHeadSha: head,
  });
  assert.deepEqual(truncated.map((v) => v.rule), ['truncated-commits']);

  const empty = checkPullRequest({
    title: 'fix(ci): empty PR',
    commits: [],
    expectedCommitCount: 0,
    expectedHeadSha: head,
  });
  assert.deepEqual(empty.map((v) => v.rule), ['no-commits']);

  const mismatchedHead = checkPullRequest({
    title: 'fix(ci): mismatched tip',
    commits: [makeCommit(other, 'fix(ci): other commit', { verified: true })],
    expectedCommitCount: 1,
    expectedHeadSha: head,
  });
  assert.deepEqual(mismatchedHead.map((v) => v.rule), ['head-sha-mismatch']);

  const duplicated = checkPullRequest({
    title: 'fix(ci): duplicate',
    commits: [
      makeCommit(head, 'fix(ci): one commit', { verified: true }),
      makeCommit(head, 'fix(ci): one commit', { verified: true }),
    ],
    expectedCommitCount: 2,
    expectedHeadSha: head,
  });
  assert.deepEqual(duplicated.map((v) => v.rule), ['commit-list-mismatch']);
});

test('checkMergeGroup verifies PR titles and commits including GitHub merge-queue merge commits', () => {
  const commit1 = sha('11111111');
  const mergeCommit = sha('22222222');

  assert.deepEqual(
    extractMergeGroupPrNumbers('refs/heads/gh-readonly-queue/main/pr-42-abcdef', [
      makeCommit(mergeCommit, 'Merge pull request #42 from faberops/fix-ci', {
        parents: [{ sha: sha('00000001') }, { sha: commit1 }],
      }),
    ]),
    ['42'],
  );

  const clean = checkMergeGroup({
    commits: [
      makeCommit(commit1, 'fix(ci): enforce signed commits', { verified: true }),
      makeCommit(mergeCommit, 'Merge pull request #42 from faberops/fix-ci', {
        verified: true,
        parents: [{ sha: sha('00000001') }, { sha: commit1 }],
      }),
    ],
    pullRequests: [{ number: '42', title: 'fix(ci): enforce signed commits' }],
    expectedCommitCount: 2,
    expectedHeadSha: mergeCommit,
  });
  assert.deepEqual(clean, []);

  const badTitle = checkMergeGroup({
    commits: [
      makeCommit(commit1, 'fix(ci): enforce signed commits', { verified: true }),
      makeCommit(mergeCommit, 'Merge pull request #42 from faberops/fix-ci', {
        verified: true,
        parents: [{ sha: sha('00000001') }, { sha: commit1 }],
      }),
    ],
    pullRequests: [{ number: '42', title: 'Update stuff' }],
    expectedCommitCount: 2,
    expectedHeadSha: mergeCommit,
  });
  assert.deepEqual(badTitle.map((v) => `${v.target}:${v.rule}`), ['pr-42:conventional-title']);

  const missingPr = checkMergeGroup({
    commits: [makeCommit(commit1, 'fix(ci): enforce signed commits', { verified: true })],
    pullRequests: [],
    expectedCommitCount: 1,
    expectedHeadSha: commit1,
  });
  assert.deepEqual(missingPr.map((v) => v.rule), ['missing-pr']);
});

test('parseNextLink extracts the next page URL', () => {
  const header =
    '<https://api.github.com/repos/o/r/pulls/1/commits?page=2>; rel="next", <https://api.github.com/repos/o/r/pulls/1/commits?page=3>; rel="last"';
  assert.equal(parseNextLink(header), 'https://api.github.com/repos/o/r/pulls/1/commits?page=2');
  assert.equal(parseNextLink('<https://api.github.com/repos/o/r/pulls/1/commits?page=1>; rel="prev"'), null);
  assert.equal(parseNextLink(null), null);
});

test('CLI paginates GitHub API, verifies head SHA, emits annotations and binds commit status', async () => {
  let seenAuth = '';
  const commit1 = sha('1111111a');
  const commit2 = sha('2222222b');
  const postedStatuses = [];
  let prState = { title: 'fix(ci): add check', commits: 2, head: { sha: commit2 } };
  let prFetchCount = 0;
  let mutatePrOnSecondFetch = null;

  const pages = {
    '1': [makeCommit(commit1, 'fix(ci): first commit', { verified: true })],
    '2': [makeCommit(commit2, 'Update stuff', { verified: false, reason: 'unsigned' })],
  };

  const server = http.createServer(async (req, res) => {
    seenAuth = req.headers.authorization || '';
    const url = new URL(req.url, 'http://127.0.0.1');

    if (req.method === 'POST' && url.pathname.startsWith('/repos/faberops/actions/statuses/')) {
      const targetSha = url.pathname.split('/').at(-1);
      const body = JSON.parse(await readRequestBody(req));
      postedStatuses.push({ sha: targetSha, ...body });
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: postedStatuses.length }));
      return;
    }

    if (url.pathname === '/repos/faberops/actions/pulls/42') {
      prFetchCount += 1;
      const payload = prFetchCount === 2 && mutatePrOnSecondFetch ? mutatePrOnSecondFetch(prState) : prState;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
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
  fs.writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 42, head: { sha: commit2 } } }));

  try {
    const failed = await runCliAsync([], {
      GITHUB_ACTIONS: 'true',
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_RUN_ID: '12345',
      GITHUB_REPOSITORY: 'faberops/actions',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_TOKEN: 'test-token',
      COMMITCHECK_STATUS_CONTEXT: 'Commit check',
    });

    assert.equal(seenAuth, 'Bearer test-token');
    assert.equal(failed.code, 1);
    assert.ok(failed.lines.some((l) => l.startsWith('2222222:conventional-subject:')));
    assert.ok(failed.lines.some((l) => l.startsWith('2222222:unsigned-commit:')));
    assert.ok(failed.lines.some((l) => l.startsWith('::error title=commitcheck unsigned-commit::')));
    assert.equal(postedStatuses.at(-1).sha, commit2);
    assert.equal(postedStatuses.at(-1).state, 'failure');
    assert.equal(postedStatuses.at(-1).context, 'Commit check');
    assert.equal(postedStatuses.at(-1).target_url, 'https://github.com/faberops/actions/actions/runs/12345');

    prFetchCount = 0;
    pages['2'] = [makeCommit(commit2, 'chore(deps): bump actions/checkout', { verified: true })];
    const passed = await runCliAsync([], {
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
      GITHUB_REPOSITORY: 'faberops/actions',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_TOKEN: 'test-token',
      COMMITCHECK_STATUS_CONTEXT: 'Commit check',
    });
    assert.equal(passed.code, 0);
    assert.match(passed.lines.at(-1), /2 signed Conventional Commit\(s\), title valid/);
    assert.equal(postedStatuses.at(-1).sha, commit2);
    assert.equal(postedStatuses.at(-1).state, 'success');

    // Concurrent push changes head SHA before check starts -> fail closed and post error status
    prFetchCount = 0;
    prState = { title: 'fix(ci): add check', commits: 2, head: { sha: sha('9999999f') } };
    const staleHead = await runCliAsync([], {
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
      GITHUB_REPOSITORY: 'faberops/actions',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_TOKEN: 'test-token',
      COMMITCHECK_STATUS_CONTEXT: 'Commit check',
    });
    assert.equal(staleHead.code, 2);
    assert.match(staleHead.stderr, /head SHA mismatch/);
    assert.equal(postedStatuses.at(-1).sha, commit2);
    assert.equal(postedStatuses.at(-1).state, 'error');

    // Concurrent update changes PR head during pagination -> fail closed and post error status
    prFetchCount = 0;
    prState = { title: 'fix(ci): add check', commits: 2, head: { sha: commit2 } };
    mutatePrOnSecondFetch = (prev) => ({ ...prev, head: { sha: sha('8888888e') } });
    const changedMidRead = await runCliAsync([], {
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
      GITHUB_REPOSITORY: 'faberops/actions',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_TOKEN: 'test-token',
      COMMITCHECK_STATUS_CONTEXT: 'Commit check',
    });
    assert.equal(changedMidRead.code, 2);
    assert.match(changedMidRead.stderr, /head SHA changed during check/);
    assert.equal(postedStatuses.at(-1).sha, commit2);
    assert.equal(postedStatuses.at(-1).state, 'error');

    mutatePrOnSecondFetch = null;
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

test('CLI validates merge_group events against current PR title at merge time', async () => {
  const baseSha = sha('00000001');
  const prCommit = sha('1111111a');
  const mergeHead = sha('2222222b');
  let prTitle = 'Update stuff';
  const postedStatuses = [];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');

    if (req.method === 'POST' && url.pathname.startsWith('/repos/faberops/actions/statuses/')) {
      const targetSha = url.pathname.split('/').at(-1);
      const body = JSON.parse(await readRequestBody(req));
      postedStatuses.push({ sha: targetSha, ...body });
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: postedStatuses.length }));
      return;
    }

    if (url.pathname === `/repos/faberops/actions/compare/${baseSha}...${mergeHead}`) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          total_commits: 2,
          commits: [
            makeCommit(prCommit, 'fix(ci): enforce signed commits', { verified: true }),
            makeCommit(mergeHead, 'Merge pull request #42 from faberops/fix-ci', {
              verified: true,
              parents: [{ sha: baseSha }, { sha: prCommit }],
            }),
          ],
        }),
      );
      return;
    }

    if (url.pathname === '/repos/faberops/actions/pulls/42') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ title: prTitle, commits: 1, head: { sha: prCommit } }));
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'Not Found' }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commitcheck-mg-'));
  const eventPath = path.join(tmpDir, 'merge_group.json');
  fs.writeFileSync(
    eventPath,
    JSON.stringify({
      merge_group: {
        base_sha: baseSha,
        head_sha: mergeHead,
        head_ref: 'refs/heads/gh-readonly-queue/main/pr-42-abc123',
      },
    }),
  );

  try {
    const failed = await runCliAsync([], {
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
      GITHUB_REPOSITORY: 'faberops/actions',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_TOKEN: 'test-token',
      COMMITCHECK_STATUS_CONTEXT: 'Commit check',
    });
    assert.equal(failed.code, 1);
    assert.ok(failed.lines.some((l) => l.startsWith('pr-42:conventional-title:')));
    assert.equal(postedStatuses.at(-1).sha, mergeHead);
    assert.equal(postedStatuses.at(-1).state, 'failure');

    prTitle = 'fix(ci): enforce signed commits';
    const passed = await runCliAsync([], {
      GITHUB_API_URL: `http://127.0.0.1:${port}`,
      GITHUB_REPOSITORY: 'faberops/actions',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_TOKEN: 'test-token',
      COMMITCHECK_STATUS_CONTEXT: 'Commit check',
    });
    assert.equal(passed.code, 0);
    assert.match(passed.lines.at(-1), /2 signed Conventional Commit\(s\), 1 pull request title\(s\) valid/);
    assert.equal(postedStatuses.at(-1).sha, mergeHead);
    assert.equal(postedStatuses.at(-1).state, 'success');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('exits 2 on unknown options, missing configuration or event without head SHA', () => {
  assert.equal(runCli(['--nope']).code, 2);
  assert.equal(runCli([]).code, 2);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commitcheck-bad-event-'));
  const eventPath = path.join(tmpDir, 'event.json');
  fs.writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 42 } }));
  try {
    const missingHead = runCli([], {
      GITHUB_REPOSITORY: 'faberops/actions',
      GITHUB_EVENT_PATH: eventPath,
    });
    assert.equal(missingHead.code, 2);
    assert.match(missingHead.stderr, /missing pull_request\.head\.sha/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
