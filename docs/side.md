# Side chat

A temporary fullscreen side conversation tab for questions that may be unrelated
to the current coding task. Part of [`@megorich/pie`](../README.md).

```text
/side
/side what is the difference between TCP and UDP?
/pie side
/pie side what is the difference between TCP and UDP?
```

## Behavior

- Opens as a separate fullscreen tab, not as an overlay on top of the main
  transcript. The main page is not rendered underneath it.
- The bottom status line shows `main` and `side` tabs while side chat is open.
  Click a tab to switch pages. The side page reuses the main session footer at
  the very bottom, so the bottom UI stays visually aligned when switching tabs.
- Independent from the main coding session: messages are kept in memory only and
  are not written to the main session file.
- Uses the current model and thinking level.
- Uses a dedicated general-purpose system prompt instead of the coding prompt.
- Only tool available: `read` for read-only file access.
- No `write`, `edit`, `bash`, or internet search tools.
- Switching to `main` keeps the side conversation alive; streaming can continue
  in the background and the `side` tab shows a `●` indicator.
- Closing the side tab discards the side conversation and returns to `main`.

## Controls

| Key                   | Action                                           |
| --------------------- | ------------------------------------------------ |
| `Enter`               | Send the current message                         |
| `Esc`                 | Close the side tab (aborts an in-flight request) |
| `Ctrl+C`              | Close the side tab                               |
| `PageUp` / `PageDown` | Scroll the side conversation                     |
| Click `main` / `side` | Switch between the main and side tabs            |

## Notes

- Requires fullscreen TUI mode (the default). Regular mode is not supported.
- The side conversation has its own `ScrollView`; wheel and page scrolling only
  move the side conversation, and copying selected text only includes side
  content.
- The side input reuses the main editor's style (top/bottom borders, border
  color, horizontal padding). Side-chat status and shortcut hints are shown
  above the input's top border; the bottom order matches the main page: input,
  status line, main footer.
- Assistant answers are rendered as Markdown with the active theme (headings,
  emphasis, lists, quotes, links, and syntax-highlighted code blocks), matching
  the main transcript. Thinking blocks remain the compact dim `[thinking]`
  display.
- The header shows the model, `ephemeral`, and side token usage after replies.
- Tool calls and tool results are shown inline in the conversation.
- The `read` tool is only exposed when the message looks like a file/path
  request; conceptual questions are sent without tools so tool-call examples in
  the answer are not parsed as real tool calls.
- For questions about chat templates, thinking tags, special tokens, or
  tool-call formats, side chat disables reasoning for that turn and instructs
  the model not to emit raw special tokens/tags. This avoids server-side
  reasoning parsers splitting the answer when the model quotes literal tags.
- Up to 8 tool rounds are allowed per message.
- If a reply hits the output token limit, side chat automatically asks the model
  to continue (up to 3 times) when the reply already contains answer text.
  Thinking-only truncations stop with a truncation notice instead of restarting
  the reasoning, and thinking blocks from continuation replies are hidden so the
  same reasoning is not shown twice. Truncated tool calls are not executed; the
  model is asked to re-issue them.
- Transient stream errors and streams that end without a terminal event are
  retried up to 2 times before the error is shown.
- Long streaming thinking blocks are wrapped incrementally, so the side tab keeps
  updating while the model thinks instead of freezing until the reply finishes.
- Close the side tab before changing TUI mode.
- Side chat uses `ctx.modelRegistry.streamSimple()` directly, so it does not
  modify the main session, append usage entries, or trigger main-session events.

## Retrospective

See [Side chat 调试复盘](./side-chat-retrospective.md) for the debugging history, root causes, and design decisions behind the fullscreen tab implementation.
