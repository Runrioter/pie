import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import {
	collectLoadedCounts,
	PieStatusWidget,
	type LoadedCounts,
	type PieStatusState
} from '../extensions/lib/pie-status-widget.ts';

test('collectLoadedCounts counts extensions, skills, and MCP servers', () => {
	const pi = {
		getCommands: () => [
			{
				name: 'pie',
				source: 'extension',
				sourceInfo: { path: '/extensions/raw-log.ts' }
			},
			{
				name: 'skill:foo',
				source: 'skill',
				sourceInfo: { path: '/skills/foo/SKILL.md' }
			}
		],
		getAllTools: () => [
			{ name: 'read', sourceInfo: { path: 'builtin:read' } },
			{ name: 'mcp__jira__search', sourceInfo: { path: 'builtin:mcp' } },
			{ name: 'other_tool', sourceInfo: { path: '/extensions/other.ts' } }
		],
		getMcpServers: () => [{ name: 'jira', extensionPath: '/extensions/mcp.ts', config: {} }]
	} as unknown as ExtensionAPI;

	const counts = collectLoadedCounts(pi);

	assert.equal(counts.extensions, 4);
	assert.equal(counts.skills, 1);
	assert.equal(counts.mcp, 1);
	assert.ok(counts.extensionPaths.some((path) => path.endsWith('file-lines.ts')));
	assert.deepEqual(counts.skillNames, ['foo']);
	assert.deepEqual(counts.mcpNames, ['jira']);
});

test('PieStatusWidget renders connected chips and expands horizontally', async () => {
	const tui = { terminal: { rows: 40 }, requestRender() {} } as any;
	const backgrounds: { color: string; text: string }[] = [];
	const theme = {
		fg: (_color: string, text: string) => text,
		bg: (color: string, text: string) => {
			backgrounds.push({ color, text });
			return text;
		},
		bold: (text: string) => text
	} as any;
	let captured: any;
	const ctx = {
		ui: {
			async custom(factory: any, options: any) {
				captured = { factory, options };
				return undefined;
			}
		}
	} as unknown as ExtensionContext;

	const state: PieStatusState = {
		enabled: true,
		broken: false,
		logFile: '/tmp/raw.jsonl',
		logDir: '/tmp',
		sessionId: 'session-1'
	};
	const counts: LoadedCounts = {
		extensions: 2,
		skills: 3,
		mcp: 1,
		extensionPaths: ['/extensions/raw-log.ts', '/extensions/file-lines.ts'],
		skillNames: ['foo', 'bar', 'baz'],
		mcpNames: ['jira']
	};

	let toggled = 0;
	const widget = new PieStatusWidget(
		tui,
		theme,
		ctx,
		() => state,
		() => counts,
		() => {
			toggled += 1;
		}
	);

	const rendered = widget.render(120);
	assert.equal(rendered.length, 1);
	const line = rendered[0];
	assert.ok(line.startsWith('🥧 pie  raw-log ✔'));
	assert.ok(line.endsWith(' ext: 2  skill: 3  mcp: 1'));
	assert.equal(Array.from(line)[0], '🥧');
	assert.equal(line.at(-1), '1');
	assert.ok(line.indexOf('ext: 2') > line.indexOf('raw-log ✔') + 'raw-log ✔'.length + 5);
	assert.ok(backgrounds.some(({ color }) => color === 'toolPendingBg'));
	assert.ok(!backgrounds.some(({ text }) => text.includes('🥧')));

	const click = (x: number, y = 0) => {
		widget.render(120);
		return widget.handleMouse({
			type: 'click',
			button: 'left',
			x,
			y,
			screenX: x,
			screenY: y,
			width: 120,
			height: 1,
			shift: false,
			alt: false,
			ctrl: false
		});
	};
	const clickText = (text: string) => {
		const current = widget.render(120)[0];
		const index = current.indexOf(text);
		assert.ok(index >= 0, `missing ${text}`);
		return click(index);
	};

	// pie opens the package details overlay
	clickText('pie');
	await new Promise((resolve) => setImmediate(resolve));
	assert.ok(captured);
	assert.equal(captured.options.overlay, true);
	const details = captured.factory(tui, theme, {}, () => {});
	assert.ok(details.render(100).some((line: string) => line.includes('package: @megorich/pie')));

	// raw-log toggles instead of opening an overlay
	captured = undefined;
	clickText('raw-log ✔');
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(toggled, 1);
	assert.equal(captured, undefined);

	// ext expands inline, then collapses
	clickText('ext: 2');
	let expanded = widget.render(120)[0];
	assert.ok(expanded.includes('(raw-log.ts, file-lines.ts)'));
	assert.equal(captured, undefined);

	// clicking the expanded content also collapses it
	clickText('raw-log.ts');
	expanded = widget.render(120)[0];
	assert.ok(!expanded.includes('raw-log.ts'));

	// the chip label still toggles too
	clickText('ext: 2');
	clickText('ext: 2');
	expanded = widget.render(120)[0];
	assert.ok(!expanded.includes('raw-log.ts'));
	assert.ok(expanded.includes('ext: 2'));

	// skill and mcp expand their own lists
	clickText('skill: 3');
	assert.ok(widget.render(120)[0].includes('foo'));
	clickText('skill: 3');
	clickText('mcp: 1');
	assert.ok(widget.render(120)[0].includes('mcp: 1 (jira)'));
	clickText('jira');
	assert.ok(!widget.render(120)[0].includes('jira'));

	// empty lists render as (none)
	counts.skills = 0;
	counts.skillNames = [];
	clickText('skill: 0');
	const emptyLine = widget.render(120)[0];
	assert.ok(emptyLine.includes('skill: 0 (none)'));
	assert.ok(!emptyLine.includes('((none))'));
});

test('PieStatusWidget renders raw-log symbols and backgrounds', () => {
	const tui = { terminal: { rows: 40 }, requestRender() {} } as any;
	const calls: { color: string; text: string }[] = [];
	const theme = {
		fg: (_color: string, text: string) => text,
		bg: (color: string, text: string) => {
			calls.push({ color, text });
			return text;
		},
		bold: (text: string) => text
	} as any;
	const ctx = { ui: { async custom() {} } } as unknown as ExtensionContext;
	const counts: LoadedCounts = {
		extensions: 0,
		skills: 0,
		mcp: 0,
		extensionPaths: [],
		skillNames: [],
		mcpNames: []
	};
	const state: PieStatusState = { enabled: true, broken: false, sessionId: 'session-1' };
	const widget = new PieStatusWidget(
		tui,
		theme,
		ctx,
		() => state,
		() => counts,
		() => {}
	);

	let line = widget.render(80)[0];
	assert.ok(line.includes(' raw-log ✔ '));
	assert.ok(
		calls.some(({ color, text }) => color === 'toolSuccessBg' && text.includes('raw-log ✔'))
	);

	state.enabled = false;
	calls.length = 0;
	line = widget.render(80)[0];
	assert.ok(line.includes(' raw-log ✘ '));
	assert.ok(calls.some(({ color, text }) => color === 'toolErrorBg' && text.includes('raw-log ✘')));

	state.broken = true;
	calls.length = 0;
	line = widget.render(80)[0];
	assert.ok(line.includes(' raw-log ⚠ '));
	assert.ok(calls.some(({ color, text }) => color === 'toolErrorBg' && text.includes('raw-log ⚠')));
});

test('PieStatusWidget scrolls a long inline list horizontally', () => {
	const tui = { terminal: { rows: 40 }, requestRender() {} } as any;
	const backgrounds: string[] = [];
	const theme = {
		fg: (_color: string, text: string) => text,
		bg: (color: string, text: string) => {
			backgrounds.push(color);
			return text;
		},
		bold: (text: string) => text
	} as any;
	const ctx = { ui: { async custom() {} } } as unknown as ExtensionContext;
	const state: PieStatusState = {
		enabled: false,
		broken: false,
		sessionId: 'session-1'
	};
	const counts: LoadedCounts = {
		extensions: 6,
		skills: 0,
		mcp: 0,
		extensionPaths: [
			'/extensions/alpha.ts',
			'/extensions/beta.ts',
			'/extensions/gamma.ts',
			'/extensions/delta.ts',
			'/extensions/epsilon.ts',
			'/extensions/zeta.ts'
		],
		skillNames: [],
		mcpNames: []
	};

	const widget = new PieStatusWidget(
		tui,
		theme,
		ctx,
		() => state,
		() => counts,
		() => {}
	);

	const click = (x: number) => {
		widget.render(60);
		return widget.handleMouse({
			type: 'click',
			button: 'left',
			x,
			y: 0,
			screenX: x,
			screenY: 0,
			width: 60,
			height: 1,
			shift: false,
			alt: false,
			ctrl: false
		});
	};

	// Expand ext. The base line is right-aligned: "🥧 pie  raw-log ✘ ... ext: 6 skill: 0 mcp: 0".
	const base = widget.render(60)[0];
	assert.ok(backgrounds.includes('toolPendingBg'));
	assert.ok(!backgrounds.includes('selectedBg'));
	const extIndex = base.indexOf('ext: 6');
	assert.ok(extIndex >= 0);
	click(extIndex);
	let line = widget.render(60)[0];
	assert.ok(line.includes('›'));

	for (let i = 0; i < 100; i++) {
		line = widget.render(60)[0];
		const arrow = line.indexOf('›');
		if (arrow < 0) break;
		click(arrow);
	}

	line = widget.render(60)[0];
	assert.ok(line.includes('zeta.ts'));
});
