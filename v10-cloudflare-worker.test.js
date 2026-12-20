'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { default: worker } = require('../cloudflare-worker/worker.mjs');

const env = {
  ALLOWED_ORIGIN: 'https://shop.example',
  SMART_MANAGER_API_URL: 'https://manager.example',
  SMART_MANAGER_SHOP_API_KEY: 'server-only-secret'
};

test('Worker autorise le preflight uniquement pour l’origine configurée', async () => {
  const allowed = await worker.fetch(new Request('https://bridge.example/orders', { method: 'OPTIONS', headers: { Origin: env.ALLOWED_ORIGIN } }), env);
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('access-control-allow-origin'), env.ALLOWED_ORIGIN);
  const denied = await worker.fetch(new Request('https://bridge.example/orders', { method: 'OPTIONS', headers: { Origin: 'https://attacker.example' } }), env);
  assert.equal(denied.status, 403);
});

test('Worker refuse une origine non autorisée sans appeler SMART MANAGER', async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error('should not call'); };
  try {
    const response = await worker.fetch(new Request('https://bridge.example/orders', { method: 'POST', headers: { Origin: 'https://attacker.example', 'Idempotency-Key': 'shop-key-123456789' }, body: '{}' }), env);
    assert.equal(response.status, 403);
    assert.equal(called, false);
  } finally { globalThis.fetch = originalFetch; }
});

test('Worker transmet le secret uniquement côté serveur et relaie la réponse API', async () => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, init) => {
    captured = { url, init };
    return new Response(JSON.stringify({ order: { order_number: 'FLB-TEST' } }), { status: 201, headers: { 'content-type': 'application/json' } });
  };
  try {
    const body = JSON.stringify({ customer: { full_name: 'Test Client', phone: '90000000' }, items: [{ product_name: 'Produit', quantity: 1, unit_price: 1500 }], delivery_fee: 0 });
    const response = await worker.fetch(new Request('https://bridge.example/orders', { method: 'POST', headers: { Origin: env.ALLOWED_ORIGIN, 'Content-Type': 'application/json', 'Idempotency-Key': 'shop-key-123456789' }, body }), env);
    assert.equal(response.status, 201);
    assert.equal((await response.json()).order.order_number, 'FLB-TEST');
    assert.equal(captured.url, 'https://manager.example/api/shop/orders');
    assert.equal(captured.init.headers['x-shop-api-key'], env.SMART_MANAGER_SHOP_API_KEY);
    assert.equal(captured.init.headers['idempotency-key'], 'shop-key-123456789');
    assert.equal(captured.init.body, body);
  } finally { globalThis.fetch = originalFetch; }
});

test('Worker rejette une clé idempotence invalide', async () => {
  const response = await worker.fetch(new Request('https://bridge.example/orders', { method: 'POST', headers: { Origin: env.ALLOWED_ORIGIN, 'Idempotency-Key': 'short' }, body: '{}' }), env);
  assert.equal(response.status, 400);
});
