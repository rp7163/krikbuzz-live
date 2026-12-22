import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import config from './config.js';
import { findUserById } from './services/store.js';

export const hashPassword = (pw) => bcrypt.hashSync(pw, 10);
export const verifyPassword = (pw, hash) => bcrypt.compareSync(pw, hash);

export function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role, email: user.email }, config.jwtSecret, {
    expiresIn: config.jwtTtl,
  });
}

export function verifyToken(token) {
  try {
    return jwt.verify(token, config.jwtSecret);
  } catch {
    return null;
  }
}

function bearer(req) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) return null;
  return token.trim();
}

/** Attaches req.user when a valid Bearer token is present. Never rejects. */
export function optionalAuth(req, _res, next) {
  const token = bearer(req);
  if (token) {
    const payload = verifyToken(token);
    if (payload?.sub) {
      const user = findUserById(payload.sub);
      if (user) req.user = user;
    }
  }
  next();
}

/** 401 unless a valid token is present (roles are read from the DB, not the token). */
export function requireAuth(req, res, next) {
  const token = bearer(req);
  const payload = token && verifyToken(token);
  if (!payload?.sub) {
    return res.status(401).json({ error: 'unauthorized', message: 'A valid Bearer token is required' });
  }
  const user = findUserById(payload.sub);
  if (!user) return res.status(401).json({ error: 'unauthorized', message: 'User no longer exists' });
  req.user = user; // role comes from storage => server-side enforcement (M1)
  next();
}

export function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'forbidden', message: 'Admin role required' });
    }
    next();
  });
}

export default { hashPassword, verifyPassword, signToken, verifyToken, requireAuth, requireAdmin, optionalAuth };
