const crypto = require('crypto');

function configuredVehicleToken() {
  return String(process.env.VEHICLE_API_TOKEN || '').trim();
}

function timingSafeEqualStrings(a, b) {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** Tracker: `Authorization: Bearer <VEHICLE_API_TOKEN>`. Not a user login. */
function requireVehicleToken(req, res, next) {
  const configured = configuredVehicleToken();
  const header = String(req.headers.authorization || '');
  const provided = header.startsWith('Bearer ') ? header.slice(7).trim() : '';

  if (!configured) {
    return res.status(503).json({ error: 'VEHICLE_API_TOKEN is not configured on the server' });
  }
  if (!provided || !timingSafeEqualStrings(provided, configured)) {
    return res.status(401).json({ error: 'Invalid or missing vehicle token' });
  }
  return next();
}

module.exports = { requireVehicleToken, configuredVehicleToken };
