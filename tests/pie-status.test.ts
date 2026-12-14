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

test('PieStatusWidget renders chips and opens details on click', async () => {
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

	const widget = new PieStatusWidget(
		tui,
		theme,
		ctx,
		() => state,
		() => counts
	);
	const line = widget.render(120)[0];

	assert.ok(line.includes('pie'));
	assert.ok(line.includes('raw-log ON'));
	assert.ok(line.includes('ext 2 · skill 3 · mcp 1'));

	widget.handleMouse({
		type: 'click',
		button: 'left',
		x: 1,
		y: 0,
		screenX: 1,
		screenY: 0,
		width: 120,
		height: 1,
		shift: false,
		alt: false,
		ctrl: false
	});
	await new Promise((resolve) => setImmediate(resolve));

	assert.ok(captured);
	assert.equal(captured.options.overlay, true);
	const details = captured.factory(tui, theme, {}, () => {});
	const detailsLines = details.render(100);
	assert.ok(detailsLines.some((line: string) => line.includes('package: @megorich/pie')));
	assert.ok(detailsLines.some((line: string) => line.includes('extensions: 2')));

	widget.handleMouse({
		type: 'click',
		button: 'left',
		x: 8,
		y: 0,
		screenX: 8,
		screenY: 0,
		width: 120,
		height: 1,
		shift: false,
		alt: false,
		ctrl: false
	});
	await new Promise((resolve) => setImmediate(resolve));

	const rawDetails = captured.factory(tui, theme, {}, () => {}).render(100);
	assert.ok(rawDetails.some((line: string) => line.includes('status: ON')));
	assert.ok(rawDetails.some((line: string) => line.includes('file: /tmp/raw.jsonl')));

	widget.handleMouse({
		type: 'click',
		button: 'left',
		x: 110,
		y: 0,
		screenX: 110,
		screenY: 0,
		width: 120,
		height: 1,
		shift: false,
		alt: false,
		ctrl: false
	});
	await new Promise((resolve) => setImmediate(resolve));

	const resourceDetails = captured.factory(tui, theme, {}, () => {}).render(100);
	assert.ok(resourceDetails.some((line: string) => line.includes('loaded resources')));
	assert.ok(resourceDetails.some((line: string) => line.includes('skills (3)')));
	assert.ok(resourceDetails.some((line: string) => line.includes('mcp (1)')));
});
