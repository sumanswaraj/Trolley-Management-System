import { randomBytes } from 'node:crypto';
import { fail } from '../errors.mjs';
import { requiredText, integer, passwordValue } from '../validation.mjs';
import {
  createPassword,
  verifyPassword,
  tokenHash,
  requireRole,
  USER_ROLES,
} from '../security.mjs';

export async function accountService(repository, initialAdminPassword) {
  if (!(await repository.firstUser())) {
    if (
      typeof initialAdminPassword !== 'string' ||
      initialAdminPassword.length < 12 ||
      initialAdminPassword.length > 256
    ) {
      throw new Error('Set ADMIN_PASSWORD to at least 12 characters for first startup.');
    }
    const password = createPassword(initialAdminPassword);
    await repository.insertUser('admin', 'Administrator', 'Admin', password.salt, password.hash);
  }
  // Bounded, process-local throttling. A shared limiter is needed for multiple nodes.
  const attempts = new Map();
  return {
    async login(input, address) {
      const username = requiredText(input.username, 'username');
      const password = passwordValue(input.password);
      const now = Date.now();
      let attempt = attempts.get(address);
      if (!attempt || attempt.until < now) {
        if (attempts.size >= 10000) {
          for (const [key, value] of attempts) if (value.until < now) attempts.delete(key);
          if (attempts.size >= 10000) fail(429, 'Login service busy. Try again later');
        }
        attempt = { count: 0, until: now + 15 * 60 * 1000 };
        attempts.set(address, attempt);
      }
      if (attempt.count >= 10) fail(429, 'Too many attempts. Try again in 15 minutes');
      attempt.count += 1;
      const user = await repository.loginUser(username);
      if (!verifyPassword(password, user)) fail(401, 'Invalid username or password');
      attempt.count = 0;
      const token = randomBytes(32).toString('hex');
      await repository.expireSessions(now);
      await repository.insertSession(tokenHash(token), user.id, now + 8 * 60 * 60 * 1000);
      await repository.audit(user, 'Signed in', username, {});
      return { token, user: { id: user.id, name: user.name, role: user.role } };
    },
    async authenticate(cookieHeader = '') {
      const token = cookieHeader
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith('session='))
        ?.slice(8);
      const user = token && (await repository.sessionUser(tokenHash(token), Date.now()));
      if (!user) fail(401, 'Sign in required');
      return { user, token };
    },
    async logout(user, token) {
      await repository.deleteSession(tokenHash(token));
      await repository.audit(user, 'Signed out', user.username, {});
    },
    async create(user, input) {
      requireRole(user, ['Admin']);
      const username = requiredText(input.username, 'username');
      const name = requiredText(input.name, 'name');
      const password = passwordValue(input.password);
      if (password.length < 12 || !USER_ROLES.includes(input.role))
        fail(400, 'Use a 12-character password and a valid role');
      if (input.role === 'Admin' && input.confirmAdmin !== true)
        fail(400, 'Confirm administrator access before creating this account');
      const secret = createPassword(password);
      await repository.transaction(async () => {
        await repository.insertUser(username, name, input.role, secret.salt, secret.hash);
        await repository.audit(user, 'User created', username, { role: input.role });
      });
    },
    async list(user) {
      requireRole(user, ['Admin']);
      return await repository.users();
    },
    async deactivate(user, input) {
      requireRole(user, ['Admin']);
      const id = integer(input.id, 'user ID');
      if (id === user.id) fail(400, 'You cannot deactivate your own account');
      await repository.transaction(async () => {
        const target = await repository.user(id);
        if (!target) fail(404, 'User not found');
        await repository.disableUser(id);
        await repository.revokeSessions(id);
        await repository.audit(user, 'User deactivated', target.username, {});
      });
    },
  };
}
