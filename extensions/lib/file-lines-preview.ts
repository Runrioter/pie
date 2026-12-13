import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { ExtensionContext, Theme } from '@earendil-works/pi-coding-agent';
import {
	type Component,
	type TUI,
	matchesKey,
	truncateToWidth,
	visibleWidth,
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

export type PreviewSelection = { start: number; end: number };

type PreviewResult = { action: 'apply'; selection?: PreviewSelection } | { action: 'cancel' };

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
	private wrapped: { lineNo: number; text: string }[] | undefined;
	private wrappedWidth: number | undefined;
	private cursorLine: number;
	private selectionStart: number | undefined;
	private selectionEnd: number | undefined;
	private selecting = false;
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly fileName: string;
	private readonly lines: string[];
	private readonly done: (result: PreviewResult) => void;

	constructor(
		tui: TUI,
		theme: Theme,
		fileName: string,
		lines: string[],
		initialSelection: PreviewSelection | undefined,
		done: (result: PreviewResult) => void
	) {
		this.tui = tui;
		this.theme = theme;
		this.fileName = fileName;
		this.lines = lines;
		this.done = done;
		this.cursorLine = Math.max(1, Math.min(lines.length, initialSelection?.start ?? 1));
		this.selectionStart = initialSelection?.start;
		this.selectionEnd = initialSelection?.end;
	}

	private get viewportHeight(): number {
		return Math.max(3, Math.floor(this.tui.terminal.rows * 0.8) - 3);
	}

	private getSelection(): PreviewSelection | undefined {
		if (this.selectionStart === undefined || this.selectionEnd === undefined) {
			return undefined;
		}
		return {
			start: Math.min(this.selectionStart, this.selectionEnd),
			end: Math.max(this.selectionStart, this.selectionEnd)
		};
	}

	private title(): string {
		const selection = this.getSelection();
		if (!selection) return this.fileName;
		return `${this.fileName}:${selection.start}${
			selection.end !== selection.start ? `-${selection.end}` : ''
		}`;
	}

	private getWrapped(width: number): { lineNo: number; text: string }[] {
		if (this.wrapped && this.wrappedWidth === width) return this.wrapped;
		this.wrapped = this.lines.flatMap((line, index) =>
			wrapTextWithAnsi(line, width).map((text) => ({ lineNo: index + 1, text }))
		);
		this.wrappedWidth = width;
		return this.wrapped;
	}

	private maxScroll(): number {
		const wrapped = this.wrapped ?? [];
		return Math.max(0, wrapped.length - this.viewportHeight);
	}

	private ensureCursorVisible() {
		const wrapped = this.wrapped ?? [];
		const index = wrapped.findIndex((entry) => entry.lineNo >= this.cursorLine);
		if (index < 0) return;
		if (index < this.scrollTop) {
			this.scrollTop = index;
		} else if (index >= this.scrollTop + this.viewportHeight) {
			this.scrollTop = index - this.viewportHeight + 1;
		}
	}

	private moveCursor(delta: number) {
		const next = Math.max(1, Math.min(this.lines.length, this.cursorLine + delta));
		if (next === this.cursorLine) return;
		this.cursorLine = next;
		if (this.selecting) this.selectionEnd = next;
		this.ensureCursorVisible();
		this.tui.requestRender();
	}

	private toggleSelection() {
		if (this.selecting) {
			this.selecting = false;
		} else {
			this.selecting = true;
			this.selectionStart = this.cursorLine;
			this.selectionEnd = this.cursorLine;
		}
		this.tui.requestRender();
	}

	private clearSelection() {
		this.selecting = false;
		this.selectionStart = undefined;
		this.selectionEnd = undefined;
		this.tui.requestRender();
	}

	render(width: number): string[] {
		if (width <= 2) return [truncateToWidth(this.title(), width)];

		const innerWidth = width - 2;
		const border = this.theme.fg('borderAccent', '│ ');
		const wrapped = this.getWrapped(innerWidth);
		this.ensureCursorVisible();
		const maxScroll = Math.max(0, wrapped.length - this.viewportHeight);
		if (this.scrollTop > maxScroll) this.scrollTop = maxScroll;

		const selection = this.getSelection();
		const header = border + truncateToWidth(this.theme.fg('accent', this.title()), innerWidth);
		const footer =
			border +
			truncateToWidth(
				this.theme.fg('dim', '↑/↓ move · v select · c clear · Enter apply · Esc cancel'),
				innerWidth
			);

		const body: string[] = [];
		for (let index = this.scrollTop; index < this.scrollTop + this.viewportHeight; index++) {
			const entry = wrapped[index];
			if (!entry) {
				body.push(border + ' '.repeat(innerWidth));
				continue;
			}

			const selected =
				selection !== undefined && entry.lineNo >= selection.start && entry.lineNo <= selection.end;
			const cursor = entry.lineNo === this.cursorLine;
			const visible = truncateToWidth(entry.text, innerWidth);
			const padding = ' '.repeat(Math.max(0, innerWidth - visibleWidth(visible)));
			let text = visible + padding;
			if (selected) text = this.theme.bg('selectedBg', text);
			if (cursor) text = this.theme.fg('accent', text);
			body.push(border + text);
		}

		return [header, ...body, footer];
	}

	handleInput(data: string): void {
		if (matchesKey(data, 'escape') || data === 'q') {
			this.done({ action: 'cancel' });
			return;
		}
		if (matchesKey(data, 'return')) {
			this.done({ action: 'apply', selection: this.getSelection() });
			return;
		}

		if (matchesKey(data, 'up') || data === 'k') this.moveCursor(-1);
		else if (matchesKey(data, 'down') || data === 'j') this.moveCursor(1);
		else if (matchesKey(data, 'pageUp')) this.moveCursor(-this.viewportHeight);
		else if (matchesKey(data, 'pageDown')) this.moveCursor(this.viewportHeight);
		else if (matchesKey(data, 'home') || data === 'g') this.moveCursor(1 - this.cursorLine);
		else if (matchesKey(data, 'end') || data === 'G') {
			this.moveCursor(this.lines.length - this.cursorLine);
		} else if (data === 'v') {
			this.toggleSelection();
		} else if (data === 'c') {
			this.clearSelection();
		}
	}

	invalidate(): void {
		this.wrapped = undefined;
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

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatPreviewToken(file: string, selection: PreviewSelection): string {
	const quoted = /[\s"]/.test(file) || file.includes(':') ? `"${file.replace(/"/g, '\\"')}"` : file;
	const range =
		selection.start === selection.end
			? `${selection.start}`
			: `${selection.start}-${selection.end}`;
	return `@${quoted}:${range}`;
}

function tokenPattern(file: string): RegExp {
	const escaped = escapeRegExp(file);
	const suffix = '(?::\\d+(?:-\\d+)?)?';
	const boundary = '(?=\\s|$|[.,;!?)\\]])';
	return new RegExp(`@"${escaped}"${suffix}${boundary}|@${escaped}${suffix}${boundary}`);
}

export function updateEditorSelection(
	ctx: ExtensionContext,
	file: string,
	selection?: PreviewSelection
) {
	const current = ctx.ui.getEditorText();
	const pattern = tokenPattern(file);

	if (selection) {
		const token = formatPreviewToken(file, selection);
		const next = pattern.test(current)
			? current.replace(pattern, token)
			: `${current.trimEnd()}${current.trim() ? ' ' : ''}${token}`;
		ctx.ui.setEditorText(next);
		return;
	}

	if (!pattern.test(current)) return;
	const next = current
		.replace(pattern, '')
		.replace(/[ \t]{2,}/g, ' ')
		.trim();
	ctx.ui.setEditorText(next);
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

	let lines: string[];
	try {
		lines = await readLines(filePath, 1, MAX_OVERLAY_LINES);
	} catch (error) {
		ctx.ui.notify(`Cannot preview ${token.file}: ${String(error)}`, 'error');
		return;
	}

	if (lines.length === 0) {
		ctx.ui.notify(`${token.file} is empty`, 'warning');
		return;
	}

	const content = formatPreviewLines(lines, 1, Number.MAX_SAFE_INTEGER);
	if (lines.length === MAX_OVERLAY_LINES) {
		content.push(`… preview truncated at ${MAX_OVERLAY_LINES} lines`);
	}

	const initialSelection = token.fullFile
		? undefined
		: {
				start: Math.min(token.start, lines.length),
				end: Math.min(token.end, lines.length)
			};

	const result = await ctx.ui.custom<PreviewResult>(
		(tui, theme, _keybindings, done) =>
			new FilePreviewOverlay(tui, theme, token.file, content, initialSelection, done),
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

	if (result?.action === 'apply') {
		updateEditorSelection(ctx, token.file, result.selection);
	}
}
