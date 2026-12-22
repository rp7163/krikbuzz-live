import config from './config.js';
import { createUser, findUserByEmail } from './services/store.js';
import { hashPassword } from './auth.js';

/** Bootstrap an admin account so roles are demoable without a manual SQL edit. */
export function seedAdmin() {
  const email = config.adminEmails[0];
  if (!email || findUserByEmail(email)) return null;
  const password = process.env.ADMIN_PASSWORD || 'krikbuzz-admin';
  try {
    const user = createUser({
      email,
      passwordHash: hashPassword(password),
      name: 'Krikbuzz Admin',
      role: 'admin',
    });
    console.log(`[auth] seeded admin ${email}`);
    return user;
  } catch (err) {
    // Two instances booting at once can race here; the loser just moves on.
    if (String(err.message).includes('UNIQUE')) return null;
    throw err;
  }
}

export default seedAdmin;
