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
	const theme = {
		fg: (_color: string, text: string) => text,
		bg: (_color: string, text: string) => text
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
	assert.equal(rendered.length, 3);
	assert.equal(rendered[0], '');
	assert.equal(rendered[2], '');
	const line = rendered[1];
	assert.ok(line.includes(' pie raw-log ON ext 2 skill 3 mcp 1 '));

	const click = (x: number, y = 1) => {
		widget.render(120);
		return widget.handleMouse({
			type: 'click',
			button: 'left',
			x,
			y,
			screenX: x,
			screenY: y,
			width: 120,
			height: 3,
			shift: false,
			alt: false,
			ctrl: false
		});
	};

	// pie opens the package details overlay
	click(1);
	await new Promise((resolve) => setImmediate(resolve));
	assert.ok(captured);
	assert.equal(captured.options.overlay, true);
	const details = captured.factory(tui, theme, {}, () => {});
	assert.ok(details.render(100).some((line: string) => line.includes('package: @megorich/pie')));

	// raw-log toggles instead of opening an overlay
	captured = undefined;
	click(6);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(toggled, 1);
	assert.equal(captured, undefined);

	// ext expands inline, then collapses
	click(18);
	let expanded = widget.render(120)[1];
	assert.ok(expanded.includes('raw-log.ts'));
	assert.ok(expanded.includes('file-lines.ts'));
	assert.equal(captured, undefined);

	click(18);
	expanded = widget.render(120)[1];
	assert.ok(!expanded.includes('raw-log.ts'));
	assert.ok(expanded.includes('ext 2'));

	// skill and mcp expand their own lists
	click(24);
	assert.ok(widget.render(120)[1].includes('foo'));
	click(24);
	click(32);
	assert.ok(widget.render(120)[1].includes('jira'));
});

test('PieStatusWidget scrolls a long inline list horizontally', () => {
	const tui = { terminal: { rows: 40 }, requestRender() {} } as any;
	const theme = {
		fg: (_color: string, text: string) => text,
		bg: (_color: string, text: string) => text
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
			y: 1,
			screenX: x,
			screenY: 1,
			width: 60,
			height: 3,
			shift: false,
			alt: false,
			ctrl: false
		});
	};

	// Expand ext. The base line is " pie raw-log OFF ext 6 skill 0 mcp 0 ".
	click(18);
	let line = widget.render(60)[1];
	assert.ok(line.includes('›'));

	for (let i = 0; i < 100; i++) {
		line = widget.render(60)[1];
		const arrow = line.indexOf('›');
		if (arrow < 0) break;
		click(arrow);
	}

	line = widget.render(60)[1];
	assert.ok(line.includes('zeta.ts'));
});
