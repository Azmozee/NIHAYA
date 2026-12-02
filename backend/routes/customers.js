// ============================================================================
// FILE: backend/routes/customers.js
// WHAT IT DOES:
//   Handles Admin Dashboard analytics, Sidebar Badges, Customers, and Inquiries:
//   - GET    /api/dashboard/overview   -> 30-day revenue, weekly orders chart, visitors, alerts
//   - GET    /api/notifications/counts -> Unread inquiries & pending order badges for sidebar
//   - GET    /api/customers            -> Paginated customer directory + KPI summary
//   - GET    /api/customers/:id        -> One customer's profile + order history
//   - GET    /api/inquiries            -> Paginated Contact Us messages
//   - POST   /api/inquiries/:id/reply  -> Emails an admin reply back to the customer
//   - PATCH  /api/inquiries/:id/status -> Marks inquiry Unread / Read / Resolved
//   - DELETE /api/inquiries/:id        -> Deletes a customer inquiry
//
// SEARCH TAGS:
//   [SEARCH: ADMIN-DASHBOARD]  [SEARCH: SIDEBAR-BADGES]
//   [SEARCH: ADMIN-CUSTOMERS]  [SEARCH: ADMIN-INQUIRIES]
// ============================================================================

'use strict';

const {
  db,
  HttpError,
  serializeProduct,
  serializeOrder,
  serializeCustomer,
  serializeInquiry,
} = require('../db');
const {
  ALLOWED_INQUIRY_STATUSES,
  EMAIL_RE,
  checkRateLimit,
  getLocalDateKey,
  requireAdmin,
  sendJson,
  readJsonBody,
  cleanText,
  parsePagination,
  runPaginatedQuery,
} = require('../helpers');
const { sendInquiryReplyEmail } = require('../mailer');

async function handleCustomerAndDashboardRoutes(req, res, method, pathname, parsedUrl) {
  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-DASHBOARD] GET /api/dashboard/overview
  // Computes 30-day revenue, average order, visitor counts, conversion rate,
  // 7-day order bar chart, best sellers, stock watch, and pending alerts.
  // --------------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/dashboard/overview') {
    const auth = requireAdmin(req, res);
    if (!auth) return true;

    const products = db.prepare('SELECT * FROM products').all().map(serializeProduct);
    const orders = db.prepare('SELECT * FROM orders ORDER BY datetime(created_at) DESC').all().map(serializeOrder);
    const activeOrders = orders.filter((o) => o.status !== 'Cancelled');

    // Calculate date boundaries for Today, Last 7 Days, and Last 30 Days
    const today = new Date();
    const todayKey = getLocalDateKey(today);
    const weekAgo = new Date(today);
    weekAgo.setDate(weekAgo.getDate() - 6);
    const weekStartKey = getLocalDateKey(weekAgo);
    const monthAgo = new Date(today);
    monthAgo.setDate(monthAgo.getDate() - 29);
    const monthStartKey = getLocalDateKey(monthAgo);

    const activeOrders30d = activeOrders.filter((o) => {
      if (!o.createdAt) return false;
      const d = new Date(o.createdAt);
      return !Number.isNaN(d.getTime()) && getLocalDateKey(d) >= monthStartKey;
    });

    const paidOrders30d = activeOrders30d.filter((o) => o.paymentStatus === 'Paid');
    const totalRevenue = paidOrders30d.reduce((sum, o) => sum + o.total, 0);
    const totalOrders = activeOrders30d.length;
    const avgOrder = paidOrders30d.length > 0 ? Math.round(totalRevenue / paidOrders30d.length) : 0;

    // Count non-cancelled orders per calendar day for the 7-day chart
    const orderCountByDay = new Map();
    for (const o of activeOrders) {
      if (!o.createdAt) continue;
      const d = new Date(o.createdAt);
      if (Number.isNaN(d.getTime())) continue;
      const key = getLocalDateKey(d);
      orderCountByDay.set(key, (orderCountByDay.get(key) || 0) + 1);
    }

    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const weeklyOrders = [];
    for (let offset = 6; offset >= 0; offset--) {
      const d = new Date(today);
      d.setDate(d.getDate() - offset);
      const key = getLocalDateKey(d);
      weeklyOrders.push({ day: dayNames[d.getDay()], date: key, count: orderCountByDay.get(key) || 0 });
    }

    // Count unique daily storefront visitors from site_visits
    const perDayVisitors =
      Number(db.prepare('SELECT COUNT(DISTINCT visitor_hash) AS count FROM site_visits WHERE visit_date = ?').get(todayKey)?.count) || 0;
    const perWeekVisitors =
      Number(db.prepare('SELECT COUNT(DISTINCT visitor_hash) AS count FROM site_visits WHERE visit_date >= ?').get(weekStartKey)?.count) || 0;
    const perMonthVisitors =
      Number(db.prepare('SELECT COUNT(DISTINCT visitor_hash) AS count FROM site_visits WHERE visit_date >= ?').get(monthStartKey)?.count) || 0;

    const rawConv = perMonthVisitors > 0 ? Math.min(100, (totalOrders / perMonthVisitors) * 100) : 0;
    const conversionRate =
      rawConv === 0 ? '0%' : Number.isInteger(rawConv) ? `${rawConv}%` : `${rawConv.toFixed(1)}%`;

    sendJson(req, res, 200, {
      account: auth.admin,
      totalRevenue,
      totalOrders,
      avgOrder,
      conversionRate,
      revenueGrowthLabel: 'Paid orders over the last 30 days',
      visitors: { perDay: perDayVisitors, perWeek: perWeekVisitors, perMonth: perMonthVisitors },
      weeklyOrders,
      recentOrders: orders.slice(0, 4),
      bestSellers: [...products].sort((a, b) => b.sales - a.sales).slice(0, 4),
      stockWatch: [...products].sort((a, b) => a.stock - b.stock).slice(0, 7),
      alerts: {
        lowStockCount: products.filter((p) => p.stock > 0 && p.stock <= 9).length,
        pendingPaymentsCount: activeOrders.filter((o) => o.paymentStatus === 'Payment Pending').length,
        pendingOrdersCount: orders.filter((o) => o.status === 'Pending').length,
      },
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: SIDEBAR-BADGES] GET /api/notifications/counts
  // --------------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/notifications/counts') {
    const auth = requireAdmin(req, res);
    if (!auth) return true;

    const unreadInquiries = Number(db.prepare("SELECT COUNT(*) AS c FROM inquiries WHERE status = 'Unread'").get()?.c) || 0;
    const pendingOrders = Number(db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status = 'Pending'").get()?.c) || 0;
    const pendingPayments = Number(
      db.prepare("SELECT COUNT(*) AS c FROM orders WHERE status != 'Cancelled' AND payment_status != 'Paid'").get()?.c
    ) || 0;
    const lowStock = Number(db.prepare('SELECT COUNT(*) AS c FROM products WHERE stock > 0 AND stock <= 9').get()?.c) || 0;

    sendJson(req, res, 200, { unreadInquiries, pendingOrders, pendingPayments, lowStock });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-CUSTOMERS] GET /api/customers & GET /api/customers/:id
  // --------------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/customers') {
    const auth = requireAdmin(req, res);
    if (!auth) return true;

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

    const sortColumns = {
      name: 'LOWER(name)',
      email: 'LOWER(email)',
      orders: 'orders_count',
      spent: 'total_spent',
      status: 'status',
      joined: 'datetime(created_at)',
    };

    const { items, pagination } = runPaginatedQuery({
      table: 'customers',
      whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
      params,
      orderCol: sortColumns[sortParam] || 'datetime(created_at)',
      dir,
      paged,
      serialize: serializeCustomer,
    });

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

    sendJson(req, res, 200, {
      items,
      summary: {
        totalCustomers: Number(summaryRow?.totalCustomers) || 0,
        newThisMonth: Number(summaryRow?.newThisMonth) || 0,
        repeatCustomers: Number(summaryRow?.repeatCustomers) || 0,
      },
      pagination,
    });
    return true;
  }

  const custIdMatch = pathname.match(/^\/api\/customers\/([^/]+)$/);
  if (method === 'GET' && custIdMatch) {
    const auth = requireAdmin(req, res);
    if (!auth) return true;

    const id = decodeURIComponent(custIdMatch[1]).slice(0, 64);
    const cust = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    if (!cust) throw new HttpError(404, 'Customer not found.');

    const orders = db
      .prepare('SELECT * FROM orders WHERE LOWER(email) = LOWER(?) ORDER BY datetime(created_at) DESC')
      .all(cust.email)
      .map(serializeOrder);

    sendJson(req, res, 200, { customer: serializeCustomer(cust), orders });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-INQUIRIES] GET /api/inquiries
  // --------------------------------------------------------------------------
  if (method === 'GET' && pathname === '/api/inquiries') {
    const auth = requireAdmin(req, res);
    if (!auth) return true;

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

    const sortColumns = {
      name: 'LOWER(name)',
      email: 'LOWER(email)',
      status: 'status',
      date: 'datetime(created_at)',
    };

    const { items, pagination } = runPaginatedQuery({
      table: 'inquiries',
      whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
      params,
      orderCol: sortColumns[sortParam] || 'datetime(created_at)',
      dir,
      paged,
      serialize: serializeInquiry,
    });

    const summaryRow = db
      .prepare(
        `SELECT
           COUNT(*) AS totalInquiries,
           SUM(CASE WHEN status = 'Unread' THEN 1 ELSE 0 END) AS unreadCount,
           SUM(CASE WHEN status = 'Resolved' THEN 1 ELSE 0 END) AS resolvedCount
         FROM inquiries`
      )
      .get();

    sendJson(req, res, 200, {
      items,
      summary: {
        totalInquiries: Number(summaryRow?.totalInquiries) || 0,
        unreadCount: Number(summaryRow?.unreadCount) || 0,
        resolvedCount: Number(summaryRow?.resolvedCount) || 0,
      },
      pagination,
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-INQUIRIES] POST /api/inquiries/:id/reply
  // --------------------------------------------------------------------------
  const replyMatch = pathname.match(/^\/api\/inquiries\/([^/]+)\/reply$/);
  if (method === 'POST' && replyMatch) {
    const auth = requireAdmin(req, res, { requireCsrf: true });
    if (!auth) return true;

    const limit = checkRateLimit(`inquiry-reply:${auth.admin.id}`, 20, 10 * 60 * 1000);
    if (!limit.allowed) {
      sendJson(
        req,
        res,
        429,
        { message: 'Too many reply emails sent. Please wait a few minutes before sending another.' },
        { 'Retry-After': String(limit.retryAfterSec) }
      );
      return true;
    }

    const id = decodeURIComponent(replyMatch[1]).slice(0, 64);
    const existing = db.prepare('SELECT * FROM inquiries WHERE id = ?').get(id);
    if (!existing) throw new HttpError(404, 'Inquiry not found.');
    if (!existing.email || !EMAIL_RE.test(String(existing.email).trim())) {
      throw new HttpError(400, 'This inquiry does not have a valid recipient email address.');
    }

    const body = await readJsonBody(req);
    const subject = cleanText(body.subject || `Re: Your inquiry to NIHAYA (#${existing.id})`, 180, 'Subject', {
      required: true,
      minLen: 2,
    });
    const replyMessage = cleanText(body.message, 4000, 'Reply message', { required: true, minLen: 2 });
    const markResolved = body.markResolved !== false;

    const replyTo =
      (process.env.ADMIN_NOTIFY_EMAIL || '').trim() ||
      (process.env.SMTP_USER || '').trim() ||
      (auth.admin.email && !auth.admin.email.endsWith('.local') ? auth.admin.email : '');

    let mailResult;
    try {
      mailResult = await sendInquiryReplyEmail({
        inquiry: serializeInquiry(existing),
        subject,
        replyMessage,
        adminName: auth.admin.fullName || 'NIHAYA Admin',
        replyTo,
      });
    } catch (mailErr) {
      const detail = mailErr?.message || String(mailErr);
      console.error(`[NIHAYA Mail] Inquiry #${id} reply failed:`, detail);
      sendJson(req, res, 502, { message: `Failed to send email reply via mail server: ${detail}` });
      return true;
    }

    const nextStatus = markResolved ? 'Resolved' : existing.status === 'Unread' ? 'Read' : existing.status;
    db.prepare('UPDATE inquiries SET status = ?, updated_at = ? WHERE id = ?').run(
      nextStatus,
      new Date().toISOString(),
      id
    );

    sendJson(req, res, 200, {
      sent: true,
      delivered: Boolean(mailResult?.delivered),
      mode: mailResult?.mode || 'unknown',
      to: existing.email,
      inquiry: serializeInquiry(db.prepare('SELECT * FROM inquiries WHERE id = ?').get(id)),
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-INQUIRIES] PATCH /api/inquiries/:id/status & DELETE /:id
  // --------------------------------------------------------------------------
  const statusMatch = pathname.match(/^\/api\/inquiries\/([^/]+)\/status$/);
  if (method === 'PATCH' && statusMatch) {
    const auth = requireAdmin(req, res, { requireCsrf: true });
    if (!auth) return true;

    const id = decodeURIComponent(statusMatch[1]).slice(0, 64);
    const existing = db.prepare('SELECT * FROM inquiries WHERE id = ?').get(id);
    if (!existing) throw new HttpError(404, 'Inquiry not found.');

    const body = await readJsonBody(req);
    const status = String(body.status || '').trim();
    if (!ALLOWED_INQUIRY_STATUSES.has(status)) throw new HttpError(400, 'Invalid inquiry status.');

    db.prepare('UPDATE inquiries SET status = ?, updated_at = ? WHERE id = ?').run(
      status,
      new Date().toISOString(),
      id
    );
    sendJson(req, res, 200, serializeInquiry(db.prepare('SELECT * FROM inquiries WHERE id = ?').get(id)));
    return true;
  }

  const delMatch = pathname.match(/^\/api\/inquiries\/([^/]+)$/);
  if (method === 'DELETE' && delMatch) {
    const auth = requireAdmin(req, res, { requireCsrf: true });
    if (!auth) return true;

    const id = decodeURIComponent(delMatch[1]).slice(0, 64);
    const existing = db.prepare('SELECT * FROM inquiries WHERE id = ?').get(id);
    if (!existing) throw new HttpError(404, 'Inquiry not found.');

    db.prepare('DELETE FROM inquiries WHERE id = ?').run(id);
    sendJson(req, res, 200, { deleted: true, id });
    return true;
  }

  return false;
}

module.exports = { handleCustomerAndDashboardRoutes };
