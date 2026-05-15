const jwt = require('jsonwebtoken');
require('dotenv').config();

function authMiddleware(req, res, next) {
  const cookieToken = req.cookies?.token;
  const authHeader = req.headers.authorization;
  const headerToken = authHeader && authHeader.startsWith('Bearer ')
    ? authHeader.split(' ')[1]
    : undefined;

  const token = cookieToken || headerToken;

  if (!token) {
    console.warn('[authMiddleware] No token found in cookie or Authorization header');
    return res.status(401).json({ error: 'Authorization token missing or malformed' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    if (process.env.NODE_ENV !== 'production') {
      console.log('[authMiddleware] Authenticated user', { userId: decoded.userId, role: decoded.role });
    }
    req.user = decoded; 
    next();
  } catch (err) {
    console.error('[authMiddleware] Token verification failed:', err && err.message);
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

module.exports = authMiddleware;
