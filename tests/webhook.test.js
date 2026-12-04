import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { extractEvents } from '../api/_lib/webhook-processor.js';
import { verifyMetaSignature } from '../api/_lib/crypto.js';
import { applyTestEnv } from './helpers.js';

applyTestEnv();

const commentPayload = {
  object: 'instagram',
  entry: [
    {
      id: '17841400000000001',
      time: 1764800000,
      changes: [
        {
          field: 'comments',
          value: {
            id: '17900000000000001',
            text: 'LINK please',
            media: { id: '17890000000000001' },
            from: { id: '1234', username: 'creatorfan' },
          },
        },
      ],
    },
  ],
};

test('extracts comment events with a stable idempotency key', () => {
  const events = extractEvents(commentPayload);
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.kind, 'comment');
  assert.equal(event.commentId, '17900000000000001');
  assert.equal(event.mediaId, '17890000000000001');
  assert.equal(event.eventKey, 'comment:17900000000000001');
  // The same delivery must always produce the same key.
  assert.equal(extractEvents(commentPayload)[0].eventKey, event.eventKey);
});

test('extracts messaging events and detects echo messages', () => {
  const payload = {
    object: 'instagram',
    entry: [
      {
        id: '17841400000000001',
        time: 1764800001,
        messaging: [
          {
            sender: { id: '777' },
            recipient: { id: '17841400000000001' },
            timestamp: 1764800001000,
            message: { mid: 'mid.1', text: 'Hi there' },
          },
          {
            sender: { id: '17841400000000001' },
            recipient: { id: '777' },
            timestamp: 1764800002000,
            message: { mid: 'mid.2', text: 'Echo of our reply', is_echo: true },
          },
        ],
      },
    ],
  };
  const events = extractEvents(payload);
  assert.equal(events.length, 2);
  assert.equal(events[0].peerId, '777');
  assert.equal(events[0].isEcho, false);
  assert.equal(events[0].eventKey, 'message:mid.1');
  assert.equal(events[1].isEcho, true);
});

test('ignores unrelated objects, fields and malformed entries', () => {
  assert.deepEqual(extractEvents({ object: 'page', entry: [] }), []);
  assert.deepEqual(extractEvents(null), []);
  assert.deepEqual(extractEvents({ object: 'instagram', entry: [{ id: '', changes: [] }] }), []);
  assert.deepEqual(
    extractEvents({
      object: 'instagram',
      entry: [{ id: '1', changes: [{ field: 'mentions', value: { id: '2' } }] }],
    }),
    []
  );
});

test('webhook signature must match the raw body with META_APP_SECRET', () => {
  const secret = process.env.META_APP_SECRET;
  const raw = JSON.stringify(commentPayload);
  const good = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  assert.equal(verifyMetaSignature(raw, good, secret), true);
  assert.equal(verifyMetaSignature(raw, good, 'another-secret'), false);
  assert.equal(verifyMetaSignature(JSON.stringify({ tampered: true }), good, secret), false);
});
