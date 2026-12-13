import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import {
	formatPreviewLines,
	parseFileLineToken,
	resolvePreviewPath
} from './lib/file-lines-helpers.ts';
import { readLines, rememberPreview } from './lib/file-lines-preview.ts';

const PREVIEW_WIDGET_KEY = 'pie-file-preview';
const MAX_INLINE_PREVIEW_LINES = 8;
const MAX_INLINE_SCAN_LINES = 5000;
const MAX_LINE_LENGTH = 200;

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
				const requestedRangeLength = token.end - token.start + 1;
				const scanEnd = Math.min(token.end, token.start + MAX_INLINE_SCAN_LINES - 1);

				let preview: string[];
				try {
					preview = await readLines(filePath, token.start, scanEnd, options.signal);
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
				const reachedScanLimit = preview.length === MAX_INLINE_SCAN_LINES;
				const canShowTail = requestedRangeLength <= MAX_INLINE_SCAN_LINES || !reachedScanLimit;
				const widgetLines = [header];

				if (previewLines.length <= MAX_INLINE_PREVIEW_LINES) {
					widgetLines.push(...previewLines);
				} else {
					widgetLines.push(...previewLines.slice(0, 3));
					const omitted = canShowTail ? previewLines.length - 6 : requestedRangeLength - 3;
					widgetLines.push('…', `… ${omitted} lines omitted`);
					if (canShowTail) widgetLines.push(...previewLines.slice(-3));
				}
				widgetLines.push(`/pie preview ${token.token} for full view`);

				ctx.ui.setWidget(PREVIEW_WIDGET_KEY, widgetLines, {
					placement: 'aboveEditor'
				});
				rememberPreview(token);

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
