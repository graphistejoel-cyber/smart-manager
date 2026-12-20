const { query } = require('./db');

function formatXof(value) { return new Intl.NumberFormat('fr-FR').format(Number(value || 0)) + ' FCFA'; }
function messageFor(event, order) {
  const name = order.customer_name || 'Client';
  const ref = order.order_number;
  const total = formatXof(order.total);
  if (event === 'PAYMENT_ACCEPTED') return `Bonjour ${name}, votre paiement de ${total} pour la commande ${ref} est accepté. Votre commande est en préparation. FLO LA BOSS`;
  if (event === 'OUT_FOR_DELIVERY') return `Bonjour ${name}, votre commande ${ref} est en cours de livraison. Merci de rester joignable. FLO LA BOSS`;
  if (event === 'DELIVERED') return `Bonjour ${name}, votre commande ${ref} est indiquée comme livrée. Merci pour votre confiance. FLO LA BOSS`;
  return `Bonjour ${name}, le statut de votre commande ${ref} a été mis à jour. FLO LA BOSS`;
}

async function sendSms(log) {
  const endpoint = process.env.SMS_API_URL;
  const token = process.env.SMS_API_TOKEN;
  if (!endpoint || !token) {
    await query("UPDATE sms_logs SET status='NOT_CONFIGURED', error='Fournisseur SMS non configuré' WHERE id=$1", [log.id]);
    return { status: 'NOT_CONFIGURED' };
  }
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ to: log.phone, message: log.message, sender: process.env.SMS_SENDER || 'FLO LA BOSS' }),
      signal: AbortSignal.timeout(15000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.message || `Fournisseur SMS : HTTP ${response.status}`);
    await query("UPDATE sms_logs SET status='SENT', provider=$2, provider_message_id=$3, sent_at=now(), error=NULL WHERE id=$1", [log.id, process.env.SMS_PROVIDER_NAME || 'HTTP_API', data.message_id || data.id || null]);
    return { status: 'SENT' };
  } catch (error) {
    await query("UPDATE sms_logs SET status='FAILED', error=$2 WHERE id=$1", [log.id, String(error.message).slice(0, 500)]);
    return { status: 'FAILED', error: error.message };
  }
}

async function queueOrderSms(orderId, event) {
  const result = await query(`SELECT o.id,o.order_number,o.total,c.full_name customer_name,c.phone
    FROM orders o LEFT JOIN customers c ON c.id=o.customer_id WHERE o.id=$1`, [orderId]);
  if (!result.rowCount || !result.rows[0].phone) return { status: 'SKIPPED', reason: 'Téléphone client absent' };
  const order = result.rows[0];
  const key = `${orderId}:${event}`;
  const inserted = await query(`INSERT INTO sms_logs(order_id,phone,message,status,event_key)
    VALUES($1,$2,$3,'QUEUED',$4) ON CONFLICT(event_key) DO NOTHING RETURNING *`, [orderId, order.phone, messageFor(event, order), key]);
  if (!inserted.rowCount) return { status: 'ALREADY_QUEUED' };
  return sendSms(inserted.rows[0]);
}

module.exports = { queueOrderSms, sendSms };
