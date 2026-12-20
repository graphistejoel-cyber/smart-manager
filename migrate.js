require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { pool } = require('./db');

// Applique db/schema.sql. Le script est transactionnel (BEGIN ... COMMIT) : en cas d'erreur,
// aucune modification n'est conservée. Ne supprime jamais de données.
(async () => {
  const client = await pool.connect();
  try {
    const sql = fs.readFileSync(path.join(__dirname, '../db/schema.sql'), 'utf8');
    await client.query(sql);
    console.log('Schéma SMART MANAGER installé.');
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch { /* session déjà fermée */ }
    console.error('ÉCHEC — aucune modification conservée :', e.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
})();
