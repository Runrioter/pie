# Changelog

## [0.7.1](https://github.com/Runrioter/pie/compare/v0.7.0...v0.7.1) (2026-12-18)

### Features

- move side chat to a fullscreen tab ([a58a32e](https://github.com/Runrioter/pie/commit/a58a32eacd3172c7c492f68db964cad9f2f92fe0))
- polish side chat tab UI and markdown ([f6a9905](https://github.com/Runrioter/pie/commit/f6a99056092f12561923abe893627bd6ae920373))

## [0.7.0](https://github.com/Runrioter/pie/compare/v0.6.0...v0.7.0) (2026-12-16)

### Features

- add side chat and refresh dashboard ([92b9399](https://github.com/Runrioter/pie/commit/92b939939a343105dd1286a253e5815c7a4826ec))

## [0.6.0](https://github.com/Runrioter/pie/compare/v0.5.0...v0.6.0) (2026-12-15)

### Features

- add searchable pie dashboard ([d5107f6](https://github.com/Runrioter/pie/commit/d5107f6c4c9e2de0256efa92dc2a1448008eba05))

### Bug Fixes

- use GitHub-hosted gallery image ([30d5f1d](https://github.com/Runrioter/pie/commit/30d5f1d83d31ebd4e972d3ac648ba8f8c53e857c))

## [0.5.0](https://github.com/Runrioter/pie/compare/v0.4.1...v0.5.0) (2026-12-14)

### Features

- add clickable status chips ([83cd6b0](https://github.com/Runrioter/pie/commit/83cd6b0b84a83adee9df085bec8326d45b558097))
- add horizontal status chip expansion ([779ea95](https://github.com/Runrioter/pie/commit/779ea9553d432a59b32eb44122273cac701589f0))
- add leading padding to status chips ([d87d713](https://github.com/Runrioter/pie/commit/d87d713fdacea79d7b431e3c9405276ca7be6265))
- add raw-log status symbols and backgrounds ([c4b1584](https://github.com/Runrioter/pie/commit/c4b1584647740c525f22c08409ba1cb51660cec3))
- bold pie status chip ([4de9cfe](https://github.com/Runrioter/pie/commit/4de9cfe7891ab11574b9d760990ccef122df3ec2))
- format status chips and fill bar background ([ef867fc](https://github.com/Runrioter/pie/commit/ef867fc86a166a0bda7859638713bc1f63c968ce))
- use default background for pie and raw-log off ([4f3a9d9](https://github.com/Runrioter/pie/commit/4f3a9d9682483492de603df3c0f0e927e0fc37b5))
- use pie > status chip label ([c8533c4](https://github.com/Runrioter/pie/commit/c8533c49152d6c0bedbd87561670200a5542ab22))

### Bug Fixes

- correct status bar empty list and side padding ([aa96992](https://github.com/Runrioter/pie/commit/aa969922c25790e942ec4784af1ee8b1c3318459))
- remove duplicate raw-log footer status ([b0f4262](https://github.com/Runrioter/pie/commit/b0f42624460d31574741880508c196bbafaad529))
- remove pie chip background ([607ebd1](https://github.com/Runrioter/pie/commit/607ebd1080e1b10acbe522cfd3eb9937406e0f31))
- remove status bar outer padding ([f64e47a](https://github.com/Runrioter/pie/commit/f64e47a871fa3ad1682a10ef76c2e9514ebab110))
- tighten status bar padding and collapse on content click ([f516d6f](https://github.com/Runrioter/pie/commit/f516d6fef6fbfe109d8f80005de274fd9ac44224))
- tighten status bar padding and right-align counts ([0f61d75](https://github.com/Runrioter/pie/commit/0f61d75e6328306b71eea564ee431cd584030d98))

## [0.4.1] - 2026-12-13

- Add a gallery preview image and explicit `pi.changelogPath`.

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
