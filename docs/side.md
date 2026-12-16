# Side chat

A temporary side conversation overlay for questions that may be unrelated to the
current coding task. Part of [`@megorich/pie`](../README.md).

```text
/side
/side what is the difference between TCP and UDP?
/pie side
/pie side what is the difference between TCP and UDP?
```

## Behavior

- Opens a centered, fully bordered overlay with its own conversation history.
- Independent from the main coding session: messages are kept in memory only and
  are not written to the main session file.
- Uses the current model and thinking level.
- Uses a dedicated general-purpose system prompt instead of the coding prompt.
- Only tool available: `read` for read-only file access.
- No `write`, `edit`, `bash`, or internet search tools.
- Closing the overlay discards the side conversation.

## Controls

| Key                   | Action                                        |
| --------------------- | --------------------------------------------- |
| `Enter`               | Send the current message                      |
| `Esc`                 | Abort the current request, or close when idle |
| `Ctrl+C`              | Close the overlay                             |
| `PageUp` / `PageDown` | Scroll the conversation                       |

## Notes

- The header shows the model, `ephemeral`, and side token usage after replies.
- Tool calls and tool results are shown inline in the conversation.
- Up to 8 tool rounds are allowed per message.
- The overlay requires interactive TUI mode and a selected model.
- Side chat uses `ctx.modelRegistry.streamSimple()` directly, so it does not
  modify the main session, append usage entries, or trigger main-session events.
