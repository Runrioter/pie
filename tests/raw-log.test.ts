import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { REDACTED } from '../extensions/lib/raw-log-helpers.ts';
import createExtension from '../extensions/raw-log.ts';

type Handler = (event: any, ctx: any) => unknown;

function setup(cwd: string) {
	const handlers = new Map<string, Handler[]>();
	const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>();
	const flags = new Map<string, { value?: boolean; default?: boolean }>();
	const notes: [string, string][] = [];
	const statuses: [string, string | undefined][] = [];
	const pi = {
		registerFlag(name: string, options: { default?: boolean }) {
			flags.set(name, { default: options.default });
		},
		getFlag(name: string) {
			return flags.get(name)?.value ?? flags.get(name)?.default;
		},
		registerCommand(name: string, options: { handler: (args: string, ctx: any) => Promise<void> }) {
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
		model: { provider: 'anthropic', api: 'anthropic-messages', id: 'claude-test' },
		thinkingLevel: 'high',
		sessionManager: { getSessionId: () => 'abcdef12-3456-7890-abcd-ef1234567890' },
		ui: {
			notify(message: string, type = 'info') {
				notes.push([type, message]);
			},
			setStatus(key: string, text: string | undefined) {
				statuses.push([key, text]);
			}
		}
	};
	const emit = async (name: string, event: any) => {
		for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
	};
	const command = async (args: string) => {
		const entry = commands.get('rawlog');
		assert.ok(entry);
		await entry.handler(args, ctx);
	};
	return { pi, ctx, flags, notes, statuses, emit, command };
}

test('writes the expected JSONL records', async () => {
	const cwd = mkdtempSync(join(tmpdir(), 'raw-log-test-'));
	try {
		const { pi, flags, emit } = setup(cwd);
		createExtension(pi as unknown as ExtensionAPI);
		flags.get('raw-log')!.value = true;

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
		const { pi, notes, statuses, emit, command } = setup(cwd);
		createExtension(pi as unknown as ExtensionAPI);

		await emit('session_start', { type: 'session_start', reason: 'startup' });
		await command('on');

		const dir = join(cwd, '.pi', 'logs', 'raw');
		const file = join(dir, readdirSync(dir)[0]);
		chmodSync(file, 0o444);

		await emit('before_provider_request', {
			type: 'before_provider_request',
			payload: {}
		});
		await command('status');

		assert.ok(
			notes.some(([type, message]) => type === 'error' && message.includes('write failed'))
		);
		assert.ok(
			notes.some(([type, message]) => type === 'error' && message.startsWith('raw-log ERROR'))
		);
		assert.deepEqual(statuses.at(-1), ['raw-log', 'raw-log ERROR']);

		await command('off');
		assert.deepEqual(statuses.at(-1), ['raw-log', undefined]);

		await command('status');
		assert.ok(notes.some(([type, message]) => type === 'info' && message === 'raw-log OFF'));
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});
