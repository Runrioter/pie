# Changelog

## [0.4.1] - 2026-12-13

- Add a gallery preview image and explicit `pi.changelogPath`.
- Add clickable status chips for pie, raw-log state, and loaded resource counts.

## [0.4.0] - 2026-12-13

- Show head/tail lines with an omission marker for larger inline ranges.
- Include the exact `/pie preview @file:range` command in the inline hint.
- Add `/pie preview` for a scrollable right-side file preview overlay.
- Show the full file in the preview overlay with an editable highlighted selection.
  Enter applies the range to the editor token; clearing removes it.
- Add a themed left border and theme-token colors to the overlay.
- Split per-extension usage into `docs/raw-log.md` and `docs/file-lines.md`.

## [0.3.0] - 2026-12-12

- Add TUI previews for `@file:12` and `@file:12-20`.
- Replace deprecated Commander `addHelpCommand` usage.

## [0.2.0] - 2026-12-12

- Breaking: replace the `/rawlog` command with `/pie rawlog ...`.
- Breaking: rename the CLI flag `--raw-log` to `--pie-rawlog`.
- Add Commander-based parsing and argument autocomplete.

## [0.1.1] - 2026-12-11

- Add the GitHub Actions Trusted Publishing workflow.
- Add the `make release` target.
- Split user-facing README from coding-agent instructions in AGENTS.md.

## [0.1.0] - 2026-12-11

- Initial release.
- Add the `raw-log` extension for opt-in raw model I/O logging.
- Add `/rawlog` commands: toggle, `on`/`off`, `status`, `path`, and `clean`.
- Add log rotation, record truncation, write backpressure, safe serialization,
  and cache-warming separation.
- Add unit/integration tests and CI on Node 22 and 24.
