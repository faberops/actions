# FaberOps actions

Reusable GitHub Actions for FaberOps repositories.

## copylint

Fails the job when public prose breaks the FaberOps copy rules: banned place names, wrong brand spellings, the wrong bot handle, the v2 labels (release versions such as v2.4.7 are fine), company size framing, the old domain, and the forbidden dash, semicolon and ellipsis characters. Company size framing has two halves. Phrases that name a founder or a company, such as `solo founder`, `single founder`, `sole founder`, `one-man company` and `one-person company`, are flagged wherever they appear. Size words that can also describe the reader's team, `small team`, `tiny team`, `one-person`, `one-man` and `single-person`, are flagged only when they directly describe FaberOps after `we are`, `we're`, `our` or `FaberOps is`, so copy about the reader's team such as `built for small teams`, `your tiny team`, `a one-person platform team` and `We are building for a small team.` passes. Both halves match as whole words, with a hyphen or a space, in any case, so `day-one manifest` passes. Describe the work instead. Code is not scanned for other rules: Markdown code blocks, backtick spans, `<code>` and `<pre>` elements, and URLs. Place names are the capitalised names of cities and countries. A name joined to a slash, hyphen, underscore or dot is an identifier and passes (time zones such as Europe/Warsaw, locales such as en-US, standards such as US-ASCII, hosts), and languages such as Polish or German pass. Add `copylint-disable-line` in a comment on a line to allow a legitimate quote of a banned term.

Mentions of `@faber` (in any case) are flagged, including inside code spans, fenced blocks and HTML code elements, because readers copy those commands into issue and pull request comments. Use `@faberops-bot` instead. Longer handles such as `@faberops-bot` and `@faberops`, and email addresses such as `noreply@faberops.dev` and `user@faber.example`, pass. <!-- copylint-disable-line -->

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

Each violation starts with `file:line:col:rule`, followed by guidance and the quoted match. Line breaks and control characters in the match are escaped. Inside GitHub Actions each hit is also an error annotation with the same guidance and match.

The exit code is 0 for no violations, 1 for violations, and 2 for invalid options or missing paths.

## License

Apache-2.0
