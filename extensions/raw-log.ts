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
 *   pi --raw-log          start with logging enabled
 *   /rawlog               toggle
 *   /rawlog on|off        set explicitly
 *   /rawlog status|path   inspect state / locate the file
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
import {
	CONFIG_DIR_NAME,
	type ExtensionAPI,
	type ExtensionContext
} from '@earendil-works/pi-coding-agent';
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

const STATUS_KEY = 'raw-log';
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

		function markBroken(ctx: ExtensionContext, error: unknown) {
			if (broken) return;
			broken = true;
			enabled = false;
			ctx.ui.setStatus(STATUS_KEY, 'raw-log ERROR');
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
			ctx.ui.setStatus(STATUS_KEY, undefined);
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
				ctx.ui.setStatus(STATUS_KEY, undefined);
				return;
			}
			enabled = true;
			write(ctx, sessionRecord(ctx, reason ?? 'manual'));
			await writeChain;
			if (!enabled) return;
			ctx.ui.setStatus(STATUS_KEY, 'raw-log ON');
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
			ctx.ui.setStatus(STATUS_KEY, undefined);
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
						'raw-log: run /rawlog clean force to delete logs without confirmation',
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

		pi.registerFlag('raw-log', {
			description: 'Log raw model requests and responses to the project raw log directory',
			type: 'boolean',
			default: false
		});

		pi.registerCommand('rawlog', {
			description: 'Log raw model requests/responses (toggle, status, path, clean)',
			handler: async (args, ctx) => {
				const arg = args.trim().toLowerCase().replace(/\s+/g, ' ');
				if (arg === 'path') {
					ctx.ui.notify(
						logFile ?? 'raw-log is off — run /rawlog on first',
						logFile ? 'info' : 'warning'
					);
					return;
				}
				if (arg === 'status') {
					await writeChain;
					if (broken) {
						ctx.ui.notify(`raw-log ERROR — ${logFile ?? 'no file'}`, 'error');
						return;
					}
					ctx.ui.notify(enabled ? `raw-log ON — ${logFile}` : 'raw-log OFF', 'info');
					return;
				}
				if (arg === 'clean' || arg === 'clean force') {
					await cleanLogs(ctx, arg === 'clean force');
					return;
				}
				if (arg !== '' && arg !== 'on' && arg !== 'off') {
					ctx.ui.notify('Usage: /rawlog [on|off|status|path|clean [force]]', 'warning');
					return;
				}
				const next = arg === '' ? !enabled : arg === 'on';
				if (next === enabled && !(arg === 'off' && broken)) {
					ctx.ui.notify(`raw-log already ${enabled ? 'on' : 'off'}`, 'info');
					return;
				}
				if (next) await enable(ctx, 'manual');
				else await disable(ctx);
			}
		});

		pi.on('session_start', async (event, ctx) => {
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
			if (enabled || pi.getFlag('raw-log') === true) await enable(ctx, event.reason);
			else ctx.ui.setStatus(STATUS_KEY, undefined);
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

		pi.on('session_shutdown', async (event, ctx) => {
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
