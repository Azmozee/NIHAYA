/* =========================================================
   NIHAYA Shared Backend Server (Security-Hardened REST API)
   =========================================================
   Connects the Admin Panel and Customer Website through one
   shared SQLite database (`backend/data/nihaya.db`).

   Security Controls:
   - Argon2id password hashing + constant-time verification
   - HttpOnly, SameSite=Lax (+ Secure on HTTPS/prod) cookie sessions
   - Per-session CSRF token validation (X-CSRF-Token) + Origin checks
   - Server-side protection for both Admin APIs and Admin HTML pages
   - Login rate limiting, progressive delay & account lockout
   - Explicit CORS allowlist (no wildcard `*` on credentials)
   - Strict parameterized SQLite queries + atomic transactions
   - Magic-byte upload validation + sandboxed `/uploads/` headers
   - Server-authoritative prices, stock & order total calculations
   - Safe error handling (never leaks SQL or stack traces)
   ========================================================= */

'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const {
  db,
  UPLOADS_DIR,
  PRIVATE_UPLOADS_DIR,
  HttpError,
  hashPassword,
  verifyPassword,
  safeEqual,
  hashToken,
  slugify,
  normalizeVisibility,
  persistUploadedFile,
  persistGallery,
  runInTransaction,
  serializeAdmin,
  serializeCategory,
  serializeProduct,
  serializePublicProduct,
  serializeOrder,
  serializePublicOrderStatus,
  serializeCustomer,
  serializePromotion,
  serializeBanner,
  serializePaymentSettings,
  serializeInquiry,
} = require('./db');

const {
  getMailStatusSummary,
  sendPasswordResetEmail,
  sendUsernameReminderEmail,
  sendOrderConfirmationEmail,
  sendAdminNewOrderEmail,
  sendPaymentVerifiedEmail,
  sendOrderStatusUpdateEmail,
  sendInquiryReplyEmail,
} = require('./mailer');

const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT) || 5000;
const HOST = process.env.HOST || '';
const IS_PROD = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
const SESSION_TTL_HOURS = Math.max(1, Number(process.env.SESSION_TTL_HOURS) || 12);
const SESSION_IDLE_MINUTES = Math.max(5, Number(process.env.SESSION_IDLE_MINUTES) || 60);
const SESSION_COOKIE_NAME = 'nihaya_admin_sid';
const MAX_BODY_BYTES = 20 * 1024 * 1024; // 20 MB ceiling for multi-image uploads

const MAX_FAILED_LOGINS = 5;
const LOCKOUT_MINUTES = 15;

// Trusted CORS origins allowlist (in development, any local loopback port is trusted; in production, strictly ALLOWED_ORIGINS)
const DEFAULT_ORIGINS = [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`];
const ALLOWED_ORIGINS = new Set(
  (process.env.CORS_ALLOWED_ORIGINS
    ? process.env.CORS_ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ORIGINS
  ).map((o) => o.replace(/\/+$/, ''))
);
const LOCAL_DEV_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/i;

function isTrustedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  const clean = origin.replace(/\/+$/, '');
  if (ALLOWED_ORIGINS.has(clean)) return true;
  if (!IS_PROD && LOCAL_DEV_ORIGIN_RE.test(clean)) return true;
  return false;
}

const PROTECTED_ADMIN_HTML = new Set([
  'dashboard.html',
  'products.html',
  'add-product.html',
  'customers.html',
  'marketing.html',
  'orders.html',
  'my-account.html',
]);

const ALLOWED_ORDER_STATUSES = new Set(['Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled']);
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

/* =========================================================
   Sliding-Window Rate Limiter (Brute-Force & Abuse Defense)
   ========================================================= */
const rateBuckets = new Map();

function checkRateLimit(bucketKey, maxRequests, windowMs) {
  const now = Date.now();
  const cutoff = now - windowMs;
  const entries = (rateBuckets.get(bucketKey) || []).filter((ts) => ts > cutoff);
  if (entries.length >= maxRequests) {
    const oldest = entries[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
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

function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function recordStorefrontVisit(req, page = '/') {
  try {
    const visitDate = getLocalDateKey();
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 200);
    const visitorHash = hashToken(`${getClientIp(req)}|${userAgent}`);
    const safePage = String(page || '/').trim().slice(0, 120) || '/';
    db.prepare(
      `INSERT OR IGNORE INTO site_visits (visitor_hash, visit_date, page, created_at)
       VALUES (?, ?, ?, ?)`
    ).run(visitorHash, visitDate, safePage, new Date().toISOString());
  } catch {
    // Never disrupt storefront responses if visit logging fails
  }
}

/* =========================================================
   HTTP Security Headers, Cookies & CORS Helpers
   ========================================================= */

function isRequestHttps(req) {
  return Boolean(
    IS_PROD ||
      req.socket?.encrypted ||
      String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https'
  );
}

function getPublicBaseUrl(req) {
  const configured = String(process.env.APP_BASE_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const proto = isRequestHttps(req) ? 'https' : 'http';
  const host = req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function buildOrderTrackingUrl(req, orderRow) {
  if (!orderRow || !orderRow.id || !orderRow.tracking_token) return '';
  return `${getPublicBaseUrl(req)}/customer/order-confirmation.html?id=${encodeURIComponent(orderRow.id)}&token=${encodeURIComponent(orderRow.tracking_token)}`;
}

function getAllowedCorsOrigin(req) {
  const origin = req.headers.origin;
  if (!origin || typeof origin !== 'string') return null;
  const clean = origin.replace(/\/+$/, '');
  return isTrustedOrigin(clean) ? clean : null;
}

function buildSecurityHeaders(req, { isUpload = false, isApi = false } = {}) {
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
    // Strictly prevent uploaded files from executing as HTML/JS or loading subresources
    headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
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
  const map = {};
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        map[key] = decodeURIComponent(val);
      } catch {
        map[key] = val;
      }
    }
  }
  return map;
}

function buildSessionCookie(req, token, { maxAgeSeconds = null } = {}) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isRequestHttps(req)) {
    parts.push('Secure');
  }
  if (maxAgeSeconds !== null) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`);
  }
  return parts.join('; ');
}

function buildClearSessionCookie(req) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isRequestHttps(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function sendJson(req, res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  const headers = Object.assign(
    buildSecurityHeaders(req, { isApi: true }),
    {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
    extraHeaders
  );
  res.writeHead(statusCode, headers);
  res.end(body);
}

/** Reads and parses a JSON request body safely with strict size ceiling. */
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

/* =========================================================
   Input Validation Helpers (Server-Authoritative)
   ========================================================= */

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

function cleanSpecs(rawSpecs) {
  if (!rawSpecs || typeof rawSpecs !== 'object' || Array.isArray(rawSpecs)) return {};
  const allowedKeys = [
    'brand',
    'model',
    'ram',
    'storage',
    'display',
    'battery',
    'camera',
    'processor',
    'graphics',
    'os',
    'driver',
    'anc',
    'connectivity',
    'batteryLife',
    'chargingPort',
    'waterResistance',
    'wattage',
    'ports',
    'protocol',
    'cableIncluded',
    'compatibility',
    'capacity',
    'outputWattage',
    'inputPort',
    'weight',
    'material',
    'dimensions',
    'color',
    'warranty',
  ];
  const sanitized = {};
  for (const key of allowedKeys) {
    if (rawSpecs[key] !== undefined && rawSpecs[key] !== null) {
      const val = cleanText(rawSpecs[key], 120, `Specification "${key}"`);
      if (val) sanitized[key] = val;
    }
  }
  return sanitized;
}

/* =========================================================
   Session Authentication, CSRF & RBAC Guards
   ========================================================= */

/** Verifies the HttpOnly session cookie against SQLite `sessions` and refreshes idle window. */
function authenticateAdmin(req) {
  const cookies = parseCookies(req);
  const rawSid = cookies[SESSION_COOKIE_NAME];
  if (!rawSid || typeof rawSid !== 'string' || rawSid.length < 32) {
    return null;
  }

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

  if (row.expires_at <= nowIso || (row.idle_expires_at && row.idle_expires_at <= nowIso)) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  // Throttle sliding idle timeout DB writes (only write once every 5 minutes instead of every GET request)
  const idleRefreshThresholdMs = Math.max(5, SESSION_IDLE_MINUTES - 5) * 60 * 1000;
  const currentIdleMs = row.idle_expires_at ? new Date(row.idle_expires_at).getTime() : 0;
  if (!currentIdleMs || currentIdleMs - Date.now() < idleRefreshThresholdMs) {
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

/** Verifies Origin/Referer header on state-changing requests to block cross-site attacks. */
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

/** Enforces Admin authentication, role check, Origin check, and CSRF verification. */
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

/** Creates a brand-new server session in SQLite and returns its raw cookie token + CSRF token. */
function createAdminSession(adminId) {
  const rawSid = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawSid);
  const csrfToken = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + SESSION_TTL_HOURS * 3600 * 1000).toISOString();
  const idleExpiresAt = new Date(now + SESSION_IDLE_MINUTES * 60 * 1000).toISOString();

  // Prune expired sessions opportunistically
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(createdAt);

  db.prepare(
    `INSERT INTO sessions (token_hash, admin_id, csrf_token, expires_at, idle_expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(tokenHash, adminId, csrfToken, expiresAt, idleExpiresAt, createdAt);

  return { rawSid, csrfToken, expiresAt };
}

/* =========================================================
   Static File Serving (With Server-Side Admin HTML Protection)
   ========================================================= */

function serveStaticFile(req, res, baseDir, relPath, { isUpload = false, isPrivate = false } = {}) {
  const safeRel = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.resolve(baseDir, safeRel);
  if (!fullPath.startsWith(path.resolve(baseDir))) {
    res.writeHead(403, Object.assign(buildSecurityHeaders(req), { 'Content-Type': 'text/plain; charset=utf-8' }));
    res.end('Forbidden');
    return;
  }

  // Block any secret, dotfile, or database files from ever being served
  const baseName = path.basename(fullPath).toLowerCase();
  if (
    baseName.startsWith('.') ||
    baseName.endsWith('.db') ||
    baseName.endsWith('.secret.js') ||
    baseName.endsWith('.env')
  ) {
    res.writeHead(404, Object.assign(buildSecurityHeaders(req), { 'Content-Type': 'text/plain; charset=utf-8' }));
    res.end('Not found');
    return;
  }

  let target = fullPath;
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }

  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404, Object.assign(buildSecurityHeaders(req), { 'Content-Type': 'text/plain; charset=utf-8' }));
    res.end('Not found');
    return;
  }

  const ext = path.extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const headers = Object.assign(buildSecurityHeaders(req, { isUpload }), {
    'Content-Type': contentType,
    'Cache-Control': isPrivate ? 'private, no-store' : isUpload ? 'public, max-age=3600' : 'no-cache',
  });
  res.writeHead(200, headers);
  fs.createReadStream(target).pipe(res);
}

/* =========================================================
   Public Catalog Query Helper
   ========================================================= */

function queryPublicProducts(searchParams) {
  const rows = db
    .prepare(
      `SELECT * FROM products
       WHERE show_on_website = 1
         AND visibility_status IN ('Published', 'Out of Stock')
       ORDER BY datetime(created_at) DESC`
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

  const inStockParam = searchParams.get('inStock');
  if (inStockParam === 'true' || inStockParam === '1') {
    items = items.filter((p) => p.inStock);
  }

  const maxPriceParam = searchParams.get('maxPrice');
  if (maxPriceParam !== null && maxPriceParam !== '' && Number.isFinite(Number(maxPriceParam))) {
    const maxPrice = Number(maxPriceParam);
    if (maxPrice >= 0) {
      items = items.filter((p) => p.price <= maxPrice);
    }
  }

  const featuredParam = searchParams.get('featured');
  if (featuredParam === 'true' || featuredParam === '1') {
    items = items.filter((p) => p.featured);
  }

  const sort = (searchParams.get('sort') || 'newest').trim().toLowerCase();
  switch (sort) {
    case 'price-low':
      items.sort((a, b) => a.price - b.price);
      break;
    case 'price-high':
      items.sort((a, b) => b.price - a.price);
      break;
    case 'best-selling':
      items.sort((a, b) => b.sales - a.sales || new Date(b.createdAt) - new Date(a.createdAt));
      break;
    case 'newest':
    default:
      items.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
      break;
  }

  const limitParam = Number(searchParams.get('limit'));
  if (Number.isFinite(limitParam) && limitParam > 0) {
    items = items.slice(0, Math.min(100, Math.floor(limitParam)));
  }

  return items;
}

/** Parses and clamps `page` and `limit` query parameters for admin pagination. */
function parsePagination(searchParams, { defaultLimit = 10, maxLimit = 100 } = {}) {
  const hasExplicit = searchParams.has('page') || searchParams.has('limit');
  const rawPage = Number(searchParams.get('page'));
  const rawLimit = Number(searchParams.get('limit'));
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1
      ? Math.min(maxLimit, Math.floor(rawLimit))
      : defaultLimit;
  return { hasExplicit, page, limit, offset: (page - 1) * limit };
}

/** Escapes a single CSV cell safely and neutralizes spreadsheet formula injection. */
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

function sendCsv(req, res, filename, headers, rows) {
  const lines = [
    headers.map(csvEscapeCell).join(','),
    ...rows.map((row) => row.map(csvEscapeCell).join(',')),
  ];
  const csvBody = '\uFEFF' + lines.join('\r\n') + '\r\n';
  const safeName = String(filename || 'export.csv').replace(/[^a-z0-9._-]/gi, '_');
  res.writeHead(
    200,
    Object.assign(buildSecurityHeaders(req, { isApi: true }), {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeName}"`,
      'Cache-Control': 'no-store',
    })
  );
  res.end(csvBody);
}

/* =========================================================
   Main API Router
   ========================================================= */

async function handleApiRequest(req, res, parsedUrl) {
  const method = req.method.toUpperCase();
  const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';

  if (method === 'OPTIONS') {
    const allowedOrigin = getAllowedCorsOrigin(req);
    if (!allowedOrigin) {
      res.writeHead(403, buildSecurityHeaders(req, { isApi: true }));
      res.end();
      return;
    }
    res.writeHead(204, buildSecurityHeaders(req, { isApi: true }));
    res.end();
    return;
  }

  try {
    /* -----------------------------------------------------
       HEALTH CHECK
       ----------------------------------------------------- */
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(req, res, 200, { ok: true, service: 'nihaya-backend' });
    }

    /* -----------------------------------------------------
       SECURE ADMIN AUTHENTICATION ENDPOINTS
       ----------------------------------------------------- */
    if (method === 'POST' && pathname === '/api/auth/login') {
      verifyTrustedOrigin(req);

      const clientIp = getClientIp(req);
      const ipLimit = checkRateLimit(`login:ip:${clientIp}`, 15, 15 * 60 * 1000);
      if (!ipLimit.allowed) {
        return sendJson(
          req,
          res,
          429,
          { message: 'Too many login attempts. Please wait and try again.' },
          { 'Retry-After': String(ipLimit.retryAfterSec) }
        );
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

      if (adminRow && adminRow.locked_until && adminRow.locked_until > nowIso) {
        const retrySec = Math.max(1, Math.ceil((new Date(adminRow.locked_until).getTime() - nowMs) / 1000));
        return sendJson(
          req,
          res,
          429,
          { message: 'Account temporarily locked after repeated failed login attempts. Try again later.' },
          { 'Retry-After': String(retrySec) }
        );
      }

      const verification = adminRow
        ? verifyPassword(password, adminRow.password_hash)
        : { valid: false, needsRehash: false };

      if (!adminRow || !verification.valid) {
        if (adminRow) {
          const nextAttempts = (Number(adminRow.failed_login_attempts) || 0) + 1;
          const lockedUntil =
            nextAttempts >= MAX_FAILED_LOGINS
              ? new Date(nowMs + LOCKOUT_MINUTES * 60 * 1000).toISOString()
              : null;
          db.prepare(
            'UPDATE admins SET failed_login_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?'
          ).run(nextAttempts, lockedUntil, nowIso, adminRow.id);
        }
        // Small constant-ish delay slows down brute-force enumeration
        await new Promise((r) => setTimeout(r, 350));
        return sendJson(req, res, 401, { message: 'Invalid username/email or password.' });
      }

      // Reset lockout counter and upgrade hash to Argon2id if needed
      const nextHash = verification.needsRehash ? hashPassword(password) : adminRow.password_hash;
      db.prepare(
        'UPDATE admins SET failed_login_attempts = 0, locked_until = NULL, password_hash = ?, updated_at = ? WHERE id = ?'
      ).run(nextHash, nowIso, adminRow.id);

      // Rotate session ID on login (prevents session fixation)
      const existingAuth = authenticateAdmin(req);
      if (existingAuth) {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(existingAuth.tokenHash);
      }

      const { rawSid, csrfToken, expiresAt } = createAdminSession(adminRow.id);
      const cookieMaxAge = remember ? SESSION_TTL_HOURS * 3600 : null;

      return sendJson(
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
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      const auth = requireAdmin(req, res, { requireCsrf: false });
      if (!auth) return;
      return sendJson(req, res, 200, {
        authenticated: true,
        csrfToken: auth.csrfToken,
        user: auth.admin,
      });
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      verifyTrustedOrigin(req);
      const auth = authenticateAdmin(req);
      if (auth) {
        const headerCsrf = String(req.headers['x-csrf-token'] || '');
        if (!safeEqual(headerCsrf, auth.csrfToken)) {
          return sendJson(req, res, 403, { message: 'Invalid CSRF token.' });
        }
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(auth.tokenHash);
      }
      return sendJson(
        req,
        res,
        200,
        { ok: true },
        { 'Set-Cookie': buildClearSessionCookie(req) }
      );
    }

    if (method === 'POST' && pathname === '/api/auth/forgot-password') {
      verifyTrustedOrigin(req);
      const limit = checkRateLimit(`forgot-pw:${getClientIp(req)}`, 5, 15 * 60 * 1000);
      if (!limit.allowed) {
        return sendJson(
          req,
          res,
          429,
          { message: 'Too many recovery requests. Please wait and try again.' },
          { 'Retry-After': String(limit.retryAfterSec) }
        );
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
        const tokenHash = hashToken(rawToken);

        // Invalidate previous unused reset tokens for this admin and prune expired ones
        db.prepare('DELETE FROM password_reset_tokens WHERE expires_at <= ? OR (admin_id = ? AND used_at IS NULL)').run(
          nowIso,
          adminRow.id
        );
        db.prepare(
          `INSERT INTO password_reset_tokens (token_hash, admin_id, expires_at, used_at, created_at)
           VALUES (?, ?, ?, NULL, ?)`
        ).run(tokenHash, adminRow.id, expiresAt, nowIso);

        const resetUrl = `${getPublicBaseUrl(req)}/admin/reset-password.html?token=${encodeURIComponent(rawToken)}`;
        sendPasswordResetEmail({
          to: adminRow.email,
          fullName: adminRow.full_name,
          resetUrl,
          expiresMinutes,
        }).catch((err) => {
          console.error('[NIHAYA Mail] Failed to send password reset email:', err && err.message ? err.message : err);
        });
      }

      // Always return a generic 200 response to prevent admin email enumeration
      return sendJson(req, res, 200, {
        ok: true,
        message: 'If an admin account is linked to that email, a password reset link has been sent.',
      });
    }

    if (method === 'POST' && pathname === '/api/auth/forgot-username') {
      verifyTrustedOrigin(req);
      const limit = checkRateLimit(`forgot-user:${getClientIp(req)}`, 5, 15 * 60 * 1000);
      if (!limit.allowed) {
        return sendJson(
          req,
          res,
          429,
          { message: 'Too many recovery requests. Please wait and try again.' },
          { 'Retry-After': String(limit.retryAfterSec) }
        );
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
        }).catch((err) => {
          console.error('[NIHAYA Mail] Failed to send username reminder email:', err && err.message ? err.message : err);
        });
      }

      return sendJson(req, res, 200, {
        ok: true,
        message: 'If an admin account is linked to that email, your username has been sent.',
      });
    }

    if (method === 'POST' && pathname === '/api/auth/reset-password') {
      verifyTrustedOrigin(req);
      const limit = checkRateLimit(`reset-pw:${getClientIp(req)}`, 10, 15 * 60 * 1000);
      if (!limit.allowed) {
        return sendJson(
          req,
          res,
          429,
          { message: 'Too many password reset attempts. Please wait and try again.' },
          { 'Retry-After': String(limit.retryAfterSec) }
        );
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
        const tokenRow = db
          .prepare('SELECT * FROM password_reset_tokens WHERE token_hash = ?')
          .get(tokenHash);

        if (!tokenRow || tokenRow.used_at || tokenRow.expires_at <= nowIso) {
          throw new HttpError(400, 'This password reset link is invalid or has expired. Please request a new one.');
        }

        db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE token_hash = ?').run(nowIso, tokenHash);
        db.prepare(
          `UPDATE admins
           SET password_hash = ?, failed_login_attempts = 0, locked_until = NULL, updated_at = ?
           WHERE id = ?`
        ).run(hashPassword(newPassword), nowIso, tokenRow.admin_id);
        // Revoke all existing sessions after a password reset
        db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(tokenRow.admin_id);
      });

      return sendJson(req, res, 200, {
        ok: true,
        message: 'Password updated successfully. You can now log in.',
      });
    }

    /* -----------------------------------------------------
       PUBLIC CUSTOMER STOREFRONT ENDPOINTS
       Customers can ONLY retrieve publicly published catalog
       items, submit orders, and check their own order status
       with a secret per-order tracking token.
       ----------------------------------------------------- */
    if (method === 'GET' && pathname === '/api/public/categories') {
      const rows = db
        .prepare("SELECT * FROM categories WHERE visibility != 'Hidden from shop' ORDER BY name ASC")
        .all();
      return sendJson(req, res, 200, rows.map(serializeCategory));
    }

    if (method === 'GET' && pathname === '/api/public/payment-settings') {
      const row = db.prepare('SELECT * FROM payment_settings WHERE id = 1').get();
      return sendJson(req, res, 200, serializePaymentSettings(row));
    }

    // Public storefront visitor tracking (deduplicated per unique visitor per day)
    if (method === 'POST' && pathname === '/api/public/visit') {
      verifyTrustedOrigin(req);
      const visitLimit = checkRateLimit(`visit:${getClientIp(req)}`, 60, 10 * 60 * 1000);
      if (!visitLimit.allowed) {
        return sendJson(req, res, 429, { message: 'Too many requests.' });
      }
      const body = await readJsonBody(req);
      const page = cleanText(body.page || '/', 120, 'Page') || '/';
      recordStorefrontVisit(req, page);
      return sendJson(req, res, 200, { ok: true });
    }

    // Public homepage banner (increments impressions when active)
    if (method === 'GET' && pathname === '/api/public/banner') {
      const row = db.prepare('SELECT * FROM banner WHERE id = 1').get();
      if (!row) return sendJson(req, res, 200, null);
      if (row.active) {
        const nextImpressions = (Number(row.impressions) || 0) + 1;
        const clicks = Number(row.clicks) || 0;
        const clickRate =
          nextImpressions > 0 ? `${((clicks / nextImpressions) * 100).toFixed(1)}%` : '0%';
        db.prepare(
          'UPDATE banner SET impressions = ?, click_rate = ? WHERE id = 1'
        ).run(nextImpressions, clickRate);
        return sendJson(
          req,
          res,
          200,
          serializeBanner(Object.assign({}, row, { impressions: nextImpressions, click_rate: clickRate }))
        );
      }
      return sendJson(req, res, 200, serializeBanner(row));
    }

    // Public homepage banner click tracker (rate-limited)
    if (method === 'POST' && pathname === '/api/public/banner/click') {
      verifyTrustedOrigin(req);
      const clickLimit = checkRateLimit(`banner-click:${getClientIp(req)}`, 30, 10 * 60 * 1000);
      if (!clickLimit.allowed) {
        return sendJson(req, res, 429, { message: 'Too many requests.' });
      }
      const row = db.prepare('SELECT * FROM banner WHERE id = 1').get();
      if (row && row.active) {
        const impressions = Math.max(1, Number(row.impressions) || 1);
        const nextClicks = (Number(row.clicks) || 0) + 1;
        const clickRate = `${((nextClicks / impressions) * 100).toFixed(1)}%`;
        db.prepare('UPDATE banner SET clicks = ?, click_rate = ? WHERE id = 1').run(
          nextClicks,
          clickRate
        );
      }
      return sendJson(req, res, 200, { ok: true });
    }

    // Customer contact inquiry submission (rate-limited)
    if (method === 'POST' && pathname === '/api/public/inquiries') {
      verifyTrustedOrigin(req);

      const inqLimit = checkRateLimit(`inquiry-create:${getClientIp(req)}`, 10, 15 * 60 * 1000);
      if (!inqLimit.allowed) {
        return sendJson(
          req,
          res,
          429,
          { message: 'Too many messages sent. Please wait a few minutes before trying again.' },
          { 'Retry-After': String(inqLimit.retryAfterSec) }
        );
      }

      const body = await readJsonBody(req);
      const name = cleanText(body.name, 120, 'Name', { required: true, minLen: 2 });
      const email = cleanEmail(body.email, { required: true });
      const message = cleanText(body.message, 2000, 'Message', { required: true, minLen: 5 });

      const now = new Date().toISOString();
      const id = `INQ-${Date.now().toString().slice(-6)}${crypto.randomInt(10, 99)}`;
      db.prepare(
        `INSERT INTO inquiries (id, name, email, message, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'Unread', ?, ?)`
      ).run(id, name, email, message, now, now);

      return sendJson(req, res, 201, { id, status: 'Unread', createdAt: now });
    }

    if (method === 'GET' && pathname === '/api/public/products/featured') {
      const items = queryPublicProducts(new URLSearchParams());
      if (items.length === 0) return sendJson(req, res, 200, null);
      const featured =
        items.find((p) => p.featured && p.inStock) ||
        items.find((p) => p.featured) ||
        items.find((p) => p.inStock) ||
        items[0];
      return sendJson(req, res, 200, featured);
    }

    if (method === 'GET' && pathname === '/api/public/products') {
      return sendJson(req, res, 200, queryPublicProducts(parsedUrl.searchParams));
    }

    const publicProdMatch = pathname.match(/^\/api\/public\/products\/([^/]+)$/);
    if (method === 'GET' && publicProdMatch) {
      const id = decodeURIComponent(publicProdMatch[1]).slice(0, 64);
      const row = db
        .prepare(
          `SELECT * FROM products
           WHERE id = ?
             AND show_on_website = 1
             AND visibility_status IN ('Published', 'Out of Stock')`
        )
        .get(id);

      if (!row) {
        return sendJson(req, res, 404, { message: 'This product is unavailable or no longer published.' });
      }
      return sendJson(req, res, 200, serializePublicProduct(row));
    }

    // Customer live order status tracking (IDOR-safe: requires secret per-order trackingToken)
    const publicOrderMatch = pathname.match(/^\/api\/public\/orders\/([^/]+)$/);
    if (method === 'GET' && publicOrderMatch) {
      const limit = checkRateLimit(`order-lookup:${getClientIp(req)}`, 20, 10 * 60 * 1000);
      if (!limit.allowed) {
        return sendJson(
          req,
          res,
          429,
          { message: 'Too many order lookup requests. Please wait a moment.' },
          { 'Retry-After': String(limit.retryAfterSec) }
        );
      }

      const id = decodeURIComponent(publicOrderMatch[1]).slice(0, 64);
      const token = String(parsedUrl.searchParams.get('token') || '').trim();
      if (!token || token.length < 32) {
        return sendJson(req, res, 403, { message: 'Valid order tracking token is required.' });
      }

      const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!row || !row.tracking_token || !safeEqual(token, row.tracking_token)) {
        return sendJson(req, res, 404, { message: 'Order not found.' });
      }

      return sendJson(req, res, 200, serializePublicOrderStatus(row, false));
    }

    // Customer checkout order placement (atomic SQLite transaction + server-calculated prices/totals)
    if (method === 'POST' && pathname === '/api/public/orders') {
      verifyTrustedOrigin(req);

      const orderLimit = checkRateLimit(`order-create:${getClientIp(req)}`, 10, 10 * 60 * 1000);
      if (!orderLimit.allowed) {
        return sendJson(
          req,
          res,
          429,
          { message: 'Too many order submissions. Please wait before trying again.' },
          { 'Retry-After': String(orderLimit.retryAfterSec) }
        );
      }

      const body = await readJsonBody(req);

      // Idempotency check prevents duplicate order submissions on double-click / retry
      const rawIdemKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();
      const idempotencyKey = rawIdemKey && /^[A-Za-z0-9_-]{12,80}$/.test(rawIdemKey) ? rawIdemKey : null;
      if (idempotencyKey) {
        const existingOrder = db.prepare('SELECT * FROM orders WHERE idempotency_key = ?').get(idempotencyKey);
        if (existingOrder) {
          return sendJson(req, res, 200, serializePublicOrderStatus(existingOrder, true));
        }
      }

      // Load live fulfillment & shipping settings from SQLite (server-authoritative)
      const storeSettings = serializePaymentSettings(
        db.prepare('SELECT * FROM payment_settings WHERE id = 1').get()
      ) || {
        shippingFee: 250,
        deliveryLabel: 'Delivery (LBC)',
        pickupEnabled: true,
        pickupLabel: 'Store Pickup (Daet)',
        pickupAddress: 'Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte',
      };

      // Strictly allowlist & validate customer fields (ignore any client-sent price/total/status/paymentStatus/shipping)
      const customerName = cleanText(body.fullName ?? body.customerName, 120, 'Full name', {
        required: true,
        minLen: 2,
      });
      const email = cleanEmail(body.email, { required: true });
      const phone = cleanText(body.mobileNumber ?? body.phone, 24, 'Mobile number', { required: true });
      if (!PHONE_RE.test(phone)) {
        throw new HttpError(400, 'Please enter a valid mobile number.');
      }

      const rawDelivery = String(body.deliveryMethod || 'delivery').trim().toLowerCase();
      const isPickup = rawDelivery === 'pickup' || rawDelivery === 'store_pickup' || rawDelivery.includes('pickup');
      if (isPickup && !storeSettings.pickupEnabled) {
        throw new HttpError(400, 'Store pickup is currently unavailable. Please select delivery.');
      }

      const deliveryMethod = isPickup ? storeSettings.pickupLabel : storeSettings.deliveryLabel;
      const rawAddress = cleanText(body.deliveryAddress ?? body.address, 400, 'Delivery address', {
        required: !isPickup,
        minLen: isPickup ? 0 : 5,
      });
      const address = isPickup
        ? rawAddress || `Store Pickup — ${storeSettings.pickupAddress}`
        : rawAddress;

      const notes = cleanText(body.notes, 500, 'Order notes');
      const rawMethod = cleanText(body.paymentMethod || 'QRPh', 30, 'Payment method', { required: true });
      if (!ALLOWED_PAYMENT_METHODS.has(rawMethod)) {
        throw new HttpError(400, 'Selected payment method is not supported. Please pay via QRPh.');
      }
      const paymentMethod = 'QRPh';

      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (rawItems.length === 0 || rawItems.length > 50) {
        throw new HttpError(400, 'Order must contain between 1 and 50 items.');
      }

      // Consolidate duplicate product IDs in the cart so stock is verified accurately
      const qtyByProductId = new Map();
      for (const reqItem of rawItems) {
        if (!reqItem || typeof reqItem !== 'object') {
          throw new HttpError(400, 'Invalid item in order.');
        }
        const prodId = cleanText(reqItem.id, 64, 'Product ID', { required: true });
        const qty = Number(reqItem.quantity);
        if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
          throw new HttpError(400, 'Item quantity must be an integer between 1 and 99.');
        }
        qtyByProductId.set(prodId, (qtyByProductId.get(prodId) || 0) + qty);
      }

      const proofOfPayment = body.proofOfPayment
        ? persistUploadedFile(body.proofOfPayment, 'proof', { allowPdf: true, isPrivate: true })
        : '';

      // Atomic DB transaction: verify published status, verify stock, compute server prices, decrement stock, save order
      const createdRow = runInTransaction(() => {
        const verifiedItems = [];
        let subtotal = 0;
        const now = new Date().toISOString();

        for (const [prodId, qty] of qtyByProductId.entries()) {
          const prodRow = db
            .prepare(
              `SELECT * FROM products
               WHERE id = ?
                 AND show_on_website = 1
                 AND visibility_status = 'Published'`
            )
            .get(prodId);

          if (!prodRow) {
            throw new HttpError(400, 'One or more items in your cart are unavailable or no longer published.');
          }

          if (Number(prodRow.stock) < qty) {
            throw new HttpError(
              409,
              `Insufficient stock for "${prodRow.name}". Only ${prodRow.stock} available.`
            );
          }

          // Atomic conditional decrement guarantees stock can NEVER become negative
          const updateRes = db
            .prepare(
              `UPDATE products
               SET stock = stock - ?,
                   sales = sales + ?,
                   visibility_status = CASE WHEN stock - ? <= 0 THEN 'Out of Stock' ELSE visibility_status END,
                   updated_at = ?
               WHERE id = ? AND stock >= ?`
            )
            .run(qty, qty, qty, now, prodId, qty);

          if (!updateRes || updateRes.changes !== 1) {
            throw new HttpError(409, `Insufficient stock for "${prodRow.name}". Please refresh your cart.`);
          }

          // Authoritative price strictly from SQLite (never trusts frontend price)
          const unitPrice = Number(prodRow.price);
          subtotal += unitPrice * qty;
          verifiedItems.push({
            productId: prodRow.id,
            name: prodRow.name,
            qty,
            price: unitPrice,
            image: prodRow.image || '',
          });
        }

        const shipping = isPickup ? 0 : Math.max(0, Number(storeSettings.shippingFee) || 0);
        const total = subtotal + shipping;
        const orderId = `NHY-${Date.now().toString().slice(-6)}${crypto.randomInt(10, 99)}`;
        const trackingToken = crypto.randomBytes(24).toString('hex');

        // Always enforce status = 'Pending' and payment_status = 'Payment Pending' for customer orders
        db.prepare(
          `INSERT INTO orders (
             id, tracking_token, idempotency_key, customer_name, email, phone, address,
             delivery_method, payment_method, payment_status, payment_verified_at, status, items_json,
             subtotal, shipping, total, proof_of_payment, notes, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Payment Pending', NULL, 'Pending', ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          orderId,
          trackingToken,
          idempotencyKey,
          customerName,
          email,
          phone,
          address,
          deliveryMethod,
          paymentMethod,
          JSON.stringify(verifiedItems),
          subtotal,
          shipping,
          total,
          proofOfPayment,
          notes,
          now,
          now
        );

        const existingCust = db.prepare('SELECT * FROM customers WHERE LOWER(email) = LOWER(?)').get(email);
        if (existingCust) {
          const nextCustAddress = isPickup && existingCust.address ? existingCust.address : address;
          db.prepare(
            `UPDATE customers
             SET name = ?, phone = ?, address = ?, orders_count = orders_count + 1,
                 total_spent = total_spent + ?, status = 'Active', updated_at = ?
             WHERE id = ?`
          ).run(customerName, phone, nextCustAddress, total, now, existingCust.id);
        } else {
          const custId = `CUS-${Date.now().toString().slice(-6)}${crypto.randomInt(10, 99)}`;
          db.prepare(
            `INSERT INTO customers (id, name, email, phone, address, orders_count, total_spent, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 1, ?, 'New', ?, ?)`
          ).run(custId, customerName, email, phone, address, total, now, now);
        }

        return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
      });

      const fullOrder = serializeOrder(createdRow);
      const trackingUrl = buildOrderTrackingUrl(req, createdRow);

      // Send at most one confirmation email per order (guarded by confirmation_email_sent_at)
      if (!createdRow.confirmation_email_sent_at) {
        sendOrderConfirmationEmail({ order: fullOrder, trackingUrl })
          .then((result) => {
            db.prepare('UPDATE orders SET confirmation_email_sent_at = ? WHERE id = ? AND confirmation_email_sent_at IS NULL').run(
              new Date().toISOString(),
              createdRow.id
            );
            console.log(
              `[NIHAYA Mail] Order #${createdRow.id} confirmation email ${result?.delivered ? 'delivered' : 'logged'} via ${result?.mode || 'unknown'} to ${fullOrder.email}`
            );
          })
          .catch((err) => {
            console.error('[NIHAYA Mail] Failed to send order confirmation email:', err && err.message ? err.message : err);
          });

        // Also notify the store admin of the new order
        const adminRow = db.prepare('SELECT email FROM admins ORDER BY created_at ASC LIMIT 1').get();
        const adminEmail =
          (process.env.ADMIN_NOTIFY_EMAIL || '').trim() ||
          (process.env.SMTP_USER || '').trim() ||
          (adminRow && adminRow.email && !adminRow.email.endsWith('.local') ? adminRow.email : '');
        if (adminEmail) {
          const adminOrdersUrl = `${getPublicBaseUrl(req)}/admin/orders.html?search=${encodeURIComponent(createdRow.id)}`;
          sendAdminNewOrderEmail({ to: adminEmail, order: fullOrder, adminOrdersUrl })
            .then((result) => {
              console.log(
                `[NIHAYA Mail] Admin alert for Order #${createdRow.id} ${result?.delivered ? 'delivered' : 'logged'} via ${result?.mode || 'unknown'} to ${adminEmail}`
              );
            })
            .catch((err) => {
              console.error('[NIHAYA Mail] Failed to send admin new-order alert:', err && err.message ? err.message : err);
            });
        }
      }

      return sendJson(req, res, 201, serializePublicOrderStatus(createdRow, true));
    }

    /* -----------------------------------------------------
       PROTECTED ADMIN ENDPOINTS
       All require valid HttpOnly admin session cookie + role;
       all mutating requests additionally require valid X-CSRF-Token.
       ----------------------------------------------------- */

    // --- Dashboard Overview ---
    if (method === 'GET' && pathname === '/api/dashboard/overview') {
      const auth = requireAdmin(req, res);
      if (!auth) return;

      const products = db.prepare('SELECT * FROM products').all().map(serializeProduct);
      const orders = db
        .prepare('SELECT * FROM orders ORDER BY datetime(created_at) DESC')
        .all()
        .map(serializeOrder);

      const activeOrders = orders.filter((o) => o.status !== 'Cancelled');
      const totalRevenue = activeOrders.reduce((sum, o) => sum + o.total, 0);
      const totalOrders = activeOrders.length;
      const avgOrder = activeOrders.length > 0 ? Math.round(totalRevenue / activeOrders.length) : 0;

      const todayDate = new Date();
      const todayKey = getLocalDateKey(todayDate);
      const weekStartDate = new Date(todayDate);
      weekStartDate.setDate(weekStartDate.getDate() - 6);
      const weekStartKey = getLocalDateKey(weekStartDate);
      const monthStartDate = new Date(todayDate);
      monthStartDate.setDate(monthStartDate.getDate() - 29);
      const monthStartKey = getLocalDateKey(monthStartDate);

      // Bucket active (non-cancelled) orders by local calendar date to match day labels
      const activeOrdersByDate = new Map();
      for (const o of activeOrders) {
        if (!o.createdAt) continue;
        const created = new Date(o.createdAt);
        if (Number.isNaN(created.getTime())) continue;
        const dateKey = getLocalDateKey(created);
        activeOrdersByDate.set(dateKey, (activeOrdersByDate.get(dateKey) || 0) + 1);
      }

      const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const weeklyOrders = [];
      for (let offset = 6; offset >= 0; offset--) {
        const d = new Date(todayDate);
        d.setDate(d.getDate() - offset);
        const key = getLocalDateKey(d);
        weeklyOrders.push({
          day: dayNames[d.getDay()],
          date: key,
          count: activeOrdersByDate.get(key) || 0,
        });
      }

      const perDayVisitors =
        Number(db.prepare('SELECT COUNT(*) AS count FROM site_visits WHERE visit_date = ?').get(todayKey)?.count) || 0;
      const perWeekVisitors =
        Number(db.prepare('SELECT COUNT(*) AS count FROM site_visits WHERE visit_date >= ?').get(weekStartKey)?.count) || 0;
      const perMonthVisitors =
        Number(db.prepare('SELECT COUNT(*) AS count FROM site_visits WHERE visit_date >= ?').get(monthStartKey)?.count) || 0;

      const activeOrders30d = activeOrders.filter((o) => {
        if (!o.createdAt) return false;
        const created = new Date(o.createdAt);
        if (Number.isNaN(created.getTime())) return false;
        return getLocalDateKey(created) >= monthStartKey;
      }).length;

      const rawConversion = perMonthVisitors > 0 ? Math.min(100, (activeOrders30d / perMonthVisitors) * 100) : 0;
      const conversionRate =
        rawConversion === 0
          ? '0%'
          : Number.isInteger(rawConversion)
            ? `${rawConversion}%`
            : `${rawConversion.toFixed(1)}%`;

      return sendJson(req, res, 200, {
        account: auth.admin,
        totalRevenue,
        totalOrders,
        avgOrder,
        conversionRate,
        revenueGrowthLabel: 'Live totals from shared database',
        visitors: { perDay: perDayVisitors, perWeek: perWeekVisitors, perMonth: perMonthVisitors },
        weeklyOrders,
        recentOrders: orders.slice(0, 4),
        bestSellers: [...products].sort((a, b) => b.sales - a.sales).slice(0, 4),
        stockWatch: [...products].sort((a, b) => a.stock - b.stock).slice(0, 7),
        alerts: {
          lowStockCount: products.filter((p) => p.stock > 0 && p.stock <= 9).length,
          pendingPaymentsCount: activeOrders.filter((o) => o.paymentStatus === 'Payment Pending').length,
          failedPaymentsCount: activeOrders.filter((o) => o.paymentStatus === 'Payment Pending').length,
          pendingOrdersCount: orders.filter((o) => o.status === 'Pending').length,
        },
      });
    }

    // --- Sidebar Notification Counts (Unread Inquiries, Pending Orders, Pending Payments, Low Stock) ---
    if (method === 'GET' && pathname === '/api/notifications/counts') {
      const auth = requireAdmin(req, res);
      if (!auth) return;

      const unreadInquiries =
        Number(db.prepare("SELECT COUNT(*) AS count FROM inquiries WHERE status = 'Unread'").get()?.count) || 0;
      const pendingOrders =
        Number(db.prepare("SELECT COUNT(*) AS count FROM orders WHERE status = 'Pending'").get()?.count) || 0;
      const pendingPayments =
        Number(
          db
            .prepare(
              "SELECT COUNT(*) AS count FROM orders WHERE status != 'Cancelled' AND payment_status != 'Paid'"
            )
            .get()?.count
        ) || 0;
      const lowStock =
        Number(db.prepare('SELECT COUNT(*) AS count FROM products WHERE stock > 0 AND stock <= 9').get()?.count) || 0;

      return sendJson(req, res, 200, {
        unreadInquiries,
        pendingOrders,
        pendingPayments,
        lowStock,
      });
    }

    // --- Admin Account Profile & Password (role/roleCode strictly non-editable to prevent privilege escalation) ---
    if (pathname === '/api/account/profile') {
      if (method === 'GET') {
        const auth = requireAdmin(req, res);
        if (!auth) return;
        return sendJson(req, res, 200, auth.admin);
      }

      if (method === 'PUT') {
        const auth = requireAdmin(req, res, { requireCsrf: true });
        if (!auth) return;

        const body = await readJsonBody(req);
        const fullName = cleanText(body.fullName ?? auth.admin.fullName, 120, 'Full name', {
          required: true,
          minLen: 2,
        });
        const username = cleanText(body.username ?? auth.admin.username, 60, 'Username', {
          required: true,
          minLen: 3,
        });
        const email = cleanEmail(body.email ?? auth.admin.email, { required: true });
        const mobile = cleanText(body.mobile ?? auth.admin.mobile, 24, 'Mobile number');
        const photo =
          body.photo !== undefined
            ? persistUploadedFile(body.photo, 'avatar')
            : auth.admin.photo;

        const now = new Date().toISOString();
        db.prepare(
          `UPDATE admins
           SET full_name = ?, username = ?, email = ?, mobile = ?, photo = ?, updated_at = ?
           WHERE id = ?`
        ).run(fullName, username, email, mobile, photo, now, auth.admin.id);

        const updated = db.prepare('SELECT * FROM admins WHERE id = ?').get(auth.admin.id);
        return sendJson(req, res, 200, serializeAdmin(updated));
      }
    }

    if (method === 'PUT' && pathname === '/api/account/password') {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return;

      const body = await readJsonBody(req);
      const currentPassword = String(body.currentPassword || '');
      const newPassword = String(body.newPassword || '');

      if (!currentPassword || !newPassword) {
        throw new HttpError(400, 'Current password and new password are required.');
      }
      if (newPassword.length < 10 || newPassword.length > 200) {
        throw new HttpError(400, 'New password must be between 10 and 200 characters.');
      }
      if (!verifyPassword(currentPassword, auth.adminRow.password_hash).valid) {
        throw new HttpError(400, 'Current password is incorrect.');
      }

      const now = new Date().toISOString();
      db.prepare('UPDATE admins SET password_hash = ?, updated_at = ? WHERE id = ?').run(
        hashPassword(newPassword),
        now,
        auth.admin.id
      );

      // Revoke all other sessions and rotate current session
      db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(auth.admin.id);
      const { rawSid, csrfToken } = createAdminSession(auth.admin.id);

      return sendJson(
        req,
        res,
        200,
        { updated: true, csrfToken },
        { 'Set-Cookie': buildSessionCookie(req, rawSid) }
      );
    }

    // --- Admin Payment & QRPh Settings ---
    if (pathname === '/api/settings/payment') {
      if (method === 'GET') {
        const auth = requireAdmin(req, res);
        if (!auth) return;
        const row = db.prepare('SELECT * FROM payment_settings WHERE id = 1').get();
        return sendJson(req, res, 200, serializePaymentSettings(row));
      }

      if (method === 'PUT') {
        const auth = requireAdmin(req, res, { requireCsrf: true });
        if (!auth) return;

        const body = await readJsonBody(req);
        const existing = db.prepare('SELECT * FROM payment_settings WHERE id = 1').get();
        const methodLabel = cleanText(body.methodLabel ?? existing.method_label ?? 'QRPh', 40, 'Payment method label', {
          required: true,
        });
        const accountName = cleanText(body.accountName ?? existing.account_name, 120, 'Account name', {
          required: true,
          minLen: 2,
        });
        const accountNumber = cleanText(body.accountNumber ?? existing.account_number, 60, 'Account number');
        const bankOrWallet = cleanText(body.bankOrWallet ?? existing.bank_or_wallet, 120, 'Supported apps / bank');
        const instructions = cleanText(body.instructions ?? existing.instructions, 400, 'Payment instructions');
        const qrImage =
          body.qrImage !== undefined
            ? persistUploadedFile(body.qrImage, 'qrph')
            : existing.qr_image;

        const shippingFee =
          body.shippingFee !== undefined ? Number(body.shippingFee) : Number(existing.shipping_fee ?? 250);
        if (!Number.isFinite(shippingFee) || shippingFee < 0 || shippingFee > 100000) {
          throw new HttpError(400, 'Shipping fee must be a valid amount between 0 and 100,000.');
        }

        const deliveryLabel = cleanText(
          body.deliveryLabel ?? existing.delivery_label ?? 'Delivery (LBC)',
          80,
          'Delivery label',
          { required: true, minLen: 2 }
        );
        const pickupEnabled =
          body.pickupEnabled !== undefined ? (body.pickupEnabled ? 1 : 0) : existing.pickup_enabled ?? 1;
        const pickupLabel = cleanText(
          body.pickupLabel ?? existing.pickup_label ?? 'Store Pickup (Daet)',
          80,
          'Store pickup label',
          { required: true, minLen: 2 }
        );
        const pickupAddress = cleanText(
          body.pickupAddress ?? existing.pickup_address ?? 'Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte',
          240,
          'Pickup store address',
          { required: true, minLen: 5 }
        );
        const pickupHours = cleanText(
          body.pickupHours ?? existing.pickup_hours ?? 'Mon – Sun, 9:00 AM – 9:00 PM',
          120,
          'Pickup hours'
        );

        const now = new Date().toISOString();
        db.prepare(
          `UPDATE payment_settings
           SET method_label = ?, account_name = ?, account_number = ?, bank_or_wallet = ?,
               qr_image = ?, instructions = ?, shipping_fee = ?, delivery_label = ?,
               pickup_enabled = ?, pickup_label = ?, pickup_address = ?, pickup_hours = ?, updated_at = ?
           WHERE id = 1`
        ).run(
          methodLabel,
          accountName,
          accountNumber,
          bankOrWallet,
          qrImage,
          instructions,
          shippingFee,
          deliveryLabel,
          pickupEnabled,
          pickupLabel,
          pickupAddress,
          pickupHours,
          now
        );

        const updated = db.prepare('SELECT * FROM payment_settings WHERE id = 1').get();
        return sendJson(req, res, 200, serializePaymentSettings(updated));
      }
    }

    // --- Admin Categories CRUD ---
    if (pathname === '/api/categories') {
      if (method === 'GET') {
        const auth = requireAdmin(req, res);
        if (!auth) return;
        const rows = db.prepare('SELECT * FROM categories ORDER BY name ASC').all();
        return sendJson(req, res, 200, rows.map(serializeCategory));
      }

      if (method === 'POST') {
        const auth = requireAdmin(req, res, { requireCsrf: true });
        if (!auth) return;

        const body = await readJsonBody(req);
        const name = cleanText(body.name, 80, 'Category name', { required: true, minLen: 2 });
        const slug = slugify(name);

        const duplicate = db
          .prepare('SELECT id FROM categories WHERE LOWER(name) = LOWER(?) OR LOWER(slug) = LOWER(?)')
          .get(name, slug);
        if (duplicate) {
          throw new HttpError(409, `Category "${name}" already exists.`);
        }

        const stockStatus = cleanText(body.stockStatus || 'In stock', 30, 'Stock status');
        const visibility = cleanText(body.visibility || 'Visible in shop', 30, 'Visibility');
        if (!ALLOWED_CATEGORY_STOCK.has(stockStatus)) {
          throw new HttpError(400, 'Invalid category stock status.');
        }
        if (!ALLOWED_CATEGORY_VISIBILITY.has(visibility)) {
          throw new HttpError(400, 'Invalid category visibility.');
        }

        const now = new Date().toISOString();
        const id = `cat-${slug}-${Date.now().toString().slice(-4)}`;
        const image = persistUploadedFile(body.image, 'cat');

        db.prepare(
          `INSERT INTO categories (id, name, slug, image, stock_status, visibility, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, name, slug, image, stockStatus, visibility, now, now);

        return sendJson(req, res, 201, serializeCategory(db.prepare('SELECT * FROM categories WHERE id = ?').get(id)));
      }
    }

    const catIdMatch = pathname.match(/^\/api\/categories\/([^/]+)$/);
    if (catIdMatch) {
      const auth = requireAdmin(req, res, { requireCsrf: method !== 'GET' });
      if (!auth) return;

      const id = decodeURIComponent(catIdMatch[1]).slice(0, 80);
      const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Category not found.');

      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const name = cleanText(body.name ?? existing.name, 80, 'Category name', { required: true, minLen: 2 });
        const slug = slugify(name);
        const stockStatus = cleanText(body.stockStatus ?? existing.stock_status, 30, 'Stock status');
        const visibility = cleanText(body.visibility ?? existing.visibility, 30, 'Visibility');

        if (!ALLOWED_CATEGORY_STOCK.has(stockStatus)) {
          throw new HttpError(400, 'Invalid category stock status.');
        }
        if (!ALLOWED_CATEGORY_VISIBILITY.has(visibility)) {
          throw new HttpError(400, 'Invalid category visibility.');
        }

        const image =
          body.image !== undefined ? persistUploadedFile(body.image, 'cat') : existing.image;
        const now = new Date().toISOString();

        runInTransaction(() => {
          db.prepare(
            `UPDATE categories
             SET name = ?, slug = ?, image = ?, stock_status = ?, visibility = ?, updated_at = ?
             WHERE id = ?`
          ).run(name, slug, image, stockStatus, visibility, now, id);

          if (name !== existing.name) {
            db.prepare('UPDATE products SET category = ?, updated_at = ? WHERE category = ?').run(
              name,
              now,
              existing.name
            );
          }
        });

        return sendJson(req, res, 200, serializeCategory(db.prepare('SELECT * FROM categories WHERE id = ?').get(id)));
      }

      if (method === 'DELETE') {
        db.prepare('DELETE FROM categories WHERE id = ?').run(id);
        return sendJson(req, res, 200, { deleted: true, id });
      }
    }

    // --- Admin Products CRUD & Visibility ---
    if (pathname === '/api/products') {
      if (method === 'GET') {
        const auth = requireAdmin(req, res);
        if (!auth) return;

        const sp = parsedUrl.searchParams;
        const paged = parsePagination(sp, { defaultLimit: 10 });
        const q = (sp.get('q') || sp.get('search') || '').trim().toLowerCase().slice(0, 120);
        const category = (sp.get('category') || '').trim();
        const filter = (sp.get('filter') || '').trim();
        const sortParam = (sp.get('sort') || 'created_at').trim().toLowerCase();
        const dir = String(sp.get('dir') || 'desc').trim().toLowerCase() === 'asc' ? 'ASC' : 'DESC';

        const wantsPaginated =
          paged.hasExplicit ||
          Boolean(q) ||
          Boolean(category && category !== 'All') ||
          Boolean(filter && filter !== 'All') ||
          sp.has('sort') ||
          sp.has('dir');

        if (!wantsPaginated) {
          const rows = db.prepare('SELECT * FROM products ORDER BY datetime(created_at) DESC').all();
          return sendJson(req, res, 200, rows.map(serializeProduct));
        }

        const where = [];
        const params = [];
        if (q) {
          const like = `%${q}%`;
          where.push('(LOWER(name) LIKE ? OR LOWER(category) LIKE ? OR LOWER(brand) LIKE ?)');
          params.push(like, like, like);
        }
        if (category && category !== 'All') {
          where.push('category = ?');
          params.push(category);
        }
        if (filter && filter !== 'All') {
          if (filter === 'Published') {
            where.push("visibility_status = 'Published' AND show_on_website = 1 AND stock > 0");
          } else if (filter === 'Hidden') {
            where.push("(visibility_status = 'Hidden' OR show_on_website = 0)");
          } else if (filter === 'Out of Stock' || filter === 'Out of stock') {
            where.push("(visibility_status = 'Out of Stock' OR stock <= 0)");
          } else if (filter === 'Low stock') {
            where.push('stock > 0 AND stock <= 9');
          }
        }

        const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
        const sortColumnMap = {
          name: 'LOWER(name)',
          price: 'price',
          stock: 'stock',
          sales: 'sales',
          category: 'LOWER(category)',
          created_at: 'datetime(created_at)',
        };
        const orderCol = sortColumnMap[sortParam] || 'datetime(created_at)';
        const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM products ${whereSql}`).get(...params)?.count) || 0;
        const totalPages = Math.max(1, Math.ceil(total / paged.limit));
        const safePage = Math.min(paged.page, totalPages);
        const offset = (safePage - 1) * paged.limit;

        const rows = db
          .prepare(`SELECT * FROM products ${whereSql} ORDER BY ${orderCol} ${dir}, datetime(created_at) DESC LIMIT ? OFFSET ?`)
          .all(...params, paged.limit, offset)
          .map(serializeProduct);

        const summaryRow = db
          .prepare(
            `SELECT
               COUNT(*) AS totalProducts,
               SUM(CASE WHEN visibility_status = 'Published' AND show_on_website = 1 AND stock > 0 THEN 1 ELSE 0 END) AS publishedCount,
               SUM(CASE WHEN visibility_status = 'Hidden' OR show_on_website = 0 THEN 1 ELSE 0 END) AS hiddenCount,
               SUM(CASE WHEN stock > 0 AND stock <= 9 THEN 1 ELSE 0 END) AS lowStockCount
             FROM products`
          )
          .get();

        return sendJson(req, res, 200, {
          items: rows,
          summary: {
            totalProducts: Number(summaryRow?.totalProducts) || 0,
            publishedCount: Number(summaryRow?.publishedCount) || 0,
            hiddenCount: Number(summaryRow?.hiddenCount) || 0,
            lowStockCount: Number(summaryRow?.lowStockCount) || 0,
          },
          pagination: {
            page: safePage,
            limit: paged.limit,
            total,
            totalPages,
          },
        });
      }

      if (method === 'POST') {
        const auth = requireAdmin(req, res, { requireCsrf: true });
        if (!auth) return;

        const body = await readJsonBody(req);
        const name = cleanText(body.name, 160, 'Product name', { required: true, minLen: 2 });
        const category = cleanText(body.category, 80, 'Category', { required: true });
        const price = Number(body.price);
        const stock = Number(body.stock);

        if (!Number.isFinite(price) || price < 0 || price > 10_000_000) {
          throw new HttpError(400, 'Product price must be between 0 and 10,000,000.');
        }
        if (!Number.isInteger(stock) || stock < 0 || stock > 1_000_000) {
          throw new HttpError(400, 'Stock quantity must be a whole number (0 or greater).');
        }

        if (body.visibilityStatus !== undefined && !ALLOWED_VISIBILITY_STATUSES.has(String(body.visibilityStatus))) {
          throw new HttpError(400, 'Visibility status must be Published, Hidden, or Out of Stock.');
        }

        const specs = cleanSpecs(body.specs);
        const brand = cleanText(body.brand ?? specs.brand ?? 'NIHAYA', 80, 'Brand') || 'NIHAYA';
        const description = cleanText(body.description, 3000, 'Description');
        const boxContents = cleanText(body.boxContents, 500, 'Box contents');
        const featured = body.featured ? 1 : 0;
        const { visibilityStatus, showOnWebsite } = normalizeVisibility(
          body.visibilityStatus,
          body.showOnWebsite,
          stock
        );

        const image = persistUploadedFile(body.image, 'prod');
        const gallery = persistGallery(body.gallery);
        const now = new Date().toISOString();
        const id = `PRD-${Date.now().toString().slice(-6)}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

        db.prepare(
          `INSERT INTO products (
             id, name, slug, category, brand, description, box_contents,
             price, stock, sales, featured, show_on_website, visibility_status,
             image, gallery_json, specs_json, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          name,
          slugify(name),
          category,
          brand,
          description,
          boxContents,
          price,
          stock,
          featured,
          showOnWebsite,
          visibilityStatus,
          image,
          JSON.stringify(gallery),
          JSON.stringify(specs),
          now,
          now
        );

        return sendJson(req, res, 201, serializeProduct(db.prepare('SELECT * FROM products WHERE id = ?').get(id)));
      }
    }

    if (method === 'GET' && pathname === '/api/products/export') {
      const auth = requireAdmin(req, res);
      if (!auth) return;

      const sp = parsedUrl.searchParams;
      const q = (sp.get('q') || sp.get('search') || '').trim().toLowerCase().slice(0, 120);
      const category = (sp.get('category') || '').trim();
      const filter = (sp.get('filter') || '').trim();

      const where = [];
      const params = [];
      if (q) {
        const like = `%${q}%`;
        where.push('(LOWER(name) LIKE ? OR LOWER(category) LIKE ? OR LOWER(brand) LIKE ?)');
        params.push(like, like, like);
      }
      if (category && category !== 'All') {
        where.push('category = ?');
        params.push(category);
      }
      if (filter && filter !== 'All') {
        if (filter === 'Published') where.push("visibility_status = 'Published' AND show_on_website = 1 AND stock > 0");
        else if (filter === 'Hidden') where.push("(visibility_status = 'Hidden' OR show_on_website = 0)");
        else if (filter === 'Out of Stock' || filter === 'Out of stock') where.push("(visibility_status = 'Out of Stock' OR stock <= 0)");
        else if (filter === 'Low stock') where.push('stock > 0 AND stock <= 9');
      }
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const rows = db
        .prepare(`SELECT * FROM products ${whereSql} ORDER BY LOWER(name) ASC`)
        .all(...params)
        .map(serializeProduct);

      return sendCsv(
        req,
        res,
        `nihaya-inventory-${getLocalDateKey()}.csv`,
        ['Product ID', 'Name', 'Category', 'Brand', 'Price (PHP)', 'Stock', 'Sales', 'Visibility', 'Featured', 'Updated At'],
        rows.map((p) => [
          p.id,
          p.name,
          p.category,
          p.brand,
          p.price,
          p.stock,
          p.sales,
          p.visibilityStatus,
          p.featured ? 'Yes' : 'No',
          p.updatedAt,
        ])
      );
    }

    const prodVisMatch = pathname.match(/^\/api\/products\/([^/]+)\/visibility$/);
    if (method === 'PATCH' && prodVisMatch) {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return;

      const id = decodeURIComponent(prodVisMatch[1]).slice(0, 64);
      const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Product not found.');

      const body = await readJsonBody(req);
      const requestedStatus = String(body.visibilityStatus || '').trim();
      if (requestedStatus && !ALLOWED_VISIBILITY_STATUSES.has(requestedStatus)) {
        throw new HttpError(400, 'Visibility status must be Published, Hidden, or Out of Stock.');
      }

      let finalStatus;
      let finalShow;
      if (requestedStatus === 'Hidden') {
        finalStatus = 'Hidden';
        finalShow = 0;
      } else if (requestedStatus === 'Out of Stock') {
        finalStatus = 'Out of Stock';
        finalShow = 1;
      } else if (requestedStatus === 'Published') {
        finalStatus = 'Published';
        finalShow = 1;
      } else {
        const norm = normalizeVisibility(existing.visibility_status, body.showOnWebsite, existing.stock);
        finalStatus = norm.visibilityStatus;
        finalShow = norm.showOnWebsite;
      }

      db.prepare(
        'UPDATE products SET visibility_status = ?, show_on_website = ?, updated_at = ? WHERE id = ?'
      ).run(finalStatus, finalShow, new Date().toISOString(), id);

      return sendJson(req, res, 200, serializeProduct(db.prepare('SELECT * FROM products WHERE id = ?').get(id)));
    }

    const prodIdMatch = pathname.match(/^\/api\/products\/([^/]+)$/);
    if (prodIdMatch) {
      const auth = requireAdmin(req, res, { requireCsrf: method !== 'GET' });
      if (!auth) return;

      const id = decodeURIComponent(prodIdMatch[1]).slice(0, 64);
      const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Product not found.');

      if (method === 'GET') {
        return sendJson(req, res, 200, serializeProduct(existing));
      }

      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const name = cleanText(body.name ?? existing.name, 160, 'Product name', { required: true, minLen: 2 });
        const category = cleanText(body.category ?? existing.category, 80, 'Category', { required: true });
        const price = body.price !== undefined ? Number(body.price) : existing.price;
        const stock = body.stock !== undefined ? Number(body.stock) : existing.stock;

        if (!Number.isFinite(price) || price < 0 || price > 10_000_000) {
          throw new HttpError(400, 'Product price must be between 0 and 10,000,000.');
        }
        if (!Number.isInteger(stock) || stock < 0 || stock > 1_000_000) {
          throw new HttpError(400, 'Stock quantity must be a whole number (0 or greater).');
        }
        if (body.visibilityStatus !== undefined && !ALLOWED_VISIBILITY_STATUSES.has(String(body.visibilityStatus))) {
          throw new HttpError(400, 'Visibility status must be Published, Hidden, or Out of Stock.');
        }

        const existingSpecs = (() => {
          try {
            return JSON.parse(existing.specs_json || '{}');
          } catch {
            return {};
          }
        })();
        const specs = body.specs !== undefined ? cleanSpecs(body.specs) : existingSpecs;
        const brand = cleanText(body.brand ?? specs.brand ?? existing.brand, 80, 'Brand') || 'NIHAYA';
        const description =
          body.description !== undefined ? cleanText(body.description, 3000, 'Description') : existing.description;
        const boxContents =
          body.boxContents !== undefined ? cleanText(body.boxContents, 500, 'Box contents') : existing.box_contents;
        const featured = body.featured !== undefined ? (body.featured ? 1 : 0) : existing.featured;

        const { visibilityStatus, showOnWebsite } = normalizeVisibility(
          body.visibilityStatus !== undefined ? body.visibilityStatus : existing.visibility_status,
          body.showOnWebsite !== undefined ? body.showOnWebsite : Boolean(existing.show_on_website),
          stock
        );

        const image =
          body.image !== undefined ? persistUploadedFile(body.image, 'prod') : existing.image;
        const galleryJson =
          body.gallery !== undefined
            ? JSON.stringify(persistGallery(body.gallery))
            : existing.gallery_json;

        db.prepare(
          `UPDATE products
           SET name = ?, slug = ?, category = ?, brand = ?, description = ?, box_contents = ?,
               price = ?, stock = ?, featured = ?, show_on_website = ?, visibility_status = ?,
               image = ?, gallery_json = ?, specs_json = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          name,
          slugify(name),
          category,
          brand,
          description,
          boxContents,
          price,
          stock,
          featured,
          showOnWebsite,
          visibilityStatus,
          image,
          galleryJson,
          JSON.stringify(specs),
          new Date().toISOString(),
          id
        );

        return sendJson(req, res, 200, serializeProduct(db.prepare('SELECT * FROM products WHERE id = ?').get(id)));
      }

      if (method === 'DELETE') {
        db.prepare('DELETE FROM products WHERE id = ?').run(id);
        return sendJson(req, res, 200, { deleted: true, id });
      }
    }

    // --- Admin Orders Management ---
    if (method === 'GET' && pathname === '/api/orders') {
      const auth = requireAdmin(req, res);
      if (!auth) return;

      const sp = parsedUrl.searchParams;
      const paged = parsePagination(sp, { defaultLimit: 10 });
      const q = (sp.get('q') || sp.get('search') || '').trim().toLowerCase().slice(0, 120);
      const status = (sp.get('status') || '').trim();
      const paymentStatus = (sp.get('paymentStatus') || '').trim();
      const sortParam = (sp.get('sort') || 'date').trim().toLowerCase();
      const dir = String(sp.get('dir') || 'desc').trim().toLowerCase() === 'asc' ? 'ASC' : 'DESC';

      const where = [];
      const params = [];
      if (q) {
        const like = `%${q}%`;
        where.push(
          '(LOWER(id) LIKE ? OR LOWER(customer_name) LIKE ? OR LOWER(email) LIKE ? OR LOWER(items_json) LIKE ?)'
        );
        params.push(like, like, like, like);
      }
      if (status && status !== 'All' && ALLOWED_ORDER_STATUSES.has(status)) {
        where.push('status = ?');
        params.push(status);
      }
      if (paymentStatus && paymentStatus !== 'All' && ALLOWED_PAYMENT_STATUSES.has(paymentStatus)) {
        where.push('payment_status = ?');
        params.push(paymentStatus);
      }

      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const sortColumnMap = {
        id: 'LOWER(id)',
        customer: 'LOWER(customer_name)',
        total: 'total',
        status: 'status',
        payment: 'payment_status',
        date: 'datetime(created_at)',
      };
      const orderCol = sortColumnMap[sortParam] || 'datetime(created_at)';

      const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM orders ${whereSql}`).get(...params)?.count) || 0;
      const totalPages = Math.max(1, Math.ceil(total / paged.limit));
      const safePage = Math.min(paged.page, totalPages);
      const offset = (safePage - 1) * paged.limit;

      const querySql = paged.hasExplicit
        ? `SELECT * FROM orders ${whereSql} ORDER BY ${orderCol} ${dir}, datetime(created_at) DESC LIMIT ? OFFSET ?`
        : `SELECT * FROM orders ${whereSql} ORDER BY ${orderCol} ${dir}, datetime(created_at) DESC`;
      const queryParams = paged.hasExplicit ? [...params, paged.limit, offset] : params;
      const items = db.prepare(querySql).all(...queryParams).map(serializeOrder);

      const summaryRow = db
        .prepare(
          `SELECT
             COUNT(*) AS totalOrders,
             SUM(CASE WHEN status = 'Pending' THEN 1 ELSE 0 END) AS pendingCount,
             SUM(CASE WHEN status = 'Processing' THEN 1 ELSE 0 END) AS processingCount,
             SUM(CASE WHEN status = 'Delivered' THEN 1 ELSE 0 END) AS deliveredCount,
             SUM(CASE WHEN payment_status = 'Paid' THEN 1 ELSE 0 END) AS paidCount,
             SUM(CASE WHEN payment_status = 'Payment Pending' AND status != 'Cancelled' THEN 1 ELSE 0 END) AS paymentPendingCount
           FROM orders`
        )
        .get();

      return sendJson(req, res, 200, {
        items,
        summary: {
          totalOrders: Number(summaryRow?.totalOrders) || 0,
          pendingCount: Number(summaryRow?.pendingCount) || 0,
          processingCount: Number(summaryRow?.processingCount) || 0,
          deliveredCount: Number(summaryRow?.deliveredCount) || 0,
          paidCount: Number(summaryRow?.paidCount) || 0,
          paymentPendingCount: Number(summaryRow?.paymentPendingCount) || 0,
        },
        pagination: {
          page: paged.hasExplicit ? safePage : 1,
          limit: paged.hasExplicit ? paged.limit : Math.max(items.length, 1),
          total,
          totalPages: paged.hasExplicit ? totalPages : 1,
        },
      });
    }

    if (method === 'GET' && pathname === '/api/orders/export') {
      const auth = requireAdmin(req, res);
      if (!auth) return;

      const sp = parsedUrl.searchParams;
      const q = (sp.get('q') || sp.get('search') || '').trim().toLowerCase().slice(0, 120);
      const status = (sp.get('status') || '').trim();
      const paymentStatus = (sp.get('paymentStatus') || '').trim();

      const where = [];
      const params = [];
      if (q) {
        const like = `%${q}%`;
        where.push(
          '(LOWER(id) LIKE ? OR LOWER(customer_name) LIKE ? OR LOWER(email) LIKE ? OR LOWER(items_json) LIKE ?)'
        );
        params.push(like, like, like, like);
      }
      if (status && status !== 'All' && ALLOWED_ORDER_STATUSES.has(status)) {
        where.push('status = ?');
        params.push(status);
      }
      if (paymentStatus && paymentStatus !== 'All' && ALLOWED_PAYMENT_STATUSES.has(paymentStatus)) {
        where.push('payment_status = ?');
        params.push(paymentStatus);
      }
      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const rows = db
        .prepare(`SELECT * FROM orders ${whereSql} ORDER BY datetime(created_at) DESC`)
        .all(...params)
        .map(serializeOrder);

      return sendCsv(
        req,
        res,
        `nihaya-orders-${getLocalDateKey()}.csv`,
        [
          'Order ID',
          'Date',
          'Customer',
          'Email',
          'Mobile',
          'Fulfillment',
          'Courier',
          'Tracking Number',
          'Address / Location',
          'Items',
          'Subtotal (PHP)',
          'Shipping (PHP)',
          'Total (PHP)',
          'Payment Status',
          'Order Status',
          'Notes',
        ],
        rows.map((o) => [
          o.id,
          o.date,
          o.customerName,
          o.email,
          o.phone,
          o.deliveryMethod,
          String(o.deliveryMethod || '').toLowerCase().includes('pickup') ? 'Store Pickup' : 'LBC',
          String(o.deliveryMethod || '').toLowerCase().includes('pickup') ? '' : o.trackingNumber,
          o.address,
          o.items.map((i) => `${i.name} x ${i.qty}`).join('; '),
          o.subtotal,
          o.shipping,
          o.total,
          o.paymentStatus,
          o.status,
          o.notes,
        ])
      );
    }

    const orderTrackingMatch = pathname.match(/^\/api\/orders\/([^/]+)\/tracking$/);
    if (method === 'PATCH' && orderTrackingMatch) {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return;

      const id = decodeURIComponent(orderTrackingMatch[1]).slice(0, 64);
      const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Order not found.');

      const isPickup = String(existing.delivery_method || '').toLowerCase().includes('pickup');
      if (isPickup) {
        throw new HttpError(400, 'Store pickup orders do not require an LBC tracking number.');
      }

      const body = await readJsonBody(req);
      const trackingNumber = cleanText(body.trackingNumber, 80, 'LBC tracking number');

      db.prepare('UPDATE orders SET courier = ?, tracking_number = ?, updated_at = ? WHERE id = ?').run(
        'LBC',
        trackingNumber,
        new Date().toISOString(),
        id
      );
      const updatedRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      return sendJson(req, res, 200, serializeOrder(updatedRow));
    }

    const orderStatusMatch = pathname.match(/^\/api\/orders\/([^/]+)\/status$/);
    if (method === 'PATCH' && orderStatusMatch) {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return;

      const id = decodeURIComponent(orderStatusMatch[1]).slice(0, 64);
      const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Order not found.');

      const body = await readJsonBody(req);
      const status = String(body.status || '').trim();
      if (!ALLOWED_ORDER_STATUSES.has(status)) {
        throw new HttpError(400, 'Invalid order status.');
      }

      const isPickup = String(existing.delivery_method || '').toLowerCase().includes('pickup');
      const nextCourier = isPickup ? '' : 'LBC';
      const nextTracking = isPickup
        ? ''
        : body.trackingNumber !== undefined
          ? cleanText(body.trackingNumber, 80, 'LBC tracking number')
          : existing.tracking_number || '';

      db.prepare(
        'UPDATE orders SET status = ?, courier = ?, tracking_number = ?, updated_at = ? WHERE id = ?'
      ).run(status, nextCourier, nextTracking, new Date().toISOString(), id);
      const updatedRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      const updatedOrder = serializeOrder(updatedRow);
      if (status !== existing.status && status !== 'Pending') {
        sendOrderStatusUpdateEmail({
          order: updatedOrder,
          trackingUrl: buildOrderTrackingUrl(req, updatedRow),
        }).catch((err) => {
          console.error('[NIHAYA Mail] Failed to send order status email:', err && err.message ? err.message : err);
        });
      }
      return sendJson(req, res, 200, updatedOrder);
    }

    const orderPayMatch = pathname.match(/^\/api\/orders\/([^/]+)\/payment-status$/);
    if (method === 'PATCH' && orderPayMatch) {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return;

      const id = decodeURIComponent(orderPayMatch[1]).slice(0, 64);
      const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Order not found.');

      const body = await readJsonBody(req);
      const paymentStatus = String(body.paymentStatus || '').trim();
      if (!ALLOWED_PAYMENT_STATUSES.has(paymentStatus)) {
        throw new HttpError(400, 'Invalid payment status.');
      }
      const verifiedAt = paymentStatus === 'Paid' ? new Date().toISOString() : null;

      db.prepare(
        'UPDATE orders SET payment_status = ?, payment_verified_at = ?, updated_at = ? WHERE id = ?'
      ).run(paymentStatus, verifiedAt, new Date().toISOString(), id);
      const updatedRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      const updatedOrder = serializeOrder(updatedRow);
      if (paymentStatus === 'Paid' && existing.payment_status !== 'Paid') {
        sendPaymentVerifiedEmail({
          order: updatedOrder,
          trackingUrl: buildOrderTrackingUrl(req, updatedRow),
        }).catch((err) => {
          console.error('[NIHAYA Mail] Failed to send payment verified email:', err && err.message ? err.message : err);
        });
      }
      return sendJson(req, res, 200, updatedOrder);
    }

    const orderProofMatch = pathname.match(/^\/api\/orders\/([^/]+)\/proof$/);
    if (method === 'GET' && orderProofMatch) {
      const auth = requireAdmin(req, res);
      if (!auth) return;

      const id = decodeURIComponent(orderProofMatch[1]).slice(0, 64);
      const existing = db.prepare('SELECT proof_of_payment FROM orders WHERE id = ?').get(id);
      if (!existing || !existing.proof_of_payment) {
        return sendJson(req, res, 404, { message: 'Proof of payment not found.' });
      }

      const stored = String(existing.proof_of_payment).trim();
      const fileName = path.basename(stored);
      if (!/^[a-z0-9_-]+\.(png|jpg|webp|gif|pdf)$/i.test(fileName)) {
        return sendJson(req, res, 404, { message: 'Proof of payment not found.' });
      }

      const privatePath = path.join(PRIVATE_UPLOADS_DIR, fileName);
      if (fs.existsSync(privatePath) && fs.statSync(privatePath).isFile()) {
        return serveStaticFile(req, res, PRIVATE_UPLOADS_DIR, fileName, { isUpload: true, isPrivate: true });
      }

      // Backwards-compatible fallback for legacy proof files created before private_uploads/
      const legacyPath = path.join(UPLOADS_DIR, fileName);
      if (fs.existsSync(legacyPath) && fs.statSync(legacyPath).isFile()) {
        return serveStaticFile(req, res, UPLOADS_DIR, fileName, { isUpload: true, isPrivate: true });
      }

      return sendJson(req, res, 404, { message: 'Proof of payment file is missing.' });
    }

    const orderIdMatch = pathname.match(/^\/api\/orders\/([^/]+)$/);
    if (method === 'GET' && orderIdMatch) {
      const auth = requireAdmin(req, res);
      if (!auth) return;

      const id = decodeURIComponent(orderIdMatch[1]).slice(0, 64);
      const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Order not found.');
      return sendJson(req, res, 200, serializeOrder(existing));
    }

    // --- Admin Customers ---
    if (method === 'GET' && pathname === '/api/customers') {
      const auth = requireAdmin(req, res);
      if (!auth) return;

      const sp = parsedUrl.searchParams;
      const paged = parsePagination(sp, { defaultLimit: 10 });
      const q = (sp.get('q') || sp.get('search') || '').trim().toLowerCase().slice(0, 120);
      const status = (sp.get('status') || '').trim();
      const sortParam = (sp.get('sort') || 'joined').trim().toLowerCase();
      const dir = String(sp.get('dir') || 'desc').trim().toLowerCase() === 'asc' ? 'ASC' : 'DESC';

      const where = [];
      const params = [];
      if (q) {
        const like = `%${q}%`;
        where.push('(LOWER(name) LIKE ? OR LOWER(email) LIKE ? OR LOWER(phone) LIKE ?)');
        params.push(like, like, like);
      }
      if (status && status !== 'All' && ['Active', 'New', 'Inactive'].includes(status)) {
        where.push('status = ?');
        params.push(status);
      }

      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const sortColumnMap = {
        name: 'LOWER(name)',
        email: 'LOWER(email)',
        orders: 'orders_count',
        spent: 'total_spent',
        status: 'status',
        joined: 'datetime(created_at)',
      };
      const orderCol = sortColumnMap[sortParam] || 'datetime(created_at)';

      const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM customers ${whereSql}`).get(...params)?.count) || 0;
      const totalPages = Math.max(1, Math.ceil(total / paged.limit));
      const safePage = Math.min(paged.page, totalPages);
      const offset = (safePage - 1) * paged.limit;

      const querySql = paged.hasExplicit
        ? `SELECT * FROM customers ${whereSql} ORDER BY ${orderCol} ${dir}, datetime(created_at) DESC LIMIT ? OFFSET ?`
        : `SELECT * FROM customers ${whereSql} ORDER BY ${orderCol} ${dir}, datetime(created_at) DESC`;
      const queryParams = paged.hasExplicit ? [...params, paged.limit, offset] : params;
      const items = db.prepare(querySql).all(...queryParams).map(serializeCustomer);

      const monthPrefix = `${getLocalDateKey().slice(0, 7)}%`;
      const summaryRow = db
        .prepare(
          `SELECT
             COUNT(*) AS totalCustomers,
             SUM(CASE WHEN created_at LIKE ? THEN 1 ELSE 0 END) AS newThisMonth,
             SUM(CASE WHEN orders_count >= 2 THEN 1 ELSE 0 END) AS repeatCustomers
           FROM customers`
        )
        .get(monthPrefix);

      return sendJson(req, res, 200, {
        items,
        summary: {
          totalCustomers: Number(summaryRow?.totalCustomers) || 0,
          newThisMonth: Number(summaryRow?.newThisMonth) || 0,
          repeatCustomers: Number(summaryRow?.repeatCustomers) || 0,
        },
        pagination: {
          page: paged.hasExplicit ? safePage : 1,
          limit: paged.hasExplicit ? paged.limit : Math.max(items.length, 1),
          total,
          totalPages: paged.hasExplicit ? totalPages : 1,
        },
      });
    }

    const custIdMatch = pathname.match(/^\/api\/customers\/([^/]+)$/);
    if (method === 'GET' && custIdMatch) {
      const auth = requireAdmin(req, res);
      if (!auth) return;

      const id = decodeURIComponent(custIdMatch[1]).slice(0, 64);
      const cust = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
      if (!cust) throw new HttpError(404, 'Customer not found.');

      const orders = db
        .prepare('SELECT * FROM orders WHERE LOWER(email) = LOWER(?) ORDER BY datetime(created_at) DESC')
        .all(cust.email)
        .map(serializeOrder);
      return sendJson(req, res, 200, { customer: serializeCustomer(cust), orders });
    }

    // --- Admin Customer Inquiries ---
    if (method === 'GET' && pathname === '/api/inquiries') {
      const auth = requireAdmin(req, res);
      if (!auth) return;

      const sp = parsedUrl.searchParams;
      const paged = parsePagination(sp, { defaultLimit: 10 });
      const q = (sp.get('q') || sp.get('search') || '').trim().toLowerCase().slice(0, 120);
      const status = (sp.get('status') || '').trim();
      const sortParam = (sp.get('sort') || 'date').trim().toLowerCase();
      const dir = String(sp.get('dir') || 'desc').trim().toLowerCase() === 'asc' ? 'ASC' : 'DESC';

      const where = [];
      const params = [];
      if (q) {
        const like = `%${q}%`;
        where.push('(LOWER(name) LIKE ? OR LOWER(email) LIKE ? OR LOWER(message) LIKE ?)');
        params.push(like, like, like);
      }
      if (status && status !== 'All' && ALLOWED_INQUIRY_STATUSES.has(status)) {
        where.push('status = ?');
        params.push(status);
      }

      const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const sortColumnMap = {
        name: 'LOWER(name)',
        email: 'LOWER(email)',
        status: 'status',
        date: 'datetime(created_at)',
      };
      const orderCol = sortColumnMap[sortParam] || 'datetime(created_at)';

      const total = Number(db.prepare(`SELECT COUNT(*) AS count FROM inquiries ${whereSql}`).get(...params)?.count) || 0;
      const totalPages = Math.max(1, Math.ceil(total / paged.limit));
      const safePage = Math.min(paged.page, totalPages);
      const offset = (safePage - 1) * paged.limit;

      const querySql = paged.hasExplicit
        ? `SELECT * FROM inquiries ${whereSql} ORDER BY ${orderCol} ${dir}, datetime(created_at) DESC LIMIT ? OFFSET ?`
        : `SELECT * FROM inquiries ${whereSql} ORDER BY ${orderCol} ${dir}, datetime(created_at) DESC`;
      const queryParams = paged.hasExplicit ? [...params, paged.limit, offset] : params;
      const items = db.prepare(querySql).all(...queryParams).map(serializeInquiry);

      const summaryRow = db
        .prepare(
          `SELECT
             COUNT(*) AS totalInquiries,
             SUM(CASE WHEN status = 'Unread' THEN 1 ELSE 0 END) AS unreadCount,
             SUM(CASE WHEN status = 'Resolved' THEN 1 ELSE 0 END) AS resolvedCount
           FROM inquiries`
        )
        .get();

      return sendJson(req, res, 200, {
        items,
        summary: {
          totalInquiries: Number(summaryRow?.totalInquiries) || 0,
          unreadCount: Number(summaryRow?.unreadCount) || 0,
          resolvedCount: Number(summaryRow?.resolvedCount) || 0,
        },
        pagination: {
          page: paged.hasExplicit ? safePage : 1,
          limit: paged.hasExplicit ? paged.limit : Math.max(items.length, 1),
          total,
          totalPages: paged.hasExplicit ? totalPages : 1,
        },
      });
    }

    const inqReplyMatch = pathname.match(/^\/api\/inquiries\/([^/]+)\/reply$/);
    if (method === 'POST' && inqReplyMatch) {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return;

      const replyLimit = checkRateLimit(`inquiry-reply:${auth.admin.id}`, 20, 10 * 60 * 1000);
      if (!replyLimit.allowed) {
        return sendJson(
          req,
          res,
          429,
          { message: 'Too many reply emails sent. Please wait a few minutes before sending another.' },
          { 'Retry-After': String(replyLimit.retryAfterSec) }
        );
      }

      const id = decodeURIComponent(inqReplyMatch[1]).slice(0, 64);
      const existing = db.prepare('SELECT * FROM inquiries WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Inquiry not found.');
      if (!existing.email || !EMAIL_RE.test(String(existing.email).trim())) {
        throw new HttpError(400, 'This inquiry does not have a valid recipient email address.');
      }

      const body = await readJsonBody(req);
      const subject = cleanText(
        body.subject || `Re: Your inquiry to NIHAYA (#${existing.id})`,
        180,
        'Subject',
        { required: true, minLen: 2 }
      );
      const replyMessage = cleanText(body.message, 4000, 'Reply message', {
        required: true,
        minLen: 2,
      });
      const markResolved = body.markResolved !== false;

      const inquiryObj = serializeInquiry(existing);
      const replyTo =
        (process.env.ADMIN_NOTIFY_EMAIL || '').trim() ||
        (process.env.SMTP_USER || '').trim() ||
        (auth.admin.email && !auth.admin.email.endsWith('.local') ? auth.admin.email : '');

      let mailResult;
      try {
        mailResult = await sendInquiryReplyEmail({
          inquiry: inquiryObj,
          subject,
          replyMessage,
          adminName: auth.admin.fullName || 'NIHAYA Admin',
          replyTo,
        });
      } catch (mailErr) {
        const errDetail = mailErr && mailErr.message ? mailErr.message : String(mailErr);
        console.error(`[NIHAYA Mail] Failed to send inquiry reply for #${id} to ${existing.email}:`, errDetail);
        return sendJson(req, res, 502, {
          message: `Failed to send email reply via mail server: ${errDetail}`,
        });
      }

      console.log(
        `[NIHAYA Mail] Inquiry #${id} reply ${mailResult?.delivered ? 'delivered' : 'logged'} via ${mailResult?.mode || 'unknown'} to ${existing.email}`
      );

      const nextStatus = markResolved
        ? 'Resolved'
        : existing.status === 'Unread'
          ? 'Read'
          : existing.status;

      db.prepare('UPDATE inquiries SET status = ?, updated_at = ? WHERE id = ?').run(
        nextStatus,
        new Date().toISOString(),
        id
      );

      const updatedRow = db.prepare('SELECT * FROM inquiries WHERE id = ?').get(id);
      return sendJson(req, res, 200, {
        sent: true,
        delivered: Boolean(mailResult?.delivered),
        mode: mailResult?.mode || 'unknown',
        to: existing.email,
        inquiry: serializeInquiry(updatedRow),
      });
    }

    const inqStatusMatch = pathname.match(/^\/api\/inquiries\/([^/]+)\/status$/);
    if (method === 'PATCH' && inqStatusMatch) {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return;

      const id = decodeURIComponent(inqStatusMatch[1]).slice(0, 64);
      const existing = db.prepare('SELECT * FROM inquiries WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Inquiry not found.');

      const body = await readJsonBody(req);
      const status = String(body.status || '').trim();
      if (!ALLOWED_INQUIRY_STATUSES.has(status)) {
        throw new HttpError(400, 'Invalid inquiry status.');
      }

      db.prepare('UPDATE inquiries SET status = ?, updated_at = ? WHERE id = ?').run(
        status,
        new Date().toISOString(),
        id
      );
      return sendJson(req, res, 200, serializeInquiry(db.prepare('SELECT * FROM inquiries WHERE id = ?').get(id)));
    }

    const inqIdMatch = pathname.match(/^\/api\/inquiries\/([^/]+)$/);
    if (method === 'DELETE' && inqIdMatch) {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return;

      const id = decodeURIComponent(inqIdMatch[1]).slice(0, 64);
      const existing = db.prepare('SELECT * FROM inquiries WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Inquiry not found.');

      db.prepare('DELETE FROM inquiries WHERE id = ?').run(id);
      return sendJson(req, res, 200, { deleted: true, id });
    }

    // --- Admin Marketing (Promotions & Banner) ---
    if (pathname === '/api/marketing/promotions') {
      if (method === 'GET') {
        const auth = requireAdmin(req, res);
        if (!auth) return;
        const rows = db.prepare('SELECT * FROM promotions ORDER BY datetime(created_at) DESC').all();
        return sendJson(req, res, 200, rows.map(serializePromotion));
      }

      if (method === 'POST') {
        const auth = requireAdmin(req, res, { requireCsrf: true });
        if (!auth) return;

        const body = await readJsonBody(req);
        const name = cleanText(body.name, 120, 'Promotion name', { required: true, minLen: 2 });
        const status = cleanText(body.status || 'Active', 20, 'Status');
        if (!ALLOWED_PROMO_STATUSES.has(status)) {
          throw new HttpError(400, 'Invalid promotion status.');
        }

        const now = new Date().toISOString();
        const id = 'PRM-' + Date.now();
        db.prepare(
          `INSERT INTO promotions (id, name, subtitle, scope, code, discount, period, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          name,
          cleanText(body.subtitle, 160, 'Subtitle'),
          cleanText(body.scope, 160, 'Scope'),
          cleanText(body.code, 30, 'Code').toUpperCase(),
          cleanText(body.discount, 40, 'Discount'),
          cleanText(body.period, 80, 'Period'),
          status,
          now,
          now
        );
        return sendJson(req, res, 201, serializePromotion(db.prepare('SELECT * FROM promotions WHERE id = ?').get(id)));
      }
    }

    const promoIdMatch = pathname.match(/^\/api\/marketing\/promotions\/([^/]+)$/);
    if (promoIdMatch) {
      const auth = requireAdmin(req, res, { requireCsrf: method !== 'GET' });
      if (!auth) return;

      const id = decodeURIComponent(promoIdMatch[1]).slice(0, 64);
      const existing = db.prepare('SELECT * FROM promotions WHERE id = ?').get(id);
      if (!existing) throw new HttpError(404, 'Promotion not found.');

      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const name = cleanText(body.name ?? existing.name, 120, 'Promotion name', { required: true, minLen: 2 });
        const status = cleanText(body.status ?? existing.status, 20, 'Status');
        if (!ALLOWED_PROMO_STATUSES.has(status)) {
          throw new HttpError(400, 'Invalid promotion status.');
        }
        db.prepare(
          `UPDATE promotions
           SET name = ?, subtitle = ?, scope = ?, code = ?, discount = ?, period = ?, status = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          name,
          cleanText(body.subtitle ?? existing.subtitle, 160, 'Subtitle'),
          cleanText(body.scope ?? existing.scope, 160, 'Scope'),
          cleanText(body.code ?? existing.code, 30, 'Code').toUpperCase(),
          cleanText(body.discount ?? existing.discount, 40, 'Discount'),
          cleanText(body.period ?? existing.period, 80, 'Period'),
          status,
          new Date().toISOString(),
          id
        );
        return sendJson(req, res, 200, serializePromotion(db.prepare('SELECT * FROM promotions WHERE id = ?').get(id)));
      }

      if (method === 'DELETE') {
        db.prepare('DELETE FROM promotions WHERE id = ?').run(id);
        return sendJson(req, res, 200, { deleted: true, id });
      }
    }

    if (pathname === '/api/marketing/banner') {
      if (method === 'GET') {
        const auth = requireAdmin(req, res);
        if (!auth) return;
        return sendJson(req, res, 200, serializeBanner(db.prepare('SELECT * FROM banner WHERE id = 1').get()));
      }

      if (method === 'PUT') {
        const auth = requireAdmin(req, res, { requireCsrf: true });
        if (!auth) return;

        const body = await readJsonBody(req);
        const existing = db.prepare('SELECT * FROM banner WHERE id = 1').get();
        db.prepare(
          `UPDATE banner
           SET title = ?, subtitle = ?, cta = ?, active = ?, schedule = ?, updated_at = ?
           WHERE id = 1`
        ).run(
          cleanText(body.title ?? existing.title, 120, 'Banner title', { required: true }),
          cleanText(body.subtitle ?? existing.subtitle, 200, 'Banner subtitle'),
          cleanText(body.cta ?? existing.cta, 40, 'Banner CTA'),
          body.active !== undefined ? (body.active ? 1 : 0) : existing.active,
          cleanText(body.schedule ?? existing.schedule, 80, 'Banner schedule'),
          new Date().toISOString()
        );
        return sendJson(req, res, 200, serializeBanner(db.prepare('SELECT * FROM banner WHERE id = 1').get()));
      }
    }

    return sendJson(req, res, 404, { message: 'Endpoint not found.' });
  } catch (err) {
    // Only expose safe HttpError messages; never leak SQLite or internal server details
    if (err instanceof HttpError && err.expose) {
      return sendJson(req, res, err.status, { message: err.message });
    }
    console.error(`[NIHAYA API Internal Error] ${method} ${pathname}:`, err && err.message ? err.message : err);
    return sendJson(req, res, 500, { message: 'An unexpected server error occurred. Please try again.' });
  }
}

/* =========================================================
   HTTP Server Entrypoint
   ========================================================= */

const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || `localhost:${PORT}`}`);
  const pathname = parsedUrl.pathname;

  if (pathname.startsWith('/api')) {
    handleApiRequest(req, res, parsedUrl);
    return;
  }

  if (pathname.startsWith('/uploads/')) {
    const rel = pathname.slice('/uploads/'.length);
    // Block direct public access to any legacy payment receipt files
    if (path.basename(rel).toLowerCase().startsWith('proof-')) {
      res.writeHead(404, Object.assign(buildSecurityHeaders(req), { 'Content-Type': 'text/plain; charset=utf-8' }));
      res.end('Not found');
      return;
    }
    serveStaticFile(req, res, UPLOADS_DIR, rel, { isUpload: true });
    return;
  }

  if (pathname === '/' || pathname === '') {
    res.writeHead(302, Object.assign(buildSecurityHeaders(req), { Location: '/customer/index.html' }));
    res.end();
    return;
  }

  if (pathname === '/admin') {
    res.writeHead(302, Object.assign(buildSecurityHeaders(req), { Location: '/admin/index.html' }));
    res.end();
    return;
  }

  if (pathname === '/customer') {
    res.writeHead(302, Object.assign(buildSecurityHeaders(req), { Location: '/customer/index.html' }));
    res.end();
    return;
  }

  if (pathname.startsWith('/admin/')) {
    const rel = pathname.slice('/admin/'.length) || 'index.html';
    const fileName = path.basename(rel).toLowerCase();

    // Server-side route protection for all admin HTML pages (even if JS is disabled)
    if (PROTECTED_ADMIN_HTML.has(fileName)) {
      const auth = authenticateAdmin(req);
      if (!auth) {
        const next = encodeURIComponent(`./${fileName}${parsedUrl.search || ''}`);
        res.writeHead(
          302,
          Object.assign(buildSecurityHeaders(req), {
            Location: `/admin/login.html?next=${next}`,
            'Set-Cookie': buildClearSessionCookie(req),
          })
        );
        res.end();
        return;
      }
    }

    serveStaticFile(req, res, path.join(ROOT_DIR, 'admin'), rel);
    return;
  }

  if (pathname.startsWith('/customer/')) {
    const rel = pathname.slice('/customer/'.length) || 'index.html';
    if (req.method === 'GET' && rel.toLowerCase().endsWith('.html')) {
      const safeRel = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
      const customerDir = path.resolve(ROOT_DIR, 'customer');
      const candidate = path.resolve(customerDir, safeRel);
      if (candidate.startsWith(customerDir + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        recordStorefrontVisit(req, `/customer/${rel}`);
      }
    }
    serveStaticFile(req, res, path.join(ROOT_DIR, 'customer'), rel);
    return;
  }

  res.writeHead(404, Object.assign(buildSecurityHeaders(req), { 'Content-Type': 'text/plain; charset=utf-8' }));
  res.end('Not found');
});

const onListen = () => {
  const displayHost = HOST || 'localhost';
  console.log(`\nNIHAYA Secure Shared Backend Server running at http://${displayHost}:${PORT}`);
  console.log(`  Customer Website : http://${displayHost}:${PORT}/customer/`);
  console.log(`  Admin Dashboard  : http://${displayHost}:${PORT}/admin/`);
  console.log(`  Shared API       : http://${displayHost}:${PORT}/api`);
  console.log(`  Mail Transport   : ${getMailStatusSummary()}\n`);
};

if (HOST) {
  server.listen(PORT, HOST, onListen);
} else {
  server.listen(PORT, onListen);
}
