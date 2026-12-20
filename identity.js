function normalizeStaffPhone(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const normalized = String(value).trim().replace(/[\s().-]/g, '');
  if (!/^\+?\d{8,15}$/.test(normalized)) {
    const error = new Error('Numéro de téléphone invalide (8 à 15 chiffres, indicatif international facultatif)');
    error.code = 'INVALID_PHONE';
    throw error;
  }
  return normalized;
}

module.exports = { normalizeStaffPhone };
