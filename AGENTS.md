# AGENTS.md

Instructions for coding agents working on `@megorich/pie`.

## Project overview

`@megorich/pie` is a Pi package containing a searchable dashboard overlay for
resources, messages, and token usage; `/side`, a temporary read-only side
conversation; `file-lines`, a TUI preview for `@file:line` / `@file:start-end`;
and `raw-log`, an opt-in logger for raw model I/O. Pi loads the extensions
through the `pi.extensions` manifest in `package.json`.

The package is published to npm. Releases are published from GitHub Actions
using npm Trusted Publishing. `package.json` sets `pi.image` to the GitHub-hosted
`https://raw.githubusercontent.com/Runrioter/pie/main/assets/pie.png` for the
gallery and `pi.changelogPath` to `./CHANGELOG.md`.

## Repository layout

```text
extensions/raw-log.ts             Pi extension factory, runtime state, commands, dashboard/side wiring
extensions/file-lines.ts          TUI @file:line / @file:start-end preview
extensions/side.ts                /side temporary side-chat command
extensions/lib/file-lines-preview.ts Scrollable overlay preview + shared readLines
extensions/lib/pie-status-widget.ts Clickable status chips + details overlay
extensions/lib/pie-dashboard.ts   Searchable dashboard overlay + messages/token usage
extensions/lib/pie-dashboard-helpers.ts Pure dashboard filtering/usage helpers
extensions/lib/side-chat.ts       Fullscreen side-chat tab + in-process model loop
extensions/lib/side-helpers.ts    Side-chat prompt, types, and formatting helpers
extensions/lib/side-tabs.ts       Shared main/side tab state across extensions
extensions/lib/side-tools.ts      Side-chat read-only tool definitions
extensions/lib/raw-log-helpers.ts Pure helpers (redaction, serialization, etc.)
extensions/lib/file-lines-helpers.ts Pure file-line parsing/formatting helpers
tests/raw-log-helpers.test.ts     Helper unit tests
tests/raw-log.test.ts             Fake pi/ctx integration tests
tests/file-lines.test.ts          File-line preview tests
tests/pie-status.test.ts          Status chip and count tests
tests/pie-dashboard.test.ts       Dashboard helper/component tests
tests/side.test.ts                Side-chat controller/tab/status tests
.github/workflows/ci.yml          CI on Node 22, 24, and 26
.github/workflows/publish.yml     Tag-triggered npm Trusted Publishing
.github/dependabot.yml            npm and GitHub Actions updates
Makefile                          `make dev-link` / `make release`
.versionrc.json                   commit-and-tag-version config
README.md                         Package overview and extension links
docs/raw-log.md                   raw-log usage and record format
docs/file-lines.md                file-lines inline/overlay usage
docs/status-chips.md              status chip usage and counts
docs/dashboard.md                 dashboard search, messages, and token usage
docs/side.md                      side-chat usage and controls
docs/side-chat-retrospective.md   side-chat debugging retrospective
assets/pie.png                    Gallery preview image
assets/pie.svg                    Source for the gallery image
TODO.md                           Known gaps and remaining work
CHANGELOG.md                      Release notes
LICENSE                           MIT
```

## Commands

```bash
npm install
npm run check          # tsc --noEmit
npm test               # node --experimental-strip-types --test ...
npm run format         # prettier --write .
npm run format:check   # prettier --check .
make dev-link          # project-scope symlink for local testing
make release           # patch release
make release PART=minor
make release PART=major
```

Useful smoke tests:

```bash
pi -e ./extensions/raw-log.ts --help   # should show --pie-rawlog
pi --approve --help                    # loads project-local extensions
npm pack --dry-run                     # inspect published tarball
npm publish --dry-run                  # optional; do not publish locally
```

Do not run `npm publish` locally. Publish by pushing a `v*` tag; GitHub Actions
does the rest.

## Agent workflow

- After code changes, run `npm run check`, `npm test`, and
  `npm run format:check`.
- Do not commit or push automatically. Show the diff/summary and wait for the
  user's explicit confirmation before running `git commit` or `git push`.

## Local project-scope testing

Create a project-local symlink so Pi auto-discovers both extensions:

```bash
make dev-link
```

This creates `.pi/extensions -> ../extensions`. `.pi/` is gitignored.

Run `pi --approve` (or trust the project) to load project-local extensions.
`/reload` picks up edits. `pi -e .pi/extensions` does not work because `-e`
expects a file or package; use `pi --approve` or
`pi -e .pi/extensions/raw-log.ts` for one extension.

## Slash commands

```text
/pie                          Show pie help
/pie help                     Show pie help
/pie rawlog                   Show raw-log status
/pie rawlog on|off            Enable or disable logging
/pie rawlog status|path       Inspect state / locate the file
/pie rawlog clean [--force]   Delete existing logs
/pie rawlog help              Show rawlog help
/pie preview [file[:range]]   Open a scrollable file preview
/pie dashboard                Open the pie dashboard
/pie side [question]          Open a temporary side conversation
/side [question]              Alias for /pie side
```

Parsing uses `commander`. The command tree is built in `buildPieCommand`.
Argument completion is derived from the same tree by `getPieCompletions`.

## Architecture

- `createRawLogExtension(options)` returns the Pi factory. The default export
  uses the defaults.
- Options: `maxFileBytes`, `maxRecordBytes`, `maxPendingBytes`,
  `maxPendingRecords`, `writeTimeoutMs`.
- Runtime state includes `enabled`, `broken`, `logFile`, `logDir`, `sessionId`,
  request/warm sequence counters, stream buffers, `writeChain`, `generation`,
  `logBytes`, `part`, and pending-write counters.
- Records: `session`, `request`, `response`, `stream`, `message`, `session_end`.
- Normal requests use `req-0001`; cache-warming requests use `warm-0001` and
  `kind: "cache_warm"`.
- Cache warming is detected with `ctx.isIdle()` plus a max-token value of `1`
  or `16` (OpenAI Responses/Codex clamp one token to 16).
- Writes are asynchronous and serialized through `writeChain`. `generation`
  prevents stale writes from a previous session from affecting the current one.
- `pendingBytes` / `pendingRecords` cap the queue. `withTimeout` bounds each
  write. Failures call `markBroken`, which stops logging and marks the status
  chip `raw-log ⚠`.
- Rotation uses `shouldRotate` and `formatLogFileName(..., part)`. Rotated files
  start with a `session` record whose `reason` is `rotation`.
- Oversized records are replaced with a small record containing `truncated`,
  `originalBytes`, and a `preview`.
- `safeStringify` handles BigInt and circular references.
- `redactHeaders` redacts sensitive response headers by name pattern. Request
  headers are never logged.
- On POSIX, the log directory is `0700` and files are `0600`; existing files and
  directories are chmod'ed on enable.
- `/pie rawlog clean [--force]` stops logging, deletes `*.jsonl` files, and resets
  runtime state via `resetLogState`.
- `extensions/file-lines.ts` registers a TUI autocomplete provider in
  `session_start`. It parses `@file:12` / `@file:12-20`, reads only the requested
  lines, and shows a preview widget above the editor. The widget is cleared on
  input and session shutdown.
- `extensions/lib/file-lines-preview.ts` owns the shared line reader and the
  `/pie preview` overlay. The overlay uses `ctx.ui.custom({ overlay: true })`,
  anchors on the right, wraps long lines, and scrolls with arrows/PgUp/PgDn.
  It always shows the full file (up to 5000 lines) and highlights the current
  selection. `v` selects, `c` clears, `Enter` applies, and `Esc` cancels.
  `updateEditorSelection` replaces or removes the `@file:range` token in the
  editor. Colors come from theme tokens (`borderAccent`, `accent`, `dim`,
  `selectedBg`); do not hard-code colors.
- Inline previews are limited by Pi's 10-line widget cap; larger ranges show the
  first and last 3 lines with an omission marker. The hint includes the exact
  `/pie preview @file:range` command. The overlay can show up to 5000 lines.
- Inline previews do not rewrite the prompt. The overlay applies the selected
  range to the editor token on `Enter`. If the model should receive the lines,
  add an `input` transform separately.
- `extensions/side.ts` registers `/side`; `/pie side` is also wired in `raw-log.ts`.
  `extensions/lib/side-chat.ts` opens a fullscreen side-chat tab by swapping
  `ViewportTUI.setLayoutRoot()` between the original main layout root and a
  `VStack` page with header, conversation `ScrollView`, input (an `Editor` with
  the main editor's border color and padding; side-chat hints above its top
  border), status line, and the main session footer reused from the main
  layout. It requires fullscreen TUI mode; there is no overlay fallback. The
  main page is not rendered while the side tab is active, so wheel scrolling and
  selection/copy stay within the side conversation. `extensions/lib/side-tabs.ts`
  keeps the shared `main`/`side` tab state on `globalThis[Symbol.for(...)]`
  because Pi loads each extension with a separate module cache. The bottom
  `PieStatusWidget` renders clickable `main`/`side` tabs and a `side ●`
  streaming indicator; the side page gets its own status widget through the
  factory registered by `raw-log.ts`. A hidden zero-size overlay guards TUI mode
  switching and provides the TUI instance/lifecycle. The model loop runs through
  `ctx.modelRegistry.streamSimple()` with a dedicated general-purpose system
  prompt. Side messages are ephemeral and never written to the main session.
  The only tool is `read` (via `createReadTool`); there is no write/edit/bash or
  web search. The shared tab state prevents stacking. The `read` tool is only
  exposed for file/path requests (conceptual questions get no tools), and
  questions about chat templates, thinking tags, special tokens, or tool-call
  formats disable reasoning for that turn plus a prompt guard against literal
  tags/special tokens, because server-side reasoning/tool parsers can otherwise
  split or misparse quoted tags. The loop retries transient stream errors (and
  streams that end without a terminal event) up to 2 times, continues
  `length`-truncated replies up to 3 times with a hidden continuation prompt
  when the reply already has answer text (thinking-only truncations stop with a
  notice), hides thinking blocks from continuation replies, and fails truncated
  tool calls instead of executing them. Streaming
  content is wrapped incrementally (`IncrementalWrappedText`) and finalized
  messages are cached so long thinking blocks do not re-wrap on every render.
  Assistant text blocks render through `Markdown` with a theme built from the
  active theme (streaming reuses one `Markdown` per text block; finalized lines
  are cached), while thinking/tool-call blocks stay on the compact incremental
  path. `session_shutdown` closes an open side tab and restores the main layout
  root.
- `extensions/lib/pie-dashboard.ts` is opened by `/pie dashboard` in
  `raw-log.ts` and uses a centered, fully bordered
  `ctx.ui.custom({ overlay: true })` dashboard. It searches loaded
  ext/skill/MCP resources and user/assistant/tool messages, cycles filters with
  `Tab`, opens message details with `Enter`, associates tool results with their
  assistant via `toolCallId`, and shows context usage,
  the pie version, session token totals, cache hit rate, cost, and message/tool
  counts. Token
  totals are computed from `ctx.sessionManager.getEntries()`; context usage comes
  from `ctx.getContextUsage()`. The `dashboardOpen` guard prevents stacking.
- `extensions/lib/pie-status-widget.ts` registers a clickable status widget with
  `ctx.ui.setWidget(..., { placement: "belowEditor" })` in `session_start`. It
  shows a bold `🥧 pie` chip, raw-log state, and `ext: N`/`skill: N`/`mcp: N` chips. The left
  group is `pie` + `raw-log`; `ext`/`skill`/`mcp` are right-aligned. Chips within
  each group are adjacent with no gaps; ext/skill/mcp use
  `toolErrorBg`/`searchMatchBg`/`toolSuccessBg`. `pie` has no chip background;
  `raw-log ✔` uses `toolSuccessBg`; `raw-log ✘` and `raw-log ⚠` use
  `toolErrorBg`; the middle gap uses `toolPendingBg`. Clicking `raw-log` toggles logging; clicking
  `ext`/`skill`/`mcp` expands names horizontally inline as `(name, name)` or
  `(none)` with `‹`/`›` scrolling. Clicking the expanded names collapses the
  chip; names are otherwise display-only. Clicking `pie` opens
  a details overlay via `ctx.ui.custom({ overlay: true })`. The widget is a
  single line with no outer padding or blank lines. Mouse clicks require
  fullscreen mode; the default footer is left intact.
  Do not call `ctx.ui.setStatus` for raw-log state; the chip is the only status
  display, so the default footer does not duplicate it.
- Counts are best-effort: extensions come from extension commands, tools, MCP
  registrations, plus the bundled `file-lines` extension; skills come from
  `skill:` commands; MCP servers come from registrations and `mcp__<server>__`
  tool names.

## Invariants and gotchas

- Keep JSONL valid: one JSON object per line, never partial lines.
- Do not block the provider stream with synchronous filesystem calls. Use the
  async write queue.
- Do not log request headers. Response headers must go through `redactHeaders`.
- Do not put host-provided packages in `dependencies`. Keep
  `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` in
  `peerDependencies` with `"*"` and in `devDependencies` for local types/tests.
- Keep the `files` whitelist in `package.json` correct. It must include
  `extensions`, `docs`, `assets`, `README.md`, `LICENSE`, and `CHANGELOG.md`.
  Tests, CI, TODO, and AGENTS are repo-only.
- Keep `package.json` version and the git tag in sync. The publish workflow
  verifies this.
- Never move or reuse a published tag. Bump the version instead.
- `.pi/` logs are ignored and sensitive. Do not commit them.
- Cache-warming overlap is still heuristic: late warm events can be attributed
  to a real request. See TODO.md.
- `after_provider_response` is not emitted for WebSocket transports, so
  `response` records can be missing.
- CLI parsing uses `commander`. The command tree is `/pie rawlog ...`; extend
  `buildPieCommand` rather than hand-rolling subcommand parsing.
- Argument completion is derived from the same Commander tree by
  `getPieCompletions`.
- `commander` is a runtime dependency. Keep it in `dependencies`; Pi installs it
  for distributed packages.
- `rawlog` has no subcommand and shows status; `rawlog help` shows its help.
- `clean` accepts `-f, --force`.
- `request.payload` and `message` are the values at this extension's handler
  position, not necessarily the final wire payload.
- `/pie rawlog` state is in-memory. `/reload`, `/new`, `/resume`, and `/fork` reset
  it. `--pie-rawlog` re-enables logging after those actions.

## Testing

- Add tests for every behavior change.
- Put pure logic in `extensions/lib/raw-log-helpers.ts`,
  `extensions/lib/file-lines-helpers.ts`, or
  `extensions/lib/pie-dashboard-helpers.ts` and add unit tests in the matching
  helper test file.
- Integration tests use a fake `pi`/`ctx` in `tests/raw-log.test.ts`.
  `ctx.isIdle`, `ctx.hasUI`, and `ui.confirm` are mutable for test scenarios.
- File-line preview tests live in `tests/file-lines.test.ts`; they fake
  `addAutocompleteProvider`, `setWidget`, and `ui.custom`, cover selection
  editing/editor token updates, and use temporary files.
- Status chip tests live in `tests/pie-status.test.ts`; they cover resource
  counts, chip rendering, raw-log toggling, horizontal expansion/scrolling, and
  the pie details overlay.
- Dashboard tests live in `tests/pie-dashboard.test.ts`; they cover resource
  and message filtering, message content extraction, tool-result association,
  session usage aggregation, formatting, overlay rendering, detail
  opening/closing, search, filter cycling, and closing.
- Side-chat tests live in `tests/side.test.ts`; they cover the read-only tool
  set, file reading, controller streaming, tool-call rounds, fullscreen tab
  switching/closing, status-line tabs, and command registration.
- Use temporary directories and clean them up in `finally`.
- Run `npm run format` before committing. CI runs `check`, `test`, and
  `format:check` on Node 22, 24, and 26.
- The test script uses `--experimental-strip-types`. Run local tests with the
  already-installed Node version; the CI matrix covers the other versions.
- Do not download extra Node versions (`npx node@X`, `nvm install`,
  `mise install`, Docker images, etc.) just to validate a CI matrix change.

## CI verification policy

- For workflow-only changes (Node matrix, action versions, permissions), edit
  the workflow and push. Let GitHub Actions verify the matrix.
- Do not install or download extra Node versions locally just to test a CI
  matrix change. It wastes disk space and time.
- Run local checks with the already-installed Node: `npm run check`,
  `npm test`, `npm run format:check`.
- If CI fails, fix forward with a follow-up commit and push.
- Only install another Node version when the user explicitly asks, or when a CI
  failure cannot be diagnosed from logs.

## Release

1. Use Conventional Commits for changes: `feat:`, `fix:`, `perf:`, `refactor:`.
   `docs`, `test`, `build`, `ci`, and `chore` commits are hidden from the
   changelog by `.versionrc.json`.
2. Run `make release` for a patch release, or `make release PART=minor` /
   `make release PART=major`.
3. `make release` checks for a clean tree, the `main` branch, and that local
   `main` is not behind `origin/main`. It then runs `check`/`test`/`format:check`,
   runs `commit-and-tag-version`, and pushes the commit and annotated tag.
   `commit-and-tag-version` bumps the version, updates `CHANGELOG.md`, and puts
   both in the same release commit. Do not edit `CHANGELOG.md` manually for a
   release.
4. GitHub Actions `publish.yml` runs on the `v*` tag, verifies the tag matches
   `package.json`, skips versions already on npm, and publishes through npm
   Trusted Publishing.

If a release contains only hidden commit types, the generated changelog section
can be empty. Use a `feat:` or `fix:` commit, or adjust `.versionrc.json`.

Trusted Publisher configuration on npmjs.com:

- Organization or user: `Runrioter`
- Repository: `pie`
- Workflow filename: `publish.yml`
- Allowed actions: enable `npm publish`

The trusted publisher configuration is already validated by the `0.1.1` and
`0.2.0` releases. If you recreate it, the first successful publish must happen
within 2 days.

Never publish locally. If an emergency manual publish is unavoidable, ensure the
tag and `package.json` version match, and note that provenance is not generated
for a local publish.

## CI and dependencies

- CI runs on Node 22, 24, and 26.
- CI skips pushes and pull requests that only change Markdown, docs, images, or
  `LICENSE`.
- CI is the source of truth for matrix Node versions. Do not install extra Node
  versions locally just to validate workflow changes; push and let CI verify.
- The publish workflow uses Node 24 and npm 11 for Trusted Publishing.
- Dependabot checks npm dependencies and GitHub Actions weekly. Minor/patch npm
  updates are grouped.
- `npm audit` currently reports low-severity dev-only advisories from Pi's
  `minimatch` dependency. Do not run `npm audit fix --force`; it downgrades Pi to
  1.7.0.

## Dependency updates

Dependabot opens PRs for npm and GitHub Actions. Triage by risk:

- npm patch/minor (grouped): merge after CI is green.
- npm major: read the release notes. Merge only if CI is green and no code or
  config changes are needed; otherwise defer or ignore the major version.
- `commander` (runtime): review release notes, run tests, and release a new
  package version after merging.
- `@earendil-works/pi-coding-agent` (host-provided): compatibility-sensitive.
  Check the Pi changelog and run the extension tests. Keep it in
  `devDependencies` and `peerDependencies`, never `dependencies`.
- GitHub Actions: review the action release notes. Green CI is a strong signal;
  merge grouped updates together.
- Dev-only updates do not require a package release.

Workflow:

1. `gh pr list --author app/dependabot --state open`
2. `gh pr view <n> --json title,mergeable,statusCheckRollup`
3. `gh pr checks <n> --watch`
4. `gh pr diff <n>`
5. If the branch is behind `main` (for example after a CI matrix change),
   comment `@dependabot rebase` and wait for checks.
6. Merge one lockfile-changing PR at a time:
   `gh pr merge <n> --squash --delete-branch`
7. Rebase the remaining PRs (`@dependabot rebase`) and repeat.
8. If CI fails, `gh pr checkout <n>`, run `npm ci`, fix, and push to the
   Dependabot branch; or close it and open a manual PR.
9. If an update is not wanted, comment `@dependabot ignore this major version`
   or close the PR.

Do not merge multiple lockfile PRs simultaneously. Do not run
`npm audit fix --force` (it downgrades Pi). Do not install extra Node versions
locally just to validate a Dependabot PR; CI covers the matrix.

## Documentation

- `README.md` is the package overview: install, extension list, short usage, and
  links to per-extension docs.
- Put per-extension usage in `docs/<extension>.md` and link it from README.
- Put development, release, CI, and architecture details in this file.
- Put remaining work and known limitations in `TODO.md`.
- Keep README, docs, AGENTS.md, and TODO.md in sync when behavior changes.

## Security

- Logs contain the full conversation. Treat them as sensitive.
- Never commit `.pi/logs`.
- Do not add silent payload redaction. `raw-log` is intentionally raw; any
  redaction must be opt-in and documented.
