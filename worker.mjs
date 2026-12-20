import { env } from 'cloudflare:workers';
import { httpServerHandler } from 'cloudflare:node';

// Variables et secrets Worker de type texte -> process.env, pour le code serveur existant.
// Ils restent des bindings serveur et ne sont jamais envoyés au navigateur.
// (Les bindings objets HYPERDRIVE et ASSETS sont ignorés ici.)
process.env.CF_WORKER = '1';
for (const [key, value] of Object.entries(env)) {
  if (typeof value === 'string') process.env[key] = value;
}

const { app } = await import('./src/server.js');
app.listen(3000);
const expressHandler = httpServerHandler({ port: 3000 });

// IMPORTANT : le runtime interdit de lire env.HYPERDRIVE.connectionString en portée
// globale (opération asynchrone / aléatoire interdite). Cette lecture est donc faite
// dans le gestionnaire de requête, avant de déléguer à Express.
export default {
  async fetch(request, workerEnv, ctx) {
    const connectionString = workerEnv.HYPERDRIVE?.connectionString;
    if (!connectionString) {
      return new Response(JSON.stringify({ error: 'Binding Hyperdrive HYPERDRIVE manquant' }), {
        status: 503,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
      });
    }
    if (process.env.DATABASE_URL !== connectionString) process.env.DATABASE_URL = connectionString;
    return expressHandler.fetch(request, workerEnv, ctx);
  }
};
