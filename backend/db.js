// ============================================================================
// FILE: backend/db.js
// WHAT IT DOES:
//   1. Loads settings from backend/.env into process.env.
//   2. Opens the SQLite database (backend/data/nihaya.db) and creates all tables.
//   3. Handles password hashing (Argon2id/scrypt) and safe file uploads.
//   4. Converts database rows into clean JSON objects for the frontend.
//
// SEARCH TAGS:
//   [SEARCH: ENV-LOADER]      [SEARCH: PASSWORD-HASH]   [SEARCH: FILE-UPLOAD]
//   [SEARCH: DB-SCHEMA]       [SEARCH: DB-SEED]         [SEARCH: DB-SERIALIZERS]
// ============================================================================

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

// Folders where the database and uploaded images/receipts live
const DATA_DIR = path.join(__dirname, 'data');
const UPLOADS_DIR = process.env.NIHAYA_UPLOADS_DIR || path.join(__dirname, 'uploads');
const PRIVATE_UPLOADS_DIR = process.env.NIHAYA_PRIVATE_UPLOADS_DIR || path.join(__dirname, 'private_uploads');
const DB_PATH = process.env.NIHAYA_DB_PATH || path.join(DATA_DIR, 'nihaya.db');

// Make sure required folders exist before we open the database or save files
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(PRIVATE_UPLOADS_DIR, { recursive: true });

// [SEARCH: HTTP-ERROR] Custom error class carrying an HTTP status code (e.g. 400, 404, 409)
// so any route can throw a clear user-facing error message.
class HttpError extends Error {
  constructor(status, message, extra = null) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.expose = true;
    this.extra = extra;
  }
}

// ----------------------------------------------------------------------------
// 1. ENVIRONMENT FILE LOADER (.env)
// ----------------------------------------------------------------------------

// [SEARCH: ENV-LOADER] Reads backend/.env line by line and loads KEY=VALUE into process.env.
// Skips blank lines, comments (#), and variables already set in the OS shell.
function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;

  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;

    const key = line.slice(0, eqIndex).trim();
    const value = line.slice(eqIndex + 1).trim().replace(/^['"]|['"]$/g, '');

    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile();

// ----------------------------------------------------------------------------
// 2. PASSWORD HASHING & SECURITY CRYPTO
// ----------------------------------------------------------------------------

const ARGON2_SETTINGS = Object.freeze({
  memory: 65536, // 64 MB memory cost (strong protection against brute-force)
  passes: 3,
  parallelism: 1,
  tagLength: 32,
});

const HAS_NATIVE_ARGON2 = typeof crypto.argon2Sync === 'function';

// [SEARCH: PASSWORD-HASH] Turns a plain password into a salted Argon2id (or scrypt) hash
// so real passwords are NEVER stored as plain text in SQLite.
function hashPassword(password) {
  const salt = crypto.randomBytes(16);

  if (HAS_NATIVE_ARGON2) {
    const hash = crypto.argon2Sync('argon2id', {
      message: Buffer.from(String(password), 'utf8'),
      nonce: salt,
      passes: ARGON2_SETTINGS.passes,
      memory: ARGON2_SETTINGS.memory,
      parallelism: ARGON2_SETTINGS.parallelism,
      tagLength: ARGON2_SETTINGS.tagLength,
    });
    return `argon2id$m=${ARGON2_SETTINGS.memory},t=${ARGON2_SETTINGS.passes},p=${ARGON2_SETTINGS.parallelism}$${salt.toString('hex')}$${hash.toString('hex')}`;
  }

  // Fallback for older Node versions without built-in Argon2id
  const saltHex = salt.toString('hex');
  const hash = crypto.scryptSync(String(password), saltHex, 64);
  return `${saltHex}:${hash.toString('hex')}`;
}

// [SEARCH: PASSWORD-VERIFY] Checks if a typed password matches the stored hash.
// Returns { valid: true/false, needsRehash: true/false }.
function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') {
    return { valid: false, needsRehash: false };
  }

  // Format 1: Argon2id hash ("argon2id$m=65536,t=3,p=1$<saltHex>$<hashHex>")
  if (storedHash.startsWith('argon2id$')) {
    if (!HAS_NATIVE_ARGON2) return { valid: false, needsRehash: false };

    const parts = storedHash.split('$');
    if (parts.length !== 4) return { valid: false, needsRehash: false };

    const params = {};
    for (const pair of parts[1].split(',')) {
      const [k, v] = pair.split('=');
      params[k] = Number(v);
    }

    const salt = Buffer.from(parts[2], 'hex');
    const expected = Buffer.from(parts[3], 'hex');
    if (!salt.length || !expected.length) return { valid: false, needsRehash: false };

    const derived = crypto.argon2Sync('argon2id', {
      message: Buffer.from(String(password), 'utf8'),
      nonce: salt,
      passes: params.t || ARGON2_SETTINGS.passes,
      memory: params.m || ARGON2_SETTINGS.memory,
      parallelism: params.p || ARGON2_SETTINGS.parallelism,
      tagLength: expected.length,
    });

    if (derived.length !== expected.length) return { valid: false, needsRehash: false };
    return { valid: crypto.timingSafeEqual(derived, expected), needsRehash: false };
  }

  // Format 2: Legacy scrypt hash ("<saltHex>:<hashHex>")
  if (storedHash.includes(':')) {
    const [salt, keyHex] = storedHash.split(':');
    const derived = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(keyHex, 'hex');
    if (derived.length !== expected.length) return { valid: false, needsRehash: false };

    const valid = crypto.timingSafeEqual(derived, expected);
    return { valid, needsRehash: valid && HAS_NATIVE_ARGON2 };
  }

  return { valid: false, needsRehash: false };
}

// [SEARCH: SAFE-EQUAL] Compares two secret strings in constant time to prevent timing attacks.
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// [SEARCH: HASH-TOKEN] Creates a one-way SHA-256 fingerprint of session or reset tokens
// before saving them to SQLite.
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// Turns text like "Power Bank 20K" into a URL-friendly slug like "power-bank-20k".
function slugify(value) {
  const slug = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'item';
}

// Safely parses a JSON string stored in SQLite (returns fallback if empty or invalid).
function safeJsonParse(text, fallback) {
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(fallback)) return Array.isArray(parsed) ? parsed : fallback;
    if (fallback && typeof fallback === 'object') {
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
    }
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

// ----------------------------------------------------------------------------
// 3. PRODUCT VISIBILITY & FILE UPLOAD HELPERS
// ----------------------------------------------------------------------------

// [SEARCH: VISIBILITY-RULES] Keeps visibilityStatus, showOnWebsite, and stock consistent:
//   - "Hidden"        -> never shown on storefront (showOnWebsite = 0)
//   - "Out of Stock"  -> shown on storefront as unavailable (showOnWebsite = 1)
//   - "Published"     -> shown on storefront; automatically flips to "Out of Stock" if stock is 0
function normalizeVisibility(visibilityStatus, showOnWebsite, stock) {
  const numericStock = Math.max(0, Math.floor(Number(stock) || 0));
  const status = String(visibilityStatus || '').trim();
  const isHiddenFlag = showOnWebsite === false || showOnWebsite === 0;

  if (status === 'Hidden') {
    return { visibilityStatus: 'Hidden', showOnWebsite: 0 };
  }
  if (status === 'Out of Stock') {
    return { visibilityStatus: 'Out of Stock', showOnWebsite: 1 };
  }
  if (isHiddenFlag) {
    return { visibilityStatus: 'Hidden', showOnWebsite: 0 };
  }
  if (numericStock <= 0) {
    return { visibilityStatus: 'Out of Stock', showOnWebsite: 1 };
  }
  return { visibilityStatus: 'Published', showOnWebsite: 1 };
}

// [SEARCH: MAGIC-BYTES] Checks the actual first bytes of an uploaded file (not just its filename)
// to prove it is a genuine PNG, JPG, WEBP, GIF, or PDF file.
function detectFileTypeByMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;

  // PNG starts with: 89 50 4E 47 0D 0A 1A 0A
  const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (pngSig.every((byte, i) => buffer[i] === byte)) {
    return { ext: 'png', mime: 'image/png' };
  }

  // JPEG starts with: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }

  // WEBP has "RIFF" at bytes 0-3 and "WEBP" at bytes 8-11
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }

  // GIF starts with "GIF87a" or "GIF89a"
  const gifSig = buffer.subarray(0, 6).toString('ascii');
  if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
    return { ext: 'gif', mime: 'image/gif' };
  }

  // PDF starts with "%PDF-"
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { ext: 'pdf', mime: 'application/pdf' };
  }

  return null;
}

// [SEARCH: FILE-UPLOAD] Validates a base64 upload (size <= 5 MB + real file signature)
// and saves it to either backend/uploads/ (public) or backend/private_uploads/ (receipts).
function persistUploadedFile(value, prefix = 'img', { allowPdf = false, isPrivate = false } = {}) {
  if (!value || typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';

  // If this is already a saved public upload URL (e.g. when editing a product without changing its photo), keep it.
  if (!isPrivate && /^\/uploads\/[a-z0-9_-]+\.(png|jpg|webp|gif|pdf)$/i.test(trimmed)) {
    return trimmed;
  }

  const pattern = allowPdf
    ? /^data:(image\/(?:png|jpeg|jpg|webp|gif)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/i
    : /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i;

  const match = trimmed.match(pattern);
  if (!match) {
    throw new HttpError(
      400,
      allowPdf
        ? 'Unsupported file type. Upload a valid PNG, JPG, WEBP, GIF, or PDF file.'
        : 'Unsupported image type. Upload a valid PNG, JPG, WEBP, or GIF image.'
    );
  }

  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
    throw new HttpError(400, 'Uploaded file must be between 1 byte and 5 MB.');
  }

  const detected = detectFileTypeByMagicBytes(buffer);
  if (!detected || (!allowPdf && detected.ext === 'pdf')) {
    throw new HttpError(400, 'File content failed signature verification. Upload a genuine image file.');
  }

  const safePrefix = String(prefix || 'img').replace(/[^a-z0-9_-]/gi, '') || 'img';
  const fileName = `${safePrefix}-${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${detected.ext}`;

  if (isPrivate) {
    fs.writeFileSync(path.join(PRIVATE_UPLOADS_DIR, fileName), buffer, { mode: 0o600 });
    return fileName;
  }

  fs.writeFileSync(path.join(UPLOADS_DIR, fileName), buffer, { mode: 0o644 });
  return `/uploads/${fileName}`;
}

// [SEARCH: PRODUCT-GALLERY] Saves up to 6 gallery images for a product and returns their /uploads/ URLs.
function persistGallery(gallery) {
  if (!Array.isArray(gallery)) return [];
  if (gallery.length > 6) {
    throw new HttpError(400, 'A product may include at most 6 gallery images.');
  }

  const savedUrls = [];
  for (const item of gallery) {
    const url = persistUploadedFile(item, 'gallery');
    if (url) savedUrls.push(url);
  }
  return savedUrls;
}

// [SEARCH: UPLOAD-CLEANUP] Deletes an old file from backend/uploads/ only if no table still uses it.
function deleteUploadIfUnused(uploadUrl) {
  const raw = String(uploadUrl || '').trim();
  const match = raw.match(/^\/uploads\/([a-z0-9_-]+\.(?:png|jpg|webp|gif|pdf))$/i);
  if (!match) return;

  const fileName = match[1];
  if (fileName.toLowerCase().startsWith('proof-')) return; // Never touch payment proofs

  try {
    const checks = [
      ['SELECT COUNT(*) AS c FROM products WHERE image = ?', raw],
      ['SELECT COUNT(*) AS c FROM products WHERE gallery_json LIKE ?', `%"${raw}"%`],
      ['SELECT COUNT(*) AS c FROM categories WHERE image = ?', raw],
      ['SELECT COUNT(*) AS c FROM admins WHERE photo = ?', raw],
      ['SELECT COUNT(*) AS c FROM payment_settings WHERE qr_image = ?', raw],
    ];

    for (const [sql, param] of checks) {
      if (Number(db.prepare(sql).get(param)?.c) > 0) return;
    }

    const uploadsRoot = path.resolve(UPLOADS_DIR);
    const fullPath = path.resolve(uploadsRoot, fileName);
    if (fullPath.startsWith(uploadsRoot + path.sep) && fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch {
    // Cleanup failure is non-fatal
  }
}

// ----------------------------------------------------------------------------
// 4. SQLITE CONNECTION, TRANSACTIONS & SCHEMA SETUP
// ----------------------------------------------------------------------------

// [SEARCH: DB-CONNECTION] Opens SQLite with foreign keys enabled, WAL mode for smoother concurrent reads,
// and a 5-second wait timeout if another query is writing.
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA busy_timeout = 5000;');

// [SEARCH: DB-TRANSACTION] Runs multiple SQL writes as one all-or-nothing transaction.
// If any step throws an error, SQLite rolls everything back so data never gets half-saved.
function runInTransaction(workFn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = workFn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors if transaction already closed
    }
    throw err;
  }
}

// Adds a new column to an existing table only if it does not exist yet (safe migration).
function ensureColumn(tableName, columnName, columnDef) {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all();
  const exists = columns.some((col) => col.name === columnName);
  if (!exists) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDef}`);
  }
}

// [SEARCH: DB-SCHEMA] Creates all 12 SQLite tables, indexes, and default starter rows.
function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admins (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      mobile TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'Admin',
      role_code TEXT NOT NULL DEFAULT 'admin',
      photo TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      failed_login_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      admin_id TEXT NOT NULL,
      csrf_token TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      idle_expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
      image TEXT NOT NULL DEFAULT '',
      stock_status TEXT NOT NULL DEFAULT 'In stock',
      visibility TEXT NOT NULL DEFAULT 'Visible in shop',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL,
      category TEXT NOT NULL,
      brand TEXT NOT NULL DEFAULT 'NIHAYA',
      description TEXT NOT NULL DEFAULT '',
      box_contents TEXT NOT NULL DEFAULT '',
      price REAL NOT NULL DEFAULT 0 CHECK (price >= 0),
      stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
      sales INTEGER NOT NULL DEFAULT 0 CHECK (sales >= 0),
      featured INTEGER NOT NULL DEFAULT 0,
      show_on_website INTEGER NOT NULL DEFAULT 1,
      visibility_status TEXT NOT NULL DEFAULT 'Published',
      image TEXT NOT NULL DEFAULT '',
      gallery_json TEXT NOT NULL DEFAULT '[]',
      colors_json TEXT NOT NULL DEFAULT '[]',
      specs_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      orders_count INTEGER NOT NULL DEFAULT 0,
      total_spent REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'New',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      tracking_token TEXT,
      idempotency_key TEXT UNIQUE,
      customer_name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      delivery_method TEXT NOT NULL DEFAULT 'Delivery (LBC)',
      courier TEXT NOT NULL DEFAULT 'LBC',
      tracking_number TEXT NOT NULL DEFAULT '',
      payment_method TEXT NOT NULL DEFAULT 'QRPh',
      payment_status TEXT NOT NULL DEFAULT 'Payment Pending',
      payment_verified_at TEXT,
      status TEXT NOT NULL DEFAULT 'Pending',
      items_json TEXT NOT NULL DEFAULT '[]',
      subtotal REAL NOT NULL DEFAULT 0,
      promo_code TEXT NOT NULL DEFAULT '',
      discount REAL NOT NULL DEFAULT 0,
      shipping REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL DEFAULT 0,
      proof_of_payment TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      confirmation_email_sent_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS promotions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      subtitle TEXT NOT NULL DEFAULT '',
      scope TEXT NOT NULL DEFAULT '',
      code TEXT NOT NULL DEFAULT '',
      discount TEXT NOT NULL DEFAULT '',
      period TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS banner (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      title TEXT NOT NULL DEFAULT '',
      subtitle TEXT NOT NULL DEFAULT '',
      cta TEXT NOT NULL DEFAULT 'Shop now',
      active INTEGER NOT NULL DEFAULT 0,
      schedule TEXT NOT NULL DEFAULT '',
      impressions INTEGER NOT NULL DEFAULT 0,
      clicks INTEGER NOT NULL DEFAULT 0,
      click_rate TEXT NOT NULL DEFAULT '0%',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      method_label TEXT NOT NULL DEFAULT 'QRPh',
      account_name TEXT NOT NULL DEFAULT 'NIHAYA Cellphone & Accessories',
      account_number TEXT NOT NULL DEFAULT '',
      bank_or_wallet TEXT NOT NULL DEFAULT 'QRPh (GCash, Maya, GoTyme & PH Banks)',
      qr_image TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL DEFAULT 'Scan the QRPh code using GCash, Maya, GoTyme, or any QRPh-supported banking app and upload your receipt.',
      shipping_fee REAL NOT NULL DEFAULT 250,
      delivery_label TEXT NOT NULL DEFAULT 'Delivery (LBC)',
      pickup_enabled INTEGER NOT NULL DEFAULT 1,
      pickup_label TEXT NOT NULL DEFAULT 'Store Pickup (Daet)',
      pickup_address TEXT NOT NULL DEFAULT 'Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte',
      pickup_hours TEXT NOT NULL DEFAULT 'Mon – Sun, 9:00 AM – 9:00 PM',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inquiries (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Unread',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      token_hash TEXT PRIMARY KEY,
      admin_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS site_visits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visitor_hash TEXT NOT NULL,
      visit_date TEXT NOT NULL,
      page TEXT NOT NULL DEFAULT '/',
      created_at TEXT NOT NULL
    );
  `);

  // Safe migrations for older nihaya.db files that might be missing newer columns
  const columnMigrations = [
    ['admins', 'failed_login_attempts', 'INTEGER NOT NULL DEFAULT 0'],
    ['admins', 'locked_until', 'TEXT'],
    ['sessions', 'csrf_token', "TEXT NOT NULL DEFAULT ''"],
    ['sessions', 'idle_expires_at', "TEXT NOT NULL DEFAULT ''"],
    ['products', 'colors_json', "TEXT NOT NULL DEFAULT '[]'"],
    ['orders', 'tracking_token', 'TEXT'],
    ['orders', 'idempotency_key', 'TEXT'],
    ['orders', 'confirmation_email_sent_at', 'TEXT'],
    ['orders', 'delivery_method', "TEXT NOT NULL DEFAULT 'Delivery (LBC)'"],
    ['orders', 'courier', "TEXT NOT NULL DEFAULT 'LBC'"],
    ['orders', 'tracking_number', "TEXT NOT NULL DEFAULT ''"],
    ['orders', 'promo_code', "TEXT NOT NULL DEFAULT ''"],
    ['orders', 'discount', 'REAL NOT NULL DEFAULT 0'],
    ['payment_settings', 'shipping_fee', 'REAL NOT NULL DEFAULT 250'],
    ['payment_settings', 'delivery_label', "TEXT NOT NULL DEFAULT 'Delivery (LBC)'"],
    ['payment_settings', 'pickup_enabled', 'INTEGER NOT NULL DEFAULT 1'],
    ['payment_settings', 'pickup_label', "TEXT NOT NULL DEFAULT 'Store Pickup (Daet)'"],
    ['payment_settings', 'pickup_address', "TEXT NOT NULL DEFAULT 'Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte'"],
    ['payment_settings', 'pickup_hours', "TEXT NOT NULL DEFAULT 'Mon – Sun, 9:00 AM – 9:00 PM'"],
  ];
  for (const [table, column, definition] of columnMigrations) {
    ensureColumn(table, column, definition);
  }

  // Indexes for fast lookups and unique constraints
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idempotency ON orders(idempotency_key) WHERE idempotency_key IS NOT NULL;');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_admin_id ON sessions(admin_id);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_products_public ON products(show_on_website, visibility_status);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_reset_tokens_admin_id ON password_reset_tokens(admin_id);');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_site_visits_unique_day ON site_visits(visitor_hash, visit_date);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_site_visits_date ON site_visits(visit_date);');

  seedDefaults();
}

// [SEARCH: DB-SEED] Inserts starter categories, homepage banner, payment settings, and the first admin account
// if the database is brand new.
function seedDefaults() {
  const now = new Date().toISOString();

  // 1. Default categories
  const catCount = db.prepare('SELECT COUNT(*) AS count FROM categories').get().count;
  if (catCount === 0) {
    const insertCat = db.prepare(
      `INSERT INTO categories (id, name, slug, image, stock_status, visibility, created_at, updated_at)
       VALUES (?, ?, ?, '', 'In stock', 'Visible in shop', ?, ?)`
    );
    for (const name of ['Cellphone', 'Laptop', 'Airbuds', 'Charger', 'Powerbank']) {
      const slug = slugify(name);
      insertCat.run(`cat-${slug}`, name, slug, now, now);
    }
  }

  // 2. Default homepage hero banner
  if (!db.prepare('SELECT id FROM banner WHERE id = 1').get()) {
    db.prepare(
      `INSERT INTO banner (id, title, subtitle, cta, active, schedule, impressions, clicks, click_rate, updated_at)
       VALUES (1, 'Welcome to NIHAYA', 'Authentic cellphones, laptops & accessories', 'Shop now', 1, 'Always on', 0, 0, '0%', ?)`
    ).run(now);
  }

  // 3. Default QRPh & delivery settings
  if (!db.prepare('SELECT id FROM payment_settings WHERE id = 1').get()) {
    db.prepare(
      `INSERT INTO payment_settings (id, method_label, account_name, account_number, bank_or_wallet, qr_image, instructions, updated_at)
       VALUES (1, 'QRPh', 'NIHAYA Cellphone & Accessories', '0917 123 4567', 'QRPh (GCash, Maya, GoTyme & PH Banks)', '', 'Scan the QRPh code using GCash, Maya, GoTyme, or any QRPh-supported banking app and upload your receipt.', ?)`
    ).run(now);
  }

  // 4. First admin account from backend/.env (or upgrade legacy scrypt hash to Argon2id)
  const adminCount = db.prepare('SELECT COUNT(*) AS count FROM admins').get().count;
  if (adminCount === 0) {
    const { ADMIN_USERNAME, ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_FULL_NAME, ADMIN_MOBILE } = process.env;
    if (ADMIN_USERNAME && ADMIN_EMAIL && ADMIN_PASSWORD) {
      db.prepare(
        `INSERT INTO admins (id, full_name, username, email, mobile, role, role_code, photo, password_hash, failed_login_attempts, locked_until, created_at, updated_at)
         VALUES ('ADM-1', ?, ?, ?, ?, 'Admin', 'admin', '', ?, 0, NULL, ?, ?)`
      ).run(
        ADMIN_FULL_NAME || 'Nihaya Admin',
        ADMIN_USERNAME.trim(),
        ADMIN_EMAIL.trim().toLowerCase(),
        ADMIN_MOBILE || '',
        hashPassword(ADMIN_PASSWORD),
        now,
        now
      );
      console.log(`[NIHAYA DB] Seeded admin account "${ADMIN_USERNAME}" with Argon2id password hash.`);
    } else {
      console.warn('[NIHAYA DB] No admin account exists yet. Set ADMIN_USERNAME, ADMIN_EMAIL, and ADMIN_PASSWORD in backend/.env.');
    }
  } else if (process.env.ADMIN_PASSWORD) {
    const admins = db.prepare('SELECT id, password_hash FROM admins').all();
    for (const adm of admins) {
      if (adm.password_hash && !adm.password_hash.startsWith('argon2id$')) {
        if (verifyPassword(process.env.ADMIN_PASSWORD, adm.password_hash).valid) {
          db.prepare('UPDATE admins SET password_hash = ?, updated_at = ? WHERE id = ?').run(
            hashPassword(process.env.ADMIN_PASSWORD),
            now,
            adm.id
          );
          console.log('[NIHAYA DB] Upgraded existing admin password hash to Argon2id.');
        }
      }
    }
  }
}

initSchema();

// ----------------------------------------------------------------------------
// 5. ROW SERIALIZERS (Convert snake_case SQLite rows -> camelCase JSON objects)
// ----------------------------------------------------------------------------

// [SEARCH: DB-SERIALIZERS] Never includes password_hash when sending admin info to the browser.
function serializeAdmin(row) {
  if (!row) return null;
  return {
    id: row.id,
    fullName: row.full_name,
    username: row.username,
    email: row.email,
    mobile: row.mobile || '',
    role: row.role || 'Admin',
    roleCode: row.role_code || 'admin',
    photo: row.photo || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function serializeCategory(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    image: row.image || '',
    stockStatus: row.stock_status || 'In stock',
    visibility: row.visibility || 'Visible in shop',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function serializeProduct(row) {
  if (!row) return null;
  const gallery = safeJsonParse(row.gallery_json || '[]', []);
  const specs = safeJsonParse(row.specs_json || '{}', {});
  const colors = safeJsonParse(row.colors_json || '[]', [])
    .map((c) => String(c || '').trim())
    .filter(Boolean);

  const stock = Math.max(0, Number(row.stock) || 0);
  const visibilityStatus = row.visibility_status || 'Published';
  const showOnWebsite = Boolean(row.show_on_website) && visibilityStatus !== 'Hidden';
  const inStock = visibilityStatus === 'Published' && stock > 0;

  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    category: row.category,
    categorySlug: slugify(row.category),
    brand: row.brand || specs.brand || 'NIHAYA',
    description: row.description || '',
    boxContents: row.box_contents || '',
    price: Number(row.price) || 0,
    stock,
    inStock,
    sales: Number(row.sales) || 0,
    featured: Boolean(row.featured),
    showOnWebsite,
    visibilityStatus,
    image: row.image || '',
    gallery,
    colors,
    specs,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Public-safe product fields for the customer website (hides internal admin flags).
function serializePublicProduct(row) {
  const product = serializeProduct(row);
  if (!product) return null;
  const { showOnWebsite, updatedAt, ...publicFields } = product;
  return publicFields;
}

function serializeOrder(row) {
  if (!row) return null;
  const rawItems = safeJsonParse(row.items_json || '[]', []);
  const items = rawItems.map((item) => ({
    productId: item.productId || item.id || '',
    name: item.name || 'Product',
    color: String(item.color || '').trim(),
    qty: Math.max(1, Number(item.qty ?? item.quantity) || 1),
    price: Number(item.price) || 0,
    image: item.image || '',
  }));

  // Build a short one-line summary like "Galaxy A55 (Black) × 1 + 2 more"
  let itemSummary = 'No items';
  if (items.length > 0) {
    const first = items[0];
    const label = first.color ? `${first.name} (${first.color})` : first.name;
    itemSummary = items.length > 1
      ? `${label} × ${first.qty} + ${items.length - 1} more`
      : `${label} × ${first.qty}`;
  }

  const totalQty = items.reduce((sum, item) => sum + item.qty, 0);

  return {
    id: row.id,
    customerName: row.customer_name,
    fullCustomer: row.customer_name,
    email: row.email,
    phone: row.phone || '',
    mobile: row.phone || '',
    address: row.address || '',
    deliveryMethod: row.delivery_method || 'Delivery (LBC)',
    courier: row.courier || 'LBC',
    trackingNumber: row.tracking_number || '',
    paymentMethod: row.payment_method || 'QRPh',
    paymentStatus: row.payment_status || 'Payment Pending',
    paymentVerifiedAt: row.payment_verified_at || null,
    status: row.status || 'Pending',
    items,
    item: itemSummary,
    qty: totalQty || 1,
    subtotal: Number(row.subtotal) || 0,
    promoCode: row.promo_code || '',
    discount: Number(row.discount) || 0,
    shipping: Number(row.shipping) || 0,
    shippingFee: Number(row.shipping) || 0,
    total: Number(row.total) || 0,
    proofOfPayment: row.proof_of_payment ? `/api/orders/${encodeURIComponent(row.id)}/proof` : '',
    notes: row.notes || '',
    date: row.created_at ? row.created_at.slice(0, 10) : '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Privacy-safe order summary for the customer's Order Confirmation / Tracking page.
function serializePublicOrderStatus(row, includeTrackingToken = false) {
  if (!row) return null;
  const rawItems = safeJsonParse(row.items_json || '[]', []);
  const result = {
    id: row.id,
    orderNumber: `#${row.id}`,
    status: row.status || 'Pending',
    deliveryMethod: row.delivery_method || 'Delivery (LBC)',
    courier: row.courier || 'LBC',
    trackingNumber: row.tracking_number || '',
    paymentStatus: row.payment_status || 'Payment Pending',
    paymentMethod: row.payment_method || 'QRPh',
    subtotal: Number(row.subtotal) || 0,
    promoCode: row.promo_code || '',
    discount: Number(row.discount) || 0,
    shipping: Number(row.shipping) || 0,
    total: Number(row.total) || 0,
    items: rawItems.map((item) => ({
      name: item.name,
      qty: Number(item.qty) || 1,
      price: Number(item.price) || 0,
    })),
    date: row.created_at ? row.created_at.slice(0, 10) : '',
    updatedAt: row.updated_at,
  };
  if (includeTrackingToken && row.tracking_token) {
    result.trackingToken = row.tracking_token;
  }
  return result;
}

function serializeCustomer(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone || '',
    address: row.address || '',
    orders: Number(row.orders_count) || 0,
    totalSpent: Number(row.total_spent) || 0,
    status: row.status || 'New',
    joined: row.created_at ? row.created_at.slice(0, 10) : '',
    createdAt: row.created_at,
  };
}

function serializePromotion(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    subtitle: row.subtitle || '',
    scope: row.scope || '',
    code: row.code || '',
    discount: row.discount || '',
    period: row.period || '',
    status: row.status || 'Active',
  };
}

function serializeBanner(row) {
  if (!row) return null;
  return {
    title: row.title || '',
    subtitle: row.subtitle || '',
    cta: row.cta || 'Shop now',
    active: Boolean(row.active),
    schedule: row.schedule || '',
    impressions: Number(row.impressions) || 0,
    clicks: Number(row.clicks) || 0,
    clickRate: row.click_rate || '0%',
  };
}

function serializePaymentSettings(row) {
  if (!row) return null;
  const rawFee = Number(row.shipping_fee);
  const shippingFee = Number.isFinite(rawFee) && rawFee >= 0 ? rawFee : 250;
  return {
    methodLabel: row.method_label || 'QRPh',
    accountName: row.account_name || 'NIHAYA Cellphone & Accessories',
    accountNumber: row.account_number || '',
    bankOrWallet: row.bank_or_wallet || 'QRPh (GCash, Maya, GoTyme & PH Banks)',
    qrImage: row.qr_image || '',
    instructions:
      row.instructions ||
      'Scan the QRPh code using GCash, Maya, GoTyme, or any QRPh-supported banking app and upload your receipt.',
    shippingFee,
    deliveryLabel: row.delivery_label || 'Delivery (LBC)',
    pickupEnabled: row.pickup_enabled === undefined ? true : Boolean(row.pickup_enabled),
    pickupLabel: row.pickup_label || 'Store Pickup (Daet)',
    pickupAddress: row.pickup_address || 'Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte',
    pickupHours: row.pickup_hours || 'Mon – Sun, 9:00 AM – 9:00 PM',
    updatedAt: row.updated_at || '',
  };
}

function serializeInquiry(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    message: row.message,
    status: row.status || 'Unread',
    date: row.created_at ? row.created_at.slice(0, 10) : '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

module.exports = {
  db,
  DB_PATH,
  UPLOADS_DIR,
  PRIVATE_UPLOADS_DIR,
  HttpError,
  hashPassword,
  verifyPassword,
  safeEqual,
  hashToken,
  slugify,
  safeJsonParse,
  normalizeVisibility,
  persistUploadedFile,
  persistGallery,
  deleteUploadIfUnused,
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
};
