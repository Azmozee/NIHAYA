// ============================================================================
// FILE: backend/helpers.js
// WHAT IT DOES:
//   Shared building blocks used by backend/server.js and all files in backend/routes/:
//   - Server settings & allowed status lists
//   - Security headers (CSP, CORS), origin checks, and rate limiting
//   - Session cookies, admin authentication, and CSRF verification
//   - Input validation & cleaning (text, email, colors, specs)
//   - JSON / CSV / static file responses & reusable SQL pagination
//   - Promo code calculation, storefront product queries, and visit logging
//
// SEARCH TAGS:
//   [SEARCH: SERVER-CONFIG]   [SEARCH: SECURITY-HEADERS]  [SEARCH: RATE-LIMIT]
//   [SEARCH: ADMIN-AUTH]      [SEARCH: INPUT-VALIDATION]  [SEARCH: PROMO-CALC]
//   [SEARCH: CSV-EXPORT]      [SEARCH: STATIC-FILES]      [SEARCH: PAGINATION]
// ============================================================================

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const {
  db,
  HttpError,
  safeEqual,
  hashToken,
  serializeAdmin,
  serializePublicProduct,
} = require('./db');

// ----------------------------------------------------------------------------
// 1. SERVER CONFIG & ALLOWED VALUES
// ----------------------------------------------------------------------------

// [SEARCH: SERVER-CONFIG] Reads server port, session timeouts, and CORS origins from .env.
const PORT = Number(process.env.PORT) || 5000;
const HOST = process.env.HOST || '';
const IS_PROD = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
const SESSION_TTL_HOURS = Math.max(1, Number(process.env.SESSION_TTL_HOURS) || 12);
const SESSION_IDLE_MINUTES = Math.max(5, Number(process.env.SESSION_IDLE_MINUTES) || 60);
const SESSION_COOKIE_NAME = 'nihaya_admin_sid';
const MAX_BODY_BYTES = 20 * 1024 * 1024; // 20 MB max JSON payload (for base64 images)
const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MINUTES = 15;

const DEFAULT_ORIGINS = [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`];
const ALLOWED_ORIGINS = new Set(
  (process.env.CORS_ALLOWED_ORIGINS
    ? process.env.CORS_ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ORIGINS
  ).map((origin) => origin.replace(/\/+$/, ''))
);
const LOCAL_DEV_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/i;

// Admin HTML pages that require a valid login cookie before the server sends them
const PROTECTED_ADMIN_HTML = new Set([
  'dashboard.html',
  'products.html',
  'add-product.html',
  'customers.html',
  'marketing.html',
  'orders.html',
  'my-account.html',
]);

// Allowlisted status strings so invalid values can never enter the database
const ALLOWED_DELIVERY_STATUSES = new Set(['Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled']);
const ALLOWED_PICKUP_STATUSES = new Set(['Pending', 'Processing', 'Ready to Pickup', 'Completed', 'Cancelled']);
const ALLOWED_ORDER_STATUSES = new Set([...ALLOWED_DELIVERY_STATUSES, ...ALLOWED_PICKUP_STATUSES]);
const ALLOWED_PAYMENT_STATUSES = new Set(['Payment Pending', 'Paid']);
const ALLOWED_PAYMENT_METHODS = new Set(['QRPH', 'QRPh', 'qrph']);
const ALLOWED_VISIBILITY_STATUSES = new Set(['Published', 'Hidden', 'Out of Stock']);
const ALLOWED_CATEGORY_STOCK = new Set(['In stock', 'Low stock', 'Out of stock']);
const ALLOWED_CATEGORY_VISIBILITY = new Set(['Visible in shop', 'Hidden from shop']);
const ALLOWED_PROMO_STATUSES = new Set(['Active', 'Scheduled', 'Ended']);
const ALLOWED_INQUIRY_STATUSES = new Set(['Unread', 'Read', 'Resolved']);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^[0-9+\-\s()]{7,20}$/;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
};

// ----------------------------------------------------------------------------
// 2. RATE LIMITING & DATE / URL HELPERS
// ----------------------------------------------------------------------------

// shortcut: in-memory rate limit Map resets on server restart; move to Redis/SQLite if running multiple server processes.
const rateBuckets = new Map();

// [SEARCH: RATE-LIMIT] Limits how many times one IP/admin can call sensitive routes
// (like login or checkout) within a time window to stop brute-force spam.
function checkRateLimit(bucketKey, maxRequests, windowMs) {
  const now = Date.now();
  const cutoff = now - windowMs;

  // Clean up old expired entries so memory never grows unbounded
  if (rateBuckets.size > 500) {
    for (const [key, timestamps] of rateBuckets.entries()) {
      const fresh = timestamps.filter((ts) => ts > now - 15 * 60 * 1000);
      if (fresh.length === 0) rateBuckets.delete(key);
      else rateBuckets.set(key, fresh);
    }
  }

  const entries = (rateBuckets.get(bucketKey) || []).filter((ts) => ts > cutoff);
  if (entries.length >= maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((entries[0] + windowMs - now) / 1000));
    rateBuckets.set(bucketKey, entries);
    return { allowed: false, retryAfterSec };
  }

  entries.push(now);
  rateBuckets.set(bucketKey, entries);
  return { allowed: true, retryAfterSec: 0 };
}

function getClientIp(req) {
  return String(req.socket?.remoteAddress || 'unknown');
}

// Formats a Date into local YYYY-MM-DD (e.g. "2026-12-02").
function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isRequestHttps(req) {
  return Boolean(
    IS_PROD ||
      req.socket?.encrypted ||
      String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https'
  );
}

// Resolves the site's base URL (e.g. "http://localhost:5000") for links inside emails.
function getPublicBaseUrl(req) {
  const configured = String(process.env.APP_BASE_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const proto = isRequestHttps(req) ? 'https' : 'http';
  const host = req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

// [SEARCH: ORDER-TRACKING-URL] Builds the private tracking link sent to a customer after checkout.
function buildOrderTrackingUrl(req, orderRow) {
  if (!orderRow || !orderRow.id || !orderRow.tracking_token) return '';
  return `${getPublicBaseUrl(req)}/customer/order-confirmation.html?id=${encodeURIComponent(orderRow.id)}&token=${encodeURIComponent(orderRow.tracking_token)}`;
}

// ----------------------------------------------------------------------------
// 3. SECURITY HEADERS, ORIGIN CHECKS & COOKIES
// ----------------------------------------------------------------------------

function isTrustedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  const clean = origin.replace(/\/+$/, '');
  if (ALLOWED_ORIGINS.has(clean)) return true;
  if (!IS_PROD && LOCAL_DEV_ORIGIN_RE.test(clean)) return true;
  return false;
}

function getAllowedCorsOrigin(req) {
  const origin = req.headers.origin;
  if (!origin || typeof origin !== 'string') return null;
  const clean = origin.replace(/\/+$/, '');
  return isTrustedOrigin(clean) ? clean : null;
}

// [SEARCH: TRUSTED-ORIGIN] Blocks cross-site POST/PUT/PATCH/DELETE requests from unknown websites.
function verifyTrustedOrigin(req) {
  const origin = req.headers.origin;
  if (origin) {
    if (!isTrustedOrigin(origin)) {
      throw new HttpError(403, 'Request origin is not permitted.');
    }
    return;
  }

  const referer = req.headers.referer;
  if (referer) {
    try {
      const refOrigin = new URL(referer).origin;
      if (!isTrustedOrigin(refOrigin)) {
        throw new HttpError(403, 'Request referer is not permitted.');
      }
    } catch {
      throw new HttpError(403, 'Invalid request referer.');
    }
  }
}

// [SEARCH: SECURITY-HEADERS] Adds browser protection headers (CSP, clickjacking block, nosniff, CORS).
function buildSecurityHeaders(req, { isUpload = false, isPdfUpload = false, isApi = false } = {}) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  };

  if (isRequestHttps(req)) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }

  if (isUpload) {
    // Sandbox uploaded files so an uploaded file can never run scripts in our domain
    headers['Content-Security-Policy'] = isPdfUpload
      ? "default-src 'none'; object-src 'self'; frame-ancestors 'none'"
      : "default-src 'none'; sandbox";
  } else if (!isApi) {
    headers['Content-Security-Policy'] = [
      "default-src 'self'",
      "script-src 'self' https://unpkg.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: blob:",
      "connect-src 'self'",
      "frame-src 'self' https://www.google.com https://maps.google.com",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join('; ');
  }

  const allowedOrigin = getAllowedCorsOrigin(req);
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
    headers['Access-Control-Allow-Credentials'] = 'true';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, X-CSRF-Token, Idempotency-Key';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
    headers['Vary'] = 'Origin';
  }

  return headers;
}

function parseCookies(req) {
  const header = req.headers.cookie;
  if (!header) return {};
  const cookies = {};
  for (const part of header.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

// Builds the HttpOnly session cookie (HttpOnly means JavaScript cannot read/steal it).
function buildSessionCookie(req, token, { maxAgeSeconds = null } = {}) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isRequestHttps(req)) parts.push('Secure');
  if (maxAgeSeconds !== null) parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`);
  return parts.join('; ');
}

function buildClearSessionCookie(req) {
  return buildSessionCookie(req, '', { maxAgeSeconds: 0 });
}

// ----------------------------------------------------------------------------
// 4. ADMIN AUTHENTICATION & SESSIONS
// ----------------------------------------------------------------------------

// [SEARCH: ADMIN-AUTH] Checks the browser's session cookie against the SQLite sessions table.
// Refreshes idle expiry if active, or deletes expired sessions automatically.
function authenticateAdmin(req) {
  const cookies = parseCookies(req);
  const rawSid = cookies[SESSION_COOKIE_NAME];
  if (!rawSid || typeof rawSid !== 'string' || rawSid.length < 32) return null;

  const tokenHash = hashToken(rawSid);
  const nowIso = new Date().toISOString();

  const row = db
    .prepare(
      `SELECT a.*, s.csrf_token, s.expires_at, s.idle_expires_at
       FROM sessions s
       JOIN admins a ON a.id = s.admin_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash);

  if (!row) return null;

  // Reject if hard expiry or idle timeout has passed
  if (row.expires_at <= nowIso || (row.idle_expires_at && row.idle_expires_at <= nowIso)) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  // Slide the idle timeout forward every ~5 minutes of activity
  const refreshThresholdMs = Math.max(5, SESSION_IDLE_MINUTES - 5) * 60 * 1000;
  const currentIdleMs = row.idle_expires_at ? new Date(row.idle_expires_at).getTime() : 0;
  if (!currentIdleMs || currentIdleMs - Date.now() < refreshThresholdMs) {
    const nextIdle = new Date(Date.now() + SESSION_IDLE_MINUTES * 60 * 1000).toISOString();
    db.prepare('UPDATE sessions SET idle_expires_at = ? WHERE token_hash = ?').run(nextIdle, tokenHash);
  }

  return {
    tokenHash,
    csrfToken: row.csrf_token,
    adminRow: row,
    admin: serializeAdmin(row),
  };
}

// [SEARCH: REQUIRE-ADMIN] Guard called at the top of every protected /api/* route.
// Checks: 1) Logged in?  2) Allowed role?  3) Valid X-CSRF-Token header on write actions?
function requireAdmin(req, res, { requireCsrf = false, allowedRoles = ['admin', 'manager', 'staff'] } = {}) {
  const auth = authenticateAdmin(req);
  if (!auth) {
    sendJson(
      req,
      res,
      401,
      { message: 'Authentication required. Please log in as an administrator.' },
      { 'Set-Cookie': buildClearSessionCookie(req) }
    );
    return null;
  }

  const roleCode = String(auth.admin.roleCode || '').toLowerCase();
  if (!allowedRoles.includes(roleCode)) {
    sendJson(req, res, 403, { message: 'Administrator privileges are required for this action.' });
    return null;
  }

  if (requireCsrf) {
    verifyTrustedOrigin(req);
    const headerCsrf = String(req.headers['x-csrf-token'] || '');
    if (!auth.csrfToken || !safeEqual(headerCsrf, auth.csrfToken)) {
      sendJson(req, res, 403, { message: 'Invalid or missing CSRF token. Please refresh and try again.' });
      return null;
    }
  }

  return auth;
}

// Creates a brand-new admin session + CSRF token in SQLite and returns the raw cookie token.
function createAdminSession(adminId) {
  const rawSid = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawSid);
  const csrfToken = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + SESSION_TTL_HOURS * 3600 * 1000).toISOString();
  const idleExpiresAt = new Date(now + SESSION_IDLE_MINUTES * 60 * 1000).toISOString();

  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(createdAt);
  db.prepare(
    `INSERT INTO sessions (token_hash, admin_id, csrf_token, expires_at, idle_expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(tokenHash, adminId, csrfToken, expiresAt, idleExpiresAt, createdAt);

  return { rawSid, csrfToken, expiresAt };
}

// ----------------------------------------------------------------------------
// 5. HTTP REQUEST / RESPONSE HELPERS (JSON, CSV, STATIC FILES)
// ----------------------------------------------------------------------------

function sendJson(req, res, statusCode, payload, extraHeaders = {}) {
  const headers = {
    ...buildSecurityHeaders(req, { isApi: true }),
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  };
  res.writeHead(statusCode, headers);
  res.end(JSON.stringify(payload));
}

// [SEARCH: READ-JSON] Reads the incoming request body and parses it as a JSON object.
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'Request payload is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new HttpError(400, 'Request body must be a JSON object.'));
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'Invalid JSON request body.'));
      }
    });

    req.on('error', () => reject(new HttpError(400, 'Failed to read request body.')));
  });
}

// [SEARCH: CSV-EXPORT] Escapes a CSV cell and neutralizes Excel formula injection (=, +, -, @).
function csvEscapeCell(value) {
  let str = String(value ?? '').replace(/\r?\n/g, ' ');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

// Sends a downloadable UTF-8 CSV file (with BOM so Excel displays the ₱ symbol properly).
function sendCsv(req, res, filename, headers, rows) {
  const lines = [
    headers.map(csvEscapeCell).join(','),
    ...rows.map((row) => row.map(csvEscapeCell).join(',')),
  ];
  const csvBody = '\uFEFF' + lines.join('\r\n') + '\r\n';
  const safeName = String(filename || 'export.csv').replace(/[^a-z0-9._-]/gi, '_');

  res.writeHead(200, {
    ...buildSecurityHeaders(req, { isApi: true }),
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${safeName}"`,
    'Cache-Control': 'no-store',
  });
  res.end(csvBody);
}

// [SEARCH: STATIC-FILES] Safely sends an HTML, CSS, JS, image, or PDF file from disk.
// Blocks directory traversal (../) and sensitive files (.env, .db, .secret.js).
function serveStaticFile(req, res, baseDir, relPath, { isUpload = false, isPrivate = false } = {}) {
  const safeRel = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const resolvedBase = path.resolve(baseDir);
  const fullPath = path.resolve(resolvedBase, safeRel);

  if (fullPath !== resolvedBase && !fullPath.startsWith(resolvedBase + path.sep)) {
    res.writeHead(403, { ...buildSecurityHeaders(req), 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  const baseName = path.basename(fullPath).toLowerCase();
  if (
    baseName.startsWith('.') ||
    baseName.endsWith('.db') ||
    baseName.endsWith('.secret.js') ||
    baseName.endsWith('.env')
  ) {
    res.writeHead(404, { ...buildSecurityHeaders(req), 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  let target = fullPath;
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }

  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404, { ...buildSecurityHeaders(req), 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(target).toLowerCase();
  const isPdfUpload = isUpload && ext === '.pdf';
  const cacheControl = isPrivate
    ? 'private, no-store'
    : isUpload
      ? 'public, max-age=3600'
      : 'no-cache';

  const headers = {
    ...buildSecurityHeaders(req, { isUpload, isPdfUpload }),
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': cacheControl,
  };
  if (isPdfUpload) {
    headers['Content-Disposition'] = `inline; filename="${path.basename(target).replace(/[^a-zA-Z0-9._-]/g, '_')}"`;
  }

  res.writeHead(200, headers);
  fs.createReadStream(target).pipe(res);
}

// ----------------------------------------------------------------------------
// 6. INPUT CLEANING, PAGINATION & STOREFRONT HELPERS
// ----------------------------------------------------------------------------

// [SEARCH: INPUT-VALIDATION] Trims text and enforces required / minLen / maxLen rules.
function cleanText(value, maxLen, fieldLabel, { required = false, minLen = 0 } = {}) {
  const str = String(value ?? '').trim();
  if (required && !str) {
    throw new HttpError(400, `${fieldLabel} is required.`);
  }
  if (str && minLen > 0 && str.length < minLen) {
    throw new HttpError(400, `${fieldLabel} must be at least ${minLen} characters.`);
  }
  if (str.length > maxLen) {
    throw new HttpError(400, `${fieldLabel} must be at most ${maxLen} characters.`);
  }
  return str;
}

function cleanEmail(value, { required = true } = {}) {
  const email = cleanText(value, 160, 'Email address', { required }).toLowerCase();
  if (email && !EMAIL_RE.test(email)) {
    throw new HttpError(400, 'Please provide a valid email address.');
  }
  return email;
}

// [SEARCH: PRODUCT-COLORS] Cleans and deduplicates up to 20 color names for a product.
function cleanColors(rawColors) {
  let list = [];
  if (Array.isArray(rawColors)) list = rawColors;
  else if (typeof rawColors === 'string') list = rawColors.split(',');

  const seen = new Set();
  const cleaned = [];
  for (const item of list) {
    const val = String(item ?? '').trim().slice(0, 40);
    if (!val) continue;
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(val);
    if (cleaned.length >= 20) break;
  }
  return cleaned;
}

// Keeps only allowlisted technical specification fields (RAM, storage, wattage, etc.).
const ALLOWED_SPEC_KEYS = [
  'brand', 'model', 'ram', 'storage', 'display', 'battery', 'camera',
  'processor', 'graphics', 'os', 'driver', 'anc', 'connectivity',
  'batteryLife', 'chargingPort', 'waterResistance', 'wattage', 'ports',
  'protocol', 'cableIncluded', 'compatibility', 'capacity', 'outputWattage',
  'inputPort', 'weight', 'material', 'dimensions', 'color', 'warranty',
];

function cleanSpecs(rawSpecs) {
  if (!rawSpecs || typeof rawSpecs !== 'object' || Array.isArray(rawSpecs)) return {};
  const result = {};
  for (const key of ALLOWED_SPEC_KEYS) {
    if (rawSpecs[key] !== undefined && rawSpecs[key] !== null) {
      const val = cleanText(rawSpecs[key], 120, `Specification "${key}"`);
      if (val) result[key] = val;
    }
  }
  return result;
}

// [SEARCH: PAGINATION] Reads ?page= and ?limit= from URL query parameters safely.
function parsePagination(searchParams, { defaultLimit = 10, maxLimit = 100 } = {}) {
  const hasExplicit = searchParams.has('page') || searchParams.has('limit');
  const rawPage = Number(searchParams.get('page'));
  const rawLimit = Number(searchParams.get('limit'));
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1
    ? Math.min(maxLimit, Math.floor(rawLimit))
    : defaultLimit;
  return { hasExplicit, page, limit };
}

// Reusable paginated SQL list helper used by Products, Orders, Customers, and Inquiries.
function runPaginatedQuery({
  table,
  whereSql = '',
  params = [],
  orderCol = 'datetime(created_at)',
  dir = 'DESC',
  paged,
  serialize,
  forceLimit = false,
}) {
  const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM ${table} ${whereSql}`).get(...params)?.count) || 0;
  const totalPages = Math.max(1, Math.ceil(total / paged.limit));
  const safePage = Math.min(paged.page, totalPages);
  const offset = (safePage - 1) * paged.limit;

  const useLimit = forceLimit || paged.hasExplicit;
  const sql = useLimit
    ? `SELECT * FROM ${table} ${whereSql} ORDER BY ${orderCol} ${dir}, datetime(created_at) DESC LIMIT ? OFFSET ?`
    : `SELECT * FROM ${table} ${whereSql} ORDER BY ${orderCol} ${dir}, datetime(created_at) DESC`;
  const queryParams = useLimit ? [...params, paged.limit, offset] : params;

  const items = db.prepare(sql).all(...queryParams).map(serialize);

  return {
    items,
    pagination: {
      page: useLimit ? safePage : 1,
      limit: useLimit ? paged.limit : Math.max(items.length, 1),
      total,
      totalPages: useLimit ? totalPages : 1,
    },
  };
}

// [SEARCH: VISIT-TRACKING] Records 1 unique storefront visit per browser per day (ignores bots).
function recordStorefrontVisit(req, page = '/') {
  try {
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 200);
    if (
      !userAgent ||
      /(bot|crawler|spider|slurp|bingpreview|facebookexternalhit|headless|lighthouse|curl|wget|python-requests|postman)/i.test(userAgent)
    ) {
      return;
    }
    const visitDate = getLocalDateKey();
    const visitorHash = hashToken(`${getClientIp(req)}|${userAgent}`);
    const safePage = String(page || '/').trim().slice(0, 120) || '/';

    db.prepare(
      'INSERT OR IGNORE INTO site_visits (visitor_hash, visit_date, page, created_at) VALUES (?, ?, ?, ?)'
    ).run(visitorHash, visitDate, safePage, new Date().toISOString());
  } catch {
    // Visit tracking should never break page loading
  }
}

// [SEARCH: PROMO-CALC] Checks if a promo code is active and applies to the customer's cart items,
// then calculates either Free Shipping, a Percentage discount (e.g. "20% off"), or a Flat discount (e.g. "₱500").
function evaluatePromotionForOrder(rawCode, itemLines, subtotal, shipping) {
  const code = cleanText(rawCode, 30, 'Promo code').toUpperCase();
  if (!code) return null;

  const promo = db.prepare('SELECT * FROM promotions WHERE UPPER(code) = UPPER(?)').get(code);
  if (!promo) throw new HttpError(400, `Promo code "${code}" is invalid.`);
  if (promo.status === 'Scheduled') throw new HttpError(400, `Promo code "${promo.code}" is not active yet.`);
  if (promo.status !== 'Active') throw new HttpError(400, `Promo code "${promo.code}" has expired.`);

  // Check if the promo applies storewide or only to specific categories/product names
  const scopeRaw = String(promo.scope || '').trim().toLowerCase();
  const isStorewide =
    !scopeRaw || /^(all|all products|all items|storewide|everything|any|entire store)$/i.test(scopeRaw);

  let eligibleSubtotal = Number(subtotal) || 0;
  if (!isStorewide) {
    const scopeTokens = scopeRaw
      .split(/[,&/]|\band\b/i)
      .map((t) => t.trim().replace(/s$/, ''))
      .filter(Boolean);

    eligibleSubtotal = (itemLines || []).reduce((sum, line) => {
      const cat = String(line.category || '').trim().toLowerCase().replace(/s$/, '');
      const name = String(line.name || '').trim().toLowerCase();
      const matches = scopeTokens.some(
        (tok) => (cat && (cat === tok || cat.includes(tok) || tok.includes(cat))) || name.includes(tok)
      );
      return matches ? sum + Number(line.price || 0) * Number(line.qty || 1) : sum;
    }, 0);

    if (eligibleSubtotal <= 0) {
      throw new HttpError(400, `Promo code "${promo.code}" only applies to ${promo.scope}.`);
    }
  }

  // Parse the discount text (Free shipping, Percentage, or Flat Peso amount)
  const discountText = String(promo.discount || '').trim();
  let discountAmount = 0;

  if (/free\s*ship/i.test(discountText)) {
    discountAmount = Math.max(0, Number(shipping) || 0);
  } else {
    const pctMatch = discountText.match(/(\d+(?:\.\d+)?)\s*%/);
    if (pctMatch) {
      const pct = Math.max(0, Math.min(100, Number(pctMatch[1]) || 0));
      discountAmount = Math.round(eligibleSubtotal * (pct / 100) * 100) / 100;
    } else {
      const flatMatch = discountText.match(/(\d[\d,]*(?:\.\d+)?)/);
      if (flatMatch) {
        const flat = Number(flatMatch[1].replace(/,/g, '')) || 0;
        discountAmount = Math.min(eligibleSubtotal, Math.max(0, flat));
      }
    }
  }

  discountAmount = Math.min(subtotal + shipping, Math.max(0, Math.round(discountAmount * 100) / 100));

  return {
    code: promo.code,
    name: promo.name,
    discountLabel: promo.discount,
    scope: promo.scope || 'all products',
    discountAmount,
  };
}

// [SEARCH: PUBLIC-PRODUCTS-QUERY] Fetches all visible storefront products (hiding hidden categories)
// and applies optional ?category=, ?q=, ?inStock=, ?maxPrice=, ?featured=, ?sort=, ?limit= filters.
function queryPublicProducts(searchParams) {
  const rows = db
    .prepare(
      `SELECT p.* FROM products p
       LEFT JOIN categories c ON LOWER(c.name) = LOWER(p.category)
       WHERE p.show_on_website = 1
         AND p.visibility_status IN ('Published', 'Out of Stock')
         AND (c.id IS NULL OR c.visibility != 'Hidden from shop')
       ORDER BY datetime(p.created_at) DESC`
    )
    .all();

  let items = rows.map(serializePublicProduct);

  const category = (searchParams.get('category') || '').trim().toLowerCase().slice(0, 80);
  if (category && category !== 'all') {
    items = items.filter(
      (p) =>
        p.category.toLowerCase() === category ||
        p.categorySlug === category ||
        p.category.toLowerCase() + 's' === category
    );
  }

  const q = (searchParams.get('q') || searchParams.get('search') || '').trim().toLowerCase().slice(0, 120);
  if (q) {
    items = items.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.brand.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
    );
  }

  if (searchParams.get('inStock') === 'true' || searchParams.get('inStock') === '1') {
    items = items.filter((p) => p.inStock);
  }

  const maxPriceParam = searchParams.get('maxPrice');
  if (maxPriceParam !== null && maxPriceParam !== '' && Number.isFinite(Number(maxPriceParam))) {
    const maxPrice = Number(maxPriceParam);
    if (maxPrice >= 0) items = items.filter((p) => p.price <= maxPrice);
  }

  if (searchParams.get('featured') === 'true' || searchParams.get('featured') === '1') {
    items = items.filter((p) => p.featured);
  }

  const sort = (searchParams.get('sort') || 'newest').trim().toLowerCase();
  if (sort === 'price-low') items.sort((a, b) => a.price - b.price);
  else if (sort === 'price-high') items.sort((a, b) => b.price - a.price);
  else if (sort === 'best-selling') items.sort((a, b) => b.sales - a.sales || new Date(b.createdAt) - new Date(a.createdAt));
  else items.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  const limitParam = Number(searchParams.get('limit'));
  if (Number.isFinite(limitParam) && limitParam > 0) {
    items = items.slice(0, Math.min(100, Math.floor(limitParam)));
  }

  return items;
}

module.exports = {
  PORT,
  HOST,
  IS_PROD,
  SESSION_TTL_HOURS,
  SESSION_IDLE_MINUTES,
  SESSION_COOKIE_NAME,
  MAX_FAILED_LOGINS,
  LOCKOUT_MINUTES,
  PROTECTED_ADMIN_HTML,
  ALLOWED_DELIVERY_STATUSES,
  ALLOWED_PICKUP_STATUSES,
  ALLOWED_ORDER_STATUSES,
  ALLOWED_PAYMENT_STATUSES,
  ALLOWED_PAYMENT_METHODS,
  ALLOWED_VISIBILITY_STATUSES,
  ALLOWED_CATEGORY_STOCK,
  ALLOWED_CATEGORY_VISIBILITY,
  ALLOWED_PROMO_STATUSES,
  ALLOWED_INQUIRY_STATUSES,
  EMAIL_RE,
  PHONE_RE,
  checkRateLimit,
  getClientIp,
  getLocalDateKey,
  getPublicBaseUrl,
  buildOrderTrackingUrl,
  getAllowedCorsOrigin,
  verifyTrustedOrigin,
  buildSecurityHeaders,
  buildSessionCookie,
  buildClearSessionCookie,
  authenticateAdmin,
  requireAdmin,
  createAdminSession,
  sendJson,
  readJsonBody,
  sendCsv,
  serveStaticFile,
  cleanText,
  cleanEmail,
  cleanColors,
  cleanSpecs,
  parsePagination,
  runPaginatedQuery,
  recordStorefrontVisit,
  evaluatePromotionForOrder,
  queryPublicProducts,
};
