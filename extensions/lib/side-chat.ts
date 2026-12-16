import type { ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import {
	type Component,
	Input,
	type TUI,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi
} from '@earendil-works/pi-tui';
import {
	SIDE_SYSTEM_PROMPT,
	extractMessageText,
	formatSideTokens,
	summarizeToolResult,
	type SideAssistantMessage,
	type SideMessage,
	type SideTool,
	type SideToolCall,
	type SideToolResult
} from './side-helpers.ts';
import { createSideTools } from './side-tools.ts';

const MAX_TOOL_ROUNDS = 8;
const OVERLAY_WIDTH = '80%';
const OVERLAY_MAX_HEIGHT = '80%';

let sideOpen = false;

type SideUsage = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
};

export class SideChatOverlay implements Component {
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly ctx: ExtensionContext;
	private readonly model: NonNullable<ExtensionContext['model']>;
	private readonly tools: SideTool[];
	private readonly done: () => void;
	private readonly input: Input;
	private readonly messages: SideMessage[] = [];
	private readonly usage: SideUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
	private streaming: SideAssistantMessage | undefined;
	private status = 'Ready';
	private error: string | undefined;
	private busy = false;
	private closed = false;
	private follow = true;
	private scrollTop = 0;
	private lastMaxScroll = 0;
	private lastConversationHeight = 3;
	private contentWidth = 80;
	private abortController: AbortController | undefined;

	constructor(
		tui: TUI,
		theme: Theme,
		ctx: ExtensionContext,
		model: NonNullable<ExtensionContext['model']>,
		tools: SideTool[],
		done: () => void
	) {
		this.tui = tui;
		this.theme = theme;
		this.ctx = ctx;
		this.model = model;
		this.tools = tools;
		this.done = done;
		this.input = new Input({
			prompt: theme.fg('accent', '> '),
			placeholder: 'Ask a side question…',
			placeholderStyle: (text) => theme.fg('dim', text)
		});
		this.input.focused = true;
		this.input.onSubmit = (value) => {
			void this.submit(value);
		};
	}

	private requestRender() {
		if (!this.closed) this.tui.requestRender();
	}

	private line(text: string): string {
		const clipped = truncateToWidth(text, this.contentWidth);
		const padded = clipped + ' '.repeat(Math.max(0, this.contentWidth - visibleWidth(clipped)));
		return this.theme.fg('borderAccent', '│ ') + padded + this.theme.fg('borderAccent', ' │');
	}

	private borderLine(left: string, right: string, width: number): string {
		return this.theme.fg('borderAccent', left + '─'.repeat(Math.max(0, width - 2)) + right);
	}

	private pushWrapped(target: string[], text: string, style?: (value: string) => string) {
		for (const raw of text.split('\n')) {
			const wrapped = wrapTextWithAnsi(raw, this.contentWidth);
			for (const piece of wrapped) target.push(style ? style(piece) : piece);
		}
	}

	private pushAssistantContent(target: string[], content: unknown) {
		if (!Array.isArray(content)) return;
		for (const part of content) {
			if (!part || typeof part !== 'object') continue;
			const block = part as {
				type?: string;
				text?: unknown;
				thinking?: unknown;
				name?: unknown;
				arguments?: unknown;
			};
			if (block.type === 'text' && typeof block.text === 'string') {
				this.pushWrapped(target, block.text);
			} else if (block.type === 'thinking' && typeof block.thinking === 'string') {
				this.pushWrapped(target, `[thinking] ${block.thinking}`, (value) =>
					this.theme.fg('dim', value)
				);
			} else if (block.type === 'toolCall' && typeof block.name === 'string') {
				this.pushWrapped(
					target,
					`→ ${block.name} ${JSON.stringify(block.arguments ?? {})}`,
					(value) => this.theme.fg('accent', value)
				);
			} else if (block.type === 'image') {
				this.pushWrapped(target, '[image]', (value) => this.theme.fg('dim', value));
			}
		}
	}

	private conversationLines(): string[] {
		const lines: string[] = [];

		for (const message of this.messages) {
			if (message.role === 'user') {
				lines.push(this.theme.fg('accent', this.theme.bold('You')));
				this.pushWrapped(lines, extractMessageText(message.content));
				lines.push('');
			} else if (message.role === 'assistant') {
				lines.push(this.theme.fg('success', this.theme.bold('Assistant')));
				this.pushAssistantContent(lines, message.content);
				lines.push('');
			} else if (message.role === 'toolResult') {
				lines.push(
					this.theme.fg('dim', `↳ ${summarizeToolResult(message.toolName, message.content)}`)
				);
			}
		}

		if (this.streaming) {
			lines.push(this.theme.fg('success', this.theme.bold('Assistant')));
			this.pushAssistantContent(lines, this.streaming.content);
			if (this.busy && !this.streaming.content.some((content) => content.type === 'text')) {
				lines.push(this.theme.fg('dim', `… ${this.status}`));
			}
			lines.push('');
		} else if (this.busy) {
			lines.push(this.theme.fg('dim', `… ${this.status}`));
		}

		if (this.error) {
			this.pushWrapped(lines, `Error: ${this.error}`, (value) => this.theme.fg('error', value));
		}

		if (lines.length === 0) {
			lines.push(
				this.theme.fg('dim', 'Temporary side conversation — not saved to the main session.')
			);
			lines.push(this.theme.fg('dim', 'Tool: read (read-only files). No write/edit/bash.'));
		}

		return lines;
	}

	private headerLine(): string {
		const modelLabel = `${this.model.provider}/${this.model.id}`;
		const total = this.usage.input + this.usage.output;
		const usageLabel =
			total > 0
				? `  in ${formatSideTokens(this.usage.input)} · out ${formatSideTokens(this.usage.output)}`
				: '';
		return (
			this.theme.bold(this.theme.fg('accent', '🥧 side')) +
			`  ${this.theme.fg('dim', modelLabel)}` +
			`  ${this.theme.fg('dim', 'ephemeral')}` +
			this.theme.fg('dim', usageLabel)
		);
	}

	private footerLine(): string {
		const hint = this.busy
			? 'Esc abort · PgUp/PgDn scroll'
			: 'Enter send · PgUp/PgDn scroll · Esc close';
		return `${this.theme.fg('dim', this.status)}  ${this.theme.fg('dim', '·')}  ${this.theme.fg('dim', hint)}`;
	}

	render(width: number): string[] {
		if (width < 20) return [truncateToWidth('side', width)];
		this.contentWidth = Math.max(1, width - 4);

		const totalHeight = Math.max(12, Math.floor(this.tui.terminal.rows * 0.8) - 2);
		const inputLines = this.input.render(this.contentWidth);
		const inputHeight = Math.max(1, inputLines.length);
		const conversationHeight = Math.max(3, totalHeight - 5 - inputHeight);

		const conversation = this.conversationLines();
		const maxScroll = Math.max(0, conversation.length - conversationHeight);
		this.lastMaxScroll = maxScroll;
		this.lastConversationHeight = conversationHeight;
		if (this.follow) {
			this.scrollTop = maxScroll;
		} else {
			this.scrollTop = Math.max(0, Math.min(this.scrollTop, maxScroll));
		}

		const visible = conversation.slice(this.scrollTop, this.scrollTop + conversationHeight);
		while (visible.length < conversationHeight) visible.push('');

		const separator = this.theme.fg('border', '─'.repeat(Math.max(1, this.contentWidth)));
		return [
			this.borderLine('┌', '┐', width),
			this.line(this.headerLine()),
			this.line(separator),
			...visible.map((line) => this.line(line)),
			...inputLines.map((line) => this.line(line)),
			this.line(this.footerLine()),
			this.borderLine('└', '┘', width)
		];
	}

	private scroll(delta: number) {
		this.follow = false;
		this.scrollTop = Math.max(0, Math.min(this.lastMaxScroll, this.scrollTop + delta));
		if (this.scrollTop >= this.lastMaxScroll) this.follow = true;
		this.requestRender();
	}

	private abort() {
		this.abortController?.abort();
	}

	private close() {
		if (this.closed) return;
		this.closed = true;
		this.abort();
		this.done();
	}

	private handleEscape() {
		if (this.busy && this.abortController) {
			this.status = 'Aborting…';
			this.abortController.abort();
			this.requestRender();
			return;
		}
		this.close();
	}

	handleInput(data: string): void {
		if (matchesKey(data, 'escape')) {
			this.handleEscape();
			return;
		}
		if (matchesKey(data, 'ctrl+c')) {
			this.close();
			return;
		}
		if (matchesKey(data, 'pageUp')) {
			this.scroll(-this.lastConversationHeight);
			return;
		}
		if (matchesKey(data, 'pageDown')) {
			this.scroll(this.lastConversationHeight);
			return;
		}
		this.input.handleInput(data);
		this.requestRender();
	}

	invalidate(): void {
		this.input.invalidate();
	}

	private addUsage(usage: SideAssistantMessage['usage']) {
		this.usage.input += usage.input;
		this.usage.output += usage.output;
		this.usage.cacheRead += usage.cacheRead;
		this.usage.cacheWrite += usage.cacheWrite;
		this.usage.cost += usage.cost.total;
	}

	private async streamAssistant(signal: AbortSignal): Promise<SideAssistantMessage | undefined> {
		const tools = this.tools.map((tool) => ({
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters
		}));
		const reasoning = this.ctx.thinkingLevel === 'off' ? undefined : this.ctx.thinkingLevel;
		const stream = this.ctx.modelRegistry.streamSimple(
			this.model,
			{
				systemPrompt: SIDE_SYSTEM_PROMPT,
				messages: this.messages,
				tools
			},
			{ signal, reasoning }
		);

		for await (const event of stream) {
			if (event.type === 'done') {
				this.streaming = undefined;
				return event.message;
			}
			if (event.type === 'error') {
				this.streaming = undefined;
				throw new Error(event.error.errorMessage ?? 'Model request failed');
			}
			if ('partial' in event && event.partial) {
				this.streaming = event.partial;
				this.follow = true;
				this.requestRender();
			}
		}

		const result = await stream.result();
		this.streaming = undefined;
		return result;
	}

	private async executeTool(call: SideToolCall, signal: AbortSignal): Promise<SideToolResult> {
		const tool = this.tools.find((candidate) => candidate.name === call.name);
		if (!tool) {
			return {
				content: [{ type: 'text', text: `Unknown tool: ${call.name}` }],
				isError: true
			};
		}
		try {
			const result = await tool.execute(call.id, call.arguments as Record<string, unknown>, signal);
			return { content: result.content, details: result.details, isError: result.isError ?? false };
		} catch (error) {
			return {
				content: [
					{
						type: 'text',
						text: `Tool ${call.name} failed: ${error instanceof Error ? error.message : String(error)}`
					}
				],
				isError: true
			};
		}
	}

	private async runTurn(): Promise<void> {
		this.busy = true;
		this.error = undefined;
		this.streaming = undefined;
		this.status = 'Thinking…';
		const controller = new AbortController();
		this.abortController = controller;
		this.requestRender();

		try {
			for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
				const assistant = await this.streamAssistant(controller.signal);
				if (!assistant) break;
				if (controller.signal.aborted || assistant.stopReason === 'aborted') {
					this.status = 'Aborted';
					break;
				}
				this.messages.push(assistant);
				this.addUsage(assistant.usage);
				this.streaming = undefined;

				const toolCalls = assistant.content.filter(
					(content): content is SideToolCall => content.type === 'toolCall'
				);
				if (toolCalls.length === 0) break;

				for (const call of toolCalls) {
					if (controller.signal.aborted) break;
					this.status = `Running ${call.name}…`;
					this.requestRender();
					const result = await this.executeTool(call, controller.signal);
					if (controller.signal.aborted) break;
					this.messages.push({
						role: 'toolResult',
						toolCallId: call.id,
						toolName: call.name,
						content: result.content,
						details: result.details,
						isError: result.isError ?? false,
						timestamp: Date.now()
					} as SideMessage);
					this.follow = true;
					this.requestRender();
				}
				if (controller.signal.aborted) break;
				if (round === MAX_TOOL_ROUNDS - 1) {
					this.error = `Stopped after ${MAX_TOOL_ROUNDS} tool rounds.`;
				}
				this.status = 'Thinking…';
			}
		} catch (error) {
			if (controller.signal.aborted) {
				this.status = 'Aborted';
			} else {
				this.error = error instanceof Error ? error.message : String(error);
				this.status = 'Error';
			}
		} finally {
			this.busy = false;
			this.streaming = undefined;
			this.abortController = undefined;
			if (controller.signal.aborted) this.status = 'Aborted';
			else if (this.status !== 'Aborted' && this.status !== 'Error') this.status = 'Ready';
			this.requestRender();
		}
	}

	async submit(text: string): Promise<void> {
		const value = text.trim();
		if (!value || this.busy || this.closed) return;
		this.input.setValue('');
		this.messages.push({
			role: 'user',
			content: [{ type: 'text', text: value }],
			timestamp: Date.now()
		} as SideMessage);
		this.follow = true;
		this.requestRender();
		await this.runTurn();
	}
}

export async function openSideChat(ctx: ExtensionContext, initialQuestion?: string): Promise<void> {
	if (ctx.mode !== 'tui') {
		ctx.ui.notify('Side chat requires interactive mode', 'error');
		return;
	}
	const model = ctx.model;
	if (!model) {
		ctx.ui.notify('No model selected', 'error');
		return;
	}
	if (sideOpen) return;
	sideOpen = true;

	try {
		const tools = createSideTools(ctx.cwd);
		await ctx.ui.custom<void>(
			(tui, theme, _keybindings, done) => {
				const overlay = new SideChatOverlay(tui, theme, ctx, model, tools, () => done(undefined));
				if (initialQuestion) queueMicrotask(() => void overlay.submit(initialQuestion));
				return overlay;
			},
			{
				overlay: true,
				overlayOptions: {
					anchor: 'center',
					width: OVERLAY_WIDTH,
					maxHeight: OVERLAY_MAX_HEIGHT,
					margin: 1
				}
			}
		);
	} finally {
		sideOpen = false;
	}
}
