'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('le point d’entrée Cloudflare utilise le handler HTTP officiel et Hyperdrive', () => {
  const worker = read('worker.mjs');
  const config = read('wrangler.toml');
  assert.match(worker, /from 'cloudflare:node'/);
  assert.match(worker, /httpServerHandler\(\{ port: 3000 \}\)/);
  assert.match(worker, /env\.HYPERDRIVE\.connectionString/);
  assert.match(config, /binding = "HYPERDRIVE"/);
  assert.match(config, /run_worker_first = \["\/api\/\*"\]/);
});

test('Express est exporté pour Workers sans lancer un second serveur Node', () => {
  const server = read('src/server.js');
  assert.match(server, /module\.exports = \{ app \}/);
  assert.match(server, /if \(process\.env\.CF_WORKER !== '1'\)/);
  assert.match(server, /app\.use\('\/api', databaseContext\)/);
});

test('les requêtes SQL Workers partagent un client Hyperdrive créé à la demande par requête', () => {
  const db = read('src/db.js');
  assert.match(db, /new Client\(\{ connectionString \}\)/);
  assert.match(db, /AsyncLocalStorage/);
  assert.match(db, /requestContext\.run\(holder/);
  assert.match(db, /holder\.client\.end\(\)/);
  assert.match(db, /holder\.get = /, 'connexion paresseuse');
});

test('worker.mjs ne lit pas Hyperdrive en portée globale (interdit par workerd)', () => {
  const worker = read('worker.mjs');
  const beforeExport = worker.slice(0, worker.indexOf('export default')).replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(beforeExport, /connectionString/);
  assert.match(worker, /workerEnv\.HYPERDRIVE\?\.connectionString/);
});

test('les scripts administratifs disposent d’un vrai pool PostgreSQL Node.js', () => {
  const db = read('src/db.js');
  const migrate = read('src/migrate.js');
  const seed = read('src/seed-admin.js');
  assert.match(db, /: new Pool\(\{ connectionString: process\.env\.DATABASE_URL \}\)/);
  assert.match(db, /if \(!isCloudflareWorker\) return pool\.query\(text, params\)/);
  assert.match(migrate, /pool\.connect\(\)/);
  assert.match(migrate, /client\.query\(sql\)/);
  assert.match(migrate, /ROLLBACK/);
  assert.match(seed, /pool\.query\(/);
});
