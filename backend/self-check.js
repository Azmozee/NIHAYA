// ============================================================================
// FILE: backend/self-check.js
// WHAT IT DOES:
//   Automated self-check verifying the full NIHAYA backend + static pages
//   against a temporary SQLite database (never touches backend/data/nihaya.db!).
//   Run with: node backend/self-check.js
// ============================================================================

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Point the server at a throwaway temp directory BEFORE requiring server.js
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nihaya-selfcheck-'));
process.env.NIHAYA_DB_PATH = path.join(tmpRoot, 'test.db');
process.env.NIHAYA_UPLOADS_DIR = path.join(tmpRoot, 'uploads');
process.env.NIHAYA_PRIVATE_UPLOADS_DIR = path.join(tmpRoot, 'private_uploads');
process.env.ADMIN_USERNAME = 'testadmin';
process.env.ADMIN_EMAIL = 'admin@nihaya.test';
process.env.ADMIN_PASSWORD = 'SuperSecurePassword123!';
process.env.ADMIN_FULL_NAME = 'Test Admin';
// Force console mail preview during test runs (never sends real emails or uses real .env mail addresses)
process.env.SMTP_HOST = '';
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.RESEND_API_KEY = '';
process.env.MAIL_FROM = 'NIHAYA Test <noreply@nihaya.test>';
process.env.ADMIN_NOTIFY_EMAIL = 'admin@nihaya.test';

const { startServer } = require('./server');

// Valid 1x1 transparent PNG encoded as base64 (passes real PNG magic-byte verification)
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function runTests() {
  const srv = startServer(0, '127.0.0.1');
  await new Promise((resolve) => srv.once('listening', resolve));
  const port = srv.address().port;
  const base = `http://127.0.0.1:${port}`;

  let cookieHeader = '';
  let csrfToken = '';

  async function req(method, urlPath, { body, headers = {}, useAuth = false, followRedirect = false } = {}) {
    const reqHeaders = { Origin: base, ...headers };
    if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';
    if (useAuth && cookieHeader) reqHeaders.Cookie = cookieHeader;
    if (useAuth && csrfToken && method !== 'GET' && method !== 'HEAD') {
      reqHeaders['X-CSRF-Token'] = csrfToken;
    }

    const res = await fetch(base + urlPath, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: followRedirect ? 'follow' : 'manual',
    });

    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, headers: res.headers, data };
  }

  try {
    // 1. Health check & static HTML/JS/CSS availability
    const health = await req('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);

    for (const staticPath of [
      '/customer/index.html',
      '/customer/shop.html',
      '/customer/product-detail.html',
      '/customer/cart.html',
      '/customer/checkout.html',
      '/customer/order-confirmation.html',
      '/customer/contact.html',
      '/customer/js/shared.js',
      '/customer/js/checkout.js',
      '/admin/login.html',
      '/admin/js/shared.js',
      '/admin/js/orders.js',
    ]) {
      const r = await req('GET', staticPath);
      assert.equal(r.status, 200, `Expected 200 for ${staticPath}`);
    }

    // Protected admin HTML must redirect when logged out
    const blockedDash = await req('GET', '/admin/dashboard.html');
    assert.equal(blockedDash.status, 302);
    assert.match(blockedDash.headers.get('location') || '', /\/admin\/login\.html/);

    // 2. Login (wrong password -> 401, right password -> 200 + cookie + CSRF)
    const badLogin = await req('POST', '/api/auth/login', {
      body: { identifier: 'testadmin', password: 'wrong-password' },
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await req('POST', '/api/auth/login', {
      body: { identifier: 'testadmin', password: 'SuperSecurePassword123!' },
    });
    assert.equal(goodLogin.status, 200);
    assert.ok(goodLogin.data.csrfToken);
    csrfToken = goodLogin.data.csrfToken;
    const rawCookie = goodLogin.headers.get('set-cookie') || '';
    assert.match(rawCookie, /nihaya_admin_sid=/);
    assert.match(rawCookie, /HttpOnly/i);
    cookieHeader = rawCookie.split(';')[0];

    // Protected admin HTML now returns 200 when logged in
    const allowedDash = await req('GET', '/admin/dashboard.html', { useAuth: true });
    assert.equal(allowedDash.status, 200);

    // CSRF protection check: write without X-CSRF-Token must fail with 403
    const noCsrf = await req('POST', '/api/categories', {
      headers: { Cookie: cookieHeader },
      body: { name: 'ShouldFail' },
    });
    assert.equal(noCsrf.status, 403);

    // 3. Categories CRUD + duplicate rename returns 409
    const catCreate = await req('POST', '/api/categories', {
      useAuth: true,
      body: { name: 'Tablets', image: TINY_PNG_DATA_URL },
    });
    assert.equal(catCreate.status, 201);
    const catId = catCreate.data.id;

    const dupCat = await req('POST', '/api/categories', {
      useAuth: true,
      body: { name: 'Tablets' },
    });
    assert.equal(dupCat.status, 409);

    // 4. Products CRUD + fake image rejection + CSV export
    const fakeImgProd = await req('POST', '/api/products', {
      useAuth: true,
      body: {
        name: 'Bad Image Phone',
        category: 'Cellphone',
        price: 10000,
        stock: 5,
        image: 'data:image/png;base64,bm90LWEtcmVhbC1wbmc=',
      },
    });
    assert.equal(fakeImgProd.status, 400);

    const prodCreate = await req('POST', '/api/products', {
      useAuth: true,
      body: {
        name: 'Galaxy Test A55',
        category: 'Tablets',
        brand: 'Samsung',
        price: 10000,
        stock: 2,
        featured: true,
        colors: ['Black', 'Blue'],
        specs: { ram: '8 GB', storage: '256 GB' },
        image: TINY_PNG_DATA_URL,
      },
    });
    assert.equal(prodCreate.status, 201);
    const prodId = prodCreate.data.id;
    assert.equal(prodCreate.data.inStock, true);

    // Deleting a category with linked products must return 409
    const blockedDelCat = await req('DELETE', `/api/categories/${catId}`, { useAuth: true });
    assert.equal(blockedDelCat.status, 409);

    // Non-paginated product list returns an Array; paginated list returns { items, summary, pagination }
    const prodArr = await req('GET', '/api/products', { useAuth: true });
    assert.equal(Array.isArray(prodArr.data), true);
    const prodPaged = await req('GET', '/api/products?page=1&limit=10', { useAuth: true });
    assert.equal(Array.isArray(prodPaged.data.items), true);
    assert.equal(prodPaged.data.summary.totalProducts, 1);

    // 5. Promotions + Banner
    const promoRes = await req('POST', '/api/marketing/promotions', {
      useAuth: true,
      body: { name: 'Defense Sale', code: 'SAVE10', discount: '10% off', period: 'All week', scope: 'all products', status: 'Active' },
    });
    assert.equal(promoRes.status, 201);

    const validatePromo = await req('POST', '/api/public/promotions/validate', {
      body: { code: 'SAVE10', deliveryMethod: 'delivery', items: [{ id: prodId, quantity: 2 }] },
    });
    assert.equal(validatePromo.status, 200);
    assert.equal(validatePromo.data.discountAmount, 2000); // 10% of 20,000
    assert.equal(validatePromo.data.total, 18250);         // 20,000 - 2,000 + 250 shipping

    // 6. Customer Checkout + Idempotency + Stock Deduction + Private Proof Gate
    const idemKey = 'selfcheck_order_0001';
    const orderPayload = {
      fullName: 'Juan Dela Cruz',
      email: 'juan@example.com',
      mobileNumber: '09171234567',
      deliveryMethod: 'delivery',
      deliveryAddress: 'Vinzons Ave, Daet, Camarines Norte',
      paymentMethod: 'QRPh',
      promoCode: 'SAVE10',
      proofOfPayment: TINY_PNG_DATA_URL,
      items: [{ id: prodId, color: 'Black', quantity: 2 }],
    };

    const order1 = await req('POST', '/api/public/orders', {
      headers: { 'Idempotency-Key': idemKey },
      body: orderPayload,
    });
    assert.equal(order1.status, 201);
    assert.equal(order1.data.total, 18250);
    assert.equal(order1.data.discount, 2000);
    assert.ok(order1.data.trackingToken);
    const orderId = order1.data.id;
    const trackingToken = order1.data.trackingToken;

    // Duplicate click with same Idempotency-Key returns same order without failing on 0 stock
    const orderDup = await req('POST', '/api/public/orders', {
      headers: { 'Idempotency-Key': idemKey },
      body: orderPayload,
    });
    assert.equal(orderDup.status, 200);
    assert.equal(orderDup.data.id, orderId);

    // Product stock should now be 0 and visibility flipped to Out of Stock
    const prodAfterOrder = await req('GET', `/api/products/${prodId}`, { useAuth: true });
    assert.equal(prodAfterOrder.data.stock, 0);
    assert.equal(prodAfterOrder.data.visibilityStatus, 'Out of Stock');

    // Public order tracking: forbidden without token, succeeds with token
    const noTokenTrack = await req('GET', `/api/public/orders/${orderId}`);
    assert.equal(noTokenTrack.status, 403);
    const okTrack = await req('GET', `/api/public/orders/${orderId}?token=${trackingToken}`);
    assert.equal(okTrack.status, 200);
    assert.equal(okTrack.data.status, 'Pending');

    // Proof of payment: blocked when logged out (401), allowed for admin (200)
    const unauthProof = await req('GET', `/api/orders/${orderId}/proof`);
    assert.equal(unauthProof.status, 401);
    const adminProof = await req('GET', `/api/orders/${orderId}/proof`, { useAuth: true });
    assert.equal(adminProof.status, 200);

    // 7. Admin Order Tracking, Payment Verify, Cancel (Stock Restore) & Reactivate
    const trackSave = await req('PATCH', `/api/orders/${orderId}/tracking`, {
      useAuth: true,
      body: { trackingNumber: 'LBC-9999-8888' },
    });
    assert.equal(trackSave.status, 200);
    assert.equal(trackSave.data.trackingNumber, 'LBC-9999-8888');

    const payVerify = await req('PATCH', `/api/orders/${orderId}/payment-status`, {
      useAuth: true,
      body: { paymentStatus: 'Paid' },
    });
    assert.equal(payVerify.status, 200);
    assert.equal(payVerify.data.paymentStatus, 'Paid');

    // Cancel order -> stock returns to 2 and visibility auto-restores to Published
    const cancelRes = await req('PATCH', `/api/orders/${orderId}/status`, {
      useAuth: true,
      body: { status: 'Cancelled' },
    });
    assert.equal(cancelRes.status, 200);
    const prodRestored = await req('GET', `/api/products/${prodId}`, { useAuth: true });
    assert.equal(prodRestored.data.stock, 2);
    assert.equal(prodRestored.data.visibilityStatus, 'Published');

    // Reactivate order -> stock deducts back to 0
    const reactivateRes = await req('PATCH', `/api/orders/${orderId}/status`, {
      useAuth: true,
      body: { status: 'Processing' },
    });
    assert.equal(reactivateRes.status, 200);
    const prodRededucted = await req('GET', `/api/products/${prodId}`, { useAuth: true });
    assert.equal(prodRededucted.data.stock, 0);

    // CSV exports include expected headers
    const ordersCsv = await req('GET', '/api/orders/export', { useAuth: true });
    assert.equal(ordersCsv.status, 200);
    assert.match(ordersCsv.data, /Promo Code,Discount \(PHP\)/);
    assert.match(ordersCsv.data, /LBC-9999-8888/);

    // 8. Inquiry + Dashboard Overview + Payment Settings + Logout
    const inqCreate = await req('POST', '/api/public/inquiries', {
      body: { name: 'Maria Santos', email: 'maria@example.com', message: 'Is this available in Daet?' },
    });
    assert.equal(inqCreate.status, 201);

    const dash = await req('GET', '/api/dashboard/overview', { useAuth: true });
    assert.equal(dash.status, 200);
    assert.equal(dash.data.totalRevenue, 18250);
    assert.equal(dash.data.weeklyOrders.length, 7);

    const payUpdate = await req('PUT', '/api/settings/payment', {
      useAuth: true,
      body: { shippingFee: 150, pickupEnabled: true },
    });
    assert.equal(payUpdate.status, 200);
    assert.equal(payUpdate.data.shippingFee, 150);

    const logoutRes = await req('POST', '/api/auth/logout', { useAuth: true });
    assert.equal(logoutRes.status, 200);
    const meAfterLogout = await req('GET', '/api/auth/me', { useAuth: true });
    assert.equal(meAfterLogout.status, 401);

    console.log('ALL SELF-CHECK TESTS PASSED!');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    // Close SQLite connection cleanly before deleting temp folder on Windows
    const { db } = require('./db');
    try { db.close(); } catch {}
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
}

runTests().catch((err) => {
  console.error('SELF-CHECK FAILED:', err);
  process.exit(1);
});
