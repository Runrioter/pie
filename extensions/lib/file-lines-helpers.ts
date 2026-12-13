import { homedir } from 'node:os';
import { resolve } from 'node:path';

export type FileLineToken = {
	token: string;
	file: string;
	start: number;
	end: number;
	fullFile?: boolean;
};

const QUOTED_TOKEN_RE = /(?:^|\s)@"([^"]+)":(\d+)(?:-(\d*))?$/;
const BARE_TOKEN_RE = /(?:^|\s)@([^\s:]+):(\d+)(?:-(\d*))?$/;

export function parseFileLineToken(textBeforeCursor: string): FileLineToken | undefined {
	const match = textBeforeCursor.match(QUOTED_TOKEN_RE) ?? textBeforeCursor.match(BARE_TOKEN_RE);
	if (!match) return undefined;

	const start = Number(match[2]);
	const end = match[3] ? Number(match[3]) : start;
	if (!Number.isInteger(start) || start < 1 || !Number.isInteger(end) || end < start) {
		return undefined;
	}

	return {
		token: match[0].trimStart(),
		file: match[1],
		start,
		end
	};
}

export function resolvePreviewPath(cwd: string, file: string): string {
	if (file === '~') return homedir();
	if (file.startsWith('~/') || file.startsWith('~\\')) {
		return resolve(homedir(), file.slice(2));
	}
	return resolve(cwd, file);
}

export function formatPreviewLines(lines: string[], start: number, maxLineLength = 200): string[] {
	return lines.map((line, index) => {
		const lineNo = String(start + index).padStart(4, ' ');
		const text = line.length > maxLineLength ? `${line.slice(0, maxLineLength)}…` : line;
		return `${lineNo} | ${text}`;
	});
}
