import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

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

export const SIDE_SYSTEM_PROMPT = `You are a general-purpose assistant for a temporary side conversation inside Pi.

The user is taking a short break from a coding task to ask a question that may be unrelated to code. This conversation is independent from the main coding session and is not saved.

You have exactly one tool:
- read: read a local file when the user asks about a file or path.

You cannot write, edit, delete, or run commands. Never claim to have modified files or executed commands.
Do not assume the question is about the current repository.
Answer directly and concisely. If the question is ambiguous, ask one clarifying question. Match the user's language.`;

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
