import type { ContextUsage, SessionEntry } from '@earendil-works/pi-coding-agent';
import type { LoadedCounts } from './pie-status-widget.ts';

export type DashboardKind = 'ext' | 'skill' | 'mcp' | 'user' | 'assistant' | 'tool';

export type DashboardResource = {
	kind: DashboardKind;
	name: string;
	detail: string;
	content?: string;
	searchText?: string;
};

export type DashboardUsage = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	total: number;
	cost: number;
	userMessages: number;
	assistantMessages: number;
	toolCalls: number;
	toolResults: number;
	cacheHitRate?: number;
};

type UsageLike = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: { total: number };
};

const KIND_ORDER: DashboardKind[] = ['ext', 'skill', 'mcp', 'user', 'assistant', 'tool'];

function baseName(path: string): string {
	const parts = path.split(/[\\/]/);
	return parts[parts.length - 1] || path;
}

export function buildDashboardResources(counts: LoadedCounts): DashboardResource[] {
	const resources: DashboardResource[] = [
		...counts.extensionPaths.map((path) => ({
			kind: 'ext' as const,
			name: baseName(path),
			detail: path,
			searchText: `ext ${baseName(path)} ${path}`.toLowerCase()
		})),
		...counts.skillNames.map((name) => ({
			kind: 'skill' as const,
			name,
			detail: 'skill',
			searchText: `skill ${name}`.toLowerCase()
		})),
		...counts.mcpNames.map((name) => ({
			kind: 'mcp' as const,
			name,
			detail: 'MCP server',
			searchText: `mcp ${name} MCP server`.toLowerCase()
		}))
	];

	return resources.sort(
		(a, b) =>
			KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name)
	);
}

export function filterDashboardResources(
	resources: readonly DashboardResource[],
	query: string
): DashboardResource[] {
	const normalized = query.trim().toLowerCase();
	if (!normalized) return [...resources];
	return resources.filter((resource) =>
		(resource.searchText ?? `${resource.kind} ${resource.name} ${resource.detail}`)
			.toLowerCase()
			.includes(normalized)
	);
}

function addUsage(
	totals: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number },
	usage: UsageLike
) {
	totals.input += usage.input;
	totals.output += usage.output;
	totals.cacheRead += usage.cacheRead;
	totals.cacheWrite += usage.cacheWrite;
	totals.cost += usage.cost.total;
}

function contentText(content: unknown): string {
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
			parts.push(`[thinking]\n${value.thinking}`);
		} else if (value.type === 'toolCall' && typeof value.name === 'string') {
			parts.push(`[tool call] ${value.name} ${JSON.stringify(value.arguments ?? {})}`);
		} else if (value.type === 'image') {
			parts.push('[image]');
		}
	}
	return parts.join('\n');
}

type ToolResultInfo = {
	toolName: string;
	isError: boolean;
	body: string;
};

function assistantContent(content: unknown, toolResults: Map<string, ToolResultInfo>): string {
	if (!Array.isArray(content)) return '';

	const parts: string[] = [];
	for (const part of content) {
		if (!part || typeof part !== 'object') continue;
		const value = part as {
			type?: string;
			text?: unknown;
			thinking?: unknown;
			id?: unknown;
			name?: unknown;
			arguments?: unknown;
		};
		if (value.type === 'text' && typeof value.text === 'string') {
			parts.push(value.text);
		} else if (value.type === 'thinking' && typeof value.thinking === 'string') {
			parts.push(`[thinking]\n${value.thinking}`);
		} else if (value.type === 'toolCall' && typeof value.name === 'string') {
			parts.push(`[tool call] ${value.name} ${JSON.stringify(value.arguments ?? {})}`);
			if (typeof value.id === 'string') {
				const result = toolResults.get(value.id);
				if (result) {
					parts.push(
						`[tool result: ${result.toolName}${result.isError ? ' (error)' : ''}]\n${result.body}`
					);
				}
			}
		} else if (value.type === 'image') {
			parts.push('[image]');
		}
	}
	return parts.join('\n');
}

function previewText(content: string): string {
	const firstLine =
		content
			.split('\n')
			.find((line) => line.trim())
			?.trim() ?? '(empty)';
	return firstLine.length > 120 ? `${firstLine.slice(0, 119)}…` : firstLine;
}

function messageResource(
	kind: 'user' | 'assistant' | 'tool',
	name: string,
	content: string,
	preview = content
): DashboardResource {
	return {
		kind,
		name,
		detail: previewText(preview),
		content: content || '(empty)',
		searchText: `${kind} ${name} ${content}`.toLowerCase()
	};
}

export function buildDashboardMessages(entries: readonly SessionEntry[]): DashboardResource[] {
	const toolResults = new Map<string, ToolResultInfo>();
	const assistantToolCallIds = new Set<string>();

	for (const entry of entries) {
		if (entry.type !== 'message') continue;
		const message = entry.message;
		if (message.role === 'assistant' && Array.isArray(message.content)) {
			for (const content of message.content) {
				if (content.type === 'toolCall') assistantToolCallIds.add(content.id);
			}
		} else if (message.role === 'toolResult') {
			const body =
				contentText(message.content) ||
				(message.details ? JSON.stringify(message.details, null, 2) : '');
			toolResults.set(message.toolCallId, {
				toolName: message.toolName,
				isError: message.isError,
				body
			});
		}
	}

	const messages: DashboardResource[] = [];
	for (const entry of entries) {
		if (entry.type !== 'message') continue;
		const message = entry.message;
		if (message.role === 'user') {
			messages.push(messageResource('user', 'user', contentText(message.content)));
		} else if (message.role === 'assistant') {
			messages.push(
				messageResource('assistant', 'assistant', assistantContent(message.content, toolResults))
			);
		} else if (message.role === 'toolResult') {
			if (assistantToolCallIds.has(message.toolCallId)) continue;
			const body =
				contentText(message.content) ||
				(message.details ? JSON.stringify(message.details, null, 2) : '');
			const content = `tool: ${message.toolName}${message.isError ? ' (error)' : ''}\n${body}`;
			messages.push(messageResource('tool', `tool: ${message.toolName}`, content, body || content));
		}
	}
	return messages;
}

export function computeSessionUsage(entries: readonly SessionEntry[]): DashboardUsage {
	const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
	let userMessages = 0;
	let assistantMessages = 0;
	let toolCalls = 0;
	let toolResults = 0;
	let cacheHitRate: number | undefined;

	for (const entry of entries) {
		if (entry.type === 'usage') {
			addUsage(totals, entry.usage);
		} else if (entry.type === 'branch_summary' || entry.type === 'compaction') {
			if (entry.usage) addUsage(totals, entry.usage);
		}

		if (entry.type !== 'message') continue;
		const message = entry.message;

		if (message.role === 'user') {
			userMessages += 1;
		} else if (message.role === 'toolResult') {
			toolResults += 1;
			if (message.usage) addUsage(totals, message.usage);
		} else if (message.role === 'assistant') {
			assistantMessages += 1;
			if (Array.isArray(message.content)) {
				toolCalls += message.content.filter((content) => content.type === 'toolCall').length;
			}
			addUsage(totals, message.usage);
			const promptTokens = message.usage.input + message.usage.cacheRead + message.usage.cacheWrite;
			cacheHitRate = promptTokens > 0 ? (message.usage.cacheRead / promptTokens) * 100 : undefined;
		}
	}

	return {
		...totals,
		total: totals.input + totals.output + totals.cacheRead + totals.cacheWrite,
		userMessages,
		assistantMessages,
		toolCalls,
		toolResults,
		cacheHitRate
	};
}

export function formatTokenCount(value: number): string {
	if (!Number.isFinite(value) || value <= 0) return '0';
	if (value < 1000) return String(Math.round(value));
	if (value < 1_000_000) {
		const thousands = value / 1000;
		return `${thousands >= 100 ? Math.round(thousands) : thousands.toFixed(1).replace(/\.0$/, '')}k`;
	}
	const millions = value / 1_000_000;
	return `${millions >= 100 ? Math.round(millions) : millions.toFixed(1).replace(/\.0$/, '')}M`;
}

export function formatCost(value: number): string {
	if (!Number.isFinite(value) || value <= 0) return '$0';
	if (value < 0.01) return `$${value.toFixed(4)}`;
	if (value < 1) return `$${value.toFixed(3)}`;
	return `$${value.toFixed(2)}`;
}

export function formatContextUsage(usage: ContextUsage | undefined): string {
	if (!usage) return 'n/a';
	if (usage.tokens === null) {
		return `? / ${formatTokenCount(usage.contextWindow)}`;
	}
	const percent =
		usage.percent ?? (usage.contextWindow > 0 ? (usage.tokens / usage.contextWindow) * 100 : 0);
	return `${formatTokenCount(usage.tokens)} / ${formatTokenCount(usage.contextWindow)} (${percent.toFixed(1)}%)`;
}
