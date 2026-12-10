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

export function formatLogFileName(sessionId: string, date = new Date()): string {
	const stamp = date.toISOString().replace(/[:.]/g, '-');
	return `${stamp}-${sessionId.slice(0, 8)}.jsonl`;
}
