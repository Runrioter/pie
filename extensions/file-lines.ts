import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import {
	formatPreviewLines,
	parseFileLineToken,
	resolvePreviewPath
} from './lib/file-lines-helpers.ts';

const PREVIEW_WIDGET_KEY = 'pie-file-preview';
const MAX_PREVIEW_LINES = 20;
const MAX_LINE_LENGTH = 200;

async function readLines(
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

function clearPreview(ctx: ExtensionContext) {
	ctx.ui.setWidget(PREVIEW_WIDGET_KEY, undefined);
}

export default function (pi: ExtensionAPI) {
	let registered = false;

	pi.on('session_start', (_event, ctx) => {
		clearPreview(ctx);
		if (ctx.mode !== 'tui' || registered) return;
		registered = true;

		ctx.ui.addAutocompleteProvider((current) => ({
			triggerCharacters: ['@', ':'],

			async getSuggestions(lines, cursorLine, cursorCol, options) {
				const beforeCursor = (lines[cursorLine] ?? '').slice(0, cursorCol);
				const token = parseFileLineToken(beforeCursor);
				if (!token) {
					clearPreview(ctx);
					return current.getSuggestions(lines, cursorLine, cursorCol, options);
				}
				if (options.signal.aborted) return null;

				const filePath = resolvePreviewPath(ctx.cwd, token.file);
				const previewEnd = Math.min(token.end, token.start + MAX_PREVIEW_LINES - 1);

				let preview: string[];
				try {
					preview = await readLines(filePath, token.start, previewEnd, options.signal);
				} catch (error) {
					if (options.signal.aborted) return null;
					if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
						clearPreview(ctx);
						return current.getSuggestions(lines, cursorLine, cursorCol, options);
					}
					ctx.ui.setWidget(PREVIEW_WIDGET_KEY, [`Cannot preview ${token.file}: ${String(error)}`]);
					return null;
				}

				if (options.signal.aborted) return null;

				if (preview.length === 0) {
					ctx.ui.setWidget(PREVIEW_WIDGET_KEY, [
						`${token.file}:${token.start} is beyond the end of the file`
					]);
					return null;
				}

				const header = `${token.file}:${token.start}${
					token.end !== token.start ? `-${token.end}` : ''
				}`;
				const previewLines = formatPreviewLines(preview, token.start, MAX_LINE_LENGTH);
				const filledWindow = preview.length === previewEnd - token.start + 1;
				if (token.end > previewEnd && filledWindow) previewLines.push('…');

				ctx.ui.setWidget(PREVIEW_WIDGET_KEY, [header, ...previewLines], {
					placement: 'aboveEditor'
				});

				return {
					prefix: token.token,
					items: [
						{
							value: token.token,
							label: header,
							description: preview[0].trim().slice(0, 120) || header
						}
					]
				};
			},

			applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
				if (item.value === prefix) {
					return { lines, cursorLine, cursorCol };
				}
				return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
			},

			shouldTriggerFileCompletion(lines, cursorLine, cursorCol) {
				return current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true;
			}
		}));
	});

	pi.on('input', (_event, ctx) => {
		clearPreview(ctx);
		return { action: 'continue' };
	});

	pi.on('session_shutdown', (_event, ctx) => {
		clearPreview(ctx);
		registered = false;
	});
}
