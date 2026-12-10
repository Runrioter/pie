# pie

Personal [pi](https://pi.dev) extensions.

## Extensions

### raw-log

Opt-in logger for raw model I/O. Writes one JSONL file per session runtime to
`<project>/.pi/logs/raw/<timestamp>-<session>.jsonl`:

| record        | contents                                                          |
| ------------- | ----------------------------------------------------------------- |
| `session`     | session id, start reason, cwd, provider, model, thinking level    |
| `request`     | the provider payload as seen by this extension                    |
| `response`    | HTTP status + redacted headers, one per HTTP attempt              |
| `stream`      | parsed provider stream events, batched, with provider/api/model   |
| `message`     | the finalized assistant message (usage, stop reason, diagnostics) |
| `session_end` | session id and shutdown reason                                    |

`request.id` (`req-0001`) correlates the records of one provider request. A
turn can contain multiple requests (for example when tools are called).

`request` is the payload at the point this extension runs; later
`before_provider_request` handlers or the transport can still rewrite it.
`response` is not emitted for WebSocket transports (for example Codex), so
those requests may only have `request`/`stream`/`message` records. `message`
is the assistant message as seen by this extension; later `message_end`
handlers can replace it. Cache warming and compaction requests are logged too,
but they do not produce a `message` record.

## Install

```bash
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
```

`/rawlog` state is in-memory. `/reload`, `/new`, `/resume`, and `/fork` recreate
the extension, so logging turns off unless `--raw-log` is set. Conversely,
`--raw-log` re-enables logging after those actions even if `/rawlog off` was
used in the previous session.

## Caveats

- `stream` events are what pi parsed, not the original SSE/HTTP bytes.
- Continuation transports (Anthropic threads, Codex WebSocket) may send only the new part of
  the conversation in `request.payload`.
- Request headers are never logged (they carry credentials); response headers are redacted by
  header name pattern.
- `after_provider_response` is not emitted for WebSocket transports, so `response` records can be
  missing.
- Cache-warming requests can overlap a real request; their records are attributed to the most
  recent `request.id`.
- Toggling `/rawlog off` then `on` in the same session appends another `session` record to the
  same file.
- Writes are asynchronous; a hard crash can lose records still queued.
- Payloads contain the full conversation — treat logs as sensitive.

## Development

```bash
npm install
npm run check
npm test
npm run format
```
