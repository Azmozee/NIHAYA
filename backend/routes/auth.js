// ============================================================================
// FILE: backend/routes/auth.js
// WHAT IT DOES:
//   Handles all Admin login & account recovery endpoints:
//   - POST /api/auth/login            -> Checks password, enforces lockout, sets cookie
//   - GET  /api/auth/me               -> Returns currently logged-in admin + CSRF token
//   - POST /api/auth/logout           -> Deletes session from SQLite and clears cookie
//   - POST /api/auth/forgot-password  -> Emails a 15-minute password reset link
//   - POST /api/auth/forgot-username  -> Emails the admin their username
//   - POST /api/auth/reset-password   -> Resets password using the emailed token
//
// SEARCH TAGS:
//   [SEARCH: ROUTE-LOGIN]     [SEARCH: ROUTE-LOGOUT]    [SEARCH: ROUTE-AUTH-ME]
//   [SEARCH: ROUTE-FORGOT-PW] [SEARCH: ROUTE-RESET-PW]
// ============================================================================

'use strict';

const crypto = require('node:crypto');
const {
  db,
  HttpError,
  hashPassword,
  verifyPassword,
  safeEqual,
  hashToken,
  runInTransaction,
  serializeAdmin,
} = require('../db');
const {
  SESSION_TTL_HOURS,
  MAX_FAILED_LOGINS,
  LOCKOUT_MINUTES,
  checkRateLimit,
  getClientIp,
  getPublicBaseUrl,
  verifyTrustedOrigin,
  buildSessionCookie,
  buildClearSessionCookie,
  authenticateAdmin,
  requireAdmin,
  createAdminSession,
  sendJson,
  readJsonBody,
  cleanText,
  cleanEmail,
} = require('../helpers');
const { sendPasswordResetEmail, sendUsernameReminderEmail } = require('../mailer');

async function handleAuthRoutes(req, res, method, pathname) {
  // --------------------------------------------------------------------------
  // [SEARCH: ROUTE-LOGIN] POST /api/auth/login
  // Verifies username/email + password, locks account after 5 failed tries,
  // creates a session in SQLite, and sets an HttpOnly login cookie.
  // --------------------------------------------------------------------------
  if (method === 'POST' && pathname === '/api/auth/login') {
    verifyTrustedOrigin(req);

    // Rate limit: max 15 attempts per IP every 15 minutes
    const limit = checkRateLimit(`login:ip:${getClientIp(req)}`, 15, 15 * 60 * 1000);
    if (!limit.allowed) {
      sendJson(
        req,
        res,
        429,
        { message: 'Too many login attempts. Please wait and try again.' },
        { 'Retry-After': String(limit.retryAfterSec) }
      );
      return true;
    }

    const body = await readJsonBody(req);
    const identifier = cleanText(body.identifier ?? body.email ?? body.username, 160, 'Username or email', {
      required: true,
    });
    const password = String(body.password ?? '');
    const remember = Boolean(body.remember);

    if (!password || password.length > 200) {
      throw new HttpError(400, 'Please enter your password.');
    }

    const adminRow = db
      .prepare('SELECT * FROM admins WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)')
      .get(identifier, identifier);

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    // Reject if the account is currently in a 15-minute lockout
    if (adminRow && adminRow.locked_until && adminRow.locked_until > nowIso) {
      const retrySec = Math.max(1, Math.ceil((new Date(adminRow.locked_until).getTime() - nowMs) / 1000));
      sendJson(
        req,
        res,
        429,
        { message: 'Account temporarily locked after repeated failed login attempts. Try again later.' },
        { 'Retry-After': String(retrySec) }
      );
      return true;
    }

    const check = adminRow ? verifyPassword(password, adminRow.password_hash) : { valid: false, needsRehash: false };

    if (!adminRow || !check.valid) {
      if (adminRow) {
        const nextAttempts = (Number(adminRow.failed_login_attempts) || 0) + 1;
        const lockedUntil =
          nextAttempts >= MAX_FAILED_LOGINS
            ? new Date(nowMs + LOCKOUT_MINUTES * 60 * 1000).toISOString()
            : null;
        db.prepare('UPDATE admins SET failed_login_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?').run(
          nextAttempts,
          lockedUntil,
          nowIso,
          adminRow.id
        );
      }
      // Small delay slows down password guessing
      await new Promise((resolve) => setTimeout(resolve, 350));
      sendJson(req, res, 401, { message: 'Invalid username/email or password.' });
      return true;
    }

    // Login succeeded: reset failed counter and upgrade legacy scrypt hash if needed
    const nextHash = check.needsRehash ? hashPassword(password) : adminRow.password_hash;
    db.prepare(
      'UPDATE admins SET failed_login_attempts = 0, locked_until = NULL, password_hash = ?, updated_at = ? WHERE id = ?'
    ).run(nextHash, nowIso, adminRow.id);

    // Replace any old session from this browser so session fixation cannot happen
    const oldSession = authenticateAdmin(req);
    if (oldSession) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(oldSession.tokenHash);
    }

    const { rawSid, csrfToken, expiresAt } = createAdminSession(adminRow.id);
    const cookieMaxAge = remember ? SESSION_TTL_HOURS * 3600 : null;

    sendJson(
      req,
      res,
      200,
      {
        authenticated: true,
        expiresAt,
        csrfToken,
        user: serializeAdmin(adminRow),
      },
      { 'Set-Cookie': buildSessionCookie(req, rawSid, { maxAgeSeconds: cookieMaxAge }) }
    );
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ROUTE-AUTH-ME] GET /api/auth/me
  // Called when any admin page loads to check if the cookie is still valid.
  // --------------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/auth/me') {
    const auth = requireAdmin(req, res, { requireCsrf: false });
    if (!auth) return true;
    sendJson(req, res, 200, {
      authenticated: true,
      csrfToken: auth.csrfToken,
      user: auth.admin,
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ROUTE-LOGOUT] POST /api/auth/logout
  // Removes the admin session from SQLite and tells the browser to clear the cookie.
  // --------------------------------------------------------------------------
  if (method === 'POST' && pathname === '/api/auth/logout') {
    verifyTrustedOrigin(req);
    const auth = authenticateAdmin(req);
    if (auth) {
      const headerCsrf = String(req.headers['x-csrf-token'] || '');
      if (!safeEqual(headerCsrf, auth.csrfToken)) {
        sendJson(req, res, 403, { message: 'Invalid CSRF token.' });
        return true;
      }
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(auth.tokenHash);
    }
    sendJson(req, res, 200, { ok: true }, { 'Set-Cookie': buildClearSessionCookie(req) });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ROUTE-FORGOT-PW] POST /api/auth/forgot-password
  // Creates a one-time 15-minute reset token and emails the reset link.
  // Always returns the same message so attackers cannot guess valid emails.
  // --------------------------------------------------------------------------
  if (method === 'POST' && pathname === '/api/auth/forgot-password') {
    verifyTrustedOrigin(req);
    const limit = checkRateLimit(`forgot-pw:${getClientIp(req)}`, 5, 15 * 60 * 1000);
    if (!limit.allowed) {
      sendJson(
        req,
        res,
        429,
        { message: 'Too many recovery requests. Please wait and try again.' },
        { 'Retry-After': String(limit.retryAfterSec) }
      );
      return true;
    }

    const body = await readJsonBody(req);
    const email = cleanEmail(body.email, { required: true });
    const adminRow = db.prepare('SELECT id, full_name, email FROM admins WHERE LOWER(email) = LOWER(?)').get(email);

    if (adminRow) {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresMinutes = 15;
      const expiresAt = new Date(nowMs + expiresMinutes * 60 * 1000).toISOString();
      const rawToken = crypto.randomBytes(32).toString('hex');

      db.prepare('DELETE FROM password_reset_tokens WHERE expires_at <= ? OR (admin_id = ? AND used_at IS NULL)').run(
        nowIso,
        adminRow.id
      );
      db.prepare(
        'INSERT INTO password_reset_tokens (token_hash, admin_id, expires_at, used_at, created_at) VALUES (?, ?, ?, NULL, ?)'
      ).run(hashToken(rawToken), adminRow.id, expiresAt, nowIso);

      const resetUrl = `${getPublicBaseUrl(req)}/admin/reset-password.html?token=${encodeURIComponent(rawToken)}`;
      sendPasswordResetEmail({ to: adminRow.email, fullName: adminRow.full_name, resetUrl, expiresMinutes }).catch(
        (err) => console.error('[NIHAYA Mail] Password reset email failed:', err?.message || err)
      );
    }

    sendJson(req, res, 200, {
      ok: true,
      message: 'If an admin account is linked to that email, a password reset link has been sent.',
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ROUTE-FORGOT-USER] POST /api/auth/forgot-username
  // Emails the admin's login username if the email matches an account.
  // --------------------------------------------------------------------------
  if (method === 'POST' && pathname === '/api/auth/forgot-username') {
    verifyTrustedOrigin(req);
    const limit = checkRateLimit(`forgot-user:${getClientIp(req)}`, 5, 15 * 60 * 1000);
    if (!limit.allowed) {
      sendJson(
        req,
        res,
        429,
        { message: 'Too many recovery requests. Please wait and try again.' },
        { 'Retry-After': String(limit.retryAfterSec) }
      );
      return true;
    }

    const body = await readJsonBody(req);
    const email = cleanEmail(body.email, { required: true });
    const adminRow = db
      .prepare('SELECT id, full_name, username, email FROM admins WHERE LOWER(email) = LOWER(?)')
      .get(email);

    if (adminRow) {
      const loginUrl = `${getPublicBaseUrl(req)}/admin/login.html`;
      sendUsernameReminderEmail({
        to: adminRow.email,
        fullName: adminRow.full_name,
        username: adminRow.username,
        loginUrl,
      }).catch((err) => console.error('[NIHAYA Mail] Username reminder email failed:', err?.message || err));
    }

    sendJson(req, res, 200, {
      ok: true,
      message: 'If an admin account is linked to that email, your username has been sent.',
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ROUTE-RESET-PW] POST /api/auth/reset-password
  // Validates the emailed token, saves the new password hash, and logs out all old sessions.
  // --------------------------------------------------------------------------
  if (method === 'POST' && pathname === '/api/auth/reset-password') {
    verifyTrustedOrigin(req);
    const limit = checkRateLimit(`reset-pw:${getClientIp(req)}`, 10, 15 * 60 * 1000);
    if (!limit.allowed) {
      sendJson(
        req,
        res,
        429,
        { message: 'Too many password reset attempts. Please wait and try again.' },
        { 'Retry-After': String(limit.retryAfterSec) }
      );
      return true;
    }

    const body = await readJsonBody(req);
    const rawToken = String(body.token || '').trim();
    const newPassword = String(body.newPassword || '');

    if (!rawToken || rawToken.length < 32 || rawToken.length > 200) {
      throw new HttpError(400, 'Invalid or missing password reset token.');
    }
    if (newPassword.length < 10 || newPassword.length > 200) {
      throw new HttpError(400, 'New password must be between 10 and 200 characters.');
    }

    const tokenHash = hashToken(rawToken);
    const nowIso = new Date().toISOString();

    runInTransaction(() => {
      const tokenRow = db.prepare('SELECT * FROM password_reset_tokens WHERE token_hash = ?').get(tokenHash);
      if (!tokenRow || tokenRow.used_at || tokenRow.expires_at <= nowIso) {
        throw new HttpError(400, 'This password reset link is invalid or has expired. Please request a new one.');
      }

      db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE token_hash = ?').run(nowIso, tokenHash);
      db.prepare(
        'UPDATE admins SET password_hash = ?, failed_login_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?'
      ).run(hashPassword(newPassword), nowIso, tokenRow.admin_id);
      db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(tokenRow.admin_id);
    });

    sendJson(req, res, 200, { ok: true, message: 'Password updated successfully. You can now log in.' });
    return true;
  }

  return false;
}

module.exports = { handleAuthRoutes };
