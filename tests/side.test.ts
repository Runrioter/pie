import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ExtensionAPI, ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import { ScrollView, TuiAltScreen, VStack, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { PieStatusWidget } from '../extensions/lib/pie-status-widget.ts';
import { SideChatController, openSideChat } from '../extensions/lib/side-chat.ts';
import {
	closeActiveSideChat,
	getSideTabState,
	resetSideTabState,
	type SideTab
} from '../extensions/lib/side-tabs.ts';
import {
	IncrementalWrappedText,
	SIDE_SYSTEM_PROMPT,
	SIDE_SYSTEM_PROMPT_NO_TOOLS,
	formatSideTokens,
	isRetryableSideError,
	shouldDisableSideReasoning,
	shouldExposeSideTools,
	summarizeToolResult,
	type SideAssistantMessage
} from '../extensions/lib/side-helpers.ts';
import { createSideTools } from '../extensions/lib/side-tools.ts';
import createSideExtension from '../extensions/side.ts';

const VIEWPORT_SYMBOL = Symbol.for('@earendil-works/pi-tui/viewport');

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

function fakeEventStream(events: unknown[], result?: unknown) {
	return {
		async *[Symbol.asyncIterator]() {
			for (const event of events) yield event;
		},
		async result() {
			if (result !== undefined) return result;
			return new Promise<never>(() => {});
		}
	};
}

function fakeTheme(): Theme {
	return {
		fg: (_color: string, text: string) => text,
		bg: (_color: string, text: string) => text,
		bold: (text: string) => text
	} as unknown as Theme;
}

function makeController(
	streamSimple: (model: unknown, context: any, options: unknown) => unknown,
	tools: any[] = [],
	thinkingLevel: 'off' | 'max' = 'off',
	theme: Theme = fakeTheme()
) {
	const ctx = {
		mode: 'tui',
		cwd: process.cwd(),
		model: { provider: 'test', id: 'test-model' },
		thinkingLevel,
		modelRegistry: { streamSimple }
	} as unknown as ExtensionContext;
	const controller = new SideChatController(
		theme,
		ctx,
		{ provider: 'test', id: 'test-model' } as any,
		tools
	);
	return { controller, theme, ctx };
}

function fakeOverlayHandle() {
	return {
		hide() {},
		setHidden() {},
		focus() {},
		unfocus() {},
		isHidden() {
			return false;
		},
		isFocused() {
			return false;
		},
		getBounds() {
			return undefined;
		}
	};
}

function fakeFullscreenUi(
	streamSimple: (model: unknown, context: any, options: unknown) => unknown
) {
	let layoutRoot: any;
	let focused: any = null;
	let renders = 0;
	let guardDoneCalls = 0;
	let customCalls = 0;
	const mainRoot = { render: (_width: number) => ['MAIN'], invalidate() {}, handleInput() {} };
	const mainFocus = { render: () => ['main focus'], invalidate() {}, handleInput() {} };
	let paddingCalls = 0;
	const mainEditor = {
		borderColor: (text: string) => `<BORDER>${text}</BORDER>`,
		getPaddingX: () => {
			paddingCalls += 1;
			return 2;
		},
		render: () => ['MAIN-EDITOR'],
		invalidate() {}
	};
	const mainFooter = { render: (_width: number) => ['MAIN-FOOTER'], invalidate() {} };
	layoutRoot = mainRoot;
	focused = mainFocus;
	const tui: any = {
		mode: 'fullscreen',
		[VIEWPORT_SYMBOL]: true,
		terminal: { rows: 40, columns: 100 },
		children: [mainEditor, mainFooter],
		get layoutRoot() {
			return layoutRoot;
		},
		setLayoutRoot(root: any) {
			layoutRoot = root;
			renders += 1;
		},
		getFocusedComponent() {
			return focused;
		},
		setFocus(component: any) {
			focused = component;
		},
		requestRender() {
			renders += 1;
		},
		requestViewRender() {
			renders += 1;
		},
		resetTextSelection() {},
		invalidate() {},
		render() {
			return [];
		},
		handleInput() {},
		addChild() {},
		removeChild() {},
		clear() {},
		start() {},
		stop() {},
		renderNow() {},
		showOverlay() {
			return fakeOverlayHandle();
		},
		hideOverlay() {},
		hasOverlay() {
			return false;
		},
		addInputListener() {
			return () => {};
		},
		removeInputListener() {},
		onTerminalColorSchemeChange() {
			return () => {};
		},
		setTerminalColorSchemeNotifications() {},
		setSuspendSignalHandler() {},
		queryTerminalColors() {
			return Promise.resolve({});
		},
		getShowHardwareCursor() {
			return false;
		},
		setShowHardwareCursor() {},
		getClearOnShrink() {
			return false;
		},
		setClearOnShrink() {},
		fullRedraws: 0,
		onDebug: undefined
	};
	const theme = fakeTheme();
	const ctx = {
		mode: 'tui',
		cwd: process.cwd(),
		model: { provider: 'test', id: 'test-model' },
		thinkingLevel: 'off',
		modelRegistry: { streamSimple },
		ui: {
			theme,
			custom(factory: any, options: any) {
				customCalls += 1;
				return new Promise((resolve) => {
					const done = () => {
						guardDoneCalls += 1;
						resolve(undefined);
					};
					const component = factory(tui, theme, {}, done);
					Promise.resolve(component).then(() => {
						options?.onHandle?.(fakeOverlayHandle());
					});
				});
			},
			notify() {},
			setWidget() {}
		}
	} as unknown as ExtensionContext;
	return {
		tui,
		theme,
		ctx,
		mainRoot,
		mainFocus,
		mainEditor,
		mainFooter,
		get paddingCalls() {
			return paddingCalls;
		},
		get renders() {
			return renders;
		},
		get guardDoneCalls() {
			return guardDoneCalls;
		},
		get customCalls() {
			return customCalls;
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
	assert.equal(isRetryableSideError('connection reset by peer'), true);
	assert.equal(isRetryableSideError('429 Too Many Requests'), true);
	assert.equal(isRetryableSideError('invalid api key'), false);
	assert.equal(isRetryableSideError('insufficient_quota'), false);
	assert.equal(isRetryableSideError(''), false);
	assert.ok(SIDE_SYSTEM_PROMPT_NO_TOOLS.includes('no tools'));
	assert.ok(SIDE_SYSTEM_PROMPT.includes('Never write literal angle-bracket tag syntax'));
	assert.ok(SIDE_SYSTEM_PROMPT_NO_TOOLS.includes('Never write literal angle-bracket tag syntax'));
	assert.equal(
		shouldExposeSideTools(
			'请你讲讲chat template, tool call 格式 + thinking tag解析这一套耦合的东西暴露的痛点'
		),
		false
	);
	assert.equal(shouldExposeSideTools('explain TCP vs UDP'), false);
	assert.equal(shouldExposeSideTools('read note.txt'), true);
	assert.equal(shouldExposeSideTools('what is in src/index.ts?'), true);
	assert.equal(shouldExposeSideTools('请读取 README 文件'), true);
	assert.equal(shouldExposeSideTools('open the file'), true);
	assert.equal(
		shouldDisableSideReasoning(
			'请你讲讲chat template, tool call 格式 + thinking tag解析这一套耦合的东西暴露的痛点'
		),
		true
	);
	assert.equal(shouldDisableSideReasoning('explain TCP vs UDP'), false);
	assert.equal(shouldDisableSideReasoning('what is in src/index.ts?'), false);
});

test('IncrementalWrappedText matches full wrapping while growing', () => {
	const samples = [
		'The quick brown fox jumps over the lazy dog. '.repeat(20),
		'思考内容测试，这是一段很长的中文推理文本。'.repeat(15),
		Array.from({ length: 20 }, (_, i) => `line ${i}: some words here`).join('\n'),
		'x'.repeat(500),
		'hello 世界 this is a test 测试内容 '.repeat(20)
	];
	for (const sample of samples) {
		for (const chunkSize of [1, 7, 50]) {
			const cache = new IncrementalWrappedText();
			let lines: string[] = [];
			for (let i = 0; i < sample.length; i += chunkSize) {
				lines = cache.update(sample.slice(0, i + chunkSize), 76);
			}
			assert.deepEqual(lines, wrapTextWithAnsi(sample, 76));
		}
	}
});

test('IncrementalWrappedText handles styles, width changes, replacements, and ANSI', () => {
	const cache = new IncrementalWrappedText();
	assert.deepEqual(
		cache.update('hello world', 5, (line) => `<${line}>`),
		['<hello>', '<world>']
	);
	assert.deepEqual(cache.update('abcdefghij', 4), ['abcd', 'efgh', 'ij']);
	assert.deepEqual(cache.update('abcdefghij', 5), ['abcde', 'fghij']);
	assert.deepEqual(cache.update('xyz', 5), ['xyz']);
	const ansi = '\x1b[31mred text\x1b[0m';
	assert.deepEqual(new IncrementalWrappedText().update(ansi, 4), wrapTextWithAnsi(ansi, 4));
});

test('SideChatController streams a reply and renders conversation', async () => {
	const reply = assistantMessage([{ type: 'text', text: 'Hello from side' }]);
	const { controller } = makeController(() => fakeStream(reply));

	let text = controller.conversationLines(100).join('\n');
	assert.ok(text.includes('read (read-only files)'));

	await controller.submit('hello');
	text = controller.conversationLines(100).join('\n');
	assert.ok(text.includes('You'));
	assert.ok(text.includes('hello'));
	assert.ok(text.includes('Hello from side'));
	assert.ok(controller.headerLine().includes('in 10 · out 5'));
});

test('SideChatController exposes tools only for file questions', async () => {
	const contexts: any[] = [];
	const reply = assistantMessage([{ type: 'text', text: 'Answer' }]);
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
	const { controller } = makeController((_model, context) => {
		contexts.push(context);
		return fakeStream(reply);
	}, tools);

	await controller.submit(
		'请你讲讲chat template, tool call 格式 + thinking tag解析这一套耦合的东西暴露的痛点'
	);
	assert.equal(contexts.length, 1);
	assert.equal(contexts[0].tools, undefined);
	assert.equal(contexts[0].systemPrompt, SIDE_SYSTEM_PROMPT_NO_TOOLS);

	await controller.submit('read note.txt');
	assert.equal(contexts.length, 2);
	assert.equal(contexts[1].tools?.[0]?.name, 'read');
	assert.equal(contexts[1].systemPrompt, SIDE_SYSTEM_PROMPT);
});

test('SideChatController disables reasoning for tag/parser conceptual questions', async () => {
	const optionsSeen: any[] = [];
	const reply = assistantMessage([{ type: 'text', text: 'Answer' }]);
	const { controller } = makeController(
		(_model, _context, options) => {
			optionsSeen.push(options);
			return fakeStream(reply);
		},
		[],
		'max'
	);

	await controller.submit(
		'请你讲讲chat template, tool call 格式 + thinking tag解析这一套耦合的东西暴露的痛点'
	);
	assert.equal(optionsSeen[0].reasoning, undefined);

	await controller.submit('explain TCP vs UDP');
	assert.equal(optionsSeen[1].reasoning, 'max');
});

test('SideChatController renders assistant markdown with theme styles', async () => {
	const reply = assistantMessage([
		{
			type: 'text',
			text: '# Heading\n\n**bold** and `code`\n\n```js\nconst x = 1;\n```'
		}
	]);
	const markdownTheme = {
		fg: (color: string, text: string) =>
			color.startsWith('md') ? `<${color}>${text}</${color}>` : text,
		bg: (_color: string, text: string) => text,
		bold: (text: string) => `<bold>${text}</bold>`,
		italic: (text: string) => `<italic>${text}</italic>`,
		underline: (text: string) => `<underline>${text}</underline>`,
		strikethrough: (text: string) => `<strike>${text}</strike>`
	} as unknown as Theme;
	const { controller } = makeController(() => fakeStream(reply), [], 'off', markdownTheme);

	await controller.submit('hello');
	const text = controller.conversationLines(100).join('\n');
	assert.ok(text.includes('<mdHeading>'));
	assert.ok(text.includes('<bold>'));
	assert.ok(text.includes('<mdCode>'));
	assert.ok(text.includes('<mdCodeBlockBorder>'));
	assert.ok(text.includes('<mdCodeBlock>'));
});

test('SideChatController renders streaming markdown updates', async () => {
	const textBlock = { type: 'text' as const, text: '' };
	const partial = assistantMessage([textBlock], 'pending');
	const final = assistantMessage([{ type: 'text', text: '# Heading' }]);
	let controller: SideChatController;
	const stream = {
		async *[Symbol.asyncIterator]() {
			yield { type: 'start', partial };
			yield { type: 'text_start', contentIndex: 0, partial };
			textBlock.text = '# Head';
			yield { type: 'text_delta', contentIndex: 0, delta: '# Head', partial };
			assert.ok(controller.conversationLines(100).join('\n').includes('<mdHeading>'));
			textBlock.text = '# Heading';
			yield { type: 'text_delta', contentIndex: 0, delta: 'ing', partial };
			yield { type: 'text_end', contentIndex: 0, content: '# Heading', partial };
			yield { type: 'done', reason: 'stop', message: final };
		},
		async result() {
			return final;
		}
	};
	const markdownTheme = {
		fg: (color: string, text: string) =>
			color.startsWith('md') ? `<${color}>${text}</${color}>` : text,
		bg: (_color: string, text: string) => text,
		bold: (text: string) => `<bold>${text}</bold>`,
		italic: (text: string) => text,
		underline: (text: string) => text,
		strikethrough: (text: string) => text
	} as unknown as Theme;
	({ controller } = makeController(() => stream, [], 'off', markdownTheme));

	await controller.submit('hello');
	const text = controller.conversationLines(100).join('\n');
	assert.ok(text.includes('<mdHeading>'));
	assert.ok(text.includes('Heading'));
});

test('SideChatController runs a tool call and continues the turn', async () => {
	const toolCall = {
		type: 'toolCall' as const,
		id: 'call-1',
		name: 'read',
		arguments: { path: 'note.txt' }
	};
	const first = assistantMessage([toolCall], 'toolUse');
	const second = assistantMessage([{ type: 'text', text: 'Final answer' }]);
	let calls = 0;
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
	const { controller } = makeController(() => {
		calls += 1;
		return fakeStream(calls === 1 ? first : second);
	}, tools);

	await controller.submit('read note.txt');
	const text = controller.conversationLines(100).join('\n');
	assert.equal(calls, 2);
	assert.ok(text.includes('→ read'));
	assert.ok(text.includes('file content'));
	assert.ok(text.includes('Final answer'));
});

test('SideChatController renders streaming thinking updates incrementally', async () => {
	const thinkingBlock = { type: 'thinking' as const, thinking: '' };
	const partial = assistantMessage([thinkingBlock], 'pending');
	const final = assistantMessage([thinkingBlock, { type: 'text', text: 'Answer' }]);
	const stream = {
		async *[Symbol.asyncIterator]() {
			yield { type: 'start', partial };
			yield { type: 'thinking_start', contentIndex: 0, partial };
			for (let i = 1; i <= 500; i++) {
				const token = `TOKEN-${String(i).padStart(4, '0')} `;
				thinkingBlock.thinking += token;
				yield { type: 'thinking_delta', contentIndex: 0, delta: token, partial };
				if (i % 100 === 0) {
					const rendered = controller.conversationLines(100).join('\n');
					assert.ok(rendered.includes(`TOKEN-${String(i).padStart(4, '0')}`));
				}
			}
			yield { type: 'thinking_end', contentIndex: 0, content: thinkingBlock.thinking, partial };
			yield { type: 'done', reason: 'stop', message: final };
		},
		async result() {
			return final;
		}
	};
	const { controller } = makeController(() => stream);

	await controller.submit('think');
	const text = controller.conversationLines(100).join('\n');
	assert.ok(text.includes('TOKEN-0500'));
	assert.ok(text.includes('Answer'));
});

test('SideChatController continues a reply truncated by the output limit', async () => {
	const calls: any[] = [];
	const first = assistantMessage([{ type: 'text', text: 'First paragraph' }], 'length');
	const second = assistantMessage([{ type: 'text', text: 'Second paragraph' }], 'stop');
	const { controller } = makeController((_model, context) => {
		calls.push({ messages: context.messages.slice() });
		return fakeStream(calls.length === 1 ? first : second);
	});

	await controller.submit('tell me more');
	assert.equal(calls.length, 2);
	const continuation = calls[1].messages.at(-1);
	assert.equal(continuation.role, 'user');
	assert.match(JSON.stringify(continuation.content), /Continue exactly where you stopped/);
	const text = controller.conversationLines(100).join('\n');
	assert.ok(text.includes('First paragraph'));
	assert.ok(text.includes('Second paragraph'));
	assert.ok(text.includes('↳ continued'));
	assert.ok(!text.includes('Error:'));
});

test('SideChatController does not continue a thinking-only length stop', async () => {
	let calls = 0;
	const truncated = assistantMessage(
		[{ type: 'thinking', thinking: 'TRUNCATED-THINKING' }],
		'length'
	);
	const { controller } = makeController(() => {
		calls += 1;
		return fakeStream(truncated);
	});

	await controller.submit('think hard');
	assert.equal(calls, 1);
	const text = controller.conversationLines(100).join('\n');
	assert.ok(text.includes('TRUNCATED-THINKING'));
	assert.ok(text.includes('Error: Response was truncated before completion.'));
	assert.ok(!text.includes('↳ continued'));
});

test('SideChatController hides continuation thinking blocks', async () => {
	const first = assistantMessage(
		[
			{ type: 'thinking', thinking: 'FIRST-THINKING' },
			{ type: 'text', text: 'First paragraph' }
		],
		'length'
	);
	const second = assistantMessage(
		[
			{ type: 'thinking', thinking: 'SECOND-THINKING' },
			{ type: 'text', text: 'Second paragraph' }
		],
		'stop'
	);
	let calls = 0;
	const { controller } = makeController(() => {
		calls += 1;
		return fakeStream(calls === 1 ? first : second);
	});

	await controller.submit('tell me more');
	assert.equal(calls, 2);
	const text = controller.conversationLines(100).join('\n');
	assert.ok(text.includes('FIRST-THINKING'));
	assert.ok(!text.includes('SECOND-THINKING'));
	assert.ok(text.includes('First paragraph'));
	assert.ok(text.includes('Second paragraph'));
	assert.ok(text.includes('↳ continued'));
});

test('SideChatController stops after too many truncated continuations', async () => {
	let calls = 0;
	const truncated = assistantMessage([{ type: 'text', text: 'Partial' }], 'length');
	const { controller } = makeController(() => {
		calls += 1;
		return fakeStream(truncated);
	});

	await controller.submit('keep going');
	assert.equal(calls, 4);
	const text = controller.conversationLines(100).join('\n');
	assert.ok(text.includes('Error: Response was truncated before completion.'));
});

test('SideChatController fails truncated tool calls and continues', async () => {
	const calls: any[] = [];
	let toolCalls = 0;
	const truncated = assistantMessage(
		[
			{ type: 'text', text: 'Let me read that.' },
			{ type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'note.txt' } }
		],
		'length'
	);
	const final = assistantMessage([{ type: 'text', text: 'Final answer' }]);
	const tools = [
		{
			name: 'read',
			description: 'read',
			parameters: { type: 'object' },
			async execute() {
				toolCalls += 1;
				return { content: [{ type: 'text' as const, text: 'file content' }] };
			}
		}
	];
	const { controller } = makeController((_model, context) => {
		calls.push({ messages: context.messages.slice() });
		return fakeStream(calls.length === 1 ? truncated : final);
	}, tools);

	await controller.submit('read note.txt');
	assert.equal(calls.length, 2);
	assert.equal(toolCalls, 0);
	const toolResult = calls[1].messages.find((message: any) => message.role === 'toolResult');
	assert.ok(toolResult);
	assert.equal(toolResult.isError, true);
	assert.match(JSON.stringify(toolResult.content), /not executed/);
	const text = controller.conversationLines(100).join('\n');
	assert.ok(text.includes('Let me read that.'));
	assert.ok(text.includes('Final answer'));
});

test('SideChatController retries transient stream errors', async () => {
	let calls = 0;
	const partial = assistantMessage([{ type: 'text', text: 'Partial' }], 'pending');
	const final = assistantMessage([{ type: 'text', text: 'Recovered answer' }]);
	const { controller } = makeController(() => {
		calls += 1;
		if (calls === 1) {
			return fakeEventStream([
				{ type: 'start', partial },
				{ type: 'error', reason: 'error', error: { errorMessage: 'connection reset by peer' } }
			]);
		}
		return fakeStream(final);
	});

	await controller.submit('hello');
	assert.equal(calls, 2);
	const text = controller.conversationLines(100).join('\n');
	assert.ok(text.includes('Recovered answer'));
	assert.ok(!text.includes('Error:'));
});

test('SideChatController retries streams that end without a terminal event', async () => {
	let calls = 0;
	const partial = assistantMessage([{ type: 'text', text: 'Partial' }], 'pending');
	const final = assistantMessage([{ type: 'text', text: 'Complete answer' }]);
	const { controller } = makeController(() => {
		calls += 1;
		if (calls === 1) return fakeEventStream([{ type: 'start', partial }]);
		return fakeStream(final);
	});

	await controller.submit('hello');
	assert.equal(calls, 2);
	const text = controller.conversationLines(100).join('\n');
	assert.ok(text.includes('Complete answer'));
	assert.ok(!text.includes('Error:'));
});

test('SideChatController reports non-retryable stream errors', async () => {
	let calls = 0;
	const { controller } = makeController(() => {
		calls += 1;
		return fakeEventStream([
			{ type: 'error', reason: 'error', error: { errorMessage: 'invalid api key' } }
		]);
	});

	await controller.submit('hello');
	assert.equal(calls, 1);
	const text = controller.conversationLines(100).join('\n');
	assert.ok(text.includes('Error: invalid api key'));
});

test('openSideChat opens a fullscreen tab, switches tabs, and restores main on close', async () => {
	resetSideTabState();
	const reply = assistantMessage([{ type: 'text', text: 'Hello tab' }]);
	const fake = fakeFullscreenUi(() => fakeStream(reply));
	try {
		await openSideChat(fake.ctx, 'hello');
		const state = getSideTabState();
		assert.equal(state.open, true);
		assert.equal(state.active, 'side');
		const page = fake.tui.layoutRoot;
		assert.notEqual(page, fake.mainRoot);
		assert.equal(fake.tui.getFocusedComponent(), page);

		await new Promise((resolve) => setTimeout(resolve, 0));
		const sideText = page.render(100).join('\n');
		assert.ok(sideText.includes('🥧 side'));
		assert.ok(sideText.includes('Hello tab'));

		state.switchTab?.('main');
		assert.equal(fake.tui.layoutRoot, fake.mainRoot);
		assert.equal(fake.tui.getFocusedComponent(), fake.mainFocus);
		assert.equal(state.active, 'main');

		state.switchTab?.('side');
		assert.equal(fake.tui.layoutRoot, page);
		assert.equal(fake.tui.getFocusedComponent(), page);
		assert.equal(state.active, 'side');

		state.closeSide?.();
		assert.equal(fake.tui.layoutRoot, fake.mainRoot);
		assert.equal(fake.tui.getFocusedComponent(), fake.mainFocus);
		assert.equal(state.open, false);
		assert.equal(state.active, 'main');
		assert.equal(fake.guardDoneCalls, 1);
	} finally {
		closeActiveSideChat();
		resetSideTabState();
	}
});

test('fullscreen side tab isolates scrolling and copying from the main page', async () => {
	class FakeTerminal {
		columns = 100;
		rows = 30;
		kittyProtocolActive = false;
		start() {}
		stop() {}
		async drainInput() {}
		write() {}
		moveBy() {}
		hideCursor() {}
		showCursor() {}
		clearLine() {}
		clearFromCursor() {}
		clearScreen() {}
		setTitle() {}
		setProgress() {}
		setProgramStatus() {}
	}
	resetSideTabState();
	const terminal = new FakeTerminal();
	const tui = new TuiAltScreen(terminal as any, false, undefined);
	const mainContent = {
		render: () => Array.from({ length: 80 }, (_, i) => `MAIN-${i}`),
		invalidate() {},
		handleInput() {}
	};
	const mainScroll = new ScrollView(mainContent as any, {
		follow: 'end',
		primary: true,
		overscroll: 'chain',
		scrollbar: 'hidden'
	});
	const mainRoot = new VStack([
		{ component: mainScroll, basis: 'auto', grow: 1, shrink: 1, minSize: 1 }
	]);
	tui.setLayoutRoot(mainRoot as any);
	tui.start();
	await new Promise((resolve) => setTimeout(resolve, 20));

	const longText = Array.from({ length: 100 }, (_, i) => `SIDE-LINE-${i}`).join('\n');
	const reply = assistantMessage([{ type: 'text', text: longText }]);
	const theme = fakeTheme();
	const ctx = {
		mode: 'tui',
		cwd: process.cwd(),
		model: { provider: 'test', id: 'test-model' },
		thinkingLevel: 'off',
		modelRegistry: { streamSimple: () => fakeStream(reply) },
		ui: {
			theme,
			custom(factory: any, options: any) {
				return new Promise((resolve) => {
					const done = () => resolve(undefined);
					const component = factory(tui, theme, {}, done);
					Promise.resolve(component).then(() => {
						options?.onHandle?.(fakeOverlayHandle());
					});
				});
			},
			notify() {},
			setWidget() {}
		}
	} as unknown as ExtensionContext;

	try {
		await openSideChat(ctx, 'hello');
		await new Promise((resolve) => setTimeout(resolve, 50));
		tui.renderNow();
		let screen = (tui as any).getScreenLines().join('\n');
		assert.ok(screen.includes('SIDE-LINE-99'));
		assert.ok(!screen.includes('MAIN-'));

		const page = (tui as any).layoutRoot;
		const sideScroll = page.scrollView as ScrollView;
		const mainBefore = mainScroll.scrollTop;
		const sideBefore = sideScroll.scrollTop;
		(tui as any).routeWheel({ x: 60, y: 10 }, -3);
		assert.equal(mainScroll.scrollTop, mainBefore);
		assert.ok(sideScroll.scrollTop < sideBefore);

		(tui as any).handleMouseEvent({ button: 0, x: 5, y: 5, release: false });
		(tui as any).handleMouseEvent({ button: 32, x: 5, y: 8, release: false });
		(tui as any).handleMouseEvent({ button: 0, x: 5, y: 8, release: true });
		const selection = (tui as any).getActiveSelectionText();
		assert.ok(selection);
		assert.ok(!selection.includes('MAIN-'));
		assert.ok(selection.includes('SIDE-LINE-'));

		getSideTabState().switchTab?.('main');
		await new Promise((resolve) => setTimeout(resolve, 20));
		tui.renderNow();
		screen = (tui as any).getScreenLines().join('\n');
		assert.ok(screen.includes('MAIN-'));
		assert.ok(!screen.includes('SIDE-LINE-'));

		getSideTabState().switchTab?.('side');
		await new Promise((resolve) => setTimeout(resolve, 20));
		tui.renderNow();
		screen = (tui as any).getScreenLines().join('\n');
		assert.ok(screen.includes('SIDE-LINE-'));
		assert.ok(!screen.includes('MAIN-'));

		getSideTabState().closeSide?.();
		await new Promise((resolve) => setTimeout(resolve, 20));
		tui.renderNow();
		screen = (tui as any).getScreenLines().join('\n');
		assert.ok(screen.includes('MAIN-'));
		assert.equal(getSideTabState().open, false);
	} finally {
		closeActiveSideChat();
		resetSideTabState();
		tui.stop();
	}
});

test('SideChatTabPage reuses the main footer and editor styling', async () => {
	resetSideTabState();
	const reply = assistantMessage([{ type: 'text', text: 'Answer' }]);
	const fake = fakeFullscreenUi(() => fakeStream(reply));
	try {
		await openSideChat(fake.ctx, 'hello');
		await new Promise((resolve) => setTimeout(resolve, 0));
		const page = fake.tui.layoutRoot;
		const lines: string[] = page.render(100);
		const hintIndex = lines.findIndex((line) => line.includes('Enter send'));
		const borderIndices = lines
			.map((line, index) => (line.includes('<BORDER>') ? index : -1))
			.filter((index) => index >= 0);
		const statusIndex = lines.findIndex(
			(line) => line.includes(' main ') && line.includes(' side ')
		);
		const footerIndex = lines.findIndex((line) => line.includes('MAIN-FOOTER'));
		assert.ok(hintIndex >= 0);
		assert.ok(borderIndices.length >= 2);
		assert.ok(hintIndex < borderIndices[0]);
		assert.ok(statusIndex > borderIndices[borderIndices.length - 1]);
		assert.ok(footerIndex > statusIndex);
		assert.equal(footerIndex, lines.length - 1);
		assert.ok(fake.paddingCalls > 0);

		fake.mainFooter.render = () => ['MAIN-FOOTER-UPDATED'];
		const updated = page.render(100).join('\n');
		assert.ok(updated.includes('MAIN-FOOTER-UPDATED'));
	} finally {
		closeActiveSideChat();
		resetSideTabState();
	}
});

test('openSideChat requires fullscreen mode', async () => {
	resetSideTabState();
	const fake = fakeFullscreenUi(() => fakeStream(assistantMessage([{ type: 'text', text: 'x' }])));
	(fake.tui as any)[VIEWPORT_SYMBOL] = false;
	const notices: string[] = [];
	(fake.ctx.ui as any).notify = (message: string) => notices.push(message);
	try {
		await openSideChat(fake.ctx);
		assert.equal(getSideTabState().open, false);
		assert.ok(notices.some((message) => message.includes('fullscreen')));
		assert.equal(fake.guardDoneCalls, 1);
	} finally {
		resetSideTabState();
	}
});

test('SideChatTabPage closes directly on Esc while busy', async () => {
	resetSideTabState();
	let aborted = false;
	let signal: AbortSignal | undefined;
	const partial = assistantMessage([{ type: 'text', text: 'Partial' }], 'pending');
	const stream = {
		async *[Symbol.asyncIterator]() {
			yield { type: 'start', partial };
			await new Promise<void>((resolve) => {
				if (signal?.aborted) resolve();
				else signal?.addEventListener('abort', () => resolve(), { once: true });
			});
			yield {
				type: 'error',
				reason: 'aborted',
				error: { errorMessage: 'Request was aborted' }
			};
		},
		async result() {
			return new Promise<never>(() => {});
		}
	};
	const fake = fakeFullscreenUi((_model, _context, options) => {
		signal = (options as { signal: AbortSignal }).signal;
		signal.addEventListener('abort', () => {
			aborted = true;
		});
		return stream;
	});
	try {
		await openSideChat(fake.ctx);
		const page = fake.tui.layoutRoot;
		getSideTabState().submit?.('hi');
		await new Promise((resolve) => setTimeout(resolve, 0));
		page.handleInput('\x1b');
		assert.equal(getSideTabState().open, false);
		assert.equal(fake.tui.layoutRoot, fake.mainRoot);
		assert.equal(fake.tui.getFocusedComponent(), fake.mainFocus);
		assert.equal(aborted, true);
		assert.equal(fake.guardDoneCalls, 1);
	} finally {
		closeActiveSideChat();
		resetSideTabState();
	}
});

test('PieStatusWidget renders main/side tabs and switches on click', () => {
	resetSideTabState();
	const state = getSideTabState();
	state.open = true;
	state.active = 'side';
	state.streaming = false;
	const switched: SideTab[] = [];
	state.switchTab = (tab) => {
		switched.push(tab);
	};
	const tui = { requestRender() {} } as any;
	const widget = new PieStatusWidget(
		tui,
		fakeTheme(),
		{} as ExtensionContext,
		() => ({ enabled: true, broken: false, sessionId: 'test' }),
		() => ({
			extensions: 3,
			skills: 1,
			mcp: 1,
			extensionPaths: ['a.ts', 'b.ts', 'c.ts'],
			skillNames: ['skill'],
			mcpNames: ['mcp']
		}),
		() => {}
	);
	const line = widget.render(80)[0];
	assert.ok(line.includes(' main '));
	assert.ok(line.includes(' side '));
	const mainIndex = line.indexOf(' main ');
	const sideIndex = line.indexOf(' side ');
	widget.handleMouse({
		type: 'click',
		button: 'left',
		x: mainIndex + 1,
		y: 0,
		screenX: mainIndex + 1,
		screenY: 0,
		width: 80,
		height: 1,
		shift: false,
		alt: false,
		ctrl: false
	});
	widget.handleMouse({
		type: 'click',
		button: 'left',
		x: sideIndex + 1,
		y: 0,
		screenX: sideIndex + 1,
		screenY: 0,
		width: 80,
		height: 1,
		shift: false,
		alt: false,
		ctrl: false
	});
	assert.deepEqual(switched, ['main', 'side']);
	state.streaming = true;
	assert.ok(widget.render(80)[0].includes(' side ● '));
	resetSideTabState();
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

test('side extension registers the /side command', async () => {
	let handler: ((args: string, ctx: any) => Promise<void>) | undefined;
	let description = '';
	let shutdownHandler: (() => void) | undefined;
	const pi = {
		registerCommand(
			name: string,
			options: { description?: string; handler: (args: string, ctx: any) => Promise<void> }
		) {
			if (name === 'side') {
				handler = options.handler;
				description = options.description ?? '';
			}
		},
		on(event: string, callback: () => void) {
			if (event === 'session_shutdown') shutdownHandler = callback;
		}
	} as unknown as ExtensionAPI;
	createSideExtension(pi);
	assert.ok(handler);
	assert.ok(description.includes('read-only'));
	assert.ok(!description.toLowerCase().includes('web search'));
	assert.ok(shutdownHandler);

	resetSideTabState();
	const fake = fakeFullscreenUi(() => fakeStream(assistantMessage([{ type: 'text', text: 'x' }])));
	try {
		await handler!('', fake.ctx);
		assert.equal(fake.customCalls, 1);
		assert.equal(getSideTabState().open, true);
		shutdownHandler!();
		assert.equal(getSideTabState().open, false);
		assert.equal(fake.tui.layoutRoot, fake.mainRoot);
	} finally {
		closeActiveSideChat();
		resetSideTabState();
	}
});
