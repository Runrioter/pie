import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ContextUsage, SessionEntry } from '@earendil-works/pi-coding-agent';
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui';
import { PieDashboardOverlay } from '../extensions/lib/pie-dashboard.ts';
import {
	buildDashboardMessages,
	buildDashboardResources,
	computeSessionUsage,
	filterDashboardResources,
	formatContextUsage,
	formatCost,
	formatTokenCount
} from '../extensions/lib/pie-dashboard-helpers.ts';
import type { LoadedCounts } from '../extensions/lib/pie-status-widget.ts';

const counts: LoadedCounts = {
	extensions: 2,
	skills: 1,
	mcp: 1,
	extensionPaths: ['/extensions/raw-log.ts', '/extensions/file-lines.ts'],
	skillNames: ['foo'],
	mcpNames: ['jira']
};

function makeUsage(
	input: number,
	output: number,
	cacheRead: number,
	cacheWrite: number,
	cost: number
) {
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		totalTokens: input + output + cacheRead + cacheWrite,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost }
	};
}

test('buildDashboardResources and filterDashboardResources', () => {
	const resources = buildDashboardResources(counts);

	assert.deepEqual(
		resources.map((resource) => `${resource.kind}:${resource.name}`),
		['ext:file-lines.ts', 'ext:raw-log.ts', 'skill:foo', 'mcp:jira']
	);
	assert.equal(resources[0]?.detail, '/extensions/file-lines.ts');
	assert.equal(filterDashboardResources(resources, 'raw').length, 1);
	assert.equal(filterDashboardResources(resources, 'ext').length, 2);
	assert.equal(filterDashboardResources(resources, 'jira').length, 1);
	assert.equal(filterDashboardResources(resources, 'nope').length, 0);
});

test('buildDashboardMessages extracts searchable message content', () => {
	const entries = [
		{ type: 'message', message: { role: 'user', content: 'hello user' } },
		{
			type: 'message',
			message: {
				role: 'assistant',
				content: [
					{ type: 'text', text: 'hello assistant' },
					{ type: 'toolCall', id: 'call-1', name: 'bash', arguments: { cmd: 'ls' } }
				]
			}
		},
		{
			type: 'message',
			message: {
				role: 'toolResult',
				toolCallId: 'call-1',
				toolName: 'bash',
				content: [{ type: 'text', text: 'file.txt' }],
				isError: false
			}
		},
		{
			type: 'message',
			message: {
				role: 'toolResult',
				toolCallId: 'orphan',
				toolName: 'grep',
				content: [{ type: 'text', text: 'orphan output' }],
				isError: false
			}
		}
	] as unknown as SessionEntry[];

	const messages = buildDashboardMessages(entries);
	assert.deepEqual(
		messages.map((message) => message.kind),
		['user', 'assistant', 'tool']
	);
	assert.ok(messages[0]?.searchText?.includes('hello user'));
	assert.ok(messages[1]?.content?.includes('hello assistant'));
	assert.ok(messages[1]?.content?.includes('[tool call] bash'));
	assert.ok(messages[1]?.content?.includes('[tool result: bash]'));
	assert.ok(messages[1]?.content?.includes('file.txt'));
	assert.equal(messages[2]?.name, 'tool: grep');
	assert.ok(messages[2]?.content?.includes('orphan output'));

	const resources = [...buildDashboardResources(counts), ...messages];
	assert.equal(filterDashboardResources(resources, 'hello assistant').length, 1);
	assert.equal(filterDashboardResources(resources, 'file.txt').length, 1);
	assert.equal(filterDashboardResources(resources, 'orphan output').length, 1);
});

test('computeSessionUsage aggregates usage and message counts', () => {
	const entries = [
		{ type: 'usage', usage: makeUsage(100, 20, 30, 40, 0.01) },
		{ type: 'message', message: { role: 'user', content: 'hi' } },
		{
			type: 'message',
			message: {
				role: 'assistant',
				content: [{ type: 'toolCall' }, { type: 'toolCall' }],
				usage: makeUsage(200, 50, 10, 5, 0.02)
			}
		},
		{ type: 'message', message: { role: 'toolResult', usage: makeUsage(10, 0, 0, 0, 0.001) } },
		{ type: 'branch_summary', usage: makeUsage(5, 5, 0, 0, 0.002) }
	] as unknown as SessionEntry[];

	const result = computeSessionUsage(entries);

	assert.deepEqual(
		{
			input: result.input,
			output: result.output,
			cacheRead: result.cacheRead,
			cacheWrite: result.cacheWrite,
			total: result.total,
			cost: result.cost
		},
		{ input: 315, output: 75, cacheRead: 40, cacheWrite: 45, total: 475, cost: 0.033 }
	);
	assert.equal(result.userMessages, 1);
	assert.equal(result.assistantMessages, 1);
	assert.equal(result.toolCalls, 2);
	assert.equal(result.toolResults, 1);
	assert.ok(Math.abs((result.cacheHitRate ?? 0) - (10 / 215) * 100) < 0.01);
});

test('dashboard formatting helpers', () => {
	assert.equal(formatTokenCount(999), '999');
	assert.equal(formatTokenCount(1000), '1k');
	assert.equal(formatTokenCount(1500), '1.5k');
	assert.equal(formatTokenCount(1_500_000), '1.5M');
	assert.equal(formatCost(0), '$0');
	assert.equal(formatCost(0.0012), '$0.0012');
	assert.equal(formatCost(0.5), '$0.500');
	assert.equal(formatCost(1.2), '$1.20');
	assert.equal(formatContextUsage(undefined), 'n/a');
	assert.equal(
		formatContextUsage({ tokens: null, contextWindow: 200_000, percent: null }),
		'? / 200k'
	);
	assert.equal(
		formatContextUsage({ tokens: 1200, contextWindow: 200_000, percent: 0.6 }),
		'1.2k / 200k (0.6%)'
	);
});

test('PieDashboardOverlay opens a message detail and returns with Esc', () => {
	const tui = { terminal: { rows: 40, columns: 100 }, requestRender() {} } as any;
	const theme = {
		fg: (_color: string, text: string) => text,
		bg: (_color: string, text: string) => text,
		bold: (text: string) => text
	} as any;
	const entries = [
		{
			type: 'message',
			message: {
				role: 'assistant',
				content: [{ type: 'text', text: 'hello assistant detail' }],
				usage: makeUsage(0, 0, 0, 0, 0)
			}
		}
	] as unknown as SessionEntry[];
	const resources = [...buildDashboardResources(counts), ...buildDashboardMessages(entries)];
	const dashboardUsage = computeSessionUsage(entries);
	const overlay = new PieDashboardOverlay(
		tui,
		theme,
		resources,
		dashboardUsage,
		undefined,
		'anthropic/claude-test',
		'abcdef12-3456',
		'0.5.0',
		() => {}
	);

	overlay.handleInput('assistant');
	overlay.handleInput('\r');
	let text = overlay.render(100).join('\n');
	assert.ok(text.includes('hello assistant detail'));
	assert.ok(text.includes('Esc back'));

	overlay.handleInput('\x1b');
	text = overlay.render(100).join('\n');
	assert.ok(text.includes('Search:'));
	assert.ok(!text.includes('Esc back'));
});

test('PieDashboardOverlay renders and filters resources', () => {
	const tui = { terminal: { rows: 40, columns: 100 }, requestRender() {} } as any;
	const theme = {
		fg: (_color: string, text: string) => text,
		bg: (_color: string, text: string) => text,
		bold: (text: string) => text
	} as any;
	const resources = buildDashboardResources(counts);
	const dashboardUsage = computeSessionUsage([
		{ type: 'usage', usage: makeUsage(100, 20, 30, 40, 0.01) }
	] as unknown as SessionEntry[]);
	const context: ContextUsage = { tokens: 1200, contextWindow: 200_000, percent: 0.6 };
	let closed = false;
	const overlay = new PieDashboardOverlay(
		tui,
		theme,
		resources,
		dashboardUsage,
		context,
		'anthropic/claude-test',
		'abcdef12-3456',
		'0.5.0',
		() => {
			closed = true;
		}
	);

	let lines = overlay.render(100);
	const fixedHeight = lines.length;
	assert.ok(lines[0]?.startsWith('┌'));
	assert.ok(lines.at(-1)?.startsWith('└'));
	assert.ok(lines.every((line) => visibleWidth(line) === 100));
	let text = lines.join('\n');
	assert.ok(text.includes('pie dashboard'));
	assert.ok(text.includes('v0.5.0'));
	assert.ok(!text.includes('Ctrl+I'));
	assert.ok(text.includes('raw-log.ts'));
	assert.ok(text.includes('jira'));
	assert.ok(text.includes('context'));
	assert.ok(text.includes('tokens'));
	assert.ok(text.includes('Filter: [all] ext skill mcp'));
	assert.ok(stripTerminalSequences(text).includes('type to search resources / messages'));

	overlay.handleInput('jira');
	text = overlay.render(100).join('\n');
	assert.ok(text.includes('jira'));
	assert.ok(!stripTerminalSequences(text).includes('type to search resources / messages'));
	assert.ok(!text.includes('raw-log.ts'));

	overlay.handleInput('zzzz');
	lines = overlay.render(100);
	assert.equal(lines.length, fixedHeight);
	assert.ok(lines.join('\n').includes('(no matches)'));

	overlay.handleInput('\x15');
	overlay.handleInput('\t');
	text = overlay.render(100).join('\n');
	assert.ok(text.includes('Filter: all [ext] skill mcp'));
	assert.ok(text.includes('raw-log.ts'));
	assert.ok(!text.includes('jira'));

	overlay.handleInput('\x1b');
	assert.equal(closed, true);
});
