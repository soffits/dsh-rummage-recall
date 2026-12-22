# Maintainer notes

A DeepSeek Harness bundle: a host row on `agent/pre-step` that runs `rummage recall --hook` for messages a person wrote, plus a Web client half that draws each recall as a row and shows a memory badge above the composer. Two human slash commands, no tools. Users read `README.md`; this file and `docs/` are for whoever changes the code.

## Layout

- `index.js`: the host row. Config schema, the two listeners, the two commands and the badge's route.
- `src/recall.js`: everything the host does, with no DSH imports (DSH's factories are passed in), so the tests run it on fakes: which messages count as a person's, the hook input, running the command, reading the reply, the leads message, the deferred skip record.
- `src/page.js`: the now page: which model may see it, refreshing the file, cutting it to size, what each session already saw, and the whole page or only its changes. No DSH imports.
- `src/status.js`: the newest `rummage` status object per session, refreshed lazily for the badge (progress-file stat, then `rummage status --line --json`), and the pause/resume commands. `src/routes.js`: the badge's `/api/dsh-rummage-recall/status` route.
- `client.js`: the browser half, loaded by DSH's module loader (one self-contained file, only `react` required). A conversation Definition claims the leads message and the skip record; the row view copies the host's tool-row markup and CSS under the `drr-` prefix.
- `test/`: unit tests; `test/fixtures/fake-rummage.mjs` stands in for rummage (its behaviour follows words in the prompt; with `FAKE_RUMMAGE_STATE` it also plays index progress, `status` and pause/resume).
- `tools/e2e.mjs`: a real DSH in a throwaway `DSH_HOME` under `.e2e/`, a scripted model, the fake rummage.

## Rules for changes

- Recall logic (what to return, ranking, budgets, masking, which prompts are worth recalling) belongs in rummage, not here. This plugin passes settings through and places the reply.
- The leads go into a user message, never the system prompt.
- The skip record is a plugin record (`plugin:rummage-recall/outcome`, ignorable) and is appended only after the person's message is in the log, outside that event's delivery.
- A recall that fails never blocks or changes the message; it logs once per outage.
- The `rummage` status object is display-only: never put it into the model's text. The badge never opens rummage's index; it stats the progress file rummage names and runs `rummage status`.
- No comments in code. Names and structure explain it; keep one only when the code cannot be understood without it, or a file header must carry it (licence, tool directive, shebang). Never add a comment that restates a line, narrates a change or describes the setup.

## Checks

- `npm run check` and `npm test` run in CI on Node 22 and 24.
- `node tools/e2e.mjs` needs the `dsh` CLI on PATH and takes about half a minute; run it before a release that touches the host side. It never touches a real `DSH_HOME`; keep it that way.
- Client changes: look at the row in a real Web UI (a throwaway `dsh --profile web --no-open` with `DSH_HOME` set to a temp dir works) before releasing.

## Working on the project

- Everything in the repo is English.
- Ordinary implementation choices are yours: write the choice and a one-line reason in `docs/decisions.md`.
- Commit on a branch; merge, tag and publish only when the task asks for it.

## Git

- PR titles are Conventional Commit subjects (`feat: ...`, `fix(scope): ...`), because a squash merge makes the title the commit on the default branch; CI checks it.
- Versions follow semver, and the bump comes from the commit types since the last tag, not from feel: below 1.0, `feat` or a breaking change (`!` / `BREAKING CHANGE`) is a minor bump and `fix`/`perf` a patch; from 1.0, breaking is major, `feat` minor, `fix` patch; docs/ci/chore/test alone need no release. The release check (`.github/workflows/release-check.yml`, `.github/scripts/release-bump-check.py`) fails a tag whose bump is too small; run the script with the new version before tagging.
- Releases: after bumping the version and `CHANGELOG.md` and merging, pushing the tag `vX.Y.Z` runs `.github/workflows/publish.yml`, which publishes to npm by trusted publishing (OIDC, with provenance, no stored token; the package's trusted publisher on npmjs.com names this repo and `publish.yml`, so renaming either breaks it) and creates the GitHub release. Don't publish by hand.
