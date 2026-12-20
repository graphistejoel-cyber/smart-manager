'use strict';

const { Client, Pool } = require('pg');
const { AsyncLocalStorage } = require('node:async_hooks');
const requestContext = new AsyncLocalStorage();
const isCloudflareWorker = process.env.CF_WORKER === '1';

// Sur Cloudflare Workers, Hyperdrive gère le pool de connexions : un Client pg
// est créé PAR REQUÊTE HTTP, de façon paresseuse (uniquement à la première
// requête SQL), puis fermé à la fin de la réponse. Une requête rejetée avant
// tout accès base (limitation de débit, JSON invalide…) n'ouvre donc aucune
// connexion PostgreSQL.
// En Node.js local (développement, migrations, seed admin, tests), un vrai
// pg.Pool est utilisé.
function currentHolder() {
  const holder = requestContext.getStore();
  if (!holder) throw new Error('Requête SQL hors contexte HTTP SMART MANAGER');
  return holder;
}

const pool = isCloudflareWorker
  ? {
      async connect() {
        const client = await currentHolder().get();
        return {
          query: client.query.bind(client),
          release() { /* Le client est fermé à la fin de la réponse HTTP. */ }
        };
      },
      async query(text, params = []) {
        const client = await currentHolder().get();
        return client.query(text, params);
      },
      async end() { /* Hyperdrive gère le pool sous-jacent. */ }
    }
  : new Pool({ connectionString: process.env.DATABASE_URL });

async function databaseContext(req, res, next) {
  if (!isCloudflareWorker) return next();

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return next(new Error('DATABASE_URL / Hyperdrive non configuré'));

  const holder = { client: null, pending: null };
  holder.get = () => {
    if (holder.client) return Promise.resolve(holder.client);
    if (!holder.pending) {
      const client = new Client({ connectionString });
      holder.pending = client.connect().then(
        () => { holder.client = client; return client; },
        async (error) => {
          holder.pending = null;
          try { await client.end(); } catch { /* Ignore le nettoyage après échec de connexion. */ }
          throw error;
        }
      );
    }
    return holder.pending;
  };

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    if (holder.client) {
      holder.client.end().catch((error) => console.error('Fermeture PostgreSQL:', error.message));
    }
  };
  res.once('finish', close);
  res.once('close', close);
  requestContext.run(holder, () => next());
}

async function query(text, params = []) {
  if (!isCloudflareWorker) return pool.query(text, params);
  const client = await currentHolder().get();
  return client.query(text, params);
}

module.exports = { query, pool, databaseContext };
