import { Router } from 'express';
import config from '../config.js';
import { createUser, findUserByEmail, publicUser } from '../services/store.js';
import { hashPassword, signToken, verifyPassword, requireAuth } from '../auth.js';

const router = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function roleFor(email) {
  // Role is decided by the server. `role` in the request body is ignored, so a
  // client can never self-promote (M1).
  return config.adminEmails.includes(String(email).toLowerCase()) ? 'admin' : 'fan';
}

router.post('/signup', (req, res) => {
  const { email, password, name } = req.body || {};
  if (!email || !password || !name) {
    return res.status(400).json({ error: 'validation', message: 'email, password and name are required' });
  }
  if (!EMAIL_RE.test(String(email))) {
    return res.status(400).json({ error: 'validation', message: 'invalid email address' });
  }
  if (String(password).length < 8) {
    return res.status(400).json({ error: 'validation', message: 'password must be at least 8 characters' });
  }
  if (String(name).trim().length < 2) {
    return res.status(400).json({ error: 'validation', message: 'name is too short' });
  }
  if (findUserByEmail(email)) {
    return res.status(409).json({ error: 'email_taken', message: 'An account with that email already exists' });
  }
  const user = createUser({
    email,
    passwordHash: hashPassword(String(password)),
    name: String(name),
    role: roleFor(email),
  });
  return res.status(201).json({ token: signToken(user), user });
});

router.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: 'validation', message: 'email and password are required' });
  }
  const row = findUserByEmail(email);
  if (!row || !verifyPassword(String(password), row.password_hash)) {
    return res.status(401).json({ error: 'invalid_credentials', message: 'Invalid email or password' });
  }
  const user = publicUser(row);
  return res.json({ token: signToken(user), user });
});

router.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));

export default router;
