// ============================================================================
// FILE: backend/routes/public.js
// WHAT IT DOES:
//   Handles all Customer Storefront (no login required) API endpoints:
//   - GET  /api/public/categories          -> Visible shop categories
//   - GET  /api/public/payment-settings    -> QRPh info, shipping fee, pickup rules
//   - POST /api/public/visit               -> Records a unique daily site visit
//   - GET  /api/public/banner              -> Homepage announcement banner (+impressions)
//   - POST /api/public/banner/click        -> Tracks homepage banner button clicks
//   - POST /api/public/inquiries           -> Saves a Contact Us message
//   - GET  /api/public/products/featured   -> Homepage Featured Arrival product
//   - GET  /api/public/products            -> Filtered & sorted storefront catalog
//   - GET  /api/public/products/:id        -> Single product details page
//   - GET  /api/public/orders/:id?token=.. -> Live customer order status tracking
//   - POST /api/public/promotions/validate -> Checks a promo code & calculates discount
//   - POST /api/public/orders              -> Places a new order (deducts stock + emails)
//
// SEARCH TAGS:
//   [SEARCH: PUBLIC-CATALOG]   [SEARCH: PUBLIC-BANNER]    [SEARCH: PUBLIC-INQUIRY]
//   [SEARCH: PUBLIC-PROMO]     [SEARCH: PUBLIC-CHECKOUT]  [SEARCH: PUBLIC-TRACKING]
// ============================================================================

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  db,
  PRIVATE_UPLOADS_DIR,
  HttpError,
  safeEqual,
  safeJsonParse,
  persistUploadedFile,
  runInTransaction,
  serializeCategory,
  serializePublicProduct,
  serializeOrder,
  serializePublicOrderStatus,
  serializeBanner,
  serializePaymentSettings,
} = require('../db');
const {
  ALLOWED_PAYMENT_METHODS,
  PHONE_RE,
  checkRateLimit,
  getClientIp,
  getPublicBaseUrl,
  buildOrderTrackingUrl,
  verifyTrustedOrigin,
  sendJson,
  readJsonBody,
  cleanText,
  cleanEmail,
  recordStorefrontVisit,
  evaluatePromotionForOrder,
  queryPublicProducts,
} = require('../helpers');
const { sendOrderConfirmationEmail, sendAdminNewOrderEmail } = require('../mailer');

// Reads store shipping/pickup settings from SQLite (with safe defaults if missing).
function loadStoreSettings() {
  return (
    serializePaymentSettings(db.prepare('SELECT * FROM payment_settings WHERE id = 1').get()) || {
      shippingFee: 250,
      deliveryLabel: 'Delivery (LBC)',
      pickupEnabled: true,
      pickupLabel: 'Store Pickup (Daet)',
      pickupAddress: 'Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte',
    }
  );
}

function isPickupSelection(rawDelivery) {
  const val = String(rawDelivery || 'delivery').trim().toLowerCase();
  return val === 'pickup' || val === 'store_pickup' || val.includes('pickup');
}

async function handlePublicRoutes(req, res, method, pathname, parsedUrl) {
  // --------------------------------------------------------------------------
  // [SEARCH: PUBLIC-CATALOG] Categories, Payment Settings, Visit Tracking
  // --------------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/public/categories') {
    const rows = db
      .prepare("SELECT * FROM categories WHERE visibility != 'Hidden from shop' ORDER BY name ASC")
      .all();
    sendJson(req, res, 200, rows.map(serializeCategory));
    return true;
  }

  if (method === 'GET' && pathname === '/api/public/payment-settings') {
    sendJson(req, res, 200, loadStoreSettings());
    return true;
  }

  if (method === 'POST' && pathname === '/api/public/visit') {
    verifyTrustedOrigin(req);
    const limit = checkRateLimit(`visit:${getClientIp(req)}`, 60, 10 * 60 * 1000);
    if (!limit.allowed) {
      sendJson(req, res, 429, { message: 'Too many requests.' });
      return true;
    }
    const body = await readJsonBody(req);
    const page = cleanText(body.page || '/', 120, 'Page') || '/';
    recordStorefrontVisit(req, page);
    sendJson(req, res, 200, { ok: true });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: PUBLIC-BANNER] Homepage announcement banner + click metrics
  // --------------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/public/banner') {
    const row = db.prepare('SELECT * FROM banner WHERE id = 1').get();
    if (!row) {
      sendJson(req, res, 200, null);
      return true;
    }

    if (row.active) {
      const nextImpressions = (Number(row.impressions) || 0) + 1;
      const clicks = Number(row.clicks) || 0;
      const clickRate = nextImpressions > 0 ? `${((clicks / nextImpressions) * 100).toFixed(1)}%` : '0%';
      db.prepare('UPDATE banner SET impressions = ?, click_rate = ? WHERE id = 1').run(nextImpressions, clickRate);
      sendJson(req, res, 200, serializeBanner({ ...row, impressions: nextImpressions, click_rate: clickRate }));
      return true;
    }

    sendJson(req, res, 200, serializeBanner(row));
    return true;
  }

  if (method === 'POST' && pathname === '/api/public/banner/click') {
    verifyTrustedOrigin(req);
    const limit = checkRateLimit(`banner-click:${getClientIp(req)}`, 30, 10 * 60 * 1000);
    if (!limit.allowed) {
      sendJson(req, res, 429, { message: 'Too many requests.' });
      return true;
    }

    const row = db.prepare('SELECT * FROM banner WHERE id = 1').get();
    if (row && row.active) {
      const impressions = Math.max(1, Number(row.impressions) || 1);
      const nextClicks = (Number(row.clicks) || 0) + 1;
      const clickRate = `${((nextClicks / impressions) * 100).toFixed(1)}%`;
      db.prepare('UPDATE banner SET clicks = ?, click_rate = ? WHERE id = 1').run(nextClicks, clickRate);
    }
    sendJson(req, res, 200, { ok: true });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: PUBLIC-INQUIRY] POST /api/public/inquiries (Contact Us form)
  // --------------------------------------------------------------------------
  if (method === 'POST' && pathname === '/api/public/inquiries') {
    verifyTrustedOrigin(req);
    const limit = checkRateLimit(`inquiry-create:${getClientIp(req)}`, 10, 15 * 60 * 1000);
    if (!limit.allowed) {
      sendJson(
        req,
        res,
        429,
        { message: 'Too many messages sent. Please wait a few minutes before trying again.' },
        { 'Retry-After': String(limit.retryAfterSec) }
      );
      return true;
    }

    const body = await readJsonBody(req);
    const name = cleanText(body.name, 120, 'Name', { required: true, minLen: 2 });
    const email = cleanEmail(body.email, { required: true });
    const message = cleanText(body.message, 2000, 'Message', { required: true, minLen: 5 });

    const now = new Date().toISOString();
    const id = `INQ-${Date.now().toString().slice(-6)}${crypto.randomInt(10, 99)}`;

    db.prepare(
      "INSERT INTO inquiries (id, name, email, message, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'Unread', ?, ?)"
    ).run(id, name, email, message, now, now);

    sendJson(req, res, 201, { id, status: 'Unread', createdAt: now });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: PUBLIC-CATALOG] Featured Product, Product List, Single Product
  // --------------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/public/products/featured') {
    const items = queryPublicProducts(new URLSearchParams());
    const featured = items.find((p) => p.featured && p.inStock) || items.find((p) => p.featured) || null;
    sendJson(req, res, 200, featured);
    return true;
  }

  if (method === 'GET' && pathname === '/api/public/products') {
    sendJson(req, res, 200, queryPublicProducts(parsedUrl.searchParams));
    return true;
  }

  const publicProdMatch = pathname.match(/^\/api\/public\/products\/([^/]+)$/);
  if (method === 'GET' && publicProdMatch) {
    const id = decodeURIComponent(publicProdMatch[1]).slice(0, 64);
    const row = db
      .prepare(
        `SELECT p.* FROM products p
         LEFT JOIN categories c ON LOWER(c.name) = LOWER(p.category)
         WHERE p.id = ?
           AND p.show_on_website = 1
           AND p.visibility_status IN ('Published', 'Out of Stock')
           AND (c.id IS NULL OR c.visibility != 'Hidden from shop')`
      )
      .get(id);

    if (!row) {
      sendJson(req, res, 404, { message: 'This product is unavailable or no longer published.' });
      return true;
    }
    sendJson(req, res, 200, serializePublicProduct(row));
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: PUBLIC-TRACKING] GET /api/public/orders/:id?token=...
  // Lets a customer check live order/payment status using their secret tracking token.
  // --------------------------------------------------------------------------
  const publicOrderMatch = pathname.match(/^\/api\/public\/orders\/([^/]+)$/);
  if (method === 'GET' && publicOrderMatch) {
    const limit = checkRateLimit(`order-lookup:${getClientIp(req)}`, 20, 10 * 60 * 1000);
    if (!limit.allowed) {
      sendJson(
        req,
        res,
        429,
        { message: 'Too many order lookup requests. Please wait a moment.' },
        { 'Retry-After': String(limit.retryAfterSec) }
      );
      return true;
    }

    const id = decodeURIComponent(publicOrderMatch[1]).slice(0, 64);
    const token = String(parsedUrl.searchParams.get('token') || '').trim();
    if (!token || token.length < 32) {
      sendJson(req, res, 403, { message: 'Valid order tracking token is required.' });
      return true;
    }

    const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!row || !row.tracking_token || !safeEqual(token, row.tracking_token)) {
      sendJson(req, res, 404, { message: 'Order not found.' });
      return true;
    }

    sendJson(req, res, 200, serializePublicOrderStatus(row, false));
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: PUBLIC-PROMO] POST /api/public/promotions/validate
  // Checks a promo code against real database prices and returns the discount.
  // --------------------------------------------------------------------------
  if (method === 'POST' && pathname === '/api/public/promotions/validate') {
    verifyTrustedOrigin(req);
    const limit = checkRateLimit(`promo-validate:${getClientIp(req)}`, 30, 10 * 60 * 1000);
    if (!limit.allowed) {
      sendJson(
        req,
        res,
        429,
        { message: 'Too many promo checks. Please wait a moment and try again.' },
        { 'Retry-After': String(limit.retryAfterSec) }
      );
      return true;
    }

    const body = await readJsonBody(req);
    const promoCode = cleanText(body.code ?? body.promoCode, 30, 'Promo code', { required: true }).toUpperCase();
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0 || rawItems.length > 50) {
      throw new HttpError(400, 'Add at least one item to your cart before applying a promo code.');
    }

    const settings = loadStoreSettings();
    const shipping = isPickupSelection(body.deliveryMethod) ? 0 : Math.max(0, Number(settings.shippingFee) || 0);

    let subtotal = 0;
    const pricedLines = [];
    for (const reqItem of rawItems) {
      const prodId = cleanText(reqItem?.id, 64, 'Product ID', { required: true });
      const qty = Math.max(1, Math.min(99, Math.floor(Number(reqItem?.quantity ?? reqItem?.qty) || 1)));
      const prodRow = db
        .prepare("SELECT id, name, category, price FROM products WHERE id = ? AND show_on_website = 1 AND visibility_status = 'Published'")
        .get(prodId);
      if (!prodRow) continue;

      const unitPrice = Number(prodRow.price) || 0;
      subtotal += unitPrice * qty;
      pricedLines.push({ productId: prodRow.id, name: prodRow.name, category: prodRow.category, price: unitPrice, qty });
    }

    if (pricedLines.length === 0) {
      throw new HttpError(400, 'No valid published items found in your cart.');
    }

    const evaluated = evaluatePromotionForOrder(promoCode, pricedLines, subtotal, shipping);
    const total = Math.max(0, Math.round((subtotal - evaluated.discountAmount + shipping) * 100) / 100);

    sendJson(req, res, 200, {
      valid: true,
      code: evaluated.code,
      name: evaluated.name,
      discountLabel: evaluated.discountLabel,
      discountAmount: evaluated.discountAmount,
      subtotal,
      shipping,
      total,
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: PUBLIC-CHECKOUT] POST /api/public/orders
  // Places a customer order safely:
  //   1. Checks Idempotency-Key so double-clicking never creates duplicate orders.
  //   2. Validates customer info, delivery/pickup choice, items, colors, and promo code.
  //   3. Deducts stock, saves order, and updates customer history inside ONE transaction.
  //   4. Sends confirmation email to customer and alert email to admin.
  // --------------------------------------------------------------------------
  if (method === 'POST' && pathname === '/api/public/orders') {
    verifyTrustedOrigin(req);
    const limit = checkRateLimit(`order-create:${getClientIp(req)}`, 10, 10 * 60 * 1000);
    if (!limit.allowed) {
      sendJson(
        req,
        res,
        429,
        { message: 'Too many order submissions. Please wait before trying again.' },
        { 'Retry-After': String(limit.retryAfterSec) }
      );
      return true;
    }

    const body = await readJsonBody(req);

    // If the same Idempotency-Key was already processed, return the existing order
    const rawIdemKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim();
    const idempotencyKey = /^[A-Za-z0-9_-]{12,80}$/.test(rawIdemKey) ? rawIdemKey : null;
    if (idempotencyKey) {
      const existingOrder = db.prepare('SELECT * FROM orders WHERE idempotency_key = ?').get(idempotencyKey);
      if (existingOrder) {
        sendJson(req, res, 200, serializePublicOrderStatus(existingOrder, true));
        return true;
      }
    }

    const settings = loadStoreSettings();
    const customerName = cleanText(body.fullName ?? body.customerName, 120, 'Full name', { required: true, minLen: 2 });
    const email = cleanEmail(body.email, { required: true });
    const phone = cleanText(body.mobileNumber ?? body.phone, 24, 'Mobile number', { required: true });
    if (!PHONE_RE.test(phone)) {
      throw new HttpError(400, 'Please enter a valid mobile number.');
    }

    const isPickup = isPickupSelection(body.deliveryMethod);
    if (isPickup && !settings.pickupEnabled) {
      throw new HttpError(400, 'Store pickup is currently unavailable. Please select delivery.');
    }

    const deliveryMethod = isPickup ? settings.pickupLabel : settings.deliveryLabel;
    const rawAddress = cleanText(body.deliveryAddress ?? body.address, 400, 'Delivery address', {
      required: !isPickup,
      minLen: isPickup ? 0 : 5,
    });
    const address = isPickup ? rawAddress || `Store Pickup — ${settings.pickupAddress}` : rawAddress;
    const notes = cleanText(body.notes, 500, 'Order notes');

    const rawMethod = cleanText(body.paymentMethod || 'QRPh', 30, 'Payment method', { required: true });
    if (!ALLOWED_PAYMENT_METHODS.has(rawMethod)) {
      throw new HttpError(400, 'Selected payment method is not supported. Please pay via QRPh.');
    }

    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0 || rawItems.length > 50) {
      throw new HttpError(400, 'Order must contain between 1 and 50 items.');
    }

    // Group cart items by productId (for total stock check) and by productId+color (for order lines)
    const qtyByProductId = new Map();
    const lineItemsByKey = new Map();
    for (const reqItem of rawItems) {
      if (!reqItem || typeof reqItem !== 'object') throw new HttpError(400, 'Invalid item in order.');
      const prodId = cleanText(reqItem.id, 64, 'Product ID', { required: true });
      const color = cleanText(reqItem.color, 40, 'Color');
      const qty = Number(reqItem.quantity);
      if (!Number.isInteger(qty) || qty < 1 || qty > 99) {
        throw new HttpError(400, 'Item quantity must be an integer between 1 and 99.');
      }
      qtyByProductId.set(prodId, (qtyByProductId.get(prodId) || 0) + qty);
      const lineKey = `${prodId}::${color.toLowerCase()}`;
      const prev = lineItemsByKey.get(lineKey);
      if (prev) prev.qty += qty;
      else lineItemsByKey.set(lineKey, { prodId, color, qty });
    }

    // Save private proof-of-payment file (cleaned up automatically if the DB transaction fails)
    const proofOfPayment = body.proofOfPayment
      ? persistUploadedFile(body.proofOfPayment, 'proof', { allowPdf: true, isPrivate: true })
      : '';

    let createdRow;
    try {
      createdRow = runInTransaction(() => {
        const verifiedItems = [];
        const prodRowById = new Map();
        let subtotal = 0;
        const now = new Date().toISOString();

        // Step A: Verify live availability and deduct stock atomically for every product
        for (const [prodId, totalQty] of qtyByProductId.entries()) {
          const prodRow = db
            .prepare("SELECT * FROM products WHERE id = ? AND show_on_website = 1 AND visibility_status = 'Published'")
            .get(prodId);

          if (!prodRow) {
            throw new HttpError(400, 'One or more items in your cart are unavailable or no longer published.');
          }
          if (Number(prodRow.stock) < totalQty) {
            throw new HttpError(409, `Insufficient stock for "${prodRow.name}". Only ${prodRow.stock} available.`);
          }

          const updateRes = db
            .prepare(
              `UPDATE products
               SET stock = stock - ?,
                   sales = sales + ?,
                   visibility_status = CASE WHEN stock - ? <= 0 THEN 'Out of Stock' ELSE visibility_status END,
                   updated_at = ?
               WHERE id = ? AND stock >= ?`
            )
            .run(totalQty, totalQty, totalQty, now, prodId, totalQty);

          if (!updateRes || updateRes.changes !== 1) {
            throw new HttpError(409, `Insufficient stock for "${prodRow.name}". Please refresh your cart.`);
          }
          prodRowById.set(prodId, prodRow);
        }

        // Step B: Verify color choices and compute real subtotal from database prices
        for (const line of lineItemsByKey.values()) {
          const prodRow = prodRowById.get(line.prodId);
          const allowedColors = safeJsonParse(prodRow.colors_json || '[]', [])
            .map((c) => String(c || '').trim())
            .filter(Boolean);

          let resolvedColor = line.color;
          if (allowedColors.length > 0) {
            if (!resolvedColor && allowedColors.length === 1) {
              resolvedColor = allowedColors[0];
            } else if (!resolvedColor) {
              throw new HttpError(400, `Please select a color for "${prodRow.name}".`);
            } else {
              const matched = allowedColors.find((c) => c.toLowerCase() === resolvedColor.toLowerCase());
              if (!matched) {
                throw new HttpError(400, `Selected color "${resolvedColor}" is not available for "${prodRow.name}".`);
              }
              resolvedColor = matched;
            }
          }

          const unitPrice = Number(prodRow.price);
          subtotal += unitPrice * line.qty;
          verifiedItems.push({
            productId: prodRow.id,
            name: prodRow.name,
            color: resolvedColor,
            qty: line.qty,
            price: unitPrice,
            image: prodRow.image || '',
          });
        }

        // Step C: Apply shipping fee and optional promo code discount
        const shipping = isPickup ? 0 : Math.max(0, Number(settings.shippingFee) || 0);
        const promoLines = verifiedItems.map((vi) => ({
          productId: vi.productId,
          name: vi.name,
          category: prodRowById.get(vi.productId)?.category || '',
          price: vi.price,
          qty: vi.qty,
        }));
        const appliedPromo = body.promoCode
          ? evaluatePromotionForOrder(body.promoCode, promoLines, subtotal, shipping)
          : null;
        const promoCode = appliedPromo ? appliedPromo.code : '';
        const discount = appliedPromo ? appliedPromo.discountAmount : 0;
        const total = Math.max(0, Math.round((subtotal - discount + shipping) * 100) / 100);

        const orderId = `NHY-${Date.now().toString().slice(-6)}${crypto.randomInt(10, 99)}`;
        const trackingToken = crypto.randomBytes(24).toString('hex');

        // Step D: Save the order row
        db.prepare(
          `INSERT INTO orders (
             id, tracking_token, idempotency_key, customer_name, email, phone, address,
             delivery_method, payment_method, payment_status, payment_verified_at, status, items_json,
             subtotal, promo_code, discount, shipping, total, proof_of_payment, notes, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'QRPh', 'Payment Pending', NULL, 'Pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          orderId, trackingToken, idempotencyKey, customerName, email, phone, address,
          deliveryMethod, JSON.stringify(verifiedItems), subtotal, promoCode, discount,
          shipping, total, proofOfPayment, notes, now, now
        );

        // Step E: Create or update the customer's record in the customers table
        const existingCust = db.prepare('SELECT * FROM customers WHERE LOWER(email) = LOWER(?)').get(email);
        if (existingCust) {
          const nextAddress = isPickup && existingCust.address ? existingCust.address : address;
          db.prepare(
            `UPDATE customers
             SET name = ?, phone = ?, address = ?, orders_count = orders_count + 1,
                 total_spent = total_spent + ?, status = 'Active', updated_at = ?
             WHERE id = ?`
          ).run(customerName, phone, nextAddress, total, now, existingCust.id);
        } else {
          const custId = `CUS-${Date.now().toString().slice(-6)}${crypto.randomInt(10, 99)}`;
          db.prepare(
            `INSERT INTO customers (id, name, email, phone, address, orders_count, total_spent, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 1, ?, 'New', ?, ?)`
          ).run(custId, customerName, email, phone, address, total, now, now);
        }

        return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
      });
    } catch (err) {
      // Remove the saved proof file if the order failed validation or ran out of stock
      if (proofOfPayment) {
        try { fs.unlinkSync(path.join(PRIVATE_UPLOADS_DIR, proofOfPayment)); } catch {}
      }
      throw err;
    }

    // Send confirmation emails in the background so checkout finishes immediately
    const fullOrder = serializeOrder(createdRow);
    const trackingUrl = buildOrderTrackingUrl(req, createdRow);
    if (!createdRow.confirmation_email_sent_at) {
      sendOrderConfirmationEmail({ order: fullOrder, trackingUrl })
        .then((result) => {
          db.prepare('UPDATE orders SET confirmation_email_sent_at = ? WHERE id = ? AND confirmation_email_sent_at IS NULL').run(
            new Date().toISOString(),
            createdRow.id
          );
          console.log(`[NIHAYA Mail] Order #${createdRow.id} confirmation ${result?.delivered ? 'delivered' : 'logged'} (${result?.mode}) to ${fullOrder.email}`);
        })
        .catch((err) => console.error('[NIHAYA Mail] Order confirmation failed:', err?.message || err));

      const firstAdmin = db.prepare('SELECT email FROM admins ORDER BY created_at ASC LIMIT 1').get();
      const adminEmail =
        (process.env.ADMIN_NOTIFY_EMAIL || '').trim() ||
        (process.env.SMTP_USER || '').trim() ||
        (firstAdmin?.email && !firstAdmin.email.endsWith('.local') ? firstAdmin.email : '');

      if (adminEmail) {
        const adminOrdersUrl = `${getPublicBaseUrl(req)}/admin/orders.html?search=${encodeURIComponent(createdRow.id)}`;
        sendAdminNewOrderEmail({ to: adminEmail, order: fullOrder, adminOrdersUrl })
          .then((result) => {
            console.log(`[NIHAYA Mail] Admin alert for Order #${createdRow.id} ${result?.delivered ? 'delivered' : 'logged'} (${result?.mode}) to ${adminEmail}`);
          })
          .catch((err) => console.error('[NIHAYA Mail] Admin order alert failed:', err?.message || err));
      }
    }

    sendJson(req, res, 201, serializePublicOrderStatus(createdRow, true));
    return true;
  }

  return false;
}

module.exports = { handlePublicRoutes };
