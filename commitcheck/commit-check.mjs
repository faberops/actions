#!/usr/bin/env node
// commitcheck: gate pull requests on verified commit signatures and Conventional Commits.
//
// It fails when:
//   - the pull request title is not a Conventional Commit header
//   - any commit subject in the pull request is not a Conventional Commit header
//   - any commit in the pull request is not signed and verified by GitHub
//   - the pull request has no commits or exceeds the GitHub API commit list limit
//
// Exit codes:
//   0  all checks passed
//   1  one or more violations found
//   2  usage, configuration or API error
//
// Usage: node commit-check.mjs [--repo OWNER/REPO] [--pr NUMBER] [--api-url URL]
//        [--token TOKEN] [--event-path PATH] [--input FILE]
// Environment fallbacks: GITHUB_REPOSITORY, COMMITCHECK_PR, GITHUB_EVENT_PATH,
// GITHUB_API_URL, GITHUB_TOKEN. When GITHUB_ACTIONS is true each violation also
// emits an ::error annotation.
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

const OPTIONS = {
  '--repo': 'repo',
  '--pr': 'pr',
  '--api-url': 'apiUrl',
  '--token': 'token',
  '--event-path': 'eventPath',
  '--input': 'input',
};

const DEFAULT_API_URL = 'https://api.github.com';

export const commitSubject = (message) => {
  if (typeof message !== 'string') return '';
  return message.split(/\r?\n/, 1)[0];
};

export const isConventionalHeader = (header) => {
  if (typeof header !== 'string') return false;
  return CONVENTIONAL_PATTERN.test(header);
};

export const checkPullRequest = ({ title, commits, expectedCommitCount } = {}) => {
  const violations = [];

  if (!isConventionalHeader(title)) {
    violations.push({
      target: 'pr-title',
      rule: 'conventional-title',
      message: `pull request title is not a Conventional Commit: ${JSON.stringify(title ?? '')}`,
    });
  }

  if (!Array.isArray(commits) || commits.length === 0) {
    violations.push({
      target: 'pr-commits',
      rule: 'no-commits',
      message: 'pull request has no commits to verify',
    });
    return violations;
  }

  if (typeof expectedCommitCount === 'number' && commits.length < expectedCommitCount) {
    violations.push({
      target: 'pr-commits',
      rule: 'truncated-commits',
      message: `verified only ${commits.length} of ${expectedCommitCount} commits`,
    });
  }

  for (const entry of commits) {
    const shortSha = typeof entry?.sha === 'string' && entry.sha.length > 0 ? entry.sha.slice(0, 7) : 'unknown';
    const subject = commitSubject(entry?.commit?.message);

    if (!isConventionalHeader(subject)) {
      violations.push({
        target: shortSha,
        rule: 'conventional-subject',
        message: `commit ${shortSha} subject is not a Conventional Commit: ${JSON.stringify(subject)}`,
      });
    }

    const verification = entry?.commit?.verification;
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

const readPrNumberFromEvent = (eventPath) => {
  if (!eventPath) return null;
  const raw = fs.readFileSync(eventPath, 'utf8');
  const payload = JSON.parse(raw);
  const number = payload?.pull_request?.number;
  return number !== undefined && number !== null ? String(number) : null;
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

export const fetchPullRequest = async ({ apiUrl, repo, prNumber, token }) => {
  const base = apiUrl.replace(/\/+$/, '');
  const allowedOrigin = new URL(base).origin;

  const prUrl = `${base}/repos/${repo}/pulls/${prNumber}`;
  const { data: pr } = await fetchJson(prUrl, token);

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

  return {
    title: pr?.title ?? '',
    commits,
    expectedCommitCount: typeof pr?.commits === 'number' ? pr.commits : undefined,
  };
};

const escapeData = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (s) => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

const loadPullRequestData = async (given, env) => {
  if (given.input) {
    return JSON.parse(fs.readFileSync(given.input, 'utf8'));
  }

  const repo = given.repo ?? env.GITHUB_REPOSITORY;
  if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error('missing or invalid repository, set --repo or GITHUB_REPOSITORY');
  }

  const eventPath = given.eventPath ?? env.GITHUB_EVENT_PATH;
  const prNumber = given.pr ?? env.COMMITCHECK_PR ?? readPrNumberFromEvent(eventPath);
  if (!prNumber || !/^[1-9]\d*$/.test(String(prNumber))) {
    throw new Error('missing or invalid pull request number, set --pr or run on a pull_request event');
  }

  const apiUrl = given.apiUrl ?? env.GITHUB_API_URL ?? DEFAULT_API_URL;
  const token = given.token ?? env.GITHUB_TOKEN ?? '';

  return fetchPullRequest({ apiUrl, repo, prNumber: String(prNumber), token });
};

const main = async () => {
  const given = parseArgs(process.argv.slice(2));
  const data = await loadPullRequestData(given, process.env);
  const violations = checkPullRequest(data);

  const annotate = process.env.GITHUB_ACTIONS === 'true';
  for (const hit of violations) {
    console.log(`${hit.target}:${hit.rule}: ${hit.message}`);
    if (annotate) {
      console.log(`::error title=${escapeProperty(`commitcheck ${hit.rule}`)}::${escapeData(hit.message)}`);
    }
  }

  if (violations.length > 0) {
    console.error(`commitcheck: ${violations.length} violation(s)`);
    process.exit(1);
  }

  console.log(`commitcheck: ${data.commits.length} signed Conventional Commit(s), title valid`);
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(`commitcheck: ${error.message}`);
    process.exit(2);
  });
}
