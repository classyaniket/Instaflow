import test from 'node:test';
import assert from 'node:assert/strict';
import { requireUser, getAuthUser, assertOwnership } from '../api/_lib/auth.js';
import { applyTestEnv, mockRequest } from './helpers.js';

applyTestEnv();

function stubFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return () => {
    globalThis.fetch = original;
  };
}

test('requests without a bearer token are rejected before any network call', async () => {
  const restore = stubFetch(() => {
    throw new Error('fetch should not be called');
  });
  try {
    assert.equal(await getAuthUser(mockRequest({})), null);
    await assert.rejects(() => requireUser(mockRequest({})), (error) => error.status === 401);
  } finally {
    restore();
  }
});

test('a user is resolved from Supabase using the bearer token, never from the body', async () => {
  let calls = 0;
  const restore = stubFetch(async (url, options) => {
    calls += 1;
    assert.match(String(url), /\/auth\/v1\/user$/);
    assert.equal(options.headers.Authorization, 'Bearer valid-token');
    return new Response(JSON.stringify({ id: 'user-abc', email: 'user@example.com' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  try {
    const req = mockRequest({ headers: { authorization: 'Bearer valid-token' } });
    const user = await requireUser(req);
    assert.equal(user.id, 'user-abc');
    assert.equal(calls, 1);
  } finally {
    restore();
  }
});

test('an invalid or expired token yields 401', async () => {
  const restore = stubFetch(async () => new Response('{}', { status: 401 }));
  try {
    await assert.rejects(
      () => requireUser(mockRequest({ headers: { authorization: 'Bearer expired' } })),
      (error) => error.status === 401 && error.code === 'UNAUTHORIZED'
    );
  } finally {
    restore();
  }
});

test('ownership checks reject other users records and missing rows', () => {
  assert.doesNotThrow(() => assertOwnership({ user_id: 'me' }, 'me'));
  assert.throws(() => assertOwnership({ user_id: 'someone-else' }, 'me'), (error) => error.status === 403);
  assert.throws(() => assertOwnership(null, 'me'), (error) => error.status === 404);
});
