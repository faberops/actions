# actions

Reusable GitHub Actions for FaberOps repositories. Today there is one, `copylint/`: a Node script without dependencies (`copylint/copy-lint.mjs`), its composite action (`copylint/action.yml`) and its tests and fixtures in `copylint/test/`.

## Commands

Node 22 or newer. Install the standalone [Biome 2.6.10 binary](https://github.com/biomejs/biome/releases/tag/%40biomejs/biome%402.6.10) for your platform as `biome` on `PATH`. Run `git config core.hooksPath .githooks` to check the staged snapshot before each commit.

| Goal | Run |
|---|---|
| JavaScript lint and format | `biome ci --error-on-warnings copylint` |
| Tests | `node --test copylint/test/copy-lint.test.mjs` |
| The self check CI runs | `node copylint/copy-lint.mjs --root . --paths README.md AGENTS.md copylint/test/fixtures/clean` |
| Workflows and the action | `actionlint` and `zizmor --pedantic --no-online-audits .github copylint/action.yml` |

## Conventions

- A rule change comes with examples that must fail in `copylint/test/fixtures/violations/` and examples that must pass in `copylint/test/fixtures/clean/`, covered by the fixture tests.
- The README documents every rule. Update it in the same pull request.
- Consumers pin a release by its full commit SHA.
- Pin every external action by full commit SHA with a version comment.
- Commits follow Conventional Commits, for example `feat(copylint): flag a new phrase`.

## Done means

The tests and the self check pass, the README matches the behaviour, and CI is green.
