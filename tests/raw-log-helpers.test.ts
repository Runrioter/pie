import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	clone,
	formatBytes,
	formatLogFileName,
	isCacheWarmingPayload,
	redactHeaders,
	REDACTED,
	safeStringify,
	sanitizeSessionId,
	shouldRotate,
	withTimeout
} from '../extensions/lib/raw-log-helpers.ts';

test('redactHeaders redacts sensitive headers by pattern', () => {
	const out = redactHeaders({
		authorization: 'Bearer secret',
		cookie: 'a=b',
		'proxy-authorization': 'Basic x',
		'set-cookie': 'a=b',
		'x-api-key': 'key',
		'x-goog-api-key': 'key',
		'api-key': 'key',
		'x-amz-security-token': 'token',
		'x-api-token': 'token',
		'x-csrf-token': 'token',
		'x-request-id': 'req-1',
		'x-ratelimit-limit-tokens': '1000',
		'content-type': 'application/json'
	});

	for (const key of [
		'authorization',
		'cookie',
		'proxy-authorization',
		'set-cookie',
		'x-api-key',
		'x-goog-api-key',
		'api-key',
		'x-amz-security-token',
		'x-api-token',
		'x-csrf-token'
	]) {
		assert.equal(out[key], REDACTED, key);
	}

	assert.equal(out['x-request-id'], 'req-1');
	assert.equal(out['x-ratelimit-limit-tokens'], '1000');
	assert.equal(out['content-type'], 'application/json');
});

test('redactHeaders matches header names case-insensitively', () => {
	const out = redactHeaders({ Authorization: 'Bearer x', 'X-API-Key': 'k' });
	assert.equal(out.Authorization, REDACTED);
	assert.equal(out['X-API-Key'], REDACTED);
});

test('clone deep-clones plain data and supports cycles', () => {
	const input = { a: { b: 1 } };
	const out = clone(input) as typeof input;
	assert.deepEqual(out, input);
	assert.notStrictEqual(out, input);
	assert.notStrictEqual(out.a, input.a);

	const cyclic: { self?: unknown } = {};
	cyclic.self = cyclic;
	const cloned = clone(cyclic) as { self: unknown };
	assert.notStrictEqual(cloned, cyclic);
	assert.strictEqual(cloned.self, cloned);
});

test('clone falls back for non-cloneable values', () => {
	const out = clone(() => 1);
	assert.equal(typeof out, 'string');
	assert.match(out as string, /=>/);
});

test('safeStringify handles BigInt, cycles, and shared references', () => {
	assert.equal(safeStringify({ n: 1n }), '{"n":"1"}');

	const cyclic: { name: string; self?: unknown } = { name: 'x' };
	cyclic.self = cyclic;
	assert.equal(safeStringify(cyclic), '{"name":"x","self":"[circular]"}');

	const shared = { v: 1 };
	assert.equal(safeStringify({ a: shared, b: shared }), '{"a":{"v":1},"b":{"v":1}}');
});

test('isCacheWarmingPayload detects max-token fields', () => {
	assert.equal(isCacheWarmingPayload({ max_tokens: 1 }), true);
	assert.equal(isCacheWarmingPayload({ max_output_tokens: 1 }), true);
	assert.equal(isCacheWarmingPayload({ max_output_tokens: 16 }), true);
	assert.equal(isCacheWarmingPayload({ max_completion_tokens: 1 }), true);
	assert.equal(isCacheWarmingPayload({ maxTokens: 1 }), true);
	assert.equal(isCacheWarmingPayload({ maxOutputTokens: 1 }), true);
	assert.equal(isCacheWarmingPayload({ generationConfig: { maxOutputTokens: 1 } }), true);
	assert.equal(isCacheWarmingPayload({ inferenceConfig: { maxTokens: 1 } }), true);
	assert.equal(isCacheWarmingPayload({ max_tokens: 1024 }), false);
	assert.equal(isCacheWarmingPayload(null), false);
	assert.equal(isCacheWarmingPayload('x'), false);
});

test('sanitizeSessionId strips unsafe filename characters', () => {
	assert.equal(sanitizeSessionId('abcdef12-3456'), 'abcdef12');
	assert.equal(sanitizeSessionId('../../etc/passwd'), 'etcpassw');
	assert.equal(sanitizeSessionId('///'), 'unknown');
});

test('formatLogFileName uses a sortable timestamp and supports rotation parts', () => {
	const date = new Date('2026-01-02T03:04:05.678Z');
	assert.equal(
		formatLogFileName('abcdef12-3456-7890-abcd-ef1234567890', date),
		'2026-01-02T03-04-05-678Z-abcdef12.jsonl'
	);
	assert.equal(
		formatLogFileName('abcdef12-3456-7890-abcd-ef1234567890', date, 2),
		'2026-01-02T03-04-05-678Z-abcdef12-part2.jsonl'
	);
});

test('formatBytes formats human-readable sizes', () => {
	assert.equal(formatBytes(0), '0 B');
	assert.equal(formatBytes(1023), '1023 B');
	assert.equal(formatBytes(1024), '1.0 KiB');
	assert.equal(formatBytes(1536), '1.5 KiB');
	assert.equal(formatBytes(10 * 1024 * 1024), '10 MiB');
});

test('shouldRotate only rotates after the first record', () => {
	assert.equal(shouldRotate(0, 100, 100), false);
	assert.equal(shouldRotate(50, 50, 100), false);
	assert.equal(shouldRotate(50, 51, 100), true);
});

test('withTimeout resolves fast promises and rejects slow ones', async () => {
	assert.equal(await withTimeout(Promise.resolve('ok'), 50), 'ok');
	assert.equal(await withTimeout(Promise.resolve('ok'), 0), 'ok');
	await assert.rejects(
		withTimeout(new Promise((resolve) => setTimeout(resolve, 20)), 1),
		/timed out/
	);
});
