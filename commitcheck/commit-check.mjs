#!/usr/bin/env node
// commitcheck: gate pull requests and merge groups on verified commit signatures
// and Conventional Commits.
//
// It fails when:
//   - a pull request title is not a Conventional Commit header
//   - any commit subject is not a Conventional Commit header
//   - any commit is not signed and verified by GitHub
//   - the pull request head SHA or metadata changes during the read
//   - the commit list is empty, truncated, duplicated or does not end at head SHA
//
// Exit codes:
//   0  all checks passed
//   1  one or more violations found
//   2  usage, configuration, consistency or API error
//
// Usage: node commit-check.mjs [--repo OWNER/REPO] [--pr NUMBER] [--head-sha SHA]
//        [--status-context NAME] [--api-url URL] [--token TOKEN]
//        [--event-path PATH] [--input FILE]
// Environment fallbacks: GITHUB_REPOSITORY, COMMITCHECK_PR, COMMITCHECK_HEAD_SHA,
// COMMITCHECK_STATUS_CONTEXT, GITHUB_EVENT_PATH, GITHUB_API_URL, GITHUB_TOKEN.
// When GITHUB_ACTIONS is true each violation also emits an ::error annotation.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONVENTIONAL_TYPES = [
  'feat',
  'fix',
  'docs',
  'style',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
  'chore',
  'revert',
];

const CONVENTIONAL_PATTERN = new RegExp(
  `^(?:${CONVENTIONAL_TYPES.join('|')})(?:\\([a-zA-Z0-9][a-zA-Z0-9._/-]*\\))?!?: \\S.*$`,
);

const SHA_PATTERN = /^[0-9a-f]{40}$/i;
const MERGE_QUEUE_REF_PR = /\/pr-([1-9]\d*)-/;
const MERGE_PR_SUBJECT = /^Merge pull request #([1-9]\d*) from \S+/;
const SQUASH_PR_SUBJECT = /\(#([1-9]\d*)\)$/;

const OPTIONS = {
  '--repo': 'repo',
  '--pr': 'pr',
  '--head-sha': 'headSha',
  '--status-context': 'statusContext',
  '--api-url': 'apiUrl',
  '--token': 'token',
  '--event-path': 'eventPath',
  '--input': 'input',
};

const DEFAULT_API_URL = 'https://api.github.com';

const nonEmpty = (value) => (typeof value === 'string' && value.length > 0 ? value : null);
const isValidSha = (value) => typeof value === 'string' && SHA_PATTERN.test(value);

export const commitSubject = (message) => {
  if (typeof message !== 'string') return '';
  return message.split(/\r?\n/, 1)[0];
};

export const isConventionalHeader = (header) => {
  if (typeof header !== 'string') return false;
  return CONVENTIONAL_PATTERN.test(header);
};

export const extractMergeGroupPrNumbers = (headRef, commits) => {
  const numbers = new Set();
  if (typeof headRef === 'string') {
    const refMatch = headRef.match(MERGE_QUEUE_REF_PR);
    if (refMatch) numbers.add(refMatch[1]);
  }
  if (Array.isArray(commits)) {
    for (const entry of commits) {
      const subject = commitSubject(entry?.commit?.message);
      const mergeMatch = subject.match(MERGE_PR_SUBJECT);
      if (mergeMatch) numbers.add(mergeMatch[1]);
      const squashMatch = subject.match(SQUASH_PR_SUBJECT);
      if (squashMatch) numbers.add(squashMatch[1]);
    }
  }
  return [...numbers];
};

const checkCommitList = ({ commits, expectedCommitCount, expectedHeadSha, allowVerifiedMergePr = false }) => {
  const violations = [];

  if (!Array.isArray(commits) || commits.length === 0) {
    violations.push({
      target: 'pr-commits',
      rule: 'no-commits',
      message: 'pull request has no commits to verify',
    });
    return violations;
  }

  if (typeof expectedCommitCount === 'number') {
    if (commits.length < expectedCommitCount) {
      violations.push({
        target: 'pr-commits',
        rule: 'truncated-commits',
        message: `verified only ${commits.length} of ${expectedCommitCount} commits`,
      });
    } else if (commits.length > expectedCommitCount) {
      violations.push({
        target: 'pr-commits',
        rule: 'commit-list-mismatch',
        message: `expected ${expectedCommitCount} commits, got ${commits.length}`,
      });
    }
  }

  if (expectedHeadSha) {
    const tipSha = commits.at(-1)?.sha;
    if (typeof tipSha !== 'string' || tipSha.toLowerCase() !== expectedHeadSha.toLowerCase()) {
      const tipLabel = typeof tipSha === 'string' && tipSha.length > 0 ? tipSha.slice(0, 7) : 'unknown';
      violations.push({
        target: 'pr-commits',
        rule: 'head-sha-mismatch',
        message: `commit list tip ${tipLabel} does not match expected head ${expectedHeadSha.slice(0, 7)}`,
      });
    }
  }

  const seenShas = new Set();
  for (const entry of commits) {
    const sha = typeof entry?.sha === 'string' ? entry.sha : '';
    const shortSha = sha.length > 0 ? sha.slice(0, 7) : 'unknown';
    if (sha) {
      const normalized = sha.toLowerCase();
      if (seenShas.has(normalized)) {
        violations.push({
          target: shortSha,
          rule: 'commit-list-mismatch',
          message: `commit list contains duplicate commit ${shortSha}`,
        });
      }
      seenShas.add(normalized);
    }

    const subject = commitSubject(entry?.commit?.message);
    const verification = entry?.commit?.verification;
    const isVerifiedMergePrCommit =
      allowVerifiedMergePr &&
      Array.isArray(entry?.parents) &&
      entry.parents.length >= 2 &&
      verification?.verified === true &&
      MERGE_PR_SUBJECT.test(subject);

    if (!isVerifiedMergePrCommit && !isConventionalHeader(subject)) {
      violations.push({
        target: shortSha,
        rule: 'conventional-subject',
        message: `commit ${shortSha} subject is not a Conventional Commit: ${JSON.stringify(subject)}`,
      });
    }

    if (verification?.verified !== true) {
      const reason = verification?.reason || 'unsigned';
      violations.push({
        target: shortSha,
        rule: 'unsigned-commit',
        message: `commit ${shortSha} is not signed and verified (reason: ${reason})`,
      });
    }
  }

  return violations;
};

export const checkPullRequest = ({ title, commits, expectedCommitCount, expectedHeadSha } = {}) => {
  const violations = [];

  if (!isConventionalHeader(title)) {
    violations.push({
      target: 'pr-title',
      rule: 'conventional-title',
      message: `pull request title is not a Conventional Commit: ${JSON.stringify(title ?? '')}`,
    });
  }

  violations.push(
    ...checkCommitList({ commits, expectedCommitCount, expectedHeadSha, allowVerifiedMergePr: false }),
  );
  return violations;
};

export const checkMergeGroup = ({ commits, pullRequests, expectedCommitCount, expectedHeadSha } = {}) => {
  const violations = [];

  if (!Array.isArray(pullRequests) || pullRequests.length === 0) {
    violations.push({
      target: 'merge-group',
      rule: 'missing-pr',
      message: 'merge group did not resolve any pull request to verify title',
    });
  } else {
    for (const pr of pullRequests) {
      if (!isConventionalHeader(pr?.title)) {
        violations.push({
          target: `pr-${pr?.number ?? 'unknown'}`,
          rule: 'conventional-title',
          message: `pull request #${pr?.number ?? 'unknown'} title is not a Conventional Commit: ${JSON.stringify(pr?.title ?? '')}`,
        });
      }
    }
  }

  violations.push(
    ...checkCommitList({ commits, expectedCommitCount, expectedHeadSha, allowVerifiedMergePr: true }),
  );
  return violations;
};

export const parseNextLink = (linkHeader) => {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (match) return match[1];
  }
  return null;
};

export const parseArgs = (argv) => {
  const given = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!(arg in OPTIONS)) throw new Error(`unknown option ${arg}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${arg}`);
    given[OPTIONS[arg]] = value;
    i += 1;
  }
  return given;
};

const readEventContext = (eventPath) => {
  if (!eventPath) return null;
  const raw = fs.readFileSync(eventPath, 'utf8');
  const payload = JSON.parse(raw);
  if (payload?.merge_group) {
    return {
      mode: 'merge_group',
      baseSha: nonEmpty(payload.merge_group.base_sha),
      headSha: nonEmpty(payload.merge_group.head_sha),
      headRef: nonEmpty(payload.merge_group.head_ref) ?? '',
    };
  }
  if (payload?.pull_request) {
    const number = payload.pull_request.number;
    return {
      mode: 'pull_request',
      prNumber: number !== undefined && number !== null ? String(number) : null,
      headSha: nonEmpty(payload.pull_request.head?.sha),
    };
  }
  return null;
};

const fetchJson = async (url, token) => {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'faberops-commitcheck',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(url, { headers });
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} ${response.statusText} for ${url}`);
  }
  const data = await response.json();
  return { data, link: response.headers.get('link') };
};

export const postCommitStatus = async ({ apiUrl, repo, sha, state, context, description, targetUrl, token }) => {
  const base = apiUrl.replace(/\/+$/, '');
  const url = `${base}/repos/${repo}/statuses/${sha}`;
  const body = {
    state,
    context,
    description: String(description).slice(0, 140),
  };
  if (targetUrl) body.target_url = targetUrl;

  const headers = {
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'faberops-commitcheck',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} ${response.statusText} for ${url}`);
  }
};

export const fetchPullRequest = async ({ apiUrl, repo, prNumber, expectedHeadSha, token }) => {
  const base = apiUrl.replace(/\/+$/, '');
  const allowedOrigin = new URL(base).origin;
  const prUrl = `${base}/repos/${repo}/pulls/${prNumber}`;

  const { data: prBefore } = await fetchJson(prUrl, token);
  const headSha = prBefore?.head?.sha;
  if (!isValidSha(headSha)) {
    throw new Error(`pull request #${prNumber} is missing a valid head SHA`);
  }
  if (expectedHeadSha && headSha.toLowerCase() !== expectedHeadSha.toLowerCase()) {
    throw new Error(
      `pull request #${prNumber} head SHA mismatch: expected ${expectedHeadSha}, got ${headSha}`,
    );
  }

  const commits = [];
  let nextUrl = `${base}/repos/${repo}/pulls/${prNumber}/commits?per_page=100`;
  while (nextUrl) {
    if (new URL(nextUrl).origin !== allowedOrigin) {
      throw new Error(`refusing to follow pagination link to different origin: ${nextUrl}`);
    }
    const { data: page, link } = await fetchJson(nextUrl, token);
    if (!Array.isArray(page)) throw new Error(`unexpected commits payload from ${nextUrl}`);
    commits.push(...page);
    nextUrl = parseNextLink(link);
  }

  const { data: prAfter } = await fetchJson(prUrl, token);
  if (typeof prAfter?.head?.sha !== 'string' || prAfter.head.sha.toLowerCase() !== headSha.toLowerCase()) {
    throw new Error(
      `pull request #${prNumber} head SHA changed during check: started at ${headSha}, ended at ${prAfter?.head?.sha ?? 'unknown'}`,
    );
  }
  if ((prAfter?.title ?? '') !== (prBefore?.title ?? '')) {
    throw new Error(`pull request #${prNumber} title changed during check`);
  }
  if (prAfter?.commits !== prBefore?.commits) {
    throw new Error(`pull request #${prNumber} commit count changed during check`);
  }

  return {
    mode: 'pull_request',
    title: prBefore?.title ?? '',
    headSha,
    expectedHeadSha: expectedHeadSha ?? headSha,
    commits,
    expectedCommitCount: typeof prBefore?.commits === 'number' ? prBefore.commits : undefined,
  };
};

export const fetchMergeGroup = async ({ apiUrl, repo, baseSha, headSha, headRef, token }) => {
  if (!isValidSha(baseSha) || !isValidSha(headSha)) {
    throw new Error('merge_group event is missing a valid base_sha or head_sha');
  }

  const base = apiUrl.replace(/\/+$/, '');
  const compareUrl = `${base}/repos/${repo}/compare/${baseSha}...${headSha}`;
  const { data: compare } = await fetchJson(compareUrl, token);
  if (!Array.isArray(compare?.commits)) {
    throw new Error(`unexpected compare payload from ${compareUrl}`);
  }

  const prNumbers = extractMergeGroupPrNumbers(headRef, compare.commits);
  const pullRequests = [];
  for (const number of prNumbers) {
    const { data: pr } = await fetchJson(`${base}/repos/${repo}/pulls/${number}`, token);
    pullRequests.push({ number, title: pr?.title ?? '' });
  }

  return {
    mode: 'merge_group',
    headSha,
    expectedHeadSha: headSha,
    commits: compare.commits,
    expectedCommitCount: typeof compare?.total_commits === 'number' ? compare.total_commits : undefined,
    pullRequests,
  };
};

const escapeData = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (s) => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

const buildTargetUrl = (env, repo) => {
  const serverUrl = nonEmpty(env.GITHUB_SERVER_URL);
  const runId = nonEmpty(env.GITHUB_RUN_ID);
  if (!serverUrl || !repo || !runId) return null;
  return `${serverUrl.replace(/\/+$/, '')}/${repo}/actions/runs/${runId}`;
};

const resolveRuntimeContext = (given, env) => {
  const apiUrl = nonEmpty(given.apiUrl) ?? nonEmpty(env.GITHUB_API_URL) ?? DEFAULT_API_URL;
  const token = nonEmpty(given.token) ?? nonEmpty(env.GITHUB_TOKEN) ?? '';
  const statusContext = nonEmpty(given.statusContext) ?? nonEmpty(env.COMMITCHECK_STATUS_CONTEXT);
  const repo = nonEmpty(given.repo) ?? nonEmpty(env.GITHUB_REPOSITORY);
  const eventPath = nonEmpty(given.eventPath) ?? nonEmpty(env.GITHUB_EVENT_PATH);
  const event = readEventContext(eventPath);
  const expectedHeadSha = nonEmpty(given.headSha) ?? nonEmpty(env.COMMITCHECK_HEAD_SHA) ?? event?.headSha ?? null;

  if (expectedHeadSha && !isValidSha(expectedHeadSha)) {
    throw new Error(`invalid head SHA: ${expectedHeadSha}`);
  }

  if (given.input) {
    return {
      mode: 'input',
      input: given.input,
      apiUrl,
      token,
      statusContext,
      repo,
      expectedHeadSha,
      targetUrl: buildTargetUrl(env, repo),
    };
  }

  if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error('missing or invalid repository, set --repo or GITHUB_REPOSITORY');
  }

  if (statusContext && !expectedHeadSha) {
    throw new Error('reporting a commit status requires an expected head SHA');
  }

  if (event?.mode === 'merge_group' && !given.pr && !nonEmpty(env.COMMITCHECK_PR)) {
    return {
      mode: 'merge_group',
      apiUrl,
      token,
      statusContext,
      repo,
      baseSha: event.baseSha,
      expectedHeadSha,
      headRef: event.headRef,
      targetUrl: buildTargetUrl(env, repo),
    };
  }

  const prNumber = nonEmpty(given.pr) ?? nonEmpty(env.COMMITCHECK_PR) ?? event?.prNumber;
  if (!prNumber || !/^[1-9]\d*$/.test(String(prNumber))) {
    throw new Error('missing or invalid pull request number, set --pr or run on a pull_request event');
  }

  if (event?.mode === 'pull_request' && !expectedHeadSha) {
    throw new Error('pull request event is missing pull_request.head.sha');
  }

  return {
    mode: 'pull_request',
    apiUrl,
    token,
    statusContext,
    repo,
    prNumber: String(prNumber),
    expectedHeadSha,
    targetUrl: buildTargetUrl(env, repo),
  };
};

const loadCheckData = async (ctx) => {
  if (ctx.mode === 'input') {
    return JSON.parse(fs.readFileSync(ctx.input, 'utf8'));
  }
  if (ctx.mode === 'merge_group') {
    return fetchMergeGroup({
      apiUrl: ctx.apiUrl,
      repo: ctx.repo,
      baseSha: ctx.baseSha,
      headSha: ctx.expectedHeadSha,
      headRef: ctx.headRef,
      token: ctx.token,
    });
  }
  return fetchPullRequest({
    apiUrl: ctx.apiUrl,
    repo: ctx.repo,
    prNumber: ctx.prNumber,
    expectedHeadSha: ctx.expectedHeadSha,
    token: ctx.token,
  });
};

const main = async () => {
  const given = parseArgs(process.argv.slice(2));
  const ctx = resolveRuntimeContext(given, process.env);

  let data;
  try {
    data = await loadCheckData(ctx);
  } catch (error) {
    if (ctx.statusContext && ctx.repo && isValidSha(ctx.expectedHeadSha)) {
      try {
        await postCommitStatus({
          apiUrl: ctx.apiUrl,
          repo: ctx.repo,
          sha: ctx.expectedHeadSha,
          state: 'error',
          context: ctx.statusContext,
          description: `commitcheck error: ${error.message}`,
          targetUrl: ctx.targetUrl,
          token: ctx.token,
        });
      } catch (statusError) {
        console.error(`commitcheck: failed to post error status: ${statusError.message}`);
      }
    }
    throw error;
  }

  const violations = data.mode === 'merge_group' ? checkMergeGroup(data) : checkPullRequest(data);
  const summary =
    data.mode === 'merge_group'
      ? `${data.commits.length} signed Conventional Commit(s), ${data.pullRequests.length} pull request title(s) valid`
      : `${data.commits.length} signed Conventional Commit(s), title valid`;

  const annotate = process.env.GITHUB_ACTIONS === 'true';
  for (const hit of violations) {
    console.log(`${hit.target}:${hit.rule}: ${hit.message}`);
    if (annotate) {
      console.log(`::error title=${escapeProperty(`commitcheck ${hit.rule}`)}::${escapeData(hit.message)}`);
    }
  }

  if (ctx.statusContext && ctx.repo && isValidSha(data.expectedHeadSha ?? ctx.expectedHeadSha)) {
    await postCommitStatus({
      apiUrl: ctx.apiUrl,
      repo: ctx.repo,
      sha: data.expectedHeadSha ?? ctx.expectedHeadSha,
      state: violations.length > 0 ? 'failure' : 'success',
      context: ctx.statusContext,
      description:
        violations.length > 0
          ? `${violations.length} violation(s): ${violations[0].message}`
          : summary,
      targetUrl: ctx.targetUrl,
      token: ctx.token,
    });
  }

  if (violations.length > 0) {
    console.error(`commitcheck: ${violations.length} violation(s)`);
    process.exit(1);
  }

  console.log(`commitcheck: ${summary}`);
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(`commitcheck: ${error.message}`);
    process.exit(2);
  });
}
