# @megorich/pie

[![CI](https://github.com/Runrioter/pie/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Runrioter/pie/actions/workflows/ci.yml)
[![version](https://img.shields.io/npm/v/@megorich/pie?label=version)](https://www.npmjs.com/package/@megorich/pie)
[![pi.dev](https://img.shields.io/badge/pi.dev-%40megorich%2Fpie-blue)](https://pi.dev/packages/@megorich/pie?q=%40megorich%2Fpie)

![pie](assets/pie.png)

Pi extensions: a searchable dashboard, side chat, file previews and raw-log.

## Install

```bash
pi install npm:@megorich/pie          # global (~/.pi/agent/settings.json)
pi install --local npm:@megorich/pie  # project only (.pi/settings.json)
```

View the package on [pi.dev](https://pi.dev/packages/@megorich/pie?q=%40megorich%2Fpie).

## Dashboard

Run `/pie dashboard` to open a fixed-height, fully bordered overlay:

- search loaded extensions, skills, MCP servers, and user/assistant/tool messages
- press `Enter` to read the selected message content; tool results are associated
  with their assistant via `toolCallId` and grouped into its detail
- cycle filters with `Tab`
- inspect the pie version, context usage, session token totals, cache hit rate,
  cost, and message/tool counts

[Full dashboard documentation](docs/dashboard.md)

## Side chat

Run `/side` or `/pie side` (optionally with a question) to open a temporary,
read-only side conversation in its own fullscreen tab:

- independent from the main coding session and not saved
- uses the current model and thinking level
- only tool: `read` (read-only files); no write, edit, bash, or web search
- switch tabs by clicking `main` / `side` in the bottom status line
- `Enter` send, `PageUp`/`PageDown` scroll, `Esc` close the side tab

[Full side chat documentation](docs/side.md)

## Status chips

A clickable status line appears below the editor:

```text
🥧 pie  raw-log ✔                    ext: 3 skill: 1 mcp: 1
```

The `pie`/`raw-log` group is on the left; `ext`/`skill`/`mcp` are right-aligned.
The widget is a single line with no extra blank lines or outer padding.

- `pie`: open package details; the chip text is bold.
- `raw-log`: toggle logging on/off. `✔` means ON (green), `✘` means OFF
  (red), and `⚠` means ERROR (red).
- `ext`, `skill`, `mcp`: expand their names horizontally inline. Click the chip
  again or the expanded names to collapse. Names are shown as `(name, name)` or
  `(none)`. Use `‹`/`›` to scroll long lists.
- The ext/skill/mcp chips use red/yellow/green theme backgrounds. `pie` has no
  chip background; `raw-log ✔` uses `toolSuccessBg`, while `raw-log ✘` and
  `raw-log ⚠` use `toolErrorBg`. The middle gap uses `toolPendingBg` so the rest
  of the bar reads as one surface. The bar spans the full terminal width with no
  outer padding.
- Names are display-only. The default footer is left intact; raw-log state is
  shown only in the chip, not duplicated in the footer.

Click handling requires fullscreen mode.

[Full status chips documentation](docs/status-chips.md)

## Extensions

### raw-log

Opt-in logger for raw model I/O. Writes JSONL request/response/stream/message
records per session runtime.

```bash
pi --pie-rawlog
/pie rawlog
/pie rawlog on|off
/pie rawlog status|path
/pie rawlog clean [--force]
```

[Full raw-log documentation](docs/raw-log.md)

### file-lines

TUI preview for `@file:line` and `@file:start-end`.

```text
@extensions/raw-log.ts:89
@extensions/raw-log.ts:89-105
```

Run `/pie preview` for a full-file, scrollable overlay with editable selection.

[Full file-lines documentation](docs/file-lines.md)

## Security

Logs contain the full conversation. Add `.pi/logs/` to the host project's
`.gitignore`; on POSIX, files are created with `0600` permissions inside a `0700`
directory. File previews read local files only in the TUI.

## License

MIT
