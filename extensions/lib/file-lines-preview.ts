import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import {
	type Component,
	type TUI,
	matchesKey,
	truncateToWidth,
	wrapTextWithAnsi
} from '@earendil-works/pi-tui';
import {
	formatPreviewLines,
	parseFileLineToken,
	resolvePreviewPath,
	type FileLineToken
} from './file-lines-helpers.ts';

const MAX_OVERLAY_LINES = 5000;
const OVERLAY_WIDTH = '60%';
const OVERLAY_MAX_HEIGHT = '80%';

let lastPreview: FileLineToken | undefined;

export function rememberPreview(token: FileLineToken) {
	lastPreview = token;
}

export function getLastPreview(): FileLineToken | undefined {
	return lastPreview;
}

export async function readLines(
	filePath: string,
	start: number,
	end: number,
	signal?: AbortSignal
): Promise<string[]> {
	const stream = createReadStream(filePath, { encoding: 'utf8', signal });
	const reader = createInterface({ input: stream, crlfDelay: Infinity });
	const lines: string[] = [];
	let lineNo = 0;

	try {
		for await (const line of reader) {
			lineNo += 1;
			if (lineNo < start) continue;
			if (lineNo > end) break;
			lines.push(line);
		}
	} finally {
		reader.close();
		stream.destroy();
	}

	return lines;
}

class FilePreviewOverlay implements Component {
	private scrollTop = 0;
	private wrapped: string[] | undefined;
	private wrappedWidth: number | undefined;
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly title: string;
	private readonly lines: string[];
	private readonly done: () => void;

	constructor(tui: TUI, theme: Theme, title: string, lines: string[], done: () => void) {
		this.tui = tui;
		this.theme = theme;
		this.title = title;
		this.lines = lines;
		this.done = done;
	}

	private get viewportHeight(): number {
		return Math.max(3, Math.floor(this.tui.terminal.rows * 0.8) - 3);
	}

	private getWrapped(width: number): string[] {
		if (this.wrapped && this.wrappedWidth === width) return this.wrapped;
		this.wrapped = this.lines.flatMap((line) => wrapTextWithAnsi(line, width));
		this.wrappedWidth = width;
		return this.wrapped;
	}

	private maxScroll(): number {
		const wrapped = this.wrapped ?? [];
		return Math.max(0, wrapped.length - this.viewportHeight);
	}

	render(width: number): string[] {
		if (width <= 2) return [truncateToWidth(this.title, width)];

		const innerWidth = width - 2;
		const border = this.theme.fg('borderAccent', '│ ');
		const wrapped = this.getWrapped(innerWidth);
		const maxScroll = Math.max(0, wrapped.length - this.viewportHeight);
		if (this.scrollTop > maxScroll) this.scrollTop = maxScroll;

		const header = border + truncateToWidth(this.theme.fg('accent', this.title), innerWidth);
		const footer =
			border +
			truncateToWidth(
				this.theme.fg('dim', '↑/↓ scroll · PgUp/PgDn page · Home/End · Esc close'),
				innerWidth
			);
		const body = wrapped.slice(this.scrollTop, this.scrollTop + this.viewportHeight);
		while (body.length < this.viewportHeight) body.push('');

		return [header, ...body.map((line) => border + truncateToWidth(line, innerWidth)), footer];
	}

	handleInput(data: string): void {
		if (matchesKey(data, 'escape') || data === 'q') {
			this.done();
			return;
		}

		const page = this.viewportHeight;
		if (matchesKey(data, 'up') || data === 'k') this.scrollBy(-1);
		else if (matchesKey(data, 'down') || data === 'j') this.scrollBy(1);
		else if (matchesKey(data, 'pageUp')) this.scrollBy(-page);
		else if (matchesKey(data, 'pageDown')) this.scrollBy(page);
		else if (matchesKey(data, 'home') || data === 'g') this.scrollTo(0);
		else if (matchesKey(data, 'end') || data === 'G') this.scrollTo(this.maxScroll());
	}

	invalidate(): void {
		this.wrapped = undefined;
	}

	private scrollBy(delta: number) {
		this.scrollTo(this.scrollTop + delta);
	}

	private scrollTo(value: number) {
		const max = this.maxScroll();
		const next = Math.max(0, Math.min(max, value));
		if (next === this.scrollTop) return;
		this.scrollTop = next;
		this.tui.requestRender();
	}
}

function parseTarget(target: string): FileLineToken | undefined {
	const normalized = target.trim().replace(/^@/, '');
	if (!normalized) return undefined;

	const parsed = parseFileLineToken(`@${normalized}`);
	if (parsed) return parsed;

	return {
		token: `@${normalized}`,
		file: normalized,
		start: 1,
		end: MAX_OVERLAY_LINES,
		fullFile: true
	};
}

export async function openFilePreview(ctx: ExtensionContext, target?: string) {
	if (ctx.mode !== 'tui') {
		ctx.ui.notify('File preview requires interactive mode', 'error');
		return;
	}

	const token = target?.trim() ? parseTarget(target) : getLastPreview();
	if (!token) {
		ctx.ui.notify('Type @file:line first, or use /pie preview <file>[:range]', 'warning');
		return;
	}

	const filePath = resolvePreviewPath(ctx.cwd, token.file);
	const start = token.start;
	const requestedEnd = token.fullFile ? MAX_OVERLAY_LINES : token.end;
	const end = Math.min(requestedEnd, start + MAX_OVERLAY_LINES - 1);

	let lines: string[];
	try {
		lines = await readLines(filePath, start, end);
	} catch (error) {
		ctx.ui.notify(`Cannot preview ${token.file}: ${String(error)}`, 'error');
		return;
	}

	if (lines.length === 0) {
		ctx.ui.notify(`${token.file}:${start} is beyond the end of the file`, 'warning');
		return;
	}

	const content = formatPreviewLines(lines, start, Number.MAX_SAFE_INTEGER);
	if (requestedEnd > end || lines.length === MAX_OVERLAY_LINES) {
		content.push(`… preview truncated at ${MAX_OVERLAY_LINES} lines`);
	}

	const title = token.fullFile
		? token.file
		: requestedEnd === start
			? `${token.file}:${start}`
			: `${token.file}:${start}-${requestedEnd}`;

	await ctx.ui.custom<void>(
		(tui, theme, _keybindings, done) =>
			new FilePreviewOverlay(tui, theme, title, content, () => done(undefined)),
		{
			overlay: true,
			overlayOptions: {
				anchor: 'right-center',
				width: OVERLAY_WIDTH,
				maxHeight: OVERLAY_MAX_HEIGHT,
				margin: 1
			}
		}
	);
}
