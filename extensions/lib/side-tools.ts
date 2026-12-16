import { createReadTool } from '@earendil-works/pi-coding-agent';
import type { SideTool } from './side-helpers.ts';

function toNumber(value: unknown): number | undefined {
	if (typeof value === 'number' && Number.isFinite(value)) return value;
	if (typeof value === 'string' && value.trim()) {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return undefined;
}

function normalizeReadParams(params: Record<string, unknown>): {
	path: string;
	offset?: number;
	limit?: number;
} {
	const path = typeof params.path === 'string' ? params.path : String(params.path ?? '');
	const offset = toNumber(params.offset);
	const limit = toNumber(params.limit);
	return {
		path,
		...(offset !== undefined ? { offset } : {}),
		...(limit !== undefined ? { limit } : {})
	};
}

export function createReadSideTool(cwd: string): SideTool {
	const readTool = createReadTool(cwd);

	return {
		name: readTool.name,
		description: readTool.description,
		parameters: readTool.parameters as unknown as Record<string, unknown>,
		async execute(toolCallId, params, signal) {
			const prepared = readTool.prepareArguments
				? readTool.prepareArguments(params)
				: normalizeReadParams(params);
			return readTool.execute(toolCallId, prepared as never, signal);
		}
	};
}

export function createSideTools(cwd: string): SideTool[] {
	return [createReadSideTool(cwd)];
}
