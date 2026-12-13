# @megorich/pie

Pi extensions by megorich.

## Install

```bash
pi install npm:@megorich/pie          # global (~/.pi/agent/settings.json)
pi install --local npm:@megorich/pie  # project only (.pi/settings.json)
```

## raw-log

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

### Usage

```bash
pi --pie-rawlog                 # start with logging enabled
/pie rawlog                     # show status
/pie rawlog on|off              # set explicitly
/pie rawlog status|path         # inspect state / locate the file
/pie rawlog clean [--force]     # delete existing logs
/pie help                       # show pie help
/pie rawlog help                # show rawlog help
```

`/pie` supports argument completion for subcommands and `--force`.

`/pie rawlog clean` deletes all `*.jsonl` files in the raw log directory after
confirmation; `/pie rawlog clean --force` skips confirmation. If logging is
active it is stopped first. Non-JSONL files are left alone. This also removes
logs created by older versions, including files with legacy permissions.

`/pie rawlog` state is in-memory. `/reload`, `/new`, `/resume`, and `/fork`
recreate the extension, so logging turns off unless `--pie-rawlog` is set.
Conversely, `--pie-rawlog` re-enables logging after those actions even if
`/pie rawlog off` was used in the previous session.

### Limits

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

### Caveats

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
- `request` and `message` reflect the values at this extension's handler position; later handlers
  or the transport can rewrite them.
- Toggling `/pie rawlog off` then `on` in the same session appends another `session` record to the
  same file.
- Writes are asynchronous; a hard crash can lose records still queued.
- Payloads contain the full conversation — treat logs as sensitive.

## File line preview

In the TUI, type `@path/to/file.ts:12` or `@path/to/file.ts:12-20` to preview
those lines above the editor. Quoted paths with spaces are supported:
`@"path with spaces.ts":12-20`.

The inline preview is capped by Pi's 10-line widget limit. For a larger,
scrollable view, run `/pie preview` after typing the token, or
`/pie preview <file>[:start[-end]]` directly. The overlay opens on the right side
and always shows the full file; the current line or range is highlighted.

Overlay keys:

- `↑/↓` or `j/k`: move the cursor
- `PgUp/PgDn`, `Home/End`: jump
- `v`: start or stop selecting
- `c`: clear the selection
- `Enter`: apply the selection to the editor token
- `Esc`: cancel without changing the token

Applying a selection replaces the `@file:range` token in the editor; clearing the
selection removes it.

- The inline preview is local; the prompt keeps the `@...` token. The overlay
  updates the token only when you press `Enter`.
- Only the TUI shows the preview; RPC/print modes do not.
- Inline previews show up to 8 content lines. Larger ranges show the first and
  last 3 lines with an omission marker; the hint includes the exact
  `/pie preview @file:range` command.
- The overlay can show up to 5000 lines with scrolling; long lines wrap.

## Security

Add `.pi/logs/` to the host project's `.gitignore`. On POSIX, log files are
created with `0600` permissions inside a `0700` directory, but they still contain
the full conversation, including system prompts and tool results.

## License

MIT
