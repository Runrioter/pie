import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { SideChatOverlay } from '../extensions/lib/side-chat.ts';
import {
	SIDE_SYSTEM_PROMPT,
	formatSideTokens,
	summarizeToolResult,
	type SideAssistantMessage
} from '../extensions/lib/side-helpers.ts';
import { createSideTools } from '../extensions/lib/side-tools.ts';
import createSideExtension from '../extensions/side.ts';

function assistantMessage(
	content: SideAssistantMessage['content'],
	stopReason: SideAssistantMessage['stopReason'] = 'stop'
): SideAssistantMessage {
	return {
		role: 'assistant',
		content,
		api: 'test',
		provider: 'test',
		model: 'test-model',
		usage: {
			input: 10,
			output: 5,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 15,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 }
		},
		stopReason,
		timestamp: Date.now()
	};
}

function fakeStream(message: SideAssistantMessage) {
	return {
		async *[Symbol.asyncIterator]() {
			yield { type: 'start', partial: message };
			yield { type: 'done', reason: message.stopReason, message };
		},
		async result() {
			return message;
		}
	};
}

test('side helpers format tokens, tool summaries, and system prompt', () => {
	assert.equal(formatSideTokens(999), '999');
	assert.equal(formatSideTokens(1500), '1.5k');
	assert.equal(formatSideTokens(1_500_000), '1.5M');
	assert.equal(
		summarizeToolResult('read', [{ type: 'text', text: 'hello\nworld' }]),
		'read: hello world'
	);
	assert.equal(summarizeToolResult('read', [{ type: 'image' }]), 'read: [image]');
	assert.ok(SIDE_SYSTEM_PROMPT.includes('read'));
	assert.ok(!SIDE_SYSTEM_PROMPT.includes('web_search'));
});

test('createSideTools exposes only the read tool', () => {
	const tools = createSideTools(process.cwd());
	assert.deepEqual(
		tools.map((tool) => tool.name),
		['read']
	);
});

test('read tool reads files and rejects missing files', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'pie-side-'));
	try {
		writeFileSync(join(cwd, 'note.txt'), 'hello side\nsecond line\n');
		const tools = createSideTools(cwd);
		const read = tools.find((tool) => tool.name === 'read');
		assert.ok(read);

		const result = await read.execute('call-1', { path: 'note.txt' });
		const text = result.content.find((part) => part.type === 'text');
		assert.ok(text && text.type === 'text' && text.text.includes('hello side'));

		await assert.rejects(() => read.execute('call-2', { path: 'missing.txt' }));
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('SideChatOverlay streams a reply and renders conversation', async () => {
	const tui = { terminal: { rows: 40, columns: 100 }, requestRender() {} } as any;
	const theme = {
		fg: (_color: string, text: string) => text,
		bg: (_color: string, text: string) => text,
		bold: (text: string) => text
	} as any;
	const reply = assistantMessage([{ type: 'text', text: 'Hello from side' }]);
	const ctx = {
		mode: 'tui',
		cwd: process.cwd(),
		model: { provider: 'test', id: 'test-model' },
		thinkingLevel: 'off',
		modelRegistry: {
			streamSimple() {
				return fakeStream(reply);
			}
		}
	} as unknown as ExtensionContext;

	const overlay = new SideChatOverlay(
		tui,
		theme,
		ctx,
		{ provider: 'test', id: 'test-model' } as any,
		[],
		() => {}
	);

	let text = overlay.render(100).join('\n');
	assert.ok(text.includes('🥧 side'));
	assert.ok(text.includes('read (read-only files)'));

	await overlay.submit('hello');
	text = overlay.render(100).join('\n');
	assert.ok(text.includes('You'));
	assert.ok(text.includes('hello'));
	assert.ok(text.includes('Hello from side'));
	assert.ok(text.includes('in 10 · out 5'));
});

test('SideChatOverlay runs a tool call and continues the turn', async () => {
	const tui = { terminal: { rows: 40, columns: 100 }, requestRender() {} } as any;
	const theme = {
		fg: (_color: string, text: string) => text,
		bg: (_color: string, text: string) => text,
		bold: (text: string) => text
	} as any;
	const toolCall = {
		type: 'toolCall' as const,
		id: 'call-1',
		name: 'read',
		arguments: { path: 'note.txt' }
	};
	const first = assistantMessage([toolCall], 'toolUse');
	const second = assistantMessage([{ type: 'text', text: 'Final answer' }]);
	let calls = 0;
	const ctx = {
		mode: 'tui',
		cwd: process.cwd(),
		model: { provider: 'test', id: 'test-model' },
		thinkingLevel: 'off',
		modelRegistry: {
			streamSimple() {
				calls += 1;
				return fakeStream(calls === 1 ? first : second);
			}
		}
	} as unknown as ExtensionContext;
	const tools = [
		{
			name: 'read',
			description: 'read',
			parameters: { type: 'object' },
			async execute() {
				return { content: [{ type: 'text' as const, text: 'file content' }] };
			}
		}
	];

	const overlay = new SideChatOverlay(
		tui,
		theme,
		ctx,
		{ provider: 'test', id: 'test-model' } as any,
		tools,
		() => {}
	);

	await overlay.submit('read note.txt');
	const text = overlay.render(100).join('\n');
	assert.equal(calls, 2);
	assert.ok(text.includes('→ read'));
	assert.ok(text.includes('file content'));
	assert.ok(text.includes('Final answer'));
});

test('side extension registers the /side command', async () => {
	let handler: ((args: string, ctx: any) => Promise<void>) | undefined;
	let description = '';
	const pi = {
		registerCommand(
			name: string,
			options: { description?: string; handler: (args: string, ctx: any) => Promise<void> }
		) {
			if (name === 'side') {
				handler = options.handler;
				description = options.description ?? '';
			}
		}
	} as unknown as ExtensionAPI;
	createSideExtension(pi);
	assert.ok(handler);
	assert.ok(description.includes('read-only'));
	assert.ok(!description.toLowerCase().includes('web search'));

	let customCalls = 0;
	const ctx = {
		mode: 'tui',
		cwd: process.cwd(),
		model: { provider: 'test', id: 'test-model' },
		thinkingLevel: 'off',
		ui: {
			async custom() {
				customCalls += 1;
				return undefined;
			},
			notify() {}
		}
	} as any;

	await handler!('', ctx);
	assert.equal(customCalls, 1);
});
