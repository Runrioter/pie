import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import createFileLinesExtension from '../extensions/file-lines.ts';
import {
	formatPreviewLines,
	parseFileLineToken,
	resolvePreviewPath
} from '../extensions/lib/file-lines-helpers.ts';
import {
	openFilePreview,
	rememberPreview,
	updateEditorSelection
} from '../extensions/lib/file-lines-preview.ts';

type Handler = (event: any, ctx: any) => unknown;

function setup(cwd: string) {
	const handlers = new Map<string, Handler[]>();
	let providerFactory: ((current: any) => any) | undefined;
	const widgets: (string[] | undefined)[] = [];
	const pi = {
		on(name: string, handler: Handler) {
			const list = handlers.get(name) ?? [];
			list.push(handler);
			handlers.set(name, list);
		}
	};
	const ctx = {
		cwd,
		mode: 'tui',
		ui: {
			addAutocompleteProvider(factory: (current: any) => any) {
				providerFactory = factory;
			},
			setWidget(_key: string, content: string[] | undefined) {
				widgets.push(content);
			}
		}
	};
	const emit = async (name: string, event: any) => {
		for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
	};
	const getProvider = (current: any) => {
		assert.ok(providerFactory);
		return providerFactory(current);
	};
	return { pi, ctx, emit, getProvider, widgets };
}

test('parseFileLineToken parses single lines and ranges', () => {
	assert.deepEqual(parseFileLineToken('@src/foo.ts:12'), {
		token: '@src/foo.ts:12',
		file: 'src/foo.ts',
		start: 12,
		end: 12
	});
	assert.deepEqual(parseFileLineToken('@src/foo.ts:12-20'), {
		token: '@src/foo.ts:12-20',
		file: 'src/foo.ts',
		start: 12,
		end: 20
	});
	assert.deepEqual(parseFileLineToken('see @"path with spaces.ts":3-4'), {
		token: '@"path with spaces.ts":3-4',
		file: 'path with spaces.ts',
		start: 3,
		end: 4
	});
	assert.equal(parseFileLineToken('@src/foo.ts:20-12'), undefined);
	assert.equal(parseFileLineToken('@src/foo.ts:0'), undefined);
	assert.equal(parseFileLineToken('@src/foo.ts:'), undefined);
	assert.equal(parseFileLineToken('hello'), undefined);
});

test('formatPreviewLines adds line numbers and truncates long lines', () => {
	assert.deepEqual(formatPreviewLines(['alpha', 'beta'], 12), ['  12 | alpha', '  13 | beta']);
	const long = formatPreviewLines(['x'.repeat(205)], 1, 200)[0];
	assert.ok(long.includes('   1 | '));
	assert.ok(long.endsWith('…'));
});

test('resolvePreviewPath resolves cwd, absolute, and home paths', () => {
	assert.equal(resolvePreviewPath('/tmp/project', 'src/foo.ts'), '/tmp/project/src/foo.ts');
	assert.equal(resolvePreviewPath('/tmp/project', '/tmp/other.ts'), '/tmp/other.ts');
	assert.equal(resolvePreviewPath('/tmp/project', '~/foo.ts'), join(homedir(), 'foo.ts'));
});

test('previews a single line and a line range', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'file-lines-'));
	try {
		writeFileSync(join(cwd, 'sample.ts'), 'line1\nline2\nline3\nline4\n');
		const { pi, emit, getProvider, widgets } = setup(cwd);
		createFileLinesExtension(pi as unknown as ExtensionAPI);
		await emit('session_start', { type: 'session_start', reason: 'startup' });

		let currentCalls = 0;
		const current = {
			async getSuggestions() {
				currentCalls += 1;
				return { items: [{ value: 'fallback', label: 'fallback' }], prefix: '' };
			},
			applyCompletion(lines: string[], cursorLine: number, cursorCol: number) {
				return { lines, cursorLine, cursorCol };
			},
			shouldTriggerFileCompletion() {
				return true;
			}
		};
		const provider = getProvider(current);
		const options = { signal: new AbortController().signal };

		const rangeText = '@sample.ts:2-3';
		const range = await provider.getSuggestions([rangeText], 0, rangeText.length, options);
		assert.equal(range?.prefix, rangeText);
		assert.equal(range?.items[0]?.value, rangeText);
		assert.equal(range?.items[0]?.label, 'sample.ts:2-3');
		assert.ok(widgets.at(-1)?.some((line) => line.includes('   2 | line2')));
		assert.ok(widgets.at(-1)?.some((line) => line.includes('   3 | line3')));
		assert.equal(widgets.at(-1)?.at(-1), '/pie preview @sample.ts:2-3 for full view');

		const singleText = '@sample.ts:2';
		const single = await provider.getSuggestions([singleText], 0, singleText.length, options);
		assert.equal(single?.items[0]?.label, 'sample.ts:2');
		assert.ok(widgets.at(-1)?.some((line) => line.includes('   2 | line2')));
		assert.ok(!widgets.at(-1)?.some((line) => line.includes('line3')));
		assert.equal(widgets.at(-1)?.at(-1), '/pie preview @sample.ts:2 for full view');

		assert.equal(currentCalls, 0);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('supports quoted paths with spaces', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'file-lines-spaces-'));
	try {
		writeFileSync(join(cwd, 'path with spaces.ts'), 'first\nsecond\n');
		const { pi, emit, getProvider, widgets } = setup(cwd);
		createFileLinesExtension(pi as unknown as ExtensionAPI);
		await emit('session_start', { type: 'session_start', reason: 'startup' });

		const provider = getProvider({
			async getSuggestions() {
				return null;
			},
			applyCompletion(lines: string[], cursorLine: number, cursorCol: number) {
				return { lines, cursorLine, cursorCol };
			}
		});
		const text = '@"path with spaces.ts":1-2';
		const result = await provider.getSuggestions([text], 0, text.length, {
			signal: new AbortController().signal
		});

		assert.equal(result?.items[0]?.label, 'path with spaces.ts:1-2');
		assert.ok(widgets.at(-1)?.some((line) => line.includes('   1 | first')));
		assert.ok(widgets.at(-1)?.some((line) => line.includes('   2 | second')));
		assert.equal(widgets.at(-1)?.at(-1), '/pie preview @"path with spaces.ts":1-2 for full view');
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('delegates when there is no token or the file is missing', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'file-lines-fallback-'));
	try {
		const { pi, emit, getProvider, widgets } = setup(cwd);
		createFileLinesExtension(pi as unknown as ExtensionAPI);
		await emit('session_start', { type: 'session_start', reason: 'startup' });

		let currentCalls = 0;
		const current = {
			async getSuggestions() {
				currentCalls += 1;
				return { items: [{ value: 'fallback', label: 'fallback' }], prefix: '' };
			},
			applyCompletion(lines: string[], cursorLine: number, cursorCol: number) {
				return { lines, cursorLine, cursorCol };
			}
		};
		const provider = getProvider(current);
		const options = { signal: new AbortController().signal };

		const noMatch = await provider.getSuggestions(['hello'], 0, 5, options);
		assert.equal(noMatch?.items[0]?.value, 'fallback');
		assert.equal(currentCalls, 1);
		assert.equal(widgets.at(-1), undefined);

		const missingText = '@missing.ts:1';
		const missing = await provider.getSuggestions([missingText], 0, missingText.length, options);
		assert.equal(missing?.items[0]?.value, 'fallback');
		assert.equal(currentCalls, 2);
		assert.equal(widgets.at(-1), undefined);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('shows an error for a line beyond EOF and clears on input', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'file-lines-eof-'));
	try {
		writeFileSync(join(cwd, 'sample.ts'), 'line1\nline2\n');
		const { pi, emit, getProvider, widgets } = setup(cwd);
		createFileLinesExtension(pi as unknown as ExtensionAPI);
		await emit('session_start', { type: 'session_start', reason: 'startup' });

		const provider = getProvider({
			async getSuggestions() {
				return null;
			},
			applyCompletion(lines: string[], cursorLine: number, cursorCol: number) {
				return { lines, cursorLine, cursorCol };
			}
		});
		const text = '@sample.ts:999';
		const result = await provider.getSuggestions([text], 0, text.length, {
			signal: new AbortController().signal
		});

		assert.equal(result, null);
		assert.ok(widgets.at(-1)?.[0]?.includes('beyond the end of the file'));

		await emit('input', { type: 'input', text: 'done' });
		assert.equal(widgets.at(-1), undefined);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('truncates long preview ranges', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'file-lines-long-'));
	try {
		const content = Array.from({ length: 30 }, (_, index) => `line${index + 1}`).join('\n');
		writeFileSync(join(cwd, 'long.ts'), `${content}\n`);
		const { pi, emit, getProvider, widgets } = setup(cwd);
		createFileLinesExtension(pi as unknown as ExtensionAPI);
		await emit('session_start', { type: 'session_start', reason: 'startup' });

		const provider = getProvider({
			async getSuggestions() {
				return null;
			},
			applyCompletion(lines: string[], cursorLine: number, cursorCol: number) {
				return { lines, cursorLine, cursorCol };
			}
		});
		const text = '@long.ts:1-30';
		await provider.getSuggestions([text], 0, text.length, {
			signal: new AbortController().signal
		});

		const preview = widgets.at(-1);
		assert.ok(preview);
		assert.equal(preview[0], 'long.ts:1-30');
		assert.equal(preview.length, 10);
		assert.equal(preview[1], '   1 | line1');
		assert.equal(preview[2], '   2 | line2');
		assert.equal(preview[3], '   3 | line3');
		assert.equal(preview[4], '…');
		assert.equal(preview[5], '… 24 lines omitted');
		assert.equal(preview[6], '  28 | line28');
		assert.equal(preview[7], '  29 | line29');
		assert.equal(preview[8], '  30 | line30');
		assert.equal(preview[9], '/pie preview @long.ts:1-30 for full view');
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('opens a scrollable right-side preview overlay', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'file-lines-overlay-'));
	try {
		const content = Array.from({ length: 100 }, (_, index) => `line${index + 1}`).join('\n');
		writeFileSync(join(cwd, 'sample.ts'), `${content}\n`);

		const notes: [string, string][] = [];
		let captured: any;
		const ctx = {
			cwd,
			mode: 'tui',
			ui: {
				notify(message: string, type = 'info') {
					notes.push([type, message]);
				},
				async custom(factory: any, options: any) {
					captured = { factory, options };
					return undefined;
				}
			}
		};

		rememberPreview({ token: '@sample.ts:2-3', file: 'sample.ts', start: 2, end: 3 });
		await openFilePreview(ctx as any);

		assert.ok(captured);
		assert.equal(captured.options.overlay, true);
		assert.equal(captured.options.overlayOptions.anchor, 'right-center');

		const tui = { terminal: { rows: 40 }, requestRender() {} };
		const colors: string[] = [];
		const bgColors: string[] = [];
		const theme = {
			fg: (color: string, text: string) => {
				colors.push(color);
				return text;
			},
			bg: (color: string, text: string) => {
				bgColors.push(color);
				return text;
			}
		};
		let closed: any;
		const component = captured.factory(tui, theme, {}, (result: any) => {
			closed = result;
		});
		const rendered = component.render(80);
		assert.ok(rendered.some((line: string) => line.includes('sample.ts:2-3')));
		assert.ok(rendered.some((line: string) => line.includes('line2')));
		assert.ok(rendered.some((line: string) => line.includes('line3')));
		assert.ok(rendered.at(-1)?.includes('Esc cancel'));
		assert.ok(rendered.every((line: string) => line.startsWith('│ ')));
		assert.ok(colors.includes('borderAccent'));
		assert.ok(colors.includes('accent'));
		assert.ok(colors.includes('dim'));
		assert.ok(bgColors.includes('selectedBg'));

		component.handleInput('\x1b');
		assert.equal(closed.action, 'cancel');

		await openFilePreview(ctx as any, 'sample.ts');
		const scrollable = captured.factory(tui, theme, {}, () => {});
		const beforeScroll = scrollable.render(80);
		assert.ok(beforeScroll.some((line: string) => line.includes('   1 | line1')));
		for (let i = 0; i < 30; i++) scrollable.handleInput('j');
		const afterScroll = scrollable.render(80);
		assert.ok(!afterScroll.some((line: string) => line.includes('   1 | line1')));
		assert.ok(afterScroll.some((line: string) => line.includes('  31 | line31')));

		assert.equal(notes.length, 0);

		await openFilePreview(ctx as any, 'sample.ts:50-60');
		const centered = captured.factory(tui, theme, {}, () => {});
		const centeredLines = centered.render(80);
		assert.ok(centeredLines.some((line: string) => line.includes('  50 | line50')));
		assert.ok(!centeredLines.some((line: string) => line.includes('   1 | line1')));

		await openFilePreview(ctx as any, 'sample.ts');
		let selectionResult: any;
		const selectable = captured.factory(tui, theme, {}, (result: any) => {
			selectionResult = result;
		});
		selectable.render(80);
		selectable.handleInput('j');
		selectable.handleInput('v');
		selectable.handleInput('j');
		selectable.handleInput('\r');
		assert.deepEqual(selectionResult, {
			action: 'apply',
			selection: { start: 2, end: 3 }
		});

		await openFilePreview(ctx as any, 'sample.ts:2-3');
		let clearedResult: any;
		const clearable = captured.factory(tui, theme, {}, (result: any) => {
			clearedResult = result;
		});
		clearable.handleInput('c');
		clearable.handleInput('\r');
		assert.equal(clearedResult.action, 'apply');
		assert.equal(clearedResult.selection, undefined);

		const nonTui = { ...ctx, mode: 'print' };
		await openFilePreview(nonTui as any);
		assert.ok(notes.some(([type, message]) => type === 'error' && message.includes('interactive')));
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('updates the editor token from a preview selection', () => {
	let text = 'look at @sample.ts:1-1 please';
	const ctx = {
		ui: {
			getEditorText: () => text,
			setEditorText: (next: string) => {
				text = next;
			}
		}
	};

	updateEditorSelection(ctx as any, 'sample.ts', { start: 2, end: 3 });
	assert.equal(text, 'look at @sample.ts:2-3 please');

	updateEditorSelection(ctx as any, 'sample.ts', undefined);
	assert.equal(text, 'look at please');

	updateEditorSelection(ctx as any, 'sample.ts', { start: 4, end: 4 });
	assert.equal(text, 'look at please @sample.ts:4');

	text = 'see @"path with spaces.ts":1-2';
	updateEditorSelection(ctx as any, 'path with spaces.ts', { start: 3, end: 4 });
	assert.equal(text, 'see @"path with spaces.ts":3-4');

	text = 'see @sample.tsx';
	updateEditorSelection(ctx as any, 'sample.ts', { start: 2, end: 3 });
	assert.equal(text, 'see @sample.tsx @sample.ts:2-3');

	text = 'see @sample.ts:1-2, ok';
	updateEditorSelection(ctx as any, 'sample.ts', { start: 3, end: 4 });
	assert.equal(text, 'see @sample.ts:3-4, ok');
});
