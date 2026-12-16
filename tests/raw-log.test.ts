import assert from 'node:assert/strict';
import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { REDACTED } from '../extensions/lib/raw-log-helpers.ts';
import { createRawLogExtension } from '../extensions/raw-log.ts';

type Handler = (event: any, ctx: any) => unknown;
type CompletionItem = { value: string; label: string; description?: string };

function setup(cwd: string) {
	const handlers = new Map<string, Handler[]>();
	const commands = new Map<
		string,
		{
			handler: (args: string, ctx: any) => Promise<void>;
			getArgumentCompletions?: (prefix: string) => CompletionItem[] | null;
		}
	>();
	const flags = new Map<string, { value?: boolean; default?: boolean }>();
	const notes: [string, string][] = [];
	const customCalls = { count: 0 };
	let confirmResult = true;
	const pi = {
		registerFlag(name: string, options: { default?: boolean }) {
			flags.set(name, { default: options.default });
		},
		getFlag(name: string) {
			return flags.get(name)?.value ?? flags.get(name)?.default;
		},
		getCommands() {
			return [];
		},
		getAllTools() {
			return [];
		},
		getMcpServers() {
			return [];
		},
		registerCommand(
			name: string,
			options: {
				handler: (args: string, ctx: any) => Promise<void>;
				getArgumentCompletions?: (prefix: string) => CompletionItem[] | null;
			}
		) {
			commands.set(name, options);
		},
		on(name: string, handler: Handler) {
			const list = handlers.get(name) ?? [];
			list.push(handler);
			handlers.set(name, list);
		}
	};
	const ctx = {
		cwd,
		mode: 'tui',
		model: { provider: 'anthropic', api: 'anthropic-messages', id: 'claude-test' },
		thinkingLevel: 'high',
		isIdle: () => false,
		hasUI: true,
		sessionManager: {
			getSessionId: () => 'abcdef12-3456-7890-abcd-ef1234567890',
			getEntries: () => []
		},
		getContextUsage: () => undefined,
		ui: {
			async custom() {
				customCalls.count += 1;
				return undefined;
			},
			async confirm() {
				return confirmResult;
			},
			notify(message: string, type = 'info') {
				notes.push([type, message]);
			},
			setWidget(_key: string, _content: unknown) {}
		}
	};
	const emit = async (name: string, event: any) => {
		for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
	};
	const command = async (args: string) => {
		const entry = commands.get('pie');
		assert.ok(entry);
		await entry.handler(args, ctx);
	};
	const completions = async (prefix: string) => {
		const entry = commands.get('pie');
		assert.ok(entry);
		assert.ok(entry.getArgumentCompletions);
		return await entry.getArgumentCompletions(prefix);
	};
	const setConfirm = (value: boolean) => {
		confirmResult = value;
	};
	return { pi, ctx, flags, notes, customCalls, emit, command, completions, setConfirm };
}

function readRecords(cwd: string): Record<string, any>[] {
	const dir = join(cwd, '.pi', 'logs', 'raw');
	const files = readdirSync(dir).sort();
	return files.flatMap((file) =>
		readFileSync(join(dir, file), 'utf8')
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
	);
}

test('writes the expected JSONL records', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'raw-log-test-'));
	try {
		const { pi, flags, emit } = setup(cwd);
		createRawLogExtension()(pi as unknown as ExtensionAPI);
		flags.get('pie-rawlog')!.value = true;

		await emit('session_start', { type: 'session_start', reason: 'startup' });
		await emit('before_provider_request', {
			type: 'before_provider_request',
			payload: { messages: [] }
		});
		await emit('after_provider_response', {
			type: 'after_provider_response',
			status: 200,
			headers: {
				authorization: 'Bearer secret',
				'x-goog-api-key': 'key',
				'x-request-id': 'req-1'
			}
		});
		await emit('provider_stream_event', {
			type: 'provider_stream_event',
			provider: 'anthropic',
			api: 'anthropic-messages',
			model: 'claude-test',
			data: { type: 'content_block_delta' }
		});
		await emit('message_end', {
			type: 'message_end',
			message: { role: 'assistant', content: [], usage: {}, stopReason: 'stop' }
		});
		await emit('session_shutdown', { type: 'session_shutdown', reason: 'quit' });

		const dir = join(cwd, '.pi', 'logs', 'raw');
		const files = readdirSync(dir);
		assert.equal(files.length, 1);
		const file = join(dir, files[0]);
		const records = readFileSync(file, 'utf8')
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line));

		assert.deepEqual(
			records.map((record) => record.type),
			['session', 'request', 'response', 'stream', 'message', 'session_end']
		);
		assert.equal(records[0].reason, 'startup');
		assert.equal(records[2].headers.authorization, REDACTED);
		assert.equal(records[2].headers['x-goog-api-key'], REDACTED);
		assert.equal(records[2].headers['x-request-id'], 'req-1');
		assert.equal(records[3].provider, 'anthropic');
		assert.equal(records[3].api, 'anthropic-messages');
		assert.equal(records[3].model, 'claude-test');
		assert.equal(records[5].reason, 'quit');

		if (process.platform !== 'win32') {
			assert.equal(statSync(dir).mode & 0o777, 0o700);
			assert.equal(statSync(file).mode & 0o777, 0o600);
		}
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('marks logging broken when a write fails', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'raw-log-broken-'));
	try {
		const { pi, notes, emit, command } = setup(cwd);
		createRawLogExtension()(pi as unknown as ExtensionAPI);

		await emit('session_start', { type: 'session_start', reason: 'startup' });
		await command('rawlog on');

		const dir = join(cwd, '.pi', 'logs', 'raw');
		const file = join(dir, readdirSync(dir)[0]);
		chmodSync(file, 0o444);

		await emit('before_provider_request', {
			type: 'before_provider_request',
			payload: {}
		});
		await command('rawlog status');

		assert.ok(
			notes.some(([type, message]) => type === 'error' && message.includes('write failed'))
		);
		assert.ok(
			notes.some(([type, message]) => type === 'error' && message.startsWith('raw-log ERROR'))
		);
		await command('rawlog off');

		await command('rawlog status');
		assert.ok(notes.some(([type, message]) => type === 'info' && message === 'raw-log OFF'));
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('tightens permissions on existing log files', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'raw-log-permissions-'));
	try {
		const { pi, emit, command } = setup(cwd);
		createRawLogExtension()(pi as unknown as ExtensionAPI);

		await emit('session_start', { type: 'session_start', reason: 'startup' });
		await command('rawlog on');

		const dir = join(cwd, '.pi', 'logs', 'raw');
		const file = join(dir, readdirSync(dir)[0]);
		chmodSync(file, 0o644);

		await command('rawlog off');
		await command('rawlog on');

		if (process.platform !== 'win32') {
			assert.equal(statSync(file).mode & 0o777, 0o600);
		}
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('cleans existing logs after confirmation', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'raw-log-clean-'));
	try {
		const { pi, ctx, flags, notes, emit, command, setConfirm } = setup(cwd);
		createRawLogExtension()(pi as unknown as ExtensionAPI);
		flags.get('pie-rawlog')!.value = true;

		await emit('session_start', { type: 'session_start', reason: 'startup' });
		await emit('before_provider_request', {
			type: 'before_provider_request',
			payload: {}
		});

		const dir = join(cwd, '.pi', 'logs', 'raw');
		writeFileSync(join(dir, 'keep.txt'), 'keep');
		const before = readdirSync(dir).sort();
		assert.ok(before.some((file) => file.endsWith('.jsonl')));

		setConfirm(false);
		await command('rawlog clean');
		assert.deepEqual(readdirSync(dir).sort(), before);
		assert.ok(notes.some(([type, message]) => type === 'info' && message.includes('cancelled')));

		ctx.hasUI = false;
		await command('rawlog clean');
		assert.deepEqual(readdirSync(dir).sort(), before);
		assert.ok(
			notes.some(([type, message]) => type === 'warning' && message.includes('clean --force'))
		);
		ctx.hasUI = true;

		setConfirm(true);
		await command('rawlog clean');
		assert.deepEqual(readdirSync(dir), ['keep.txt']);
		await command('rawlog status');
		assert.ok(notes.some(([type, message]) => type === 'info' && message === 'raw-log OFF'));

		await command('rawlog on');
		assert.ok(readdirSync(dir).some((file) => file.endsWith('.jsonl')));

		await command('rawlog clean --force');
		assert.deepEqual(readdirSync(dir), ['keep.txt']);

		await command('rawlog clean --force');
		assert.ok(notes.some(([type, message]) => type === 'info' && message.includes('no logs')));
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('routes pie subcommands and help', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'raw-log-pie-'));
	try {
		const { pi, notes, customCalls, emit, command } = setup(cwd);
		createRawLogExtension()(pi as unknown as ExtensionAPI);
		await emit('session_start', { type: 'session_start', reason: 'startup' });

		await command('dashboard');
		assert.equal(customCalls.count, 1);

		await command('side');
		assert.equal(customCalls.count, 2);

		await command('side what is TCP?');
		assert.equal(customCalls.count, 3);

		await command('rawlog');
		assert.ok(notes.some(([type, message]) => type === 'info' && message === 'raw-log OFF'));

		await command('help');
		assert.ok(notes.some(([type, message]) => type === 'info' && message.includes('Usage: pie')));

		await command('rawlog help');
		assert.ok(
			notes.some(([type, message]) => type === 'info' && message.includes('Usage: pie rawlog'))
		);

		await command('rawlog nope');
		assert.ok(
			notes.some(
				([type, message]) => type === 'error' && message.includes('unknown rawlog subcommand')
			)
		);

		await command('preview');
		assert.ok(
			notes.some(([type, message]) => type === 'warning' && message.includes('Type @file:line'))
		);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('completes pie subcommands and options', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'raw-log-complete-'));
	try {
		const { pi, completions } = setup(cwd);
		createRawLogExtension()(pi as unknown as ExtensionAPI);

		assert.deepEqual(
			(await completions(''))?.map((item) => item.value),
			['rawlog', 'dashboard', 'side', 'preview', 'help']
		);
		assert.deepEqual(
			(await completions('rawlog '))?.map((item) => item.value),
			['rawlog on', 'rawlog off', 'rawlog status', 'rawlog path', 'rawlog clean', 'rawlog help']
		);
		assert.deepEqual(
			(await completions('rawlog '))?.map((item) => item.label),
			['on', 'off', 'status', 'path', 'clean', 'help']
		);
		assert.deepEqual(
			(await completions('rawlog c'))?.map((item) => item.value),
			['rawlog clean']
		);
		assert.deepEqual(
			(await completions('rawlog clean '))?.map((item) => item.value),
			['rawlog clean --force']
		);
		assert.deepEqual(
			(await completions('rawlog clean --f'))?.map((item) => item.value),
			['rawlog clean --force']
		);
		assert.deepEqual(
			(await completions('rawlog clean -f'))?.map((item) => item.value),
			['rawlog clean -f']
		);
		assert.equal(await completions('rawlog unknown '), null);
		assert.equal(await completions('rawlog clean --force '), null);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('keeps cache-warming records separate from normal requests', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'raw-log-warm-'));
	try {
		const { pi, ctx, flags, emit } = setup(cwd);
		createRawLogExtension()(pi as unknown as ExtensionAPI);
		flags.get('pie-rawlog')!.value = true;

		await emit('session_start', { type: 'session_start', reason: 'startup' });
		ctx.isIdle = () => true;
		await emit('before_provider_request', {
			type: 'before_provider_request',
			payload: { max_tokens: 1, messages: [] }
		});
		await emit('after_provider_response', {
			type: 'after_provider_response',
			status: 200,
			headers: {}
		});
		await emit('provider_stream_event', {
			type: 'provider_stream_event',
			provider: 'anthropic',
			api: 'anthropic-messages',
			model: 'claude-test',
			data: { type: 'warm' }
		});
		ctx.isIdle = () => false;
		await emit('before_provider_request', {
			type: 'before_provider_request',
			payload: { max_tokens: 1024, messages: [] }
		});
		await emit('after_provider_response', {
			type: 'after_provider_response',
			status: 200,
			headers: {}
		});
		await emit('provider_stream_event', {
			type: 'provider_stream_event',
			provider: 'anthropic',
			api: 'anthropic-messages',
			model: 'claude-test',
			data: { type: 'real' }
		});
		await emit('message_end', {
			type: 'message_end',
			message: { role: 'assistant', content: [], usage: {}, stopReason: 'stop' }
		});
		await emit('session_shutdown', { type: 'session_shutdown', reason: 'quit' });

		const records = readRecords(cwd);
		const warm = records.filter((record) => record.kind === 'cache_warm');
		assert.deepEqual(
			warm.map((record) => record.type),
			['request', 'response', 'stream']
		);
		assert.ok(warm.every((record) => record.id === 'warm-0001'));

		const normal = records.filter((record) => record.id === 'req-0001');
		assert.deepEqual(
			normal.map((record) => record.type),
			['request', 'response', 'stream', 'message']
		);
		const message = records.find((record) => record.type === 'message');
		assert.ok(message);
		assert.equal(message.id, 'req-0001');
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('rotates log files when the size limit is reached', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'raw-log-rotate-'));
	try {
		const { pi, flags, emit } = setup(cwd);
		createRawLogExtension({ maxFileBytes: 2048 })(pi as unknown as ExtensionAPI);
		flags.get('pie-rawlog')!.value = true;

		await emit('session_start', { type: 'session_start', reason: 'startup' });
		for (let i = 0; i < 4; i++) {
			await emit('before_provider_request', {
				type: 'before_provider_request',
				payload: { messages: [{ role: 'user', content: 'x'.repeat(1000) }] }
			});
		}
		await emit('session_shutdown', { type: 'session_shutdown', reason: 'quit' });

		const dir = join(cwd, '.pi', 'logs', 'raw');
		const files = readdirSync(dir);
		assert.ok(files.length >= 2, `expected rotation, got ${files.join(', ')}`);
		const rotated = files.find((file) => file.includes('-part1.jsonl'));
		assert.ok(rotated, `expected a -part1 file, got ${files.join(', ')}`);
		const records = readFileSync(join(dir, rotated), 'utf8')
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line));
		assert.equal(records[0].type, 'session');
		assert.equal(records[0].reason, 'rotation');
		assert.equal(records[0].part, 1);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('truncates oversized records', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'raw-log-truncate-'));
	try {
		const { pi, flags, emit } = setup(cwd);
		createRawLogExtension({ maxRecordBytes: 512 })(pi as unknown as ExtensionAPI);
		flags.get('pie-rawlog')!.value = true;

		await emit('session_start', { type: 'session_start', reason: 'startup' });
		await emit('before_provider_request', {
			type: 'before_provider_request',
			payload: { messages: [{ role: 'user', content: 'x'.repeat(2000) }] }
		});
		await emit('session_shutdown', { type: 'session_shutdown', reason: 'quit' });

		const records = readRecords(cwd);
		const request = records.find((record) => record.type === 'request');
		assert.ok(request);
		assert.equal(request.truncated, true);
		assert.ok(request.originalBytes > 512);
		assert.equal(typeof request.preview, 'string');
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('stops when the write queue is full', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'raw-log-queue-'));
	try {
		const { pi, notes, emit, command } = setup(cwd);
		createRawLogExtension({ maxPendingBytes: 1 })(pi as unknown as ExtensionAPI);

		await emit('session_start', { type: 'session_start', reason: 'startup' });
		await command('rawlog on');

		assert.ok(
			notes.some(([type, message]) => type === 'error' && message.includes('write queue full'))
		);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});
