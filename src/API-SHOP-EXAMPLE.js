'use strict';
const { randomUUID } = require('node:crypto');

// Exemple côté serveur uniquement. Ne jamais placer SHOP_API_KEY dans le navigateur.
// Générer une clé une fois par tentative de commande et la conserver jusqu'à obtention
// d'une réponse définitive. En cas de timeout, réutiliser exactement la même clé.
async function sendShopOrder(orderPayload, idempotencyKey = randomUUID()) {
  const response = await fetch(process.env.SMART_MANAGER_API_URL + '/api/shop/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shop-Api-Key': process.env.SMART_MANAGER_SHOP_API_KEY,
      'Idempotency-Key': idempotencyKey
    },
    body: JSON.stringify(orderPayload)
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || `SMART MANAGER API: ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return { ...data, idempotencyKey };
}

module.exports = { sendShopOrder };
