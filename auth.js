const jwt = require('jsonwebtoken');
const { query } = require('./db');

const MIN_SECRET_LENGTH = 32;

function jwtSecret() {
  const secret = process.env.JWT_SECRET || '';
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`JWT_SECRET absent ou trop court (${MIN_SECRET_LENGTH} caractères minimum)`);
  }
  return secret;
}

function isAuthConfigured() {
  return (process.env.JWT_SECRET || '').length >= MIN_SECRET_LENGTH;
}

function sign(user) {
  return jwt.sign(
    { sub: user.id, ver: Number(user.token_version || 0) },
    jwtSecret(),
    { algorithm: 'HS256', expiresIn: process.env.JWT_EXPIRES_IN || '8h' }
  );
}

async function requireAuth(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Authentification requise' });
  let payload;
  try {
    payload = jwt.verify(token, jwtSecret(), { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ error: 'Session invalide ou expirée' });
  }
  // Une erreur base de données n'est PAS une session invalide : elle est
  // propagée (500/503) pour ne pas déconnecter les utilisateurs lors d'une panne.
  const result = await query(
    'SELECT id,full_name,email,phone,role,active,token_version FROM users WHERE id=$1',
    [payload.sub]
  ).catch((error) => {
    if (error && error.code === '22P02') return { rowCount: 0, rows: [] };
    throw error;
  });
  if (!result.rowCount || !result.rows[0].active ||
      Number(result.rows[0].token_version || 0) !== Number(payload.ver || 0)) {
    return res.status(401).json({ error: 'Session révoquée, compte inactif ou introuvable' });
  }
  req.user = result.rows[0];
  next();
}

function allow(...roles) {
  return (req, res, next) => roles.includes(req.user.role)
    ? next()
    : res.status(403).json({ error: 'Permission insuffisante' });
}

module.exports = { sign, requireAuth, allow, isAuthConfigured, MIN_SECRET_LENGTH };
