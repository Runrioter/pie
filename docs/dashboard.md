# Dashboard

A boxed, searchable dashboard overlay for loaded resources and session token usage.

Run `/pie dashboard` to open it. The overlay is centered and can be closed with `Esc`.

## Search

Type to filter loaded extensions, skills, MCP servers, and session messages
(`user`, `assistant`, `tool`) by name, kind, path, or content.

```text
Search: raw
Filter: [all] ext skill mcp  Tab to cycle
› ext    raw-log.ts  /extensions/raw-log.ts
  user   user  show me the raw log status
  asst   assistant  The raw log is currently enabled.
```

- The filter line lists all options (`all`, `ext`, `skill`, `mcp`) with the active
  one highlighted.
- `Tab` cycles `all` → `ext` → `skill` → `mcp`.
- `↑` / `↓` move the selection.
- `PageUp` / `PageDown` move by a page.
- `←` / `→` and `Home` / `End` move the search cursor.
- `Backspace` edits the search query; `Ctrl+U` clears it.
- The search field shows a placeholder when empty; it disappears as soon as you
  type.
- `Enter` opens the selected item; for messages it shows the full content.
- `Esc` in the detail view returns to the dashboard; `Esc` in the dashboard
  closes the overlay.

The results area keeps a fixed height, so the overlay does not resize while
filtering.

## Message details

Messages are read from the current session entries. `user`, `assistant`, and
`tool` results are searchable by their text content. Tool calls are included in
assistant details, and tool results are associated with their assistant by
`toolCallId` and shown in that assistant's detail. Orphan tool results remain
standalone. Tool details show the tool name, error state, and output. Use
`↑`/`↓`, `PageUp`/`PageDown`, `Home`, and `End` to scroll a long message.

## Token usage

The dashboard reads the current session entries when it opens and shows:

- estimated context tokens / context window / percentage
- input, output, cache-read, and cache-write tokens
- total tokens, cost, and latest cache hit rate
- message, user, assistant, and tool-call counts
- current model, pie extension version, and a short session id

The data is a snapshot. Close and reopen the dashboard to refresh it.

## Access

Use `/pie dashboard`; no global shortcut is currently bound.
