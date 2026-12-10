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
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
	CONFIG_DIR_NAME,
	type ExtensionAPI,
	type ExtensionContext
} from '@earendil-works/pi-coding-agent';
import { clone, formatLogFileName, redactHeaders } from './lib/raw-log-helpers.ts';

const STATUS_KEY = 'raw-log';
const FLUSH_EVERY = 500;

type LogRecord = Record<string, unknown>;

export default function (pi: ExtensionAPI) {
	let enabled = false;
	let broken = false;
	let logFile: string | undefined;
	let logDir: string | undefined;
	let sessionId = 'unknown';
	let requestSeq = 0;
	let currentId: string | undefined;
	let attempt = 0;
	let streamEvents: unknown[] = [];
	let streamMeta: { provider: string; api: string; model: string } | undefined;
	let writeChain: Promise<void> = Promise.resolve();
	let generation = 0;

	function markBroken(ctx: ExtensionContext, error: unknown) {
		if (broken) return;
		broken = true;
		enabled = false;
		ctx.ui.setStatus(STATUS_KEY, 'raw-log ERROR');
		ctx.ui.notify(`raw-log: write failed — ${String(error)}`, 'error');
	}

	function write(ctx: ExtensionContext, record: LogRecord) {
		if (!enabled || !logFile || broken) return;
		let line: string;
		try {
			line = `${JSON.stringify(record)}\n`;
		} catch (error) {
			markBroken(ctx, error);
			return;
		}
		const file = logFile;
		const gen = generation;
		writeChain = writeChain
			.then(async () => {
				if (broken || gen !== generation) return;
				await appendFile(file, line, { encoding: 'utf8', mode: 0o600 });
			})
			.catch((error) => {
				if (gen === generation) markBroken(ctx, error);
			});
	}

	async function ensureLogFile(ctx: ExtensionContext): Promise<boolean> {
		logDir ??= join(ctx.cwd, CONFIG_DIR_NAME, 'logs', 'raw');
		try {
			await mkdir(logDir, { recursive: true, mode: 0o700 });
			if (!logFile) logFile = join(logDir, formatLogFileName(sessionId));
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

	async function enable(ctx: ExtensionContext, reason?: string) {
		broken = false;
		if (!(await ensureLogFile(ctx))) {
			enabled = false;
			ctx.ui.setStatus(STATUS_KEY, undefined);
			return;
		}
		enabled = true;
		write(ctx, {
			type: 'session',
			ts: new Date().toISOString(),
			sessionId,
			reason,
			cwd: ctx.cwd,
			provider: ctx.model?.provider,
			api: ctx.model?.api,
			model: ctx.model?.id,
			thinkingLevel: ctx.thinkingLevel
		});
		await writeChain;
		if (!enabled) return;
		ctx.ui.setStatus(STATUS_KEY, 'raw-log ON');
		ctx.ui.notify(`raw-log: writing to ${logFile}`, 'info');
	}

	async function disable(ctx: ExtensionContext) {
		flushStream(ctx);
		enabled = false;
		currentId = undefined;
		streamEvents = [];
		streamMeta = undefined;
		await writeChain;
		broken = false;
		generation += 1;
		ctx.ui.setStatus(STATUS_KEY, undefined);
		ctx.ui.notify(`raw-log: stopped${logFile ? ` (${logFile})` : ''}`, 'info');
	}

	pi.registerFlag('raw-log', {
		description: 'Log raw model requests and responses to .pi/logs/raw',
		type: 'boolean',
		default: false
	});

	pi.registerCommand('rawlog', {
		description:
			'Log raw model requests/responses to .pi/logs/raw (toggle: /rawlog [on|off|status|path])',
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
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
			if (arg !== '' && arg !== 'on' && arg !== 'off') {
				ctx.ui.notify('Usage: /rawlog [on|off|status|path]', 'warning');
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
		currentId = undefined;
		attempt = 0;
		streamEvents = [];
		streamMeta = undefined;
		broken = false;
		if (enabled || pi.getFlag('raw-log') === true) await enable(ctx, event.reason);
		else ctx.ui.setStatus(STATUS_KEY, undefined);
	});

	pi.on('before_provider_request', (event, ctx) => {
		if (!enabled) return;
		flushStream(ctx);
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
		if (!enabled || !currentId) return;
		attempt += 1;
		write(ctx, {
			type: 'response',
			id: currentId,
			ts: new Date().toISOString(),
			attempt,
			status: event.status,
			headers: redactHeaders(event.headers)
		});
	});

	pi.on('provider_stream_event', (event, ctx) => {
		if (!enabled || !currentId) return;
		streamMeta ??= { provider: event.provider, api: event.api, model: event.model };
		streamEvents.push(clone(event.data));
		if (streamEvents.length >= FLUSH_EVERY) flushStream(ctx);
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
		if (enabled) flushStream(ctx);
	});

	pi.on('agent_end', (_event, ctx) => {
		if (enabled) flushStream(ctx);
	});

	pi.on('session_shutdown', async (event, ctx) => {
		if (enabled) {
			flushStream(ctx);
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
}
