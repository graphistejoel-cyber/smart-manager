/**
 * FLO LA BOSS SHOP -> SMART MANAGER secure bridge.
 * Deploy as a Cloudflare Worker. Keep SMART_MANAGER_SHOP_API_KEY as a secret.
 */
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
}

function corsHeaders(origin, allowedOrigin) {
  if (!allowedOrigin || origin !== allowedOrigin) return {};
  return {
    'access-control-allow-origin': allowedOrigin,
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type, idempotency-key',
    'access-control-max-age': '86400',
    'vary': 'Origin'
  };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin, env.ALLOWED_ORIGIN || '');

    if (request.method === 'OPTIONS') {
      if (!Object.keys(cors).length) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'POST') return json({ error: 'Méthode non autorisée' }, 405, cors);
    if (!env.ALLOWED_ORIGIN || origin !== env.ALLOWED_ORIGIN) return json({ error: 'Origine non autorisée' }, 403);
    if (!env.SMART_MANAGER_API_URL || !env.SMART_MANAGER_SHOP_API_KEY) {
      return json({ error: 'Passerelle non configurée' }, 503, cors);
    }

    const idempotencyKey = request.headers.get('Idempotency-Key') || '';
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) {
      return json({ error: 'Clé de commande invalide' }, 400, cors);
    }

    const declaredLength = Number(request.headers.get('content-length') || 0);
    if (declaredLength > 64 * 1024) return json({ error: 'Commande trop volumineuse' }, 413, cors);

    let rawBody;
    try {
      rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > 64 * 1024) return json({ error: 'Commande trop volumineuse' }, 413, cors);
      JSON.parse(rawBody);
    } catch {
      return json({ error: 'Corps JSON invalide' }, 400, cors);
    }

    const base = env.SMART_MANAGER_API_URL.replace(/\/+$/, '');
    let upstream;
    try {
      upstream = await fetch(`${base}/api/shop/orders`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-shop-api-key': env.SMART_MANAGER_SHOP_API_KEY,
          'idempotency-key': idempotencyKey
        },
        body: rawBody,
        redirect: 'manual'
      });
    } catch {
      return json({ error: 'SMART MANAGER est temporairement injoignable' }, 502, cors);
    }

    const responseText = await upstream.text();
    let payload;
    try { payload = JSON.parse(responseText); }
    catch { payload = { error: 'Réponse invalide du serveur SMART MANAGER' }; }
    return json(payload, upstream.status, cors);
  }
};
