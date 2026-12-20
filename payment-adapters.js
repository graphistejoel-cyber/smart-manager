'use strict';

const crypto = require('node:crypto');

const PROVIDERS = Object.freeze([
  'VISA', 'MASTERCARD', 'PAYPAL', 'APPLE_PAY', 'MOOV_MONEY',
  'T_MONEY', 'FLOOZ', 'AIRTEL_TIGO', 'WAVE', 'WESTERN_UNION'
]);

function normalizeProvider(value) {
  const key = String(value || '').trim().toUpperCase().replace(/[\s/-]+/g, '_');
  const aliases = { TMONEY: 'T_MONEY', APPLEPAY: 'APPLE_PAY' };
  return aliases[key] || key;
}

function envKey(prefix, provider) {
  return `${prefix}_${normalizeProvider(provider)}`;
}

function getProviderConfig(provider, env = process.env) {
  const key = normalizeProvider(provider);
  if (!PROVIDERS.includes(key)) throw new Error('Prestataire non pris en charge');
  return {
    provider: key,
    secret: env[envKey('PAYMENT_WEBHOOK_SECRET', key)] || '',
    beneficiary: env[envKey('PAYMENT_BENEFICIARY', key)] || ''
  };
}

function verifySignature(rawBody, suppliedSignature, secret) {
  if (!Buffer.isBuffer(rawBody) || !suppliedSignature || !secret) return false;
  const supplied = String(suppliedSignature).replace(/^sha256=/i, '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(supplied)) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(supplied, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseWebhook(rawBody) {
  let event;
  try { event = JSON.parse(rawBody.toString('utf8')); }
  catch { throw new Error('Corps JSON invalide'); }
  const required = ['event_id', 'event_type', 'merchant_reference', 'transaction_reference', 'amount', 'currency', 'beneficiary'];
  for (const field of required) {
    if (event[field] === undefined || event[field] === null || event[field] === '') {
      throw new Error(`Champ webhook manquant : ${field}`);
    }
  }
  if (!['payment.succeeded', 'payment.failed', 'payment.refunded'].includes(event.event_type)) {
    throw new Error('Type d’événement non pris en charge');
  }
  if (!Number.isSafeInteger(event.amount) || event.amount < 0) throw new Error('Montant webhook invalide');
  if (!/^[A-Z]{3}$/.test(String(event.currency))) throw new Error('Devise webhook invalide');
  if (String(event.event_id).length > 180 || String(event.transaction_reference).length > 180 || String(event.merchant_reference).length > 180) {
    throw new Error('Référence webhook trop longue');
  }
  return event;
}

module.exports = { PROVIDERS, normalizeProvider, getProviderConfig, verifySignature, parseWebhook };
