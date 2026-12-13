# file-lines

TUI preview for `@file:line` and `@file:start-end`. Part of
[`@megorich/pie`](../README.md).

## Inline preview

In the TUI, type:

```text
@path/to/file.ts:12
@path/to/file.ts:12-20
```

Quoted paths with spaces are supported:

```text
@"path with spaces.ts":12-20
```

The inline preview appears above the editor. It is capped by Pi's 10-line widget
limit:

- Up to 8 content lines are shown.
- Larger ranges show the first 3 and last 3 lines with an omission marker.
- The hint includes the exact `/pie preview @file:range` command.

## Full-file overlay

For a larger, scrollable view, run:

```text
/pie preview
```

after typing the token, or:

```text
/pie preview <file>[:start[-end]]
```

directly.

The overlay opens on the right side and always shows the full file. The current
line or range is highlighted. If a range was specified, the overlay scrolls to
it automatically.

### Keys

```text
↑/↓ or j/k      Move the cursor
PgUp/PgDn       Jump by page
Home/End or g/G Jump to the start/end
v               Start or stop selecting
c               Clear the selection
Enter           Apply the selection
Esc             Cancel
```

Applying a selection replaces the `@file:range` token in the editor. Clearing
the selection and pressing `Enter` removes the token. If the editor does not
contain a matching token, applying appends a new one.

## Limits and caveats

- The inline preview is local; the prompt keeps the `@...` token. The overlay
  updates the token only when you press `Enter`.
- Only the TUI shows the preview; RPC/print modes do not.
- The overlay can show up to 5000 lines; long lines wrap.
- Colors come from the active theme, not hard-coded values.
