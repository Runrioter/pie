# @megorich/pie

![pie](assets/pie.png)

Pi extensions by megorich.

## Install

```bash
pi install npm:@megorich/pie          # global (~/.pi/agent/settings.json)
pi install --local npm:@megorich/pie  # project only (.pi/settings.json)
```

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
