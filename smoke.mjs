#!/usr/bin/env node
// Smoke test de bout en bout contre une instance DÉJÀ démarrée (wrangler dev ou production).
// Aucun identifiant n'est écrit dans ce fichier : tout vient de variables d'environnement.
//
//   BASE_URL                 ex. http://127.0.0.1:8787  ou  https://flo-la-boss-manager.<compte>.workers.dev
//   SMOKE_ADMIN_IDENTIFIER   e-mail ou téléphone d'un compte DIRECTOR
//   SMOKE_ADMIN_PASSWORD     son mot de passe
//   SMOKE_WRITE=1            (facultatif) crée une commande de test ; à NE PAS utiliser en production sans accord
//   SHOP_API_KEY             requis avec SMOKE_WRITE=1
//   SMOKE_WEBHOOK_PROVIDER / SMOKE_WEBHOOK_SECRET / SMOKE_WEBHOOK_BENEFICIARY  (facultatif) teste un webhook signé
import crypto from 'node:crypto';

const base = (process.env.BASE_URL || '').replace(/\/+$/, '');
if (!base) { console.error('BASE_URL manquant'); process.exit(2); }
let failed = 0, passed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log(`  ✔ ${name}`); }
  else { failed += 1; console.log(`  ✘ ${name} ${detail}`); }
};
const call = async (path, init = {}) => {
  const res = await fetch(base + path, { ...init, signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* non JSON */ }
  return { status: res.status, headers: res.headers, text, json };
};
const send = (path, method, body, token, headers = {}) => call(path, {
  method,
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
  body: body === undefined ? undefined : JSON.stringify(body)
});

console.log(`Smoke test : ${base}`);

console.log('Santé et assets');
const health = await call('/api/health');
check('GET /api/health = 200 et base joignable', health.status === 200 && health.json?.status === 'ok', `(${health.status} ${health.text.slice(0, 80)})`);
check('API : Cache-Control no-store', (health.headers.get('cache-control') || '').includes('no-store'));
const home = await call('/');
check('GET / sert l’interface', home.status === 200 && home.text.includes('SMART MANAGER'));
check('Assets : Content-Security-Policy présente', (home.headers.get('content-security-policy') || '').includes("default-src 'self'"));
check('Assets : X-Frame-Options DENY', (home.headers.get('x-frame-options') || '').toUpperCase() === 'DENY');
check('Assets : noindex', (home.headers.get('x-robots-tag') || '').includes('noindex'));

console.log('Routes privées sans authentification');
for (const p of ['/api/me', '/api/orders', '/api/payments', '/api/customers', '/api/users', '/api/activity', '/api/sms', '/api/dashboard', '/api/deliveries']) {
  const r = await call(p);
  check(`${p} refusé sans jeton (401)`, r.status === 401, `(${r.status})`);
}
const badLogin = await send('/api/auth/login', 'POST', { identifier: 'inconnu@example.invalid', password: 'mauvais-mot-de-passe' });
check('Connexion avec identifiants invalides = 401', badLogin.status === 401, `(${badLogin.status})`);

const id = process.env.SMOKE_ADMIN_IDENTIFIER, pw = process.env.SMOKE_ADMIN_PASSWORD;
let token = null;
if (id && pw) {
  console.log('Authentification directeur');
  const login = await send('/api/auth/login', 'POST', { identifier: id, password: pw });
  check('Connexion directeur = 200 avec jeton', login.status === 200 && Boolean(login.json?.token), `(${login.status})`);
  token = login.json?.token;
  check('Réponse de connexion sans password_hash', !login.text.includes('password_hash'));
  if (token) {
    const me = await send('/api/me', 'GET', undefined, token);
    check('GET /api/me = DIRECTOR', me.status === 200 && me.json?.user?.role === 'DIRECTOR');
    for (const p of ['/api/orders', '/api/payments', '/api/customers', '/api/users', '/api/activity', '/api/sms', '/api/dashboard', '/api/deliveries']) {
      const r = await send(p, 'GET', undefined, token);
      check(`${p} = 200 pour le directeur`, r.status === 200, `(${r.status})`);
    }
    const badId = await send('/api/orders/pas-un-uuid', 'GET', undefined, token);
    check('UUID invalide = 400 (pas de blocage ni de 500)', badId.status === 400, `(${badId.status})`);
    const badJson = await call('/api/orders', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: '{oups' });
    check('JSON invalide = 400', badJson.status === 400, `(${badJson.status})`);
  }
} else {
  console.log('(connexion directeur ignorée : SMOKE_ADMIN_IDENTIFIER / SMOKE_ADMIN_PASSWORD non définis)');
}

if (process.env.SMOKE_WRITE === '1') {
  console.log('Commande boutique (écriture)');
  const key = process.env.SHOP_API_KEY;
  const idem = 'smoke-' + crypto.randomUUID();
  const order = { customer: { full_name: 'Client Test Smoke', phone: '+22890000000', city: 'Lomé', address: 'Test' }, items: [{ product_name: 'Produit test', quantity: 2, unit_price: 1500 }], delivery_fee: 500, payment_method: process.env.SMOKE_WEBHOOK_PROVIDER || 'WAVE' };
  const noKey = await send('/api/shop/orders', 'POST', order, null, { 'Idempotency-Key': idem });
  check('Commande boutique sans clé = 401', noKey.status === 401, `(${noKey.status})`);
  const created = await send('/api/shop/orders', 'POST', order, null, { 'Idempotency-Key': idem, 'X-Shop-Api-Key': key || '' });
  check('Commande boutique = 201 et total 3500', created.status === 201 && created.json?.order?.total === 3500, `(${created.status} ${created.text.slice(0, 100)})`);
  const replay = await send('/api/shop/orders', 'POST', order, null, { 'Idempotency-Key': idem, 'X-Shop-Api-Key': key || '' });
  check('Rejeu même clé = 200 idempotent, même commande', replay.status === 200 && replay.json?.idempotent_replay === true && replay.json?.order?.id === created.json?.order?.id, `(${replay.status})`);
  const conflict = await send('/api/shop/orders', 'POST', { ...order, delivery_fee: 0 }, null, { 'Idempotency-Key': idem, 'X-Shop-Api-Key': key || '' });
  check('Même clé, autre contenu = 409', conflict.status === 409, `(${conflict.status})`);

  const prov = process.env.SMOKE_WEBHOOK_PROVIDER, secret = process.env.SMOKE_WEBHOOK_SECRET, benef = process.env.SMOKE_WEBHOOK_BENEFICIARY;
  if (prov && secret && benef && created.json?.payment) {
    console.log('Webhook de paiement signé (corps brut HMAC) et caisse');
    const evt = { event_id: 'evt-' + crypto.randomUUID(), event_type: 'payment.succeeded', merchant_reference: created.json.payment.merchant_reference, transaction_reference: 'tx-' + crypto.randomUUID(), amount: 3500, currency: 'XOF', beneficiary: benef };
    const raw = JSON.stringify(evt);
    const sig = crypto.createHmac('sha256', secret).update(raw).digest('hex');
    const hook = (b, s) => call(`/api/webhooks/payments/${prov}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-sm-signature': s }, body: b });
    const bad = await hook(raw, 'a'.repeat(64));
    check('Webhook signature invalide = 401', bad.status === 401, `(${bad.status})`);
    const good = await hook(raw, sig);
    check('Webhook signature valide = 200 PROVIDER_CONFIRMED', good.status === 200 && good.json?.status === 'PROVIDER_CONFIRMED', `(${good.status} ${good.text.slice(0, 100)})`);
    const dup = await hook(raw, sig);
    check('Webhook rejoué = 200 duplicate', dup.status === 200 && dup.json?.duplicate === true, `(${dup.status})`);
    const tampered = await hook(raw.replace('3500', '1'), sig);
    check('Webhook corps modifié = 401', tampered.status === 401, `(${tampered.status})`);
    if (token) {
      const accept = await send(`/api/payments/${good.json?.payment_id}/accept`, 'POST', {}, token);
      check('Acceptation caisse = 200, commande PREPARING', accept.status === 200 && accept.json?.order_status === 'PREPARING', `(${accept.status} ${accept.text.slice(0, 100)})`);
    }
  }
}

if (process.env.SMOKE_RATE_LIMIT === '1') {
  console.log('Limitation de débit du login (10 / 15 min / isolat)');
  let last = 0;
  for (let i = 0; i < 12; i += 1) last = (await send('/api/auth/login', 'POST', { identifier: 'x@example.invalid', password: 'mauvais-mot-de-passe' })).status;
  check('Après 10 essais, la connexion répond 429', last === 429, `(dernier statut ${last})`);
}

console.log(`\nRésultat : ${passed} réussis, ${failed} échoués`);
process.exit(failed ? 1 : 0);
