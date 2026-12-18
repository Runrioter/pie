/**
 * Raw model I/O logger — opt-in.
 *
 * Writes one JSONL file per session under `.pi/logs/raw/`:
 *
 *   {"type":"session", ...}     session metadata, written when logging starts
 *   {"type":"request", ...}     the exact payload handed to the provider
 *   {"type":"response", ...}    HTTP status + redacted headers, one per attempt
 *   {"type":"stream", ...}      parsed provider stream events, batched
 *   {"type":"message", ...}     the finalized assistant message
 *   {"type":"session_end", ...} session shutdown reason
 *
 * Usage:
 *   pi --pie-rawlog          start with logging enabled
 *   /pie rawlog               show status
 *   /pie rawlog on|off        set explicitly
 *   /pie rawlog status|path   inspect state / locate the file
 *   /pie rawlog clean         delete existing logs
 *   /pie rawlog clean --force delete without confirmation
 *
 * Caveats:
 * - `stream` events are what Pi parsed, not the original SSE/HTTP bytes.
 * - Continuation transports (Anthropic threads, Codex WebSocket) may send only the
 *   new part of the conversation in `request.payload`.
 * - Request headers are never logged (they carry credentials); response headers are
 *   redacted. Payloads contain the full conversation — keep `.pi/logs/` out of git.
 * - Writes are asynchronous; a hard crash can lose records still queued.
 */
import { appendFile, chmod, mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Command, CommanderError } from 'commander';
import {
	CONFIG_DIR_NAME,
	type ExtensionAPI,
	type ExtensionContext,
	type Theme
} from '@earendil-works/pi-coding-agent';
import type { TUI } from '@earendil-works/pi-tui';
import { openFilePreview } from './lib/file-lines-preview.ts';
import { openPieDashboard } from './lib/pie-dashboard.ts';
import { openSideChat } from './lib/side-chat.ts';
import { getSideTabState, resetSideTabState } from './lib/side-tabs.ts';
import {
	collectLoadedCounts,
	PIE_STATUS_WIDGET_KEY,
	PieStatusWidget
} from './lib/pie-status-widget.ts';
import {
	clone,
	formatBytes,
	formatLogFileName,
	isCacheWarmingPayload,
	redactHeaders,
	safeStringify,
	shouldRotate,
	withTimeout
} from './lib/raw-log-helpers.ts';

const FLUSH_EVERY = 500;

const DEFAULTS = {
	maxFileBytes: 50 * 1024 * 1024,
	maxRecordBytes: 10 * 1024 * 1024,
	maxPendingBytes: 64 * 1024 * 1024,
	maxPendingRecords: 10_000,
	writeTimeoutMs: 30_000
};

export interface RawLogOptions {
	maxFileBytes?: number;
	maxRecordBytes?: number;
	maxPendingBytes?: number;
	maxPendingRecords?: number;
	writeTimeoutMs?: number;
}

type LogRecord = Record<string, unknown>;

type CompletionItem = {
	value: string;
	label: string;
	description?: string;
};

interface PieHandlers {
	on(): Promise<void> | void;
	off(): Promise<void> | void;
	status(): Promise<void> | void;
	path(): Promise<void> | void;
	clean(force: boolean): Promise<void> | void;
	preview(target?: string): Promise<void> | void;
	dashboard(): Promise<void> | void;
	side(question?: string): Promise<void> | void;
	help(text: string): void;
}

function buildPieCommand(handlers?: PieHandlers): Command {
	const program = new Command('pie')
		.description('Pi extensions')
		.exitOverride()
		.showHelpAfterError(false)
		.helpCommand(false)
		.helpOption(false)
		.allowExcessArguments(false)
		.configureOutput({ writeOut: () => {}, writeErr: () => {} });

	program.action(() => {
		handlers?.help(program.helpInformation());
	});

	const rawlog = program
		.command('rawlog')
		.description('Raw model I/O logging')
		.helpOption(false)
		.allowExcessArguments(false);

	rawlog.action(async () => {
		await handlers?.status();
	});

	rawlog
		.command('on')
		.description('Enable raw logging')
		.helpOption(false)
		.allowExcessArguments(false)
		.action(async () => {
			await handlers?.on();
		});

	rawlog
		.command('off')
		.description('Disable raw logging')
		.helpOption(false)
		.allowExcessArguments(false)
		.action(async () => {
			await handlers?.off();
		});

	rawlog
		.command('status')
		.description('Show raw logging status')
		.helpOption(false)
		.allowExcessArguments(false)
		.action(async () => {
			await handlers?.status();
		});

	rawlog
		.command('path')
		.description('Show the current log file path')
		.helpOption(false)
		.allowExcessArguments(false)
		.action(() => {
			handlers?.path();
		});

	rawlog
		.command('clean')
		.description('Delete existing raw logs')
		.option('-f, --force', 'Skip confirmation')
		.helpOption(false)
		.allowExcessArguments(false)
		.action(async (options: { force?: boolean }) => {
			await handlers?.clean(Boolean(options.force));
		});

	rawlog
		.command('help')
		.description('Show rawlog help')
		.helpOption(false)
		.allowExcessArguments(false)
		.action(() => {
			handlers?.help(rawlog.helpInformation());
		});

	program
		.command('dashboard')
		.description('Open the pie dashboard')
		.helpOption(false)
		.allowExcessArguments(false)
		.action(async () => {
			await handlers?.dashboard();
		});

	program
		.command('side')
		.description('Open a temporary side conversation')
		.argument('[question...]', 'initial question')
		.helpOption(false)
		.allowExcessArguments(false)
		.action(async (question: string[] | undefined) => {
			await handlers?.side(question?.length ? question.join(' ') : undefined);
		});

	program
		.command('preview')
		.description('Open a scrollable file preview')
		.argument('[target]', 'file[:start[-end]]')
		.helpOption(false)
		.allowExcessArguments(false)
		.action(async (target: string | undefined) => {
			await handlers?.preview(target);
		});

	program
		.command('help')
		.description('Show pie help')
		.helpOption(false)
		.allowExcessArguments(false)
		.action(() => {
			handlers?.help(program.helpInformation());
		});

	return program;
}

const completionProgram = buildPieCommand();

function splitCommandArgs(input: string): string[] {
	const args: string[] = [];
	let current = '';
	let quote: string | undefined;

	for (const char of input) {
		if (quote) {
			current += char;
			if (char === quote) quote = undefined;
			continue;
		}
		if (char === '"' || char === "'") {
			quote = char;
			current += char;
			continue;
		}
		if (/\s/.test(char)) {
			if (current) {
				args.push(current);
				current = '';
			}
			continue;
		}
		current += char;
	}

	if (current) args.push(current);
	return args;
}

function getPieCompletions(prefix: string): CompletionItem[] | null {
	const trimmed = prefix.trim();
	const endsWithSpace = /\s$/.test(prefix);
	const tokens = trimmed ? trimmed.split(/\s+/) : [];
	const partial = endsWithSpace ? '' : (tokens.pop() ?? '');
	let command = completionProgram;

	for (const token of tokens) {
		const next = command.commands.find(
			(child) => child.name() === token || child.aliases().includes(token)
		);
		if (!next) return null;
		command = next;
	}

	const items: CompletionItem[] = [];
	const usedOptions = new Set(tokens.filter((token) => token.startsWith('-')));
	const path = tokens.join(' ');
	const fullValue = (leaf: string) => (path ? `${path} ${leaf}` : leaf);

	if (partial.startsWith('-')) {
		for (const option of command.options) {
			const value =
				partial === '' || partial.startsWith('--') ? option.long : (option.short ?? option.long);
			if (!value || !value.startsWith(partial)) continue;
			if (option.long && usedOptions.has(option.long)) continue;
			if (option.short && usedOptions.has(option.short)) continue;
			items.push({
				value: fullValue(value),
				label: value,
				description: option.description || undefined
			});
		}
	} else {
		for (const child of command.commands) {
			const name = child.name();
			if (!name.startsWith(partial)) continue;
			items.push({
				value: fullValue(name),
				label: name,
				description: child.description() || undefined
			});
		}
		if (partial === '') {
			for (const option of command.options) {
				const value = option.long ?? option.short;
				if (!value) continue;
				if (option.long && usedOptions.has(option.long)) continue;
				if (option.short && usedOptions.has(option.short)) continue;
				items.push({
					value: fullValue(value),
					label: value,
					description: option.description || undefined
				});
			}
		}
	}

	return items.length > 0 ? items : null;
}

async function listLogFiles(dir: string): Promise<{ path: string; size: number }[]> {
	let entries;
	try {
		entries = await readdir(dir, { withFileTypes: true });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
		throw error;
	}
	const files: { path: string; size: number }[] = [];
	for (const entry of entries) {
		if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
		const path = join(dir, entry.name);
		try {
			const info = await stat(path);
			files.push({ path, size: info.size });
		} catch {
			// The file may have disappeared between readdir and stat.
		}
	}
	return files;
}

export function createRawLogExtension(options: RawLogOptions = {}) {
	const maxFileBytes = options.maxFileBytes ?? DEFAULTS.maxFileBytes;
	const maxRecordBytes = options.maxRecordBytes ?? DEFAULTS.maxRecordBytes;
	const maxPendingBytes = options.maxPendingBytes ?? DEFAULTS.maxPendingBytes;
	const maxPendingRecords = options.maxPendingRecords ?? DEFAULTS.maxPendingRecords;
	const writeTimeoutMs = options.writeTimeoutMs ?? DEFAULTS.writeTimeoutMs;

	return function (pi: ExtensionAPI) {
		let enabled = false;
		let broken = false;
		let logFile: string | undefined;
		let logDir: string | undefined;
		let sessionId = 'unknown';
		let requestSeq = 0;
		let warmSeq = 0;
		let currentId: string | undefined;
		let attempt = 0;
		let streamEvents: unknown[] = [];
		let streamMeta: { provider: string; api: string; model: string } | undefined;
		let warmId: string | undefined;
		let warmAttempt = 0;
		let warmStreamEvents: unknown[] = [];
		let warmStreamMeta: { provider: string; api: string; model: string } | undefined;
		let writeChain: Promise<void> = Promise.resolve();
		let generation = 0;
		let logBytes = 0;
		let part = 0;
		let pendingBytes = 0;
		let pendingRecords = 0;
		let requestStatusRender: (() => void) | undefined;

		function refreshStatusWidget() {
			requestStatusRender?.();
		}

		function registerStatusWidget(ctx: ExtensionContext) {
			if (ctx.mode !== 'tui') {
				requestStatusRender = undefined;
				return;
			}
			const createStatusWidget = (tui: TUI, theme: Theme) => {
				requestStatusRender = () => tui.requestRender();
				return new PieStatusWidget(
					tui,
					theme,
					ctx,
					() => ({ enabled, broken, logFile, logDir, sessionId }),
					() => collectLoadedCounts(pi),
					() => setLogging(ctx, !enabled)
				);
			};
			getSideTabState().createStatusWidget = createStatusWidget;
			ctx.ui.setWidget(PIE_STATUS_WIDGET_KEY, createStatusWidget, {
				placement: 'belowEditor'
			});
		}

		function markBroken(ctx: ExtensionContext, error: unknown) {
			if (broken) return;
			broken = true;
			enabled = false;
			refreshStatusWidget();
			ctx.ui.notify(`raw-log: write failed — ${String(error)}`, 'error');
		}

		function resetLogState(ctx: ExtensionContext) {
			enabled = false;
			broken = false;
			logFile = undefined;
			logDir = undefined;
			logBytes = 0;
			part = 0;
			pendingBytes = 0;
			pendingRecords = 0;
			requestSeq = 0;
			warmSeq = 0;
			currentId = undefined;
			attempt = 0;
			streamEvents = [];
			streamMeta = undefined;
			warmId = undefined;
			warmAttempt = 0;
			warmStreamEvents = [];
			warmStreamMeta = undefined;
			generation += 1;
			refreshStatusWidget();
		}

		function sessionRecord(ctx: ExtensionContext, reason: string, part = 0): LogRecord {
			return {
				type: 'session',
				ts: new Date().toISOString(),
				sessionId,
				reason,
				...(part > 0 ? { part } : {}),
				cwd: ctx.cwd,
				provider: ctx.model?.provider,
				api: ctx.model?.api,
				model: ctx.model?.id,
				thinkingLevel: ctx.thinkingLevel
			};
		}

		function write(ctx: ExtensionContext, record: LogRecord) {
			if (!enabled || !logFile || broken) return;
			let line: string;
			try {
				line = `${safeStringify(record)}\n`;
			} catch (error) {
				markBroken(ctx, error);
				return;
			}
			let lineBytes = Buffer.byteLength(line);
			if (lineBytes > maxRecordBytes) {
				const previewLimit = Math.max(0, Math.min(512, maxRecordBytes - 256));
				line = `${safeStringify({
					type: record.type,
					ts: record.ts,
					id: record.id,
					truncated: true,
					originalBytes: lineBytes,
					preview: line.slice(0, previewLimit)
				})}\n`;
				lineBytes = Buffer.byteLength(line);
			}
			if (pendingBytes + lineBytes > maxPendingBytes || pendingRecords >= maxPendingRecords) {
				markBroken(ctx, new Error('write queue full'));
				return;
			}
			pendingBytes += lineBytes;
			pendingRecords += 1;
			const gen = generation;

			writeChain = writeChain
				.then(async () => {
					if (broken || gen !== generation) return;
					let target = logFile;
					if (!target) return;
					let data = line;
					if (shouldRotate(logBytes, lineBytes, maxFileBytes) && logDir) {
						part += 1;
						target = join(logDir, formatLogFileName(sessionId, new Date(), part));
						logFile = target;
						logBytes = 0;
						data = `${safeStringify(sessionRecord(ctx, 'rotation', part))}\n${line}`;
					}
					await withTimeout(
						appendFile(target, data, { encoding: 'utf8', mode: 0o600 }),
						writeTimeoutMs
					);
					logBytes += Buffer.byteLength(data);
				})
				.catch((error) => {
					if (gen === generation) markBroken(ctx, error);
				})
				.finally(() => {
					pendingBytes -= lineBytes;
					pendingRecords -= 1;
				});
		}

		async function ensureLogFile(ctx: ExtensionContext): Promise<boolean> {
			logDir ??= join(ctx.cwd, CONFIG_DIR_NAME, 'logs', 'raw');
			try {
				await mkdir(logDir, { recursive: true, mode: 0o700 });
				if (process.platform !== 'win32') {
					try {
						await chmod(logDir, 0o700);
					} catch {
						// Best effort: the directory may not be owned by the current user.
					}
				}
				if (!logFile) {
					logFile = join(logDir, formatLogFileName(sessionId, new Date(), part));
					logBytes = 0;
				} else {
					try {
						const info = await stat(logFile);
						logBytes = info.size;
					} catch {
						logBytes = 0;
					}
					if (process.platform !== 'win32') {
						try {
							await chmod(logFile, 0o600);
						} catch {
							// Best effort: appendFile will report a real permission error.
						}
					}
				}
				return true;
			} catch (error) {
				ctx.ui.notify(`raw-log: cannot create ${logDir} — ${String(error)}`, 'error');
				return false;
			}
		}

		function flushStream(ctx: ExtensionContext) {
			if (streamEvents.length === 0) return;
			const events = streamEvents;
			const meta = streamMeta;
			streamEvents = [];
			streamMeta = undefined;
			write(ctx, {
				type: 'stream',
				id: currentId,
				ts: new Date().toISOString(),
				...(meta ?? {}),
				count: events.length,
				events
			});
		}

		function flushWarmStream(ctx: ExtensionContext) {
			if (warmStreamEvents.length === 0) return;
			const events = warmStreamEvents;
			const meta = warmStreamMeta;
			warmStreamEvents = [];
			warmStreamMeta = undefined;
			write(ctx, {
				type: 'stream',
				id: warmId,
				kind: 'cache_warm',
				ts: new Date().toISOString(),
				...(meta ?? {}),
				count: events.length,
				events
			});
		}

		function flushAllStreams(ctx: ExtensionContext) {
			flushStream(ctx);
			flushWarmStream(ctx);
		}

		async function enable(ctx: ExtensionContext, reason?: string) {
			broken = false;
			currentId = undefined;
			attempt = 0;
			streamEvents = [];
			streamMeta = undefined;
			warmId = undefined;
			warmAttempt = 0;
			warmStreamEvents = [];
			warmStreamMeta = undefined;
			if (!(await ensureLogFile(ctx))) {
				enabled = false;
				refreshStatusWidget();
				return;
			}
			enabled = true;
			write(ctx, sessionRecord(ctx, reason ?? 'manual'));
			await writeChain;
			if (!enabled) {
				refreshStatusWidget();
				return;
			}
			refreshStatusWidget();
			ctx.ui.notify(`raw-log: writing to ${logFile}`, 'info');
		}

		async function disable(ctx: ExtensionContext) {
			flushAllStreams(ctx);
			enabled = false;
			currentId = undefined;
			attempt = 0;
			streamEvents = [];
			streamMeta = undefined;
			warmId = undefined;
			warmAttempt = 0;
			warmStreamEvents = [];
			warmStreamMeta = undefined;
			await writeChain;
			broken = false;
			generation += 1;
			refreshStatusWidget();
			ctx.ui.notify(`raw-log: stopped${logFile ? ` (${logFile})` : ''}`, 'info');
		}

		async function cleanLogs(ctx: ExtensionContext, force: boolean) {
			const dir = logDir ?? join(ctx.cwd, CONFIG_DIR_NAME, 'logs', 'raw');
			let files: { path: string; size: number }[];
			try {
				files = await listLogFiles(dir);
			} catch (error) {
				ctx.ui.notify(`raw-log: cannot read ${dir} — ${String(error)}`, 'error');
				return;
			}
			if (files.length === 0) {
				if (!enabled) {
					try {
						await writeChain;
					} catch {
						// The chain normally resolves; reset regardless.
					}
					resetLogState(ctx);
				}
				ctx.ui.notify(`raw-log: no logs to clean in ${dir}`, 'info');
				return;
			}
			const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
			if (!force) {
				if (!ctx.hasUI) {
					ctx.ui.notify(
						'raw-log: run /pie rawlog clean --force to delete logs without confirmation',
						'warning'
					);
					return;
				}
				let confirmed = false;
				try {
					confirmed = await ctx.ui.confirm(
						'Clean raw logs',
						`Delete ${files.length} file(s) (${formatBytes(totalBytes)}) from ${dir}?` +
							(enabled ? '\n\nLogging will be stopped first.' : '')
					);
				} catch (error) {
					ctx.ui.notify(`raw-log: clean failed — ${String(error)}`, 'error');
					return;
				}
				if (!confirmed) {
					ctx.ui.notify('raw-log: clean cancelled', 'info');
					return;
				}
			}

			if (enabled) {
				try {
					await disable(ctx);
				} catch (error) {
					ctx.ui.notify(`raw-log: clean failed to stop logging — ${String(error)}`, 'error');
					return;
				}
			}

			try {
				await writeChain;
			} catch (error) {
				ctx.ui.notify(`raw-log: clean failed — ${String(error)}`, 'error');
				return;
			}

			try {
				files = await listLogFiles(dir);
			} catch (error) {
				ctx.ui.notify(`raw-log: cannot read ${dir} — ${String(error)}`, 'error');
				return;
			}

			let deleted = 0;
			let deletedBytes = 0;
			let failed = 0;
			let firstError: unknown;
			for (const file of files) {
				try {
					await unlink(file.path);
					deleted += 1;
					deletedBytes += file.size;
				} catch (error) {
					failed += 1;
					firstError ??= error;
				}
			}

			resetLogState(ctx);

			if (failed > 0) {
				ctx.ui.notify(
					`raw-log: deleted ${deleted} file(s), ${failed} failed — ${String(firstError)}`,
					'error'
				);
			} else if (deleted === 0) {
				ctx.ui.notify(`raw-log: no logs to clean in ${dir}`, 'info');
			} else {
				ctx.ui.notify(`raw-log: deleted ${deleted} file(s) (${formatBytes(deletedBytes)})`, 'info');
			}
		}

		async function showStatus(ctx: ExtensionContext) {
			await writeChain;
			if (broken) {
				ctx.ui.notify(`raw-log ERROR — ${logFile ?? 'no file'}`, 'error');
				return;
			}
			ctx.ui.notify(enabled ? `raw-log ON — ${logFile}` : 'raw-log OFF', 'info');
		}

		function showPath(ctx: ExtensionContext) {
			ctx.ui.notify(
				logFile ?? 'raw-log is off — run /pie rawlog on first',
				logFile ? 'info' : 'warning'
			);
		}

		async function setLogging(ctx: ExtensionContext, next: boolean) {
			if (next === enabled && !(!next && broken)) {
				ctx.ui.notify(`raw-log already ${enabled ? 'on' : 'off'}`, 'info');
				return;
			}
			if (next) await enable(ctx, 'manual');
			else await disable(ctx);
		}

		async function handlePieCommand(ctx: ExtensionContext, args: string) {
			const argv = splitCommandArgs(args);
			const program = buildPieCommand({
				on: () => setLogging(ctx, true),
				off: () => setLogging(ctx, false),
				status: () => showStatus(ctx),
				path: () => showPath(ctx),
				clean: (force) => cleanLogs(ctx, force),
				preview: (target) => openFilePreview(ctx, target),
				dashboard: () => openPieDashboard(ctx, pi),
				side: (question) => openSideChat(ctx, question),
				help: (text) => ctx.ui.notify(text.trimEnd(), 'info')
			});
			try {
				await program.parseAsync(argv, { from: 'user' });
			} catch (error) {
				if (error instanceof CommanderError) {
					let message = error.message.replace(/^error:\s*/, '');
					if (error.code === 'commander.excessArguments') {
						if (argv.length === 1) {
							message = `unknown pie subcommand: ${argv[0]}`;
						} else if (argv.length === 2 && argv[0] === 'rawlog') {
							message = `unknown rawlog subcommand: ${argv[1]}`;
						}
					}
					ctx.ui.notify(`${message}\nRun /pie help for usage.`, 'error');
				} else {
					ctx.ui.notify(`pie: ${String(error)}`, 'error');
				}
			}
		}

		pi.registerFlag('pie-rawlog', {
			description: 'Log raw model requests and responses to the project raw log directory',
			type: 'boolean',
			default: false
		});

		pi.registerCommand('pie', {
			description: 'Pi extensions: raw-log logging, file previews, and dashboard',
			getArgumentCompletions: getPieCompletions,
			handler: async (args, ctx) => {
				await handlePieCommand(ctx, args);
			}
		});

		pi.on('session_start', async (event, ctx) => {
			requestStatusRender = undefined;
			await writeChain;
			generation += 1;
			sessionId = ctx.sessionManager.getSessionId();
			logFile = undefined;
			logDir = undefined;
			requestSeq = 0;
			warmSeq = 0;
			currentId = undefined;
			attempt = 0;
			streamEvents = [];
			streamMeta = undefined;
			warmId = undefined;
			warmAttempt = 0;
			warmStreamEvents = [];
			warmStreamMeta = undefined;
			logBytes = 0;
			part = 0;
			pendingBytes = 0;
			pendingRecords = 0;
			broken = false;
			if (enabled || pi.getFlag('pie-rawlog') === true) await enable(ctx, event.reason);
			registerStatusWidget(ctx);
		});

		pi.on('before_provider_request', (event, ctx) => {
			if (!enabled) return;
			if (ctx.isIdle() && isCacheWarmingPayload(event.payload)) {
				flushWarmStream(ctx);
				warmSeq += 1;
				warmId = `warm-${String(warmSeq).padStart(4, '0')}`;
				warmAttempt = 0;
				write(ctx, {
					type: 'request',
					id: warmId,
					kind: 'cache_warm',
					ts: new Date().toISOString(),
					provider: ctx.model?.provider,
					api: ctx.model?.api,
					model: ctx.model?.id,
					thinkingLevel: ctx.thinkingLevel,
					payload: event.payload
				});
				return;
			}
			flushStream(ctx);
			flushWarmStream(ctx);
			requestSeq += 1;
			currentId = `req-${String(requestSeq).padStart(4, '0')}`;
			attempt = 0;
			write(ctx, {
				type: 'request',
				id: currentId,
				ts: new Date().toISOString(),
				provider: ctx.model?.provider,
				api: ctx.model?.api,
				model: ctx.model?.id,
				thinkingLevel: ctx.thinkingLevel,
				payload: event.payload
			});
		});

		pi.on('after_provider_response', (event, ctx) => {
			if (!enabled) return;
			if (currentId) {
				attempt += 1;
				write(ctx, {
					type: 'response',
					id: currentId,
					ts: new Date().toISOString(),
					attempt,
					status: event.status,
					headers: redactHeaders(event.headers)
				});
				return;
			}
			if (warmId) {
				warmAttempt += 1;
				write(ctx, {
					type: 'response',
					id: warmId,
					kind: 'cache_warm',
					ts: new Date().toISOString(),
					attempt: warmAttempt,
					status: event.status,
					headers: redactHeaders(event.headers)
				});
			}
		});

		pi.on('provider_stream_event', (event, ctx) => {
			if (!enabled) return;
			if (currentId) {
				streamMeta ??= { provider: event.provider, api: event.api, model: event.model };
				streamEvents.push(clone(event.data));
				if (streamEvents.length >= FLUSH_EVERY) flushStream(ctx);
				return;
			}
			if (warmId) {
				warmStreamMeta ??= { provider: event.provider, api: event.api, model: event.model };
				warmStreamEvents.push(clone(event.data));
				if (warmStreamEvents.length >= FLUSH_EVERY) flushWarmStream(ctx);
			}
		});

		pi.on('message_end', (event, ctx) => {
			if (!enabled || event.message.role !== 'assistant') return;
			flushStream(ctx);
			write(ctx, {
				type: 'message',
				id: currentId,
				ts: new Date().toISOString(),
				message: event.message
			});
			currentId = undefined;
		});

		pi.on('turn_end', (_event, ctx) => {
			if (enabled) flushAllStreams(ctx);
		});

		pi.on('agent_end', (_event, ctx) => {
			if (enabled) flushAllStreams(ctx);
		});

		pi.on('mcp_servers_change', () => {
			refreshStatusWidget();
		});

		pi.on('session_shutdown', async (event, ctx) => {
			resetSideTabState();
			if (ctx.mode === 'tui') ctx.ui.setWidget(PIE_STATUS_WIDGET_KEY, undefined);
			requestStatusRender = undefined;
			if (enabled) {
				flushAllStreams(ctx);
				write(ctx, {
					type: 'session_end',
					ts: new Date().toISOString(),
					sessionId,
					reason: event.reason
				});
				enabled = false;
			}
			await writeChain;
			generation += 1;
		});
	};
}

export default createRawLogExtension();
