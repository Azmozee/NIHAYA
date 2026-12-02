// ============================================================================
// FILE: backend/routes/orders.js
// WHAT IT DOES:
//   Handles all Admin Order Management endpoints:
//   - GET   /api/orders                   -> Paginated orders list + search/filters/KPIs
//   - GET   /api/orders/export            -> Download filtered orders as CSV
//   - PATCH /api/orders/:id/tracking      -> Save LBC tracking number (delivery orders)
//   - PATCH /api/orders/:id/status        -> Update order status + restore/deduct stock on cancel
//   - PATCH /api/orders/:id/payment-status-> Verify payment as Paid (or set Payment Pending)
//   - GET   /api/orders/:id/proof         -> View private receipt file (admin-only!)
//   - GET   /api/orders/:id               -> Single order details for the Order Modal
//
// SEARCH TAGS:
//   [SEARCH: ADMIN-ORDERS]   [SEARCH: ORDER-STATUS]   [SEARCH: ORDER-PAYMENT]
//   [SEARCH: ORDER-TRACKING] [SEARCH: ORDER-PROOF]    [SEARCH: ORDERS-CSV]
// ============================================================================

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  db,
  UPLOADS_DIR,
  PRIVATE_UPLOADS_DIR,
  HttpError,
  safeJsonParse,
  runInTransaction,
  serializeOrder,
} = require('../db');
const {
  ALLOWED_DELIVERY_STATUSES,
  ALLOWED_PICKUP_STATUSES,
  ALLOWED_ORDER_STATUSES,
  ALLOWED_PAYMENT_STATUSES,
  getLocalDateKey,
  buildOrderTrackingUrl,
  requireAdmin,
  sendJson,
  readJsonBody,
  sendCsv,
  serveStaticFile,
  cleanText,
  parsePagination,
  runPaginatedQuery,
} = require('../helpers');
const { sendPaymentVerifiedEmail, sendOrderStatusUpdateEmail } = require('../mailer');

// Shared WHERE-clause builder used by both GET /api/orders and GET /api/orders/export.
function buildOrderFilterSql(searchParams) {
  const q = (searchParams.get('q') || searchParams.get('search') || '').trim().toLowerCase().slice(0, 120);
  const status = (searchParams.get('status') || '').trim();
  const paymentStatus = (searchParams.get('paymentStatus') || '').trim();

  const where = [];
  const params = [];

  if (q) {
    const like = `%${q}%`;
    where.push('(LOWER(id) LIKE ? OR LOWER(customer_name) LIKE ? OR LOWER(email) LIKE ? OR LOWER(items_json) LIKE ?)');
    params.push(like, like, like, like);
  }
  if (status && status !== 'All' && ALLOWED_ORDER_STATUSES.has(status)) {
    where.push('status = ?');
    params.push(status);
  }
  if (paymentStatus && paymentStatus !== 'All' && ALLOWED_PAYMENT_STATUSES.has(paymentStatus)) {
    where.push('payment_status = ?');
    params.push(paymentStatus);
    if (paymentStatus === 'Payment Pending' && status !== 'Cancelled') {
      where.push("status != 'Cancelled'");
    }
  }

  return {
    whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
    params,
  };
}

// Restores or re-deducts product stock and customer spend when an order is cancelled or un-cancelled.
function syncStockAndCustomerForCancelToggle(existingOrder, cancelling, now) {
  const parsedItems = safeJsonParse(existingOrder.items_json || '[]', []);
  const qtyByProdId = new Map();

  for (const item of parsedItems) {
    const prodId = String(item?.productId || item?.id || '').trim();
    const qty = Math.max(0, Math.floor(Number(item?.qty ?? item?.quantity) || 0));
    if (prodId && qty > 0) {
      qtyByProdId.set(prodId, (qtyByProdId.get(prodId) || 0) + qty);
    }
  }

  const orderTotal = Math.max(0, Number(existingOrder.total) || 0);

  if (cancelling) {
    // Order moved TO Cancelled -> return items back to stock and auto-republish if it was Out of Stock
    for (const [prodId, qty] of qtyByProdId.entries()) {
      db.prepare(
        `UPDATE products
         SET stock = stock + ?,
             sales = MAX(0, sales - ?),
             visibility_status = CASE
               WHEN visibility_status = 'Out of Stock' AND show_on_website = 1 AND stock + ? > 0
                 THEN 'Published'
               ELSE visibility_status
             END,
             updated_at = ?
         WHERE id = ?`
      ).run(qty, qty, qty, now, prodId);
    }

    if (existingOrder.email) {
      db.prepare(
        `UPDATE customers
         SET orders_count = MAX(0, orders_count - 1),
             total_spent = MAX(0, total_spent - ?),
             status = CASE WHEN orders_count - 1 <= 0 THEN 'Inactive' ELSE status END,
             updated_at = ?
         WHERE LOWER(email) = LOWER(?)`
      ).run(orderTotal, now, existingOrder.email);
    }
    return;
  }

  // Order moved OUT OF Cancelled -> verify enough stock exists and deduct it again
  for (const [prodId, qty] of qtyByProdId.entries()) {
    const prodRow = db.prepare('SELECT id, name, stock FROM products WHERE id = ?').get(prodId);
    if (!prodRow) continue;
    const decRes = db
      .prepare(
        `UPDATE products
         SET stock = stock - ?,
             sales = sales + ?,
             visibility_status = CASE WHEN stock - ? <= 0 THEN 'Out of Stock' ELSE visibility_status END,
             updated_at = ?
         WHERE id = ? AND stock >= ?`
      )
      .run(qty, qty, qty, now, prodId, qty);

    if (!decRes || decRes.changes !== 1) {
      throw new HttpError(
        409,
        `Insufficient stock for "${prodRow.name}" to reactivate this cancelled order (only ${prodRow.stock} available).`
      );
    }
  }

  if (existingOrder.email) {
    db.prepare(
      `UPDATE customers
       SET orders_count = orders_count + 1,
           total_spent = total_spent + ?,
           status = CASE WHEN orders_count + 1 > 1 THEN 'Active' ELSE 'New' END,
           updated_at = ?
       WHERE LOWER(email) = LOWER(?)`
    ).run(orderTotal, now, existingOrder.email);
  }
}

async function handleOrderRoutes(req, res, method, pathname, parsedUrl) {
  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-ORDERS] GET /api/orders
  // --------------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/orders') {
    const auth = requireAdmin(req, res);
    if (!auth) return true;

    const sp = parsedUrl.searchParams;
    const paged = parsePagination(sp, { defaultLimit: 10 });
    const { whereSql, params } = buildOrderFilterSql(sp);
    const sortParam = (sp.get('sort') || 'date').trim().toLowerCase();
    const dir = String(sp.get('dir') || 'desc').trim().toLowerCase() === 'asc' ? 'ASC' : 'DESC';

    const sortColumns = {
      id: 'LOWER(id)',
      customer: 'LOWER(customer_name)',
      total: 'total',
      status: 'status',
      payment: 'payment_status',
      date: 'datetime(created_at)',
    };

    const { items, pagination } = runPaginatedQuery({
      table: 'orders',
      whereSql,
      params,
      orderCol: sortColumns[sortParam] || 'datetime(created_at)',
      dir,
      paged,
      serialize: serializeOrder,
    });

    const summaryRow = db
      .prepare(
        `SELECT
           COUNT(*) AS totalOrders,
           SUM(CASE WHEN status = 'Pending' THEN 1 ELSE 0 END) AS pendingCount,
           SUM(CASE WHEN status = 'Processing' THEN 1 ELSE 0 END) AS processingCount,
           SUM(CASE WHEN status IN ('Delivered', 'Completed') THEN 1 ELSE 0 END) AS deliveredCount,
           SUM(CASE WHEN payment_status = 'Paid' THEN 1 ELSE 0 END) AS paidCount,
           SUM(CASE WHEN payment_status = 'Payment Pending' AND status != 'Cancelled' THEN 1 ELSE 0 END) AS paymentPendingCount
         FROM orders`
      )
      .get();

    sendJson(req, res, 200, {
      items,
      summary: {
        totalOrders: Number(summaryRow?.totalOrders) || 0,
        pendingCount: Number(summaryRow?.pendingCount) || 0,
        processingCount: Number(summaryRow?.processingCount) || 0,
        deliveredCount: Number(summaryRow?.deliveredCount) || 0,
        paidCount: Number(summaryRow?.paidCount) || 0,
        paymentPendingCount: Number(summaryRow?.paymentPendingCount) || 0,
      },
      pagination,
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ORDERS-CSV] GET /api/orders/export
  // --------------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/orders/export') {
    const auth = requireAdmin(req, res);
    if (!auth) return true;

    const { whereSql, params } = buildOrderFilterSql(parsedUrl.searchParams);
    const rows = db
      .prepare(`SELECT * FROM orders ${whereSql} ORDER BY datetime(created_at) DESC`)
      .all(...params)
      .map(serializeOrder);

    sendCsv(
      req,
      res,
      `nihaya-orders-${getLocalDateKey()}.csv`,
      [
        'Order ID', 'Date', 'Customer', 'Email', 'Mobile', 'Fulfillment', 'Courier',
        'Tracking Number', 'Address / Location', 'Items', 'Subtotal (PHP)',
        'Promo Code', 'Discount (PHP)', 'Shipping (PHP)', 'Total (PHP)',
        'Payment Status', 'Order Status', 'Notes',
      ],
      rows.map((o) => {
        const isPickup = String(o.deliveryMethod || '').toLowerCase().includes('pickup');
        return [
          o.id, o.date, o.customerName, o.email, o.phone, o.deliveryMethod,
          isPickup ? 'Store Pickup' : 'LBC',
          isPickup ? '' : o.trackingNumber,
          o.address,
          o.items.map((i) => `${i.name}${i.color ? ` (${i.color})` : ''} x ${i.qty}`).join('; '),
          o.subtotal, o.promoCode, o.discount, o.shipping, o.total,
          o.paymentStatus, o.status, o.notes,
        ];
      })
    );
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ORDER-TRACKING] PATCH /api/orders/:id/tracking
  // --------------------------------------------------------------------------
  const trackingMatch = pathname.match(/^\/api\/orders\/([^/]+)\/tracking$/);
  if (method === 'PATCH' && trackingMatch) {
    const auth = requireAdmin(req, res, { requireCsrf: true });
    if (!auth) return true;

    const id = decodeURIComponent(trackingMatch[1]).slice(0, 64);
    const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!existing) throw new HttpError(404, 'Order not found.');

    if (String(existing.delivery_method || '').toLowerCase().includes('pickup')) {
      throw new HttpError(400, 'Store pickup orders do not require an LBC tracking number.');
    }

    const body = await readJsonBody(req);
    const trackingNumber = cleanText(body.trackingNumber, 80, 'LBC tracking number');

    db.prepare("UPDATE orders SET courier = 'LBC', tracking_number = ?, updated_at = ? WHERE id = ?").run(
      trackingNumber,
      new Date().toISOString(),
      id
    );
    sendJson(req, res, 200, serializeOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(id)));
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ORDER-STATUS] PATCH /api/orders/:id/status
  // --------------------------------------------------------------------------
  const statusMatch = pathname.match(/^\/api\/orders\/([^/]+)\/status$/);
  if (method === 'PATCH' && statusMatch) {
    const auth = requireAdmin(req, res, { requireCsrf: true });
    if (!auth) return true;

    const id = decodeURIComponent(statusMatch[1]).slice(0, 64);
    const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!existing) throw new HttpError(404, 'Order not found.');

    const body = await readJsonBody(req);
    const status = String(body.status || '').trim();
    const isPickup = String(existing.delivery_method || '').toLowerCase().includes('pickup');
    const allowedStatuses = isPickup ? ALLOWED_PICKUP_STATUSES : ALLOWED_DELIVERY_STATUSES;

    if (!ALLOWED_ORDER_STATUSES.has(status) || (status !== existing.status && !allowedStatuses.has(status))) {
      throw new HttpError(
        400,
        isPickup
          ? 'Store pickup orders only allow Pending, Processing, Ready to Pickup, Completed, or Cancelled.'
          : 'Delivery orders only allow Pending, Processing, Shipped, Delivered, or Cancelled.'
      );
    }

    const nextCourier = isPickup ? '' : 'LBC';
    const nextTracking = isPickup
      ? ''
      : body.trackingNumber !== undefined
        ? cleanText(body.trackingNumber, 80, 'LBC tracking number')
        : existing.tracking_number || '';

    const wasCancelled = existing.status === 'Cancelled';
    const willBeCancelled = status === 'Cancelled';
    const now = new Date().toISOString();

    const updatedRow = runInTransaction(() => {
      if (wasCancelled !== willBeCancelled) {
        syncStockAndCustomerForCancelToggle(existing, willBeCancelled, now);
      }
      db.prepare('UPDATE orders SET status = ?, courier = ?, tracking_number = ?, updated_at = ? WHERE id = ?').run(
        status,
        nextCourier,
        nextTracking,
        now,
        id
      );
      return db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    });

    const updatedOrder = serializeOrder(updatedRow);
    if (status !== existing.status && status !== 'Pending') {
      sendOrderStatusUpdateEmail({
        order: updatedOrder,
        trackingUrl: buildOrderTrackingUrl(req, updatedRow),
      }).catch((err) => console.error('[NIHAYA Mail] Order status email failed:', err?.message || err));
    }

    sendJson(req, res, 200, updatedOrder);
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ORDER-PAYMENT] PATCH /api/orders/:id/payment-status
  // --------------------------------------------------------------------------
  const payMatch = pathname.match(/^\/api\/orders\/([^/]+)\/payment-status$/);
  if (method === 'PATCH' && payMatch) {
    const auth = requireAdmin(req, res, { requireCsrf: true });
    if (!auth) return true;

    const id = decodeURIComponent(payMatch[1]).slice(0, 64);
    const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!existing) throw new HttpError(404, 'Order not found.');

    const body = await readJsonBody(req);
    const paymentStatus = String(body.paymentStatus || '').trim();
    if (!ALLOWED_PAYMENT_STATUSES.has(paymentStatus)) {
      throw new HttpError(400, 'Invalid payment status.');
    }

    const now = new Date().toISOString();
    const verifiedAt = paymentStatus === 'Paid' ? now : null;
    db.prepare('UPDATE orders SET payment_status = ?, payment_verified_at = ?, updated_at = ? WHERE id = ?').run(
      paymentStatus,
      verifiedAt,
      now,
      id
    );

    const updatedRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    const updatedOrder = serializeOrder(updatedRow);
    if (paymentStatus === 'Paid' && existing.payment_status !== 'Paid') {
      sendPaymentVerifiedEmail({
        order: updatedOrder,
        trackingUrl: buildOrderTrackingUrl(req, updatedRow),
      }).catch((err) => console.error('[NIHAYA Mail] Payment verified email failed:', err?.message || err));
    }

    sendJson(req, res, 200, updatedOrder);
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ORDER-PROOF] GET /api/orders/:id/proof (Private Admin-Only Receipt)
  // --------------------------------------------------------------------------
  const proofMatch = pathname.match(/^\/api\/orders\/([^/]+)\/proof$/);
  if (method === 'GET' && proofMatch) {
    const auth = requireAdmin(req, res);
    if (!auth) return true;

    const id = decodeURIComponent(proofMatch[1]).slice(0, 64);
    const existing = db.prepare('SELECT proof_of_payment FROM orders WHERE id = ?').get(id);
    if (!existing || !existing.proof_of_payment) {
      sendJson(req, res, 404, { message: 'Proof of payment not found.' });
      return true;
    }

    const fileName = path.basename(String(existing.proof_of_payment).trim());
    if (!/^[a-z0-9_-]+\.(png|jpg|webp|gif|pdf)$/i.test(fileName)) {
      sendJson(req, res, 404, { message: 'Proof of payment not found.' });
      return true;
    }

    const privatePath = path.join(PRIVATE_UPLOADS_DIR, fileName);
    if (fs.existsSync(privatePath) && fs.statSync(privatePath).isFile()) {
      serveStaticFile(req, res, PRIVATE_UPLOADS_DIR, fileName, { isUpload: true, isPrivate: true });
      return true;
    }

    // Legacy fallback if an older proof file was saved in backend/uploads/
    const legacyPath = path.join(UPLOADS_DIR, fileName);
    if (fs.existsSync(legacyPath) && fs.statSync(legacyPath).isFile()) {
      serveStaticFile(req, res, UPLOADS_DIR, fileName, { isUpload: true, isPrivate: true });
      return true;
    }

    sendJson(req, res, 404, { message: 'Proof of payment file is missing.' });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-ORDERS] GET /api/orders/:id
  // --------------------------------------------------------------------------
  const idMatch = pathname.match(/^\/api\/orders\/([^/]+)$/);
  if (method === 'GET' && idMatch) {
    const auth = requireAdmin(req, res);
    if (!auth) return true;

    const id = decodeURIComponent(idMatch[1]).slice(0, 64);
    const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!existing) throw new HttpError(404, 'Order not found.');
    sendJson(req, res, 200, serializeOrder(existing));
    return true;
  }

  return false;
}

module.exports = { handleOrderRoutes };
