import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	clone,
	formatLogFileName,
	redactHeaders,
	REDACTED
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

test('formatLogFileName uses a sortable timestamp and short session id', () => {
	const date = new Date('2026-01-02T03:04:05.678Z');
	assert.equal(
		formatLogFileName('abcdef12-3456-7890-abcd-ef1234567890', date),
		'2026-01-02T03-04-05-678Z-abcdef12.jsonl'
	);
});
