export const REDACTED = '[redacted]';

export const SENSITIVE_HEADER_RE =
	/(^|[-_])(authorization|cookie|api[-_]?key|token|secret|password|credential)([-_]|$)/i;

export function redactHeaders(headers: Record<string, string>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(headers)) {
		out[key] = SENSITIVE_HEADER_RE.test(key) ? REDACTED : value;
	}
	return out;
}

export function clone(value: unknown): unknown {
	try {
		return structuredClone(value);
	} catch {
		try {
			return JSON.parse(JSON.stringify(value));
		} catch {
			return String(value);
		}
	}
}

export function safeStringify(value: unknown): string {
	const ancestors: object[] = [];
	return (
		JSON.stringify(value, function (this: unknown, _key: string, val: unknown) {
			if (typeof val === 'bigint') return val.toString();
			if (typeof val !== 'object' || val === null) return val;
			while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
				ancestors.pop();
			}
			if (ancestors.includes(val)) return '[circular]';
			ancestors.push(val);
			return val;
		}) ?? 'null'
	);
}

export function isCacheWarmingPayload(payload: unknown): boolean {
	if (!payload || typeof payload !== 'object') return false;
	const record = payload as Record<string, unknown>;
	const maxTokens =
		record.max_tokens ??
		record.max_output_tokens ??
		record.max_completion_tokens ??
		record.maxTokens ??
		record.maxOutputTokens ??
		(record.generationConfig as Record<string, unknown> | undefined)?.maxOutputTokens ??
		(record.inferenceConfig as Record<string, unknown> | undefined)?.maxTokens;
	// Cache warming asks for one token; OpenAI Responses clamps that to 16.
	return maxTokens === 1 || maxTokens === 16;
}

export function sanitizeSessionId(sessionId: string): string {
	return sessionId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8) || 'unknown';
}

export function formatLogFileName(sessionId: string, date = new Date(), part = 0): string {
	const stamp = date.toISOString().replace(/[:.]/g, '-');
	const suffix = part > 0 ? `-part${part}` : '';
	return `${stamp}-${sanitizeSessionId(sessionId)}${suffix}.jsonl`;
}

export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
	const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit += 1;
	}
	const digits = unit === 0 ? 0 : value >= 10 ? 0 : 1;
	return `${value.toFixed(digits)} ${units[unit]}`;
}

export function shouldRotate(currentBytes: number, nextBytes: number, maxBytes: number): boolean {
	return currentBytes > 0 && currentBytes + nextBytes > maxBytes;
}

export async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	if (!Number.isFinite(ms) || ms <= 0) return promise;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<T>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
			})
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}
