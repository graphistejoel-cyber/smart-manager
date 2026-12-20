'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { constantTimeSecretEqual, canonicalJson, hashOrderPayload } = require('../src/shop-security');
const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('shop API secret comparison rejects missing and mismatched values', () => {
  assert.equal(constantTimeSecretEqual('a-long-secret', 'a-long-secret'), true);
  assert.equal(constantTimeSecretEqual('a-long-secret', 'another-secret'), false);
  assert.equal(constantTimeSecretEqual('', ''), false);
  assert.equal(constantTimeSecretEqual('secret', null), false);
});

test('canonical payload hashing ignores object key order but preserves values', () => {
  assert.equal(canonicalJson({ b: 2, a: 1 }), canonicalJson({ a: 1, b: 2 }));
  assert.equal(hashOrderPayload({ b: 2, a: 1 }), hashOrderPayload({ a: 1, b: 2 }));
  assert.notEqual(hashOrderPayload({ a: 1 }), hashOrderPayload({ a: 2 }));
});

test('shop order endpoint requires idempotency key and uses timing-safe API key comparison', () => {
  const server = read('src/server.js');
  assert.match(server, /Idempotency-Key obligatoire/);
  assert.match(server, /constantTimeSecretEqual\(process\.env\.SHOP_API_KEY/);
  assert.match(server, /pg_advisory_xact_lock\(hashtext\(\$1\)\)/);
  assert.match(server, /shop_order_idempotency/);
  assert.match(server, /idempotent_replay:true/);
  assert.match(server, /request_hash!==requestHash/);
});

test('shop idempotency table persists response and request fingerprint', () => {
  const schema = read('db/schema.sql');
  assert.match(schema, /CREATE TABLE IF NOT EXISTS shop_order_idempotency/);
  assert.match(schema, /idempotency_key VARCHAR\(128\) PRIMARY KEY/);
  assert.match(schema, /request_hash CHAR\(64\) NOT NULL/);
  assert.match(schema, /response JSONB NOT NULL/);
});

test('order amounts are bounded to safe integer arithmetic', () => {
  const server = read('src/server.js');
  assert.match(server, /Number\.isSafeInteger\(line\)/);
  assert.match(server, /Number\.isSafeInteger\(total\)/);
});
