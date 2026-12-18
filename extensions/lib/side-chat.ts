import {
	getSelectListTheme,
	highlightCode,
	type ExtensionContext,
	type Theme
} from '@earendil-works/pi-coding-agent';
import {
	type Component,
	Editor,
	type EditorTheme,
	type Focusable,
	Markdown,
	type MarkdownTheme,
	ScrollView,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	VStack,
	isViewportTUI,
	matchesKey,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi
} from '@earendil-works/pi-tui';
import {
	SIDE_SYSTEM_PROMPT,
	SIDE_SYSTEM_PROMPT_NO_TOOLS,
	IncrementalWrappedText,
	extractMessageText,
	formatSideTokens,
	isRetryableSideError,
	shouldDisableSideReasoning,
	shouldExposeSideTools,
	summarizeToolResult,
	type SideAssistantMessage,
	type SideMessage,
	type SideTool,
	type SideToolCall,
	type SideToolResult
} from './side-helpers.ts';
import { getSideTabState, type SideTab } from './side-tabs.ts';
import { createSideTools } from './side-tools.ts';

const MAX_TOOL_ROUNDS = 8;
const MAX_LENGTH_CONTINUATIONS = 3;
const MAX_STREAM_RETRIES = 2;
const RETRY_DELAYS = [100, 300];
const CONTINUE_PROMPT = 'Continue exactly where you stopped. Do not repeat text you already wrote.';

function appendLines(target: string[], source: readonly string[]) {
	for (const line of source) target.push(line);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(new Error('Aborted'));
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			reject(new Error('Aborted'));
		};
		const timer = setTimeout(() => {
			signal.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		signal.addEventListener('abort', onAbort, { once: true });
	});
}

function createSideMarkdownTheme(theme: Theme): MarkdownTheme {
	return {
		heading: (text) => theme.fg('mdHeading', text),
		link: (text) => theme.fg('mdLink', text),
		linkUrl: (text) => theme.fg('mdLinkUrl', text),
		code: (text) => theme.fg('mdCode', text),
		codeBlock: (text) => theme.fg('mdCodeBlock', text),
		codeBlockBorder: (text) => theme.fg('mdCodeBlockBorder', text),
		quote: (text) => theme.fg('mdQuote', text),
		quoteBorder: (text) => theme.fg('mdQuoteBorder', text),
		hr: (text) => theme.fg('mdHr', text),
		listBullet: (text) => theme.fg('mdListBullet', text),
		bold: (text) => (typeof theme.bold === 'function' ? theme.bold(text) : text),
		italic: (text) => (typeof theme.italic === 'function' ? theme.italic(text) : text),
		underline: (text) => (typeof theme.underline === 'function' ? theme.underline(text) : text),
		strikethrough: (text) =>
			typeof theme.strikethrough === 'function' ? theme.strikethrough(text) : text,
		highlightCode: (code, lang) => {
			try {
				return highlightCode(code, lang);
			} catch {
				return code.split('\n').map((line) => theme.fg('mdCodeBlock', line));
			}
		}
	};
}

type SideUsage = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
};

export class SideChatController {
	private readonly theme: Theme;
	private readonly ctx: ExtensionContext;
	private readonly model: NonNullable<ExtensionContext['model']>;
	private readonly tools: SideTool[];
	private readonly messages: SideMessage[] = [];
	private readonly continuationMessages = new WeakSet<SideMessage>();
	private readonly continuationAssistants = new WeakSet<SideMessage>();
	private streamingSkipThinking = false;
	private messageLineCache = new WeakMap<SideMessage, { width: number; lines: string[] }>();
	private readonly streamingBlockCaches = new Map<object, IncrementalWrappedText>();
	private readonly streamingMarkdown = new Map<object, Markdown>();
	private readonly markdownTheme: MarkdownTheme;
	private readonly dimStyle: (value: string) => string;
	private readonly accentStyle: (value: string) => string;
	private readonly usage: SideUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
	private streaming: SideAssistantMessage | undefined;
	private status = 'Ready';
	private error: string | undefined;
	private busy = false;
	private closed = false;
	private contentWidth = 80;
	private version = 0;
	private toolsEnabledForTurn = false;
	private reasoningEnabledForTurn = true;
	private abortController: AbortController | undefined;
	private onChange: (() => void) | undefined;
	private onBusyChange: ((busy: boolean) => void) | undefined;

	constructor(
		theme: Theme,
		ctx: ExtensionContext,
		model: NonNullable<ExtensionContext['model']>,
		tools: SideTool[]
	) {
		this.theme = theme;
		this.ctx = ctx;
		this.model = model;
		this.tools = tools;
		this.markdownTheme = createSideMarkdownTheme(theme);
		this.dimStyle = (value) => this.theme.fg('dim', value);
		this.accentStyle = (value) => this.theme.fg('accent', value);
	}

	setCallbacks(onChange: () => void, onBusyChange: (busy: boolean) => void) {
		this.onChange = onChange;
		this.onBusyChange = onBusyChange;
	}

	getVersion(): number {
		return this.version;
	}

	isBusy(): boolean {
		return this.busy;
	}

	private notifyChange() {
		this.version += 1;
		this.onChange?.();
	}

	private pushWrapped(target: string[], text: string, style?: (value: string) => string) {
		for (const raw of text.split('\n')) {
			const wrapped = wrapTextWithAnsi(raw, this.contentWidth);
			for (const piece of wrapped) target.push(style ? style(piece) : piece);
		}
	}

	private renderMarkdown(text: string, markdown?: Markdown): string[] {
		try {
			const component = markdown ?? new Markdown('', 1, 0, this.markdownTheme);
			component.setText(text);
			return [...component.render(this.contentWidth)];
		} catch {
			const lines: string[] = [];
			this.pushWrapped(lines, text);
			return lines;
		}
	}

	private pushMarkdown(target: string[], text: string) {
		appendLines(target, this.renderMarkdown(text));
	}

	private pushAssistantContent(target: string[], content: unknown, skipThinking = false) {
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
				this.pushMarkdown(target, block.text);
			} else if (block.type === 'thinking' && typeof block.thinking === 'string') {
				if (skipThinking) continue;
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

	private pushCachedAssistantContent(
		target: string[],
		content: unknown,
		caches: Map<object, IncrementalWrappedText>,
		markdowns: Map<object, Markdown>,
		skipThinking = false
	) {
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
			let cache = caches.get(block);
			if (!cache) {
				cache = new IncrementalWrappedText();
				caches.set(block, cache);
			}
			if (block.type === 'text' && typeof block.text === 'string') {
				let markdown = markdowns.get(block);
				if (!markdown) {
					markdown = new Markdown('', 1, 0, this.markdownTheme);
					markdowns.set(block, markdown);
				}
				appendLines(target, this.renderMarkdown(block.text, markdown));
			} else if (block.type === 'thinking' && typeof block.thinking === 'string') {
				if (skipThinking) continue;
				appendLines(
					target,
					cache.update(`[thinking] ${block.thinking}`, this.contentWidth, this.dimStyle)
				);
			} else if (block.type === 'toolCall' && typeof block.name === 'string') {
				appendLines(
					target,
					cache.update(
						`→ ${block.name} ${JSON.stringify(block.arguments ?? {})}`,
						this.contentWidth,
						this.accentStyle
					)
				);
			} else if (block.type === 'image') {
				appendLines(target, cache.update('[image]', this.contentWidth, this.dimStyle));
			}
		}
	}

	private pushStreamingAssistantContent(target: string[], content: unknown) {
		this.pushCachedAssistantContent(
			target,
			content,
			this.streamingBlockCaches,
			this.streamingMarkdown,
			this.streamingSkipThinking
		);
	}

	private cacheFinalizedAssistant(message: SideAssistantMessage) {
		const lines: string[] = [this.theme.fg('success', this.theme.bold('Assistant'))];
		this.pushCachedAssistantContent(
			lines,
			message.content,
			this.streamingBlockCaches,
			this.streamingMarkdown,
			this.continuationAssistants.has(message)
		);
		lines.push('');
		this.messageLineCache.set(message, { width: this.contentWidth, lines });
		this.streamingBlockCaches.clear();
		this.streamingMarkdown.clear();
	}

	conversationLines(width: number): string[] {
		this.contentWidth = Math.max(1, width);
		const lines: string[] = [];

		for (const message of this.messages) {
			const cached = this.messageLineCache.get(message);
			if (cached && cached.width === this.contentWidth) {
				appendLines(lines, cached.lines);
				continue;
			}
			const start = lines.length;
			if (message.role === 'user') {
				if (this.continuationMessages.has(message)) {
					lines.push(this.theme.fg('dim', '↳ continued'));
					lines.push('');
				} else {
					lines.push(this.theme.fg('accent', this.theme.bold('You')));
					this.pushWrapped(lines, extractMessageText(message.content));
					lines.push('');
				}
			} else if (message.role === 'assistant') {
				lines.push(this.theme.fg('success', this.theme.bold('Assistant')));
				this.pushAssistantContent(lines, message.content, this.continuationAssistants.has(message));
				lines.push('');
			} else if (message.role === 'toolResult') {
				lines.push(
					this.theme.fg('dim', `↳ ${summarizeToolResult(message.toolName, message.content)}`)
				);
			}
			this.messageLineCache.set(message, { width: this.contentWidth, lines: lines.slice(start) });
		}

		if (this.streaming) {
			lines.push(this.theme.fg('success', this.theme.bold('Assistant')));
			this.pushStreamingAssistantContent(lines, this.streaming.content);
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

	headerLine(): string {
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

	hintLine(): string {
		const hint = this.busy
			? 'Esc close · PgUp/PgDn scroll'
			: 'Enter send · PgUp/PgDn scroll · Esc close';
		return `${this.theme.fg('dim', this.status)}  ${this.theme.fg('dim', '·')}  ${this.theme.fg('dim', hint)}`;
	}

	invalidate(): void {
		this.messageLineCache = new WeakMap();
		this.streamingBlockCaches.clear();
		this.streamingMarkdown.clear();
		this.version += 1;
	}

	private addUsage(usage: SideAssistantMessage['usage']) {
		this.usage.input += usage.input;
		this.usage.output += usage.output;
		this.usage.cacheRead += usage.cacheRead;
		this.usage.cacheWrite += usage.cacheWrite;
		this.usage.cost += usage.cost.total;
	}

	private async streamAssistant(signal: AbortSignal): Promise<SideAssistantMessage | undefined> {
		this.streamingBlockCaches.clear();
		this.streamingMarkdown.clear();
		const tools = this.toolsEnabledForTurn
			? this.tools.map((tool) => ({
					name: tool.name,
					description: tool.description,
					parameters: tool.parameters
				}))
			: [];
		const systemPrompt = this.toolsEnabledForTurn
			? SIDE_SYSTEM_PROMPT
			: SIDE_SYSTEM_PROMPT_NO_TOOLS;
		const reasoning =
			!this.reasoningEnabledForTurn || this.ctx.thinkingLevel === 'off'
				? undefined
				: this.ctx.thinkingLevel;
		const stream = this.ctx.modelRegistry.streamSimple(
			this.model,
			{
				systemPrompt,
				messages: this.messages,
				...(tools.length > 0 ? { tools } : {})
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
				this.streamingBlockCaches.clear();
				this.streamingMarkdown.clear();
				throw new Error(event.error.errorMessage ?? 'Model request failed');
			}
			if ('partial' in event && event.partial) {
				this.streaming = event.partial;
				this.notifyChange();
			}
		}

		this.streaming = undefined;
		this.streamingBlockCaches.clear();
		this.streamingMarkdown.clear();
		throw new Error('Model stream ended without a response');
	}

	private async streamAssistantWithRetry(
		signal: AbortSignal
	): Promise<SideAssistantMessage | undefined> {
		for (let attempt = 0; ; attempt++) {
			try {
				return await this.streamAssistant(signal);
			} catch (error) {
				if (signal.aborted) throw error;
				const message = error instanceof Error ? error.message : String(error);
				if (attempt >= MAX_STREAM_RETRIES || !isRetryableSideError(message)) throw error;
				this.status = `Retrying (${attempt + 1}/${MAX_STREAM_RETRIES})…`;
				this.notifyChange();
				await sleep(RETRY_DELAYS[attempt] ?? 1000, signal);
				this.status = 'Thinking…';
				this.notifyChange();
			}
		}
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
		this.onBusyChange?.(true);
		this.error = undefined;
		this.streaming = undefined;
		this.status = 'Thinking…';
		const controller = new AbortController();
		this.abortController = controller;
		this.notifyChange();

		try {
			let toolRounds = 0;
			let lengthContinuations = 0;
			let continuationPending = false;
			for (let round = 0; round < MAX_TOOL_ROUNDS + MAX_LENGTH_CONTINUATIONS; round++) {
				this.streamingSkipThinking = continuationPending;
				const assistant = await this.streamAssistantWithRetry(controller.signal);
				if (!assistant) break;
				if (controller.signal.aborted || assistant.stopReason === 'aborted') {
					this.status = 'Aborted';
					break;
				}
				if (assistant.stopReason === 'error') {
					throw new Error(assistant.errorMessage ?? 'Model request failed');
				}
				if (assistant.stopReason === 'deferred') {
					this.error = 'Model response was deferred and cannot be continued in side chat.';
					break;
				}
				this.messages.push(assistant);
				this.addUsage(assistant.usage);
				this.streaming = undefined;
				if (continuationPending) {
					this.continuationAssistants.add(assistant);
					continuationPending = false;
				}
				this.streamingSkipThinking = false;
				this.cacheFinalizedAssistant(assistant);

				const toolCalls = assistant.content.filter(
					(content): content is SideToolCall => content.type === 'toolCall'
				);

				if (assistant.stopReason === 'length') {
					if (toolCalls.length > 0) {
						for (const call of toolCalls) {
							this.messages.push({
								role: 'toolResult',
								toolCallId: call.id,
								toolName: call.name,
								content: [
									{
										type: 'text',
										text: `Tool call "${call.name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`
									}
								],
								isError: true,
								timestamp: Date.now()
							} as SideMessage);
						}
						toolRounds++;
						if (toolRounds >= MAX_TOOL_ROUNDS) {
							this.error = `Stopped after ${MAX_TOOL_ROUNDS} tool rounds.`;
							break;
						}
						this.status = 'Thinking…';
						this.notifyChange();
						continue;
					}
					const hasText = assistant.content.some(
						(block) =>
							block.type === 'text' &&
							typeof block.text === 'string' &&
							block.text.trim().length > 0
					);
					if (!hasText) {
						this.error = 'Response was truncated before completion.';
						break;
					}
					if (lengthContinuations >= MAX_LENGTH_CONTINUATIONS) {
						this.error = 'Response was truncated before completion.';
						break;
					}
					lengthContinuations++;
					const continuation = {
						role: 'user',
						content: [{ type: 'text', text: CONTINUE_PROMPT }],
						timestamp: Date.now()
					} as SideMessage;
					this.continuationMessages.add(continuation);
					this.messages.push(continuation);
					continuationPending = true;
					this.status = 'Continuing…';
					this.notifyChange();
					continue;
				}

				if (toolCalls.length === 0) break;

				toolRounds++;
				for (const call of toolCalls) {
					if (controller.signal.aborted) break;
					this.status = `Running ${call.name}…`;
					this.notifyChange();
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
					this.notifyChange();
				}
				if (controller.signal.aborted) break;
				if (toolRounds >= MAX_TOOL_ROUNDS) {
					this.error = `Stopped after ${MAX_TOOL_ROUNDS} tool rounds.`;
					break;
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
			this.streamingSkipThinking = false;
			this.abortController = undefined;
			if (controller.signal.aborted) this.status = 'Aborted';
			else if (this.status !== 'Aborted' && this.status !== 'Error') this.status = 'Ready';
			this.onBusyChange?.(false);
			this.notifyChange();
		}
	}

	async submit(text: string): Promise<void> {
		const value = text.trim();
		if (!value || this.busy || this.closed) return;
		this.toolsEnabledForTurn =
			this.tools.length > 0 &&
			(shouldExposeSideTools(value) ||
				this.messages.some((message) => message.role === 'toolResult'));
		this.reasoningEnabledForTurn = !shouldDisableSideReasoning(value);
		this.messages.push({
			role: 'user',
			content: [{ type: 'text', text: value }],
			timestamp: Date.now()
		} as SideMessage);
		this.notifyChange();
		await this.runTurn();
	}

	abort(): void {
		this.abortController?.abort();
	}

	dispose(): void {
		this.closed = true;
		this.abort();
		this.streamingBlockCaches.clear();
		this.streamingMarkdown.clear();
		this.onChange = undefined;
		this.onBusyChange = undefined;
	}
}

class SideChatHeaderView implements Component {
	private readonly controller: SideChatController;
	private readonly theme: Theme;

	constructor(controller: SideChatController, theme: Theme) {
		this.controller = controller;
		this.theme = theme;
	}

	render(width: number): string[] {
		const safeWidth = Math.max(1, width);
		return [
			truncateToWidth(this.controller.headerLine(), safeWidth),
			this.theme.fg('border', '─'.repeat(safeWidth))
		];
	}

	invalidate(): void {}
}

class SideChatConversationView implements Component {
	private readonly controller: SideChatController;
	private version = -1;
	private width = 0;
	private lines: string[] = [];

	constructor(controller: SideChatController) {
		this.controller = controller;
	}

	render(width: number): string[] {
		const safeWidth = Math.max(1, width);
		const version = this.controller.getVersion();
		if (this.version === version && this.width === safeWidth) return this.lines;
		this.version = version;
		this.width = safeWidth;
		this.lines = this.controller.conversationLines(safeWidth);
		return this.lines;
	}

	invalidate(): void {
		this.version = -1;
	}
}

class SideChatInputView implements Component {
	private readonly editor: Editor;
	private readonly controller: SideChatController;

	constructor(editor: Editor, controller: SideChatController) {
		this.editor = editor;
		this.controller = controller;
	}

	render(width: number): string[] {
		const safeWidth = Math.max(1, width);
		return [
			truncateToWidth(this.controller.hintLine(), safeWidth),
			...this.editor.render(safeWidth)
		];
	}

	invalidate(): void {
		this.editor.invalidate();
	}
}

class SideChatMainFooterView implements Component {
	private readonly footer: Component | undefined;

	constructor(footer: Component | undefined) {
		this.footer = footer;
	}

	render(width: number): string[] {
		if (!this.footer) return [];
		return [...this.footer.render(width)];
	}

	invalidate(): void {
		this.footer?.invalidate?.();
	}
}

class SideTabBar implements Component {
	private readonly theme: Theme;
	private ranges: Array<{ start: number; end: number; tab: SideTab }> = [];

	constructor(theme: Theme) {
		this.theme = theme;
	}

	render(width: number): string[] {
		const safeWidth = Math.max(1, width);
		const state = getSideTabState();
		const tabs: Array<{ tab: SideTab; label: string }> = [
			{ tab: 'main', label: ' main ' },
			{ tab: 'side', label: state.streaming ? ' side ● ' : ' side ' }
		];
		let plain = '';
		let styled = '';
		this.ranges = [];
		for (const tab of tabs) {
			const start = visibleWidth(plain);
			plain += tab.label;
			const active = state.active === tab.tab;
			const background = active ? 'selectedBg' : 'toolPendingBg';
			const foreground = active ? 'text' : 'muted';
			styled += this.theme.bg(background, this.theme.fg(foreground, tab.label));
			this.ranges.push({ start, end: visibleWidth(plain), tab: tab.tab });
		}
		const gap = Math.max(0, safeWidth - visibleWidth(plain));
		const line = styled + this.theme.bg('toolPendingBg', ' '.repeat(gap));
		return [truncateToWidth(line, safeWidth)];
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== 'click' || event.button !== 'left' || event.y !== 0) return undefined;
		const hit = this.ranges.find((range) => event.x >= range.start && event.x < range.end);
		if (!hit) return undefined;
		getSideTabState().switchTab?.(hit.tab);
		return { handled: true };
	}

	invalidate(): void {
		this.ranges = [];
	}
}

class SideChatTabPage extends VStack implements Focusable {
	private readonly tui: TUI;
	private readonly controller: SideChatController;
	private readonly editor: Editor;
	private readonly conversationView: SideChatConversationView;
	private readonly scrollView: ScrollView;
	private readonly onClose: () => void;
	private _focused = false;

	constructor(
		tui: TUI,
		theme: Theme,
		controller: SideChatController,
		statusWidget: Component,
		mainFooter: Component | undefined,
		editorTheme: EditorTheme,
		paddingX: number,
		onClose: () => void
	) {
		const editor = new Editor(tui, editorTheme, { paddingX });
		const conversationView = new SideChatConversationView(controller);
		const scrollView = new ScrollView(conversationView, {
			follow: 'end',
			primary: true,
			overscroll: 'contain',
			scrollbar: 'auto',
			scrollbarTrackStyle: (text) => theme.fg('scrollbarTrack', text),
			scrollbarThumbStyle: (text) => theme.fg('scrollbarThumb', text)
		});
		const headerView = new SideChatHeaderView(controller, theme);
		const inputView = new SideChatInputView(editor, controller);
		const footerView = new SideChatMainFooterView(mainFooter);
		super([
			{ component: headerView, basis: 'auto', grow: 0, shrink: 0, minSize: 1 },
			{ component: scrollView, basis: 'auto', grow: 1, shrink: 1, minSize: 1 },
			{ component: inputView, basis: 'auto', grow: 0, shrink: 0, minSize: 1 },
			{ component: statusWidget, basis: 'auto', grow: 0, shrink: 0, minSize: 1 },
			{ component: footerView, basis: 'auto', grow: 0, shrink: 0, minSize: 0 }
		]);
		this.tui = tui;
		this.controller = controller;
		this.editor = editor;
		this.conversationView = conversationView;
		this.scrollView = scrollView;
		this.onClose = onClose;
		this.editor.onSubmit = (value) => {
			if (this.controller.isBusy()) return;
			this.scrollView.scrollToEnd();
			void this.controller.submit(value);
		};
	}

	get focused(): boolean {
		return this._focused;
	}

	set focused(value: boolean) {
		this._focused = value;
		this.editor.focused = value;
	}

	handleInput(data: string): void {
		if (matchesKey(data, 'escape') || matchesKey(data, 'ctrl+c')) {
			this.onClose();
			return;
		}
		this.editor.disableSubmit = this.controller.isBusy();
		this.editor.handleInput(data);
		this.tui.requestRender();
	}

	invalidate(): void {
		super.invalidate();
		this.controller.invalidate();
		this.conversationView.invalidate();
	}

	handleContentChange(): void {
		if (getSideTabState().active === 'side') this.tui.requestRender();
	}

	handleBusyChange(busy: boolean): void {
		this.editor.disableSubmit = busy;
		const state = getSideTabState();
		if (state.streaming === busy) return;
		state.streaming = busy;
		this.tui.requestRender();
	}
}

function findMainFooter(tui: TUI, mainRoot: Component): Component | undefined {
	const children = (tui as unknown as { children?: Component[] }).children;
	if (Array.isArray(children) && children.length > 0) {
		return children[children.length - 1];
	}
	const rootEntries = (mainRoot as unknown as { entries?: Array<{ component?: Component }> })
		.entries;
	if (Array.isArray(rootEntries) && rootEntries.length > 0) {
		const dock = rootEntries[rootEntries.length - 1]?.component;
		const dockEntries = (dock as unknown as { entries?: Array<{ component?: Component }> })
			?.entries;
		if (Array.isArray(dockEntries) && dockEntries.length > 0) {
			return dockEntries[dockEntries.length - 1]?.component;
		}
	}
	return undefined;
}

type MainEditorLike = {
	borderColor?: (text: string) => string;
	getPaddingX?: () => number;
};

function findMainEditor(tui: TUI, mainRoot: Component): MainEditorLike | undefined {
	const seen = new Set<unknown>();
	const visit = (component: unknown): MainEditorLike | undefined => {
		if (!component || typeof component !== 'object' || seen.has(component)) return undefined;
		seen.add(component);
		const candidate = component as {
			getPaddingX?: unknown;
			children?: unknown[];
			entries?: Array<{ component?: unknown }>;
		};
		if (typeof candidate.getPaddingX === 'function') {
			return candidate as MainEditorLike;
		}
		if (Array.isArray(candidate.children)) {
			for (const child of candidate.children) {
				const found = visit(child);
				if (found) return found;
			}
		}
		if (Array.isArray(candidate.entries)) {
			for (const entry of candidate.entries) {
				const found = visit(entry?.component);
				if (found) return found;
			}
		}
		return undefined;
	};
	const children = (tui as unknown as { children?: unknown[] }).children;
	if (Array.isArray(children)) {
		for (const child of children) {
			const found = visit(child);
			if (found) return found;
		}
	}
	return visit(mainRoot);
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
	const tabState = getSideTabState();
	if (tabState.open) {
		if (tabState.switchTab) {
			tabState.switchTab('side');
			if (initialQuestion) tabState.submit?.(initialQuestion);
			return;
		}
		tabState.open = false;
		tabState.active = 'main';
		tabState.streaming = false;
	}
	if (tabState.opening) return;
	tabState.opening = true;

	let guardDone: (() => void) | undefined;
	let guardShown = false;
	let tui: TUI | undefined;
	let theme: Theme | undefined;
	let resolveGuard: (() => void) | undefined;
	const guardReady = new Promise<void>((resolve) => {
		resolveGuard = resolve;
	});
	const guardPromise = ctx.ui.custom<void>(
		(customTui, customTheme, _keybindings, done) => {
			tui = customTui;
			theme = customTheme;
			guardDone = () => done(undefined);
			return { render: () => [], invalidate() {}, handleInput() {} };
		},
		{
			overlay: true,
			overlayOptions: { anchor: 'top-left', width: 1, maxHeight: 1, margin: 0 },
			onHandle: (handle) => {
				guardShown = true;
				handle.setHidden(true);
				resolveGuard?.();
			}
		}
	);
	void guardPromise.then(
		() => resolveGuard?.(),
		() => resolveGuard?.()
	);
	await guardReady;

	const viewportTui = tui;
	if (!guardShown || !viewportTui || !theme || !isViewportTUI(viewportTui)) {
		tabState.opening = false;
		guardDone?.();
		ctx.ui.notify('Side chat requires fullscreen TUI mode', 'error');
		return;
	}
	const viewport = viewportTui as unknown as {
		layoutRoot?: Component;
		getMountedRoots?: () => readonly Component[];
	};
	const mainRoot = viewport.layoutRoot ?? viewport.getMountedRoots?.()[0];
	if (!mainRoot) {
		tabState.opening = false;
		guardDone?.();
		ctx.ui.notify('Side chat requires fullscreen TUI mode', 'error');
		return;
	}
	const sideTheme = theme;
	const mainFocus =
		(
			viewportTui as unknown as { getFocusedComponent?: () => Component | null }
		).getFocusedComponent?.() ?? null;

	const tools = createSideTools(ctx.cwd);
	const controller = new SideChatController(sideTheme, ctx, model, tools);
	const statusWidget =
		tabState.createStatusWidget?.(viewportTui, sideTheme) ?? new SideTabBar(theme);
	const mainFooter = findMainFooter(viewportTui, mainRoot);
	const mainEditor = findMainEditor(viewportTui, mainRoot);
	const editorTheme: EditorTheme = {
		borderColor: mainEditor?.borderColor ?? ((text) => sideTheme.fg('borderMuted', text)),
		selectList: getSelectListTheme()
	};
	const paddingX = mainEditor?.getPaddingX?.() ?? 0;
	let closed = false;
	let page: SideChatTabPage | undefined;

	const close = () => {
		if (closed) return;
		closed = true;
		controller.dispose();
		const state = getSideTabState();
		state.open = false;
		state.opening = false;
		state.active = 'main';
		state.streaming = false;
		state.switchTab = undefined;
		state.submit = undefined;
		state.closeSide = undefined;
		viewportTui.setLayoutRoot(mainRoot);
		viewportTui.setFocus(mainFocus);
		(viewportTui as unknown as { resetTextSelection?: () => void }).resetTextSelection?.();
		viewportTui.requestRender();
		guardDone?.();
	};

	const switchTab = (tab: SideTab) => {
		if (closed) return;
		const state = getSideTabState();
		if (state.active === tab) return;
		state.active = tab;
		(viewportTui as unknown as { resetTextSelection?: () => void }).resetTextSelection?.();
		if (tab === 'side') {
			viewportTui.setLayoutRoot(page!);
			viewportTui.setFocus(page!);
		} else {
			viewportTui.setLayoutRoot(mainRoot);
			viewportTui.setFocus(mainFocus);
		}
		viewportTui.requestRender();
	};

	page = new SideChatTabPage(
		viewportTui,
		sideTheme,
		controller,
		statusWidget,
		mainFooter,
		editorTheme,
		paddingX,
		close
	);
	controller.setCallbacks(
		() => page?.handleContentChange(),
		(busy) => page?.handleBusyChange(busy)
	);
	tabState.open = true;
	tabState.opening = false;
	tabState.active = 'side';
	tabState.streaming = false;
	tabState.switchTab = switchTab;
	tabState.submit = (text) => {
		void controller.submit(text);
	};
	tabState.closeSide = close;

	viewportTui.setLayoutRoot(page);
	viewportTui.setFocus(page);
	viewportTui.requestRender();
	if (initialQuestion) void controller.submit(initialQuestion);
}
