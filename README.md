# pie

Personal [pi](https://pi.dev) extensions.

## Extensions

### raw-log

Opt-in logger for raw model I/O. Writes JSONL files per session runtime to
`<project>/.pi/logs/raw/<timestamp>-<session>[-partN].jsonl`:

| record        | contents                                                                      |
| ------------- | ----------------------------------------------------------------------------- |
| `session`     | session id, start/rotation reason, part, cwd, provider, model, thinking level |
| `request`     | the provider payload as seen by this extension                                |
| `response`    | HTTP status + redacted headers, one per HTTP attempt                          |
| `stream`      | parsed provider stream events, batched, with provider/api/model               |
| `message`     | the finalized assistant message (usage, stop reason, diagnostics)             |
| `session_end` | session id and shutdown reason                                                |

`request.id` (`req-0001`) correlates the records of one provider request. A
turn can contain multiple requests (for example when tools are called).

Cache-warming requests are detected while the agent is idle and the payload
asks for a small max-token value (`1`, or `16` for OpenAI Responses). They are
written with `kind: "cache_warm"` and ids like `warm-0001`, so they do not
overwrite the normal request id. They do not produce a `message` record.
Compaction and summarization requests are logged as normal requests.

`request` is the payload at the point this extension runs; later
`before_provider_request` handlers or the transport can still rewrite it.
`response` is not emitted for WebSocket transports (for example Codex), so
those requests may only have `request`/`stream`/`message` records. `message`
is the assistant message as seen by this extension; later `message_end`
handlers can replace it.

## Install

```bash
pi install npm:@megorich/pie      # from npm
pi install --local /path/to/pie   # project only (.pi/settings.json)
pi install /path/to/pie           # global (~/.pi/agent/settings.json)
pi -e /path/to/pie                # one run, no settings change
```

Add `.pi/logs/` to the host project's `.gitignore` — logs contain the full
conversation. On POSIX, log files are created with `0600` permissions inside a
`0700` directory.

## Usage

```bash
pi --raw-log          # start with logging enabled
/rawlog               # toggle
/rawlog on|off        # set explicitly
/rawlog status|path   # inspect state / locate the file
/rawlog clean [force] # delete existing logs (force skips confirmation)
```

`/rawlog clean` deletes all `*.jsonl` files in the raw log directory after
confirmation; `/rawlog clean force` skips confirmation. If logging is active it
is stopped first. Non-JSONL files are left alone. This also removes logs created
by older versions, including files with legacy permissions.

`/rawlog` state is in-memory. `/reload`, `/new`, `/resume`, and `/fork` recreate
the extension, so logging turns off unless `--raw-log` is set. Conversely,
`--raw-log` re-enables logging after those actions even if `/rawlog off` was
used in the previous session.

## Limits

- Files rotate at 50 MiB. Rotated files use a `-partN` suffix and start with a
  `session` record whose `reason` is `rotation`.
- A single record over 10 MiB is replaced by a small record with
  `truncated: true`, `originalBytes`, and a 512-byte `preview`.
- The async write queue is capped at 64 MiB / 10,000 records; a write times out
  after 30 seconds. On overflow or timeout, logging stops with `raw-log ERROR`.
  A timed-out write is abandoned; the underlying OS write may still complete.
- BigInt values are serialized as strings and circular references as
  `[circular]`.
- On POSIX, existing log files are chmod'ed to `0600` and the log directory to
  `0700` when logging starts.

## Caveats

- `stream` events are what pi parsed, not the original SSE/HTTP bytes.
- Continuation transports (Anthropic threads, Codex WebSocket) may send only the new part of
  the conversation in `request.payload`.
- Request headers are never logged (they carry credentials); response headers are redacted by
  header name pattern.
- `after_provider_response` is not emitted for WebSocket transports, so `response` records can be
  missing.
- Cache-warming requests are detected by the agent being idle and a small max-token value (`1`,
  or `16` for OpenAI Responses). A background request with those values can be classified as
  cache warming. If a warm request overlaps a real request, late warm events can still be
  attributed to the real request.
- Toggling `/rawlog off` then `on` in the same session appends another `session` record to the
  same file.
- Writes are asynchronous; a hard crash can lose records still queued.
- Payloads contain the full conversation — treat logs as sensitive.

## Release

Releases are published from GitHub Actions using npm Trusted Publishing. The
workflow is [`.github/workflows/publish.yml`](.github/workflows/publish.yml) and
runs on `v*` tags.

1. Update `CHANGELOG.md`.
2. Run:

   ```bash
   make release
   ```

   This checks that the working tree is clean and you are on `main`, runs
   `check` / `test` / `format:check`, bumps the patch version, creates a tag, and
   pushes the commit and tag. Use `make release PART=minor` for a minor release.

3. GitHub Actions verifies the tag matches `package.json`, runs checks, and
   publishes with provenance.

Before the first automated release, configure the package's Trusted Publisher on
npmjs.com:

- Organization or user: `Runrioter`
- Repository: `pie`
- Workflow filename: `publish.yml`
- Allowed actions: enable `npm publish`

The workflow skips versions that are already on npm. Since `0.1.0` was published
manually, the first workflow validation must be a new version such as `0.1.1`.

## Development

```bash
npm install
npm run check
npm test
npm run format
npm run format:check
```

CI runs `check`, `test`, and `format:check` on Node 22 and 24. The publish
workflow runs on `v*` tags and uses npm Trusted Publishing. Dependabot checks
npm dependencies and GitHub Actions weekly via
[`.github/dependabot.yml`](.github/dependabot.yml).

See [TODO.md](TODO.md) for remaining work and known limitations.
