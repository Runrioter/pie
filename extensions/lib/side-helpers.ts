import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { wrapTextWithAnsi } from '@earendil-works/pi-tui';

type ModelContext = Parameters<ExtensionContext['modelRegistry']['streamSimple']>[1];

export type SideMessage = ModelContext['messages'][number];
export type SideAssistantMessage = Extract<SideMessage, { role: 'assistant' }>;
export type SideToolCall = Extract<SideAssistantMessage['content'][number], { type: 'toolCall' }>;

export type SideToolContent =
	{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

export type SideToolResult = {
	content: SideToolContent[];
	details?: unknown;
	isError?: boolean;
};

export type SideTool = {
	name: string;
	description: string;
	parameters: Record<string, unknown>;
	execute: (
		toolCallId: string,
		params: Record<string, unknown>,
		signal?: AbortSignal
	) => Promise<SideToolResult>;
};

const SIDE_NO_LITERAL_TAGS = `IMPORTANT: Never write literal angle-bracket tag syntax or raw special-token syntax anywhere in your response or reasoning, including inside code blocks. This includes opening or closing thinking tags, tool-call tags, and chat-template special tokens. When you need to refer to one, describe it in words (for example, "the opening think tag" or "the end-of-turn token") or use HTML-escaped angle brackets instead of the literal tag.`;

export const SIDE_SYSTEM_PROMPT = `You are a general-purpose assistant for a temporary side conversation inside Pi.

The user is taking a short break from a coding task to ask a question that may be unrelated to code. This conversation is independent from the main coding session and is not saved.

You have exactly one tool:
- read: read a local file when the user explicitly asks about a file or path.

You cannot write, edit, delete, or run commands. Never claim to have modified files or executed commands.
Do not assume the question is about the current repository.
Answer directly and completely. Include enough detail to fully answer the question, without unnecessary filler. If the question is ambiguous, ask one clarifying question. Match the user's language.

Do not call any tool unless the user explicitly asks about a file or path. Questions about tool calls, chat templates, or thinking tags are conceptual questions; answer them directly without calling a tool.

${SIDE_NO_LITERAL_TAGS}`;

export const SIDE_SYSTEM_PROMPT_NO_TOOLS = `You are a general-purpose assistant for a temporary side conversation inside Pi.

The user is taking a short break from a coding task to ask a question that may be unrelated to code. This conversation is independent from the main coding session and is not saved.

You have no tools available for this question. Do not call tools. You cannot write, edit, delete, or run commands. Never claim to have modified files or executed commands.
Do not assume the question is about the current repository.
Answer directly and completely. Include enough detail to fully answer the question, without unnecessary filler. If the question is ambiguous, ask one clarifying question. Match the user's language.

${SIDE_NO_LITERAL_TAGS}`;

const FILE_EXTENSION_PATTERN =
	/\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|mdx|txt|py|rb|go|rs|java|kt|c|cc|cpp|h|hpp|cs|css|scss|html|xml|yml|yaml|toml|ini|sh|zsh|bash|sql|log|lock|env|conf|cfg)(?=$|[\s),.;:!?`"'])/i;

const SIDE_DISABLE_REASONING_PATTERN =
	/(?:chat[\s-]*template|thinking[\s-]*tag|think[\s-]*tag|reasoning[\s-]*tag|reasoning_content|special[\s-]*token|特殊\s*token|tool[\s-]*call[\s-]*(?:格式|format))/i;

export function shouldDisableSideReasoning(text: string): boolean {
	return SIDE_DISABLE_REASONING_PATTERN.test(text);
}

export function shouldExposeSideTools(text: string): boolean {
	const value = text.trim();
	if (!value) return false;
	if (/@[\w./-]+/.test(value)) return true;
	if (/(?:^|[\s(`"'])(?:~|\.{1,2})?\/[\w./-]+/.test(value)) return true;
	if (/(?:^|[\s(`"'])[\w.-]+\/[\w./-]+/.test(value)) return true;
	if (FILE_EXTENSION_PATTERN.test(value)) return true;
	if (
		/(?:^|\s)(?:read|open|show|cat|inspect|view|check)\s+(?:the\s+)?(?:file|path|contents?)\b/i.test(
			value
		)
	) {
		return true;
	}
	if (/(?:文件|路径|读取|打开|查看)/.test(value)) return true;
	return false;
}

export function extractMessageText(content: unknown): string {
	if (typeof content === 'string') return content;
	if (!Array.isArray(content)) return '';

	const parts: string[] = [];
	for (const part of content) {
		if (!part || typeof part !== 'object') continue;
		const value = part as {
			type?: string;
			text?: unknown;
			thinking?: unknown;
			name?: unknown;
			arguments?: unknown;
		};
		if (value.type === 'text' && typeof value.text === 'string') {
			parts.push(value.text);
		} else if (value.type === 'thinking' && typeof value.thinking === 'string') {
			parts.push(value.thinking);
		} else if (value.type === 'toolCall' && typeof value.name === 'string') {
			parts.push(`${value.name} ${JSON.stringify(value.arguments ?? {})}`);
		} else if (value.type === 'image') {
			parts.push('[image]');
		}
	}
	return parts.join('\n');
}

export function summarizeToolResult(toolName: string, content: unknown): string {
	if (!Array.isArray(content)) return `${toolName}: (empty)`;
	const parts: string[] = [];
	for (const part of content) {
		if (!part || typeof part !== 'object') continue;
		const value = part as { type?: string; text?: unknown };
		if (value.type === 'text' && typeof value.text === 'string') {
			parts.push(value.text);
		} else if (value.type === 'image') {
			parts.push('[image]');
		}
	}
	const text = parts.join(' ').replace(/\s+/g, ' ').trim();
	if (!text) return `${toolName}: (empty)`;
	const preview = text.length > 120 ? `${text.slice(0, 119)}…` : text;
	return `${toolName}: ${preview}`;
}

export function formatSideTokens(value: number): string {
	if (!Number.isFinite(value) || value <= 0) return '0';
	if (value < 1000) return String(Math.round(value));
	if (value < 1_000_000) {
		const thousands = value / 1000;
		return `${thousands >= 100 ? Math.round(thousands) : thousands.toFixed(1).replace(/\.0$/, '')}k`;
	}
	const millions = value / 1_000_000;
	return `${millions >= 100 ? Math.round(millions) : millions.toFixed(1).replace(/\.0$/, '')}M`;
}

const NON_RETRYABLE_SIDE_ERROR =
	/(quota|billing|insufficient|usage limit|out of budget|unauthorized|invalid api key|authentication|forbidden|bad request|context (?:length|window|overflow))/i;

const RETRYABLE_SIDE_ERROR =
	/(overloaded|rate.?limit|too many requests|temporarily unavailable|server.?error|internal.?error|timeout|timed out|network|connection|ECONN|EPIPE|socket|stream ended|ended without|cut short|try again|retry|reset by peer|ENOTFOUND|EAI_AGAIN|(?<![a-z0-9])(?:429|500|502|503|504|520|524|525)(?![a-z0-9]))/i;

export function isRetryableSideError(message: string): boolean {
	if (!message) return false;
	if (NON_RETRYABLE_SIDE_ERROR.test(message)) return false;
	return RETRYABLE_SIDE_ERROR.test(message);
}

/**
 * Incrementally wraps a growing text block. Completed lines are wrapped and styled
 * once, so a long streaming thinking block does not re-wrap its whole history on
 * every render. The pending tail is kept to one wrapped line.
 */
export class IncrementalWrappedText {
	private width = 0;
	private text = '';
	private style: ((value: string) => string) | undefined;
	private committed: string[] = [];
	private pending = '';
	private ansi = false;

	update(text: string, width: number, style?: (value: string) => string): string[] {
		if (width <= 0) return [style ? style(text) : text];
		const reset =
			this.ansi || width !== this.width || style !== this.style || !this.matchesPrefix(text);
		if (reset) {
			if (text.includes('\x1b')) return this.setAnsi(text, width, style);
			this.ansi = false;
			this.width = width;
			this.style = style;
			this.text = '';
			this.committed = [];
			this.pending = '';
			this.append(text);
			this.text = text;
		} else if (text.length > this.text.length) {
			const chunk = text.slice(this.text.length);
			if (chunk.includes('\x1b')) return this.setAnsi(text, width, style);
			this.text = text;
			this.append(chunk);
		}
		const tail = this.wrapPending();
		if (this.committed.length === 0) return tail;
		return this.committed.concat(tail);
	}

	private matchesPrefix(text: string): boolean {
		if (text.length < this.text.length) return false;
		if (this.text.length === 0) return true;
		const sample = Math.min(32, this.text.length);
		if (text.slice(0, sample) !== this.text.slice(0, sample)) return false;
		const middle = Math.max(0, Math.floor(this.text.length / 2) - Math.floor(sample / 2));
		if (text.slice(middle, middle + sample) !== this.text.slice(middle, middle + sample)) {
			return false;
		}
		if (text.length === this.text.length) {
			return text.slice(-sample) === this.text.slice(-sample);
		}
		return text.slice(this.text.length - sample, this.text.length) === this.text.slice(-sample);
	}

	private setAnsi(text: string, width: number, style?: (value: string) => string): string[] {
		this.width = width;
		this.style = style;
		this.text = text;
		this.ansi = true;
		this.committed = [];
		this.pending = '';
		const lines = wrapTextWithAnsi(text, width);
		return style ? lines.map((line) => style(line)) : lines;
	}

	private append(chunk: string) {
		if (!chunk) return;
		this.pending += chunk;
		let start = 0;
		let lastEnd = 0;
		const newline = /\r\n|\r|\n/g;
		let match: RegExpExecArray | null;
		while ((match = newline.exec(this.pending)) !== null) {
			this.commitWrapped(this.pending.slice(start, match.index));
			start = match.index + match[0].length;
			lastEnd = start;
		}
		if (lastEnd > 0) this.pending = this.pending.slice(lastEnd);
		const lines = wrapTextWithAnsi(this.pending, this.width);
		if (lines.length <= 1) return;
		const last = lines[lines.length - 1];
		const split = last.length > 0 ? this.pending.lastIndexOf(last) : this.pending.length;
		if (split <= 0) return;
		for (let i = 0; i < lines.length - 1; i++) {
			this.committed.push(this.style ? this.style(lines[i]) : lines[i]);
		}
		this.pending = this.pending.slice(split);
	}

	private commitWrapped(line: string) {
		const wrapped = wrapTextWithAnsi(line, this.width);
		for (const piece of wrapped) {
			this.committed.push(this.style ? this.style(piece) : piece);
		}
	}

	private wrapPending(): string[] {
		const lines = wrapTextWithAnsi(this.pending, this.width);
		if (lines.length > 0) lines[lines.length - 1] = lines[lines.length - 1].trimEnd();
		return this.style ? lines.map((line) => this.style!(line)) : lines;
	}
}
