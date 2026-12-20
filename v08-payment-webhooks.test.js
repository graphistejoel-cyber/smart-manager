'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const adapter = require('../src/payment-adapters');
const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('provider registry accepts the planned payment methods only', () => {
  assert.equal(adapter.normalizeProvider('Moov Money'), 'MOOV_MONEY');
  assert.equal(adapter.normalizeProvider('TMoney'), 'T_MONEY');
  assert.equal(adapter.normalizeProvider('Airtel/Tigo'), 'AIRTEL_TIGO');
  assert.ok(adapter.PROVIDERS.includes('T_MONEY'));
  assert.throws(() => adapter.getProviderConfig('UNKNOWN'), /non pris en charge/);
});

test('webhook signature is HMAC-SHA256 over exact raw bytes', () => {
  const body = Buffer.from('{"event_id":"evt-1"}');
  const secret = 'test-secret';
  const signature = crypto.createHmac('sha256', secret).update(body).digest('hex');
  assert.equal(adapter.verifySignature(body, `sha256=${signature}`, secret), true);
  assert.equal(adapter.verifySignature(body, signature, 'wrong-secret'), false);
  assert.equal(adapter.verifySignature(body, 'invalid', secret), false);
});

test('webhook parser requires event, transaction, amount, currency and beneficiary', () => {
  const event = {event_id:'evt-1',event_type:'payment.succeeded',merchant_reference:'SM-1',transaction_reference:'tx-1',amount:12500,currency:'XOF',beneficiary:'merchant-1'};
  assert.deepEqual(adapter.parseWebhook(Buffer.from(JSON.stringify(event))), event);
  assert.throws(() => adapter.parseWebhook(Buffer.from(JSON.stringify({...event,amount:'12500'}))), /Montant/);
  assert.throws(() => adapter.parseWebhook(Buffer.from(JSON.stringify({...event,event_type:'unknown'}))), /Type d’événement/);
  assert.throws(() => adapter.parseWebhook(Buffer.from('{bad json')), /JSON invalide/);
});

test('v0.8 webhook route uses raw body and persists idempotency keys', () => {
  const server = read('src/server.js');
  const schema = read('db/schema.sql');
  assert.match(server, /app\.post\('\/api\/webhooks\/payments\/:provider', express\.raw/);
  assert.ok(server.indexOf("'/api/webhooks/payments/:provider'") < server.indexOf('app.use(express.json'));
  assert.match(server, /ON CONFLICT\(provider,event_id\) DO NOTHING/);
  assert.match(server, /payment\.order_total\)!==event\.amount/);
  assert.match(server, /String\(event\.beneficiary\)!==String\(config\.beneficiary\)/);
  assert.match(schema, /UNIQUE\(provider,event_id\)/);
  assert.match(schema, /merchant_reference VARCHAR\(180\)/);
});

test('shop order creates a pending intent only for a recognized provider', () => {
  const server = read('src/server.js');
  assert.match(server, /PROVIDERS\.includes\(selectedProvider\)/);
  assert.match(server, /merchant_reference/);
  assert.match(server, /payment:paymentIntent/);
});
