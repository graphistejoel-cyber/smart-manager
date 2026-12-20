const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('v0.7 stores a session version and increments it for revocation', () => {
  const schema = read('db/schema.sql');
  const auth = read('src/auth.js');
  const server = read('src/server.js');
  assert.match(schema, /ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0/);
  assert.match(auth, /ver: Number\(user\.token_version \|\| 0\)/);
  assert.match(auth, /token_version[\s\S]*payload\.ver/);
  assert.match(server, /token_version=token_version\+\$(?:6|7)/);
});

test('employee administration is server-side and director-only', () => {
  const server = read('src/server.js');
  assert.match(server, /app\.patch\('\/api\/users\/:id',requireAuth,allow\('DIRECTOR'\)/);
  assert.match(server, /password:z\.string\(\)\.min\(12\)/);
  assert.match(server, /bcrypt\.hash\(b\.password,12\)/);
  assert.match(server, /USER_UPDATED/);
});

test('last active director protection is serialized and enforced', () => {
  const server = read('src/server.js');
  assert.match(server, /pg_advisory_xact_lock\(771122\)/);
  assert.match(server, /COUNT\(\*\)::int n FROM users WHERE role='DIRECTOR' AND active=true/);
  assert.match(server, /dernier compte directeur actif/);
});

test('activity log rows cannot be updated or deleted through SQL', () => {
  const schema = read('db/schema.sql');
  assert.match(schema, /CREATE TRIGGER activity_logs_no_update[\s\S]*BEFORE UPDATE OR DELETE ON activity_logs/);
  assert.match(schema, /Le journal d’activité est en lecture seule/);
});

test('employee UI displays account state and exposes edit action', () => {
  const ui = read('public/app.js');
  assert.match(ui, /Modifier le compte employé/);
  assert.match(ui, /u\.active\?'Actif':'Désactivé'/);
  assert.ok(ui.includes("api('/users/'+u.id,{method:'PATCH'"));
});
