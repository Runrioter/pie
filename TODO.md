# TODO

Open work for `pie` (raw-log and file-line previews). See [README](README.md)
for user-facing behavior and [AGENTS.md](AGENTS.md) for development notes.
Priorities are suggestions, not commitments.

## Correctness / Pi API limits

- [ ] Add explicit `error` records for WebSocket transports and errors that
      arrive inside an already started SSE stream. `after_provider_response`
      does not fire for those cases. Consider logging `message_end` assistant
      error messages and/or `turn_end` / `agent_end` outcomes as `type: "error"`.
- [ ] Serialize `enable` / `disable` / session transitions with a mutex or
      transition queue. `/pie rawlog on|off` and session events can interleave while
      `disable` is awaiting `writeChain`.
- [ ] Revisit per-request correlation if Pi ever exposes a request id on
      `provider_stream_event`. Cache-warming separation is currently heuristic
      (`ctx.isIdle()` + max tokens `1`/`16`); late warm events can still be
      attributed to a real request when both overlap.
- [ ] Capture the final wire payload if Pi adds a post-`before_provider_request`
      hook. Today `request.payload` is the payload at this extension's handler
      position; later handlers and the transport can rewrite it. The same
      applies to `message_end` replacements.

## Robustness

- [ ] Add a schema `version` to `session` records plus more debugging metadata:
      Pi version, extension version, session file, request URL/baseUrl
      (redacted).
- [ ] Add an optional payload-redaction mode for `location` / `referer`
      headers, signed URLs, and token-like fields in payloads and tool results.
- [ ] Consider pre-serialization size checks for very large `payload` /
      `message` / `events` values to avoid allocating a huge JSON string before
      truncation.
- [ ] Consider automatic log retention/cleanup (by age/count); manual
      `/pie rawlog clean` is implemented.
- [ ] Consider a short debounce flush for cache-warming stream events so
      warm-only idle sessions do not hold events until the next turn or
      shutdown.
- [ ] Add tests for the extension-level write timeout path, transition races,
      stale generation writes, session replacement, WebSocket behavior, and real
      Pi hook ordering.
- [ ] Document and test permission behavior on non-POSIX platforms.

## Engineering / release

- [ ] Add a real Pi end-to-end test with a mock provider (or `pi -p` against a
      local fake server) covering actual hook order, retries, and session
      replacement.
- [ ] Add coverage reporting and a threshold (`node --experimental-test-coverage`
      or `c8`).
- [x] Prepare npm package metadata: remove `private`, add
      license/repository/author/files/CHANGELOG/publishConfig.
- [x] Publish `0.1.0` manually.
- [x] Add a GitHub Actions publish workflow using npm Trusted Publishing.
- [x] Configure the npm Trusted Publisher for `Runrioter/pie` and
      `.github/workflows/publish.yml`, allowing `npm publish`.
- [x] Publish automated releases (`0.1.1`, `0.2.0`) through Trusted Publishing.
- [ ] Optionally add `pi.image` / `pi.video` gallery previews.
- [ ] Revisit the low-severity `npm audit` advisory in Pi's `minimatch`
      dependency. Current action is none because `npm audit fix --force` would
      downgrade Pi to 1.7.0.
- [ ] Consider a versioning policy.
- [ ] Consider `.nvmrc` / `.node-version` or a `packageManager` field.
- [ ] Consider a dedicated JSONL schema reference if the record format grows
      beyond the README table.

## Done

- [x] `/pie rawlog clean [--force]` for deleting existing logs
- [x] Sensitive-header redaction and file/directory permissions
- [x] Broken-state handling and error status
- [x] Async write queue with ordering
- [x] Log rotation, record truncation, queue backpressure, write timeout
- [x] BigInt / circular-reference safe serialization
- [x] Session-id sanitization and existing-file chmod
- [x] Cache-warming separation from normal requests
- [x] Unit and integration tests
- [x] Prettier, `engines`, `peerDependencies`
- [x] CI on Node 22, 24, and 26
- [x] Dependabot for npm dependencies and GitHub Actions
- [x] `make release` target for version bump, tag, and push
- [x] Split user-facing README from coding-agent instructions in AGENTS.md
- [x] Rename the global command to `/pie` and add Commander-based subcommands
- [x] Add argument autocomplete for `/pie rawlog` subcommands and `--force`
- [x] Add TUI previews for `@file:12` and `@file:12-20`
- [x] Add `/pie preview` full-file scrollable overlay with editable selection
- [x] Add project-scope dev symlink (`make dev-link`)
- [x] Split per-extension usage into `docs/raw-log.md` and `docs/file-lines.md`
- [x] Add gallery preview image and explicit `pi.changelogPath`
- [x] Automate changelog generation with `commit-and-tag-version`
- [x] Add clickable status chips with horizontal expansion
