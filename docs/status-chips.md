# Status chips

A clickable status line shown below the editor. Part of
[`@megorich/pie`](../README.md).

```text
 pie   raw-log ON                         ext 2 · skill 3 · mcp 1
```

The chips are:

| chip                      | meaning                                        |
| ------------------------- | ---------------------------------------------- |
| `pie`                     | Pie package information                        |
| `raw-log ON/OFF/ERROR`    | Current raw-log state                          |
| `ext N · skill N · mcp N` | Loaded extension, skill, and MCP server counts |

Click a chip to open a details overlay. The default footer is left intact.

## Details

- `pie` shows the package name, extension/skill/MCP counts, and extension paths.
- `raw-log` shows the current state, log file, log directory, and session id.
- The counts chip lists loaded extensions, skills, and MCP servers.

## Notes

- Click handling requires fullscreen TUI mode, which is the default. Regular mode
  leaves mouse input to the terminal.
- Counts are best-effort:
  - Extensions are derived from extension commands, tools, and MCP registrations,
    plus the bundled `file-lines` extension.
  - Skills are derived from `skill:` commands.
  - MCP servers are derived from extension registrations and `mcp__<server>__`
    tool names.
- Colors come from the active theme; no colors are hard-coded.
- The widget is cleared on session shutdown and recreated on session start.
