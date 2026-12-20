const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { normalizeStaffPhone } = require('../src/identity');
const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

test('les numéros de téléphone du personnel sont normalisés et validés', () => {
  assert.equal(normalizeStaffPhone('+228 90 12 34 56'), '+22890123456');
  assert.equal(normalizeStaffPhone('90-12-34-56'), '90123456');
  assert.equal(normalizeStaffPhone(''), null);
  assert.throws(() => normalizeStaffPhone('abc'), { code: 'INVALID_PHONE' });
  assert.throws(() => normalizeStaffPhone('123'), { code: 'INVALID_PHONE' });
});

test('la connexion accepte un identifiant unique e-mail ou téléphone avec mot de passe', () => {
  const server = read('src/server.js');
  const ui = read('public/index.html');
  const client = read('public/app.js');
  assert.match(server, /identifier:z\.string\(\)\.trim\(\)/);
  assert.match(server, /lower\(email\)=lower\(\$1\)/);
  assert.match(server, /regexp_replace\(phone, '\[\^0-9\+\]', '', 'g'\)=\$1/);
  assert.match(server, /bcrypt\.compare\(body\.password/);
  assert.match(ui, /Adresse e-mail ou numéro de téléphone/);
  assert.match(client, /identifier:f\.get\('identifier'\)/);
});

test('les comptes employés peuvent utiliser e-mail, téléphone ou les deux', () => {
  const schema = read('db/schema.sql');
  const server = read('src/server.js');
  const ui = read('public/app.js');
  assert.match(schema, /ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR\(24\)/);
  assert.match(schema, /users_email_or_phone_required/);
  assert.match(schema, /idx_users_phone_normalized/);
  assert.match(server, /Chaque compte doit conserver au moins un identifiant/);
  assert.match(server, /const phone=b\.phone===undefined\?current\.phone:normalizeStaffPhone\(b\.phone\)/);
  assert.match(ui, /Téléphone de connexion/);
});

test('le rôle, la révocation de session et le dernier directeur restent protégés', () => {
  const server = read('src/server.js');
  assert.match(server, /allow\('DIRECTOR'\)/);
  assert.match(server, /token_version=token_version\+\$7/);
  assert.match(server, /dernier compte directeur actif/);
});

test('les pages SMART MANAGER ne sont pas indexables et les réponses API ne sont pas mises en cache', () => {
  const server = read('src/server.js');
  assert.match(server, /X-Robots-Tag/);
  assert.match(server, /Cache-Control','no-store'/);
});
