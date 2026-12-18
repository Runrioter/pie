# Status chips

A clickable status line shown below the editor. Part of
[`@megorich/pie`](../README.md).

```text
🥧 pie  raw-log ✔                    ext: 3 skill: 1 mcp: 1
```

The `main`/`side` tabs (shown while side chat is open), `pie`, and `raw-log`
group are on the left; `ext`/`skill`/`mcp` are right-aligned.
Chips within each group are adjacent with no gaps. The space between the two
groups flexes with the terminal width and uses the `toolPendingBg` theme token,
so the whole bar reads as one surface. The widget is a single line with no outer
padding or blank lines; the bar spans the full terminal width.

## Chips

| chip                | meaning                                    |
| ------------------- | ------------------------------------------ |
| `main` / `side`     | Page tabs while side chat is open          |
| `pie`               | Pie package information (bold, no chip bg) |
| `raw-log ✔ / ✘ / ⚠` | ON (green) / OFF (red) / ERROR (red)       |
| `ext: N`            | Loaded extension count (red background)    |
| `skill: N`          | Loaded skill count (yellow background)     |
| `mcp: N`            | Loaded MCP server count (green background) |

## Interactions

- While side chat is open, click `main` or `side` to switch pages. The active
  tab uses `selectedBg`; the inactive tab uses `toolPendingBg`. `side ●` means
  the side conversation is still streaming while you are on the main tab.
- Click `pie` to open the package details overlay.
- Click `raw-log` to toggle logging. `ERROR` retries enabling.
- Click `ext`, `skill`, or `mcp` to expand its names horizontally in the same
  line. Names are wrapped in parentheses and comma-separated, for example
  `ext: 3 (raw-log.ts, file-lines.ts, side.ts)`; empty lists show `(none)`. Click the same
  chip again or click the expanded names to collapse it.
- When a list is wider than the available space, use the `‹` / `›` arrows or the
  mouse wheel over the expanded chip to scroll horizontally.
- Names are display-only; they do not toggle loading.
- The default footer is left intact. Raw-log state is shown only in this chip,
  so the footer does not duplicate it.

## Notes

- Click handling requires fullscreen TUI mode, which is the default. Regular mode
  leaves mouse input to the terminal.
- Counts are best-effort:
  - Extensions are derived from extension commands, tools, and MCP registrations,
    plus the bundled `file-lines` extension.
  - Skills are derived from `skill:` commands.
  - MCP servers are derived from extension registrations and `mcp__<server>__`
    tool names.
- Colors come from the active theme: `toolErrorBg`, `searchMatchBg`,
  `toolSuccessBg`, `toolPendingBg`, and `selectedBg` for the active tab. `pie`
  has no chip background; `raw-log ✔` uses `toolSuccessBg`; `raw-log ✘` and
  `raw-log ⚠` use `toolErrorBg`; no colors are hard-coded.
- The widget is cleared on session shutdown and recreated on session start.
