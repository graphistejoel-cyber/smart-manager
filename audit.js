const { query } = require('./db');
async function audit(req, action, entityType, entityId, details = {}) {
  const actor = req.user || {};
  await query(`INSERT INTO activity_logs(actor_id,actor_label,action,entity_type,entity_id,details,ip_address) VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [actor.id || null, actor.full_name || 'Système', action, entityType, entityId == null ? null : String(entityId), JSON.stringify(details), req.ip || null]);
}
module.exports = { audit };
