// ============================================================================
// FILE: backend/routes/marketing.js
// WHAT IT DOES:
//   Handles Admin Marketing, Account Profile, Password, and Store Payment Settings:
//   - GET/POST    /api/marketing/promotions      -> List or create promo codes
//   - PUT/DELETE  /api/marketing/promotions/:id  -> Edit or delete a promo code
//   - GET/PUT     /api/marketing/banner          -> Read or edit homepage hero banner
//   - GET/PUT     /api/account/profile           -> View or edit admin profile + avatar
//   - PUT         /api/account/password          -> Change password & rotate sessions
//   - GET/PUT     /api/settings/payment          -> Edit QRPh, shipping fee & store pickup
//
// SEARCH TAGS:
//   [SEARCH: ADMIN-PROMOS]    [SEARCH: ADMIN-BANNER]
//   [SEARCH: ADMIN-PROFILE]   [SEARCH: ADMIN-PASSWORD]   [SEARCH: PAYMENT-SETTINGS]
// ============================================================================

'use strict';

const {
  db,
  HttpError,
  hashPassword,
  verifyPassword,
  persistUploadedFile,
  deleteUploadIfUnused,
  serializeAdmin,
  serializePromotion,
  serializeBanner,
  serializePaymentSettings,
} = require('../db');
const {
  ALLOWED_PROMO_STATUSES,
  buildSessionCookie,
  requireAdmin,
  createAdminSession,
  sendJson,
  readJsonBody,
  cleanText,
  cleanEmail,
} = require('../helpers');

async function handleMarketingAndAccountRoutes(req, res, method, pathname) {
  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-PROFILE] GET & PUT /api/account/profile
  // --------------------------------------------------------------------------
  if (pathname === '/api/account/profile') {
    if (method === 'GET') {
      const auth = requireAdmin(req, res);
      if (!auth) return true;
      sendJson(req, res, 200, auth.admin);
      return true;
    }

    if (method === 'PUT') {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return true;

      const body = await readJsonBody(req);
      const fullName = cleanText(body.fullName ?? auth.admin.fullName, 120, 'Full name', { required: true, minLen: 2 });
      const username = cleanText(body.username ?? auth.admin.username, 60, 'Username', { required: true, minLen: 3 });
      const email = cleanEmail(body.email ?? auth.admin.email, { required: true });
      const mobile = cleanText(body.mobile ?? auth.admin.mobile, 24, 'Mobile number');

      // Check for duplicate username/email across other admin rows
      const conflict = db
        .prepare('SELECT id FROM admins WHERE (LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)) AND id != ?')
        .get(username, email, auth.admin.id);
      if (conflict) {
        throw new HttpError(409, 'That username or email is already used by another admin account.');
      }

      const photo = body.photo !== undefined ? persistUploadedFile(body.photo, 'avatar') : auth.admin.photo;
      const prevPhoto = auth.admin.photo;

      db.prepare(
        'UPDATE admins SET full_name = ?, username = ?, email = ?, mobile = ?, photo = ?, updated_at = ? WHERE id = ?'
      ).run(fullName, username, email, mobile, photo, new Date().toISOString(), auth.admin.id);

      if (prevPhoto && prevPhoto !== photo) deleteUploadIfUnused(prevPhoto);
      sendJson(req, res, 200, serializeAdmin(db.prepare('SELECT * FROM admins WHERE id = ?').get(auth.admin.id)));
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-PASSWORD] PUT /api/account/password
  // --------------------------------------------------------------------------
  if (method === 'PUT' && pathname === '/api/account/password') {
    const auth = requireAdmin(req, res, { requireCsrf: true });
    if (!auth) return true;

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

    db.prepare('UPDATE admins SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      hashPassword(newPassword),
      new Date().toISOString(),
      auth.admin.id
    );

    // Log out all old sessions and issue a fresh cookie + CSRF token for this browser
    db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(auth.admin.id);
    const { rawSid, csrfToken } = createAdminSession(auth.admin.id);

    sendJson(req, res, 200, { updated: true, csrfToken }, { 'Set-Cookie': buildSessionCookie(req, rawSid) });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: PAYMENT-SETTINGS] GET & PUT /api/settings/payment
  // Updates QRPh details, QR image, shipping fee, delivery label, and store pickup.
  // --------------------------------------------------------------------------
  if (pathname === '/api/settings/payment') {
    if (method === 'GET') {
      const auth = requireAdmin(req, res);
      if (!auth) return true;
      sendJson(req, res, 200, serializePaymentSettings(db.prepare('SELECT * FROM payment_settings WHERE id = 1').get()));
      return true;
    }

    if (method === 'PUT') {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return true;

      const body = await readJsonBody(req);
      const existing = db.prepare('SELECT * FROM payment_settings WHERE id = 1').get();

      const methodLabel = cleanText(body.methodLabel ?? existing.method_label ?? 'QRPh', 40, 'Payment method label', { required: true });
      const accountName = cleanText(body.accountName ?? existing.account_name, 120, 'Account name', { required: true, minLen: 2 });
      const accountNumber = cleanText(body.accountNumber ?? existing.account_number, 60, 'Account number');
      const bankOrWallet = cleanText(body.bankOrWallet ?? existing.bank_or_wallet, 120, 'Supported apps / bank');
      const instructions = cleanText(body.instructions ?? existing.instructions, 400, 'Payment instructions');
      const qrImage = body.qrImage !== undefined ? persistUploadedFile(body.qrImage, 'qrph') : existing.qr_image;

      const shippingFee = body.shippingFee !== undefined ? Number(body.shippingFee) : Number(existing.shipping_fee ?? 250);
      if (!Number.isFinite(shippingFee) || shippingFee < 0 || shippingFee > 100000) {
        throw new HttpError(400, 'Shipping fee must be a valid amount between 0 and 100,000.');
      }

      const deliveryLabel = cleanText(body.deliveryLabel ?? existing.delivery_label ?? 'Delivery (LBC)', 80, 'Delivery label', { required: true, minLen: 2 });
      const pickupEnabled = body.pickupEnabled !== undefined ? (body.pickupEnabled ? 1 : 0) : existing.pickup_enabled ?? 1;
      const pickupLabel = cleanText(body.pickupLabel ?? existing.pickup_label ?? 'Store Pickup (Daet)', 80, 'Store pickup label', { required: true, minLen: 2 });
      const pickupAddress = cleanText(
        body.pickupAddress ?? existing.pickup_address ?? 'Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte',
        240,
        'Pickup store address',
        { required: true, minLen: 5 }
      );
      const pickupHours = cleanText(body.pickupHours ?? existing.pickup_hours ?? 'Mon – Sun, 9:00 AM – 9:00 PM', 120, 'Pickup hours');

      db.prepare(
        `UPDATE payment_settings
         SET method_label = ?, account_name = ?, account_number = ?, bank_or_wallet = ?,
             qr_image = ?, instructions = ?, shipping_fee = ?, delivery_label = ?,
             pickup_enabled = ?, pickup_label = ?, pickup_address = ?, pickup_hours = ?, updated_at = ?
         WHERE id = 1`
      ).run(
        methodLabel, accountName, accountNumber, bankOrWallet, qrImage, instructions,
        shippingFee, deliveryLabel, pickupEnabled, pickupLabel, pickupAddress, pickupHours,
        new Date().toISOString()
      );

      if (existing.qr_image && existing.qr_image !== qrImage) deleteUploadIfUnused(existing.qr_image);
      sendJson(req, res, 200, serializePaymentSettings(db.prepare('SELECT * FROM payment_settings WHERE id = 1').get()));
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-PROMOS] GET/POST /api/marketing/promotions & PUT/DELETE /:id
  // --------------------------------------------------------------------------
  if (pathname === '/api/marketing/promotions') {
    if (method === 'GET') {
      const auth = requireAdmin(req, res);
      if (!auth) return true;
      const rows = db.prepare('SELECT * FROM promotions ORDER BY datetime(created_at) DESC').all();
      sendJson(req, res, 200, rows.map(serializePromotion));
      return true;
    }

    if (method === 'POST') {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return true;

      const body = await readJsonBody(req);
      const name = cleanText(body.name, 120, 'Promotion name', { required: true, minLen: 2 });
      const status = cleanText(body.status || 'Active', 20, 'Status');
      if (!ALLOWED_PROMO_STATUSES.has(status)) throw new HttpError(400, 'Invalid promotion status.');

      const now = new Date().toISOString();
      const id = 'PRM-' + Date.now();
      db.prepare(
        'INSERT INTO promotions (id, name, subtitle, scope, code, discount, period, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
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

      sendJson(req, res, 201, serializePromotion(db.prepare('SELECT * FROM promotions WHERE id = ?').get(id)));
      return true;
    }
  }

  const promoIdMatch = pathname.match(/^\/api\/marketing\/promotions\/([^/]+)$/);
  if (promoIdMatch) {
    const auth = requireAdmin(req, res, { requireCsrf: method !== 'GET' });
    if (!auth) return true;

    const id = decodeURIComponent(promoIdMatch[1]).slice(0, 64);
    const existing = db.prepare('SELECT * FROM promotions WHERE id = ?').get(id);
    if (!existing) throw new HttpError(404, 'Promotion not found.');

    if (method === 'PUT') {
      const body = await readJsonBody(req);
      const name = cleanText(body.name ?? existing.name, 120, 'Promotion name', { required: true, minLen: 2 });
      const status = cleanText(body.status ?? existing.status, 20, 'Status');
      if (!ALLOWED_PROMO_STATUSES.has(status)) throw new HttpError(400, 'Invalid promotion status.');

      db.prepare(
        'UPDATE promotions SET name = ?, subtitle = ?, scope = ?, code = ?, discount = ?, period = ?, status = ?, updated_at = ? WHERE id = ?'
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

      sendJson(req, res, 200, serializePromotion(db.prepare('SELECT * FROM promotions WHERE id = ?').get(id)));
      return true;
    }

    if (method === 'DELETE') {
      db.prepare('DELETE FROM promotions WHERE id = ?').run(id);
      sendJson(req, res, 200, { deleted: true, id });
      return true;
    }
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-BANNER] GET & PUT /api/marketing/banner
  // --------------------------------------------------------------------------
  if (pathname === '/api/marketing/banner') {
    if (method === 'GET') {
      const auth = requireAdmin(req, res);
      if (!auth) return true;
      sendJson(req, res, 200, serializeBanner(db.prepare('SELECT * FROM banner WHERE id = 1').get()));
      return true;
    }

    if (method === 'PUT') {
      const auth = requireAdmin(req, res, { requireCsrf: true });
      if (!auth) return true;

      const body = await readJsonBody(req);
      const existing = db.prepare('SELECT * FROM banner WHERE id = 1').get();
      db.prepare(
        'UPDATE banner SET title = ?, subtitle = ?, cta = ?, active = ?, schedule = ?, updated_at = ? WHERE id = 1'
      ).run(
        cleanText(body.title ?? existing.title, 120, 'Banner title', { required: true }),
        cleanText(body.subtitle ?? existing.subtitle, 200, 'Banner subtitle'),
        cleanText(body.cta ?? existing.cta, 40, 'Banner CTA'),
        body.active !== undefined ? (body.active ? 1 : 0) : existing.active,
        cleanText(body.schedule ?? existing.schedule, 80, 'Banner schedule'),
        new Date().toISOString()
      );
      sendJson(req, res, 200, serializeBanner(db.prepare('SELECT * FROM banner WHERE id = 1').get()));
      return true;
    }
  }

  return false;
}

module.exports = { handleMarketingAndAccountRoutes };
