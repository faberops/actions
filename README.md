# FaberOps actions

Reusable GitHub Actions for FaberOps repositories.

## copylint

Fails the job when public prose breaks the FaberOps copy rules: banned place names, wrong brand spellings, the v2 labels (release versions such as v2.4.7 are fine), company size framing, the old domain, and the forbidden dash, semicolon and ellipsis characters. Company size framing has two halves. Phrases that name a founder or a company, such as `solo founder`, `single founder`, `sole founder`, `one-man company` and `one-person company`, are flagged wherever they appear. Size words that can also describe the reader's team, `small team`, `tiny team`, `one-person`, `one-man` and `single-person`, are flagged only when the sentence frames them as us, after `we are`, `we're`, `our` or `FaberOps is`, so `built for small teams`, `your tiny team` and `a one-person platform team` pass. Both halves match as whole words, with a hyphen or a space, in any case, so `day-one manifest` passes. Describe the work instead. Code is not scanned: Markdown code blocks, backtick spans, `<code>` and `<pre>` elements, and URLs. Place names are the capitalised names of cities and countries. A name joined to a slash, hyphen, underscore or dot is an identifier and passes (time zones such as Europe/Warsaw, locales such as en-US, standards such as US-ASCII, hosts), and languages such as Polish or German pass. Add `copylint-disable-line` in a comment on a line to allow a legitimate quote of a banned term.

| Input | Default | Meaning |
| --- | --- | --- |
| `paths` | `.` | Newline separated files or directories |
| `extensions` | `.md,.mdx` | Extensions scanned inside directories |
| `exclude` | empty | Newline separated path prefixes to skip |
| `prose-only-extensions` | `.md,.mdx` | Extensions where the three dots and semicolon rules apply |

```yaml
permissions:
  contents: read

jobs:
  copylint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: faberops/actions/copylint@52daef908a50e1656ddb92b0321ea048c6adcc9c # v1.1.0
        with:
          paths: |
            docs
            README.md
          exclude: |
            docs/generated
```

Pin the full commit SHA of a release tag, as above.

### Run locally

Node 22 or newer, no dependencies:

```sh
node copylint/copy-lint.mjs --root . --paths docs README.md --exclude docs/generated
```

Output is `file:line:col:rule`. The exit code is 1 when there are violations. Inside GitHub Actions each hit is also an error annotation.

## commitcheck

Fails a pull request or merge group when the pull request title or any commit subject is not a Conventional Commit, when any commit is not signed and verified by GitHub, or when the pull request head SHA or metadata changes during the check. Accepted types are `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore` and `revert`, with an optional scope in parentheses and an optional `!` before `: `. Commits signed by GitHub, including Dependabot (`chore(deps): ...`) and GitHub Apps committing through the API, pass when their subjects and pull request title follow Conventional Commits.

Run `commitcheck` from a workflow controlled on the default branch (`pull_request_target` and `merge_group`), not from a `pull_request` workflow that the pull request can edit. Do not check out pull request code in that workflow. Setting `status-context` binds the result as a commit status on the exact head SHA being evaluated (`pull_request.head.sha` or `merge_group.head_sha`). Enabling a GitHub merge queue and requiring the `Commit check` status check on the default branch ensures the current pull request title is enforced at merge time on a fresh merge-group SHA, rather than relying on an asynchronous rerun after a title edit.

| Input | Default | Meaning |
| --- | --- | --- |
| `token` | `${{ github.token }}` | GitHub token with `pull-requests: read`, `statuses: write` when `status-context` is set, and `contents: read` on `merge_group` |
| `head-sha` | event head SHA | Expected head commit SHA to verify (`pull_request.head.sha` or `merge_group.head_sha`) |
| `status-context` | empty | Commit status context to post on the verified head SHA |

```yaml
on:
  pull_request_target:
    types:
      - opened
      - synchronize
      - reopened
      - edited
  merge_group:
    types:
      - checks_requested

permissions: {}

jobs:
  commitcheck:
    name: Commit check
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: read
      statuses: write
    steps:
      - uses: faberops/actions/commitcheck@<release-sha> # <release-tag>
        with:
          status-context: Commit check
```

Pin the full commit SHA of a release tag that includes `commitcheck`.

### Run locally

Node 22 or newer, no dependencies:

```sh
node commitcheck/commit-check.mjs --repo faberops/actions --pr 1 --head-sha <40-hex-sha>
```

Output is `target:rule: message`. The exit code is 0 when clean, 1 on violations and 2 on usage, consistency or API errors. Inside GitHub Actions each violation is also an error annotation.

## License

Apache-2.0
