// ============================================================================
// FILE: backend/server.js
// WHAT IT DOES:
//   Main entry point for the NIHAYA server (`node backend/server.js`).
//   Routes every incoming HTTP request to the right place:
//     1. /api/*       -> Passes to the route modules inside backend/routes/
//     2. /uploads/*   -> Serves public product/category/QR images (blocks private receipts!)
//     3. /admin/*     -> Checks admin login cookie for protected pages, then serves admin/
//     4. /customer/*  -> Logs daily site visit and serves customer/
//
// SEARCH TAGS:
//   [SEARCH: SERVER-ENTRY]   [SEARCH: API-ROUTER]   [SEARCH: ADMIN-GATE]
// ============================================================================

'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { UPLOADS_DIR, HttpError } = require('./db');
const { getMailStatusSummary } = require('./mailer');
const {
  PORT,
  HOST,
  PROTECTED_ADMIN_HTML,
  getAllowedCorsOrigin,
  buildSecurityHeaders,
  buildClearSessionCookie,
  authenticateAdmin,
  sendJson,
  serveStaticFile,
  recordStorefrontVisit,
} = require('./helpers');

// Route modules (each file owns one clear part of the API)
const { handleAuthRoutes } = require('./routes/auth');
const { handlePublicRoutes } = require('./routes/public');
const { handleProductRoutes } = require('./routes/products');
const { handleOrderRoutes } = require('./routes/orders');
const { handleCustomerAndDashboardRoutes } = require('./routes/customers');
const { handleMarketingAndAccountRoutes } = require('./routes/marketing');

const ROOT_DIR = path.resolve(__dirname, '..');

// Ordered list of API route handlers checked for every /api/* request
const API_ROUTERS = [
  handleAuthRoutes,
  handlePublicRoutes,
  handleProductRoutes,
  handleOrderRoutes,
  handleCustomerAndDashboardRoutes,
  handleMarketingAndAccountRoutes,
];

// [SEARCH: API-ROUTER] Handles CORS preflight, /api/health, and delegates to backend/routes/*.js.
async function handleApiRequest(req, res, parsedUrl) {
  const method = req.method.toUpperCase();
  const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';

  // Browser CORS preflight check
  if (method === 'OPTIONS') {
    const allowedOrigin = getAllowedCorsOrigin(req);
    res.writeHead(allowedOrigin ? 204 : 403, buildSecurityHeaders(req, { isApi: true }));
    res.end();
    return;
  }

  try {
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(req, res, 200, { ok: true, service: 'nihaya-backend' });
    }

    // Try each route file until one matches and handles the request
    for (const router of API_ROUTERS) {
      const handled = await router(req, res, method, pathname, parsedUrl);
      if (handled) return;
    }

    return sendJson(req, res, 404, { message: 'Endpoint not found.' });
  } catch (err) {
    if (err instanceof HttpError && err.expose) {
      return sendJson(req, res, err.status, { message: err.message });
    }
    console.error(`[NIHAYA API Internal Error] ${method} ${pathname}:`, err?.message || err);
    return sendJson(req, res, 500, { message: 'An unexpected server error occurred. Please try again.' });
  }
}

// [SEARCH: SERVER-ENTRY] Main HTTP server handling /api/*, /uploads/*, /admin/*, and /customer/*.
const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || `localhost:${PORT}`}`);
  const pathname = parsedUrl.pathname;

  // 1. REST API routes
  if (pathname.startsWith('/api')) {
    handleApiRequest(req, res, parsedUrl);
    return;
  }

  // 2. Public uploaded images (product photos, category pictures, QRPh image)
  //    Private customer payment receipts (proof-*) are NEVER served publicly here.
  if (pathname.startsWith('/uploads/')) {
    const rel = pathname.slice('/uploads/'.length);
    if (path.basename(rel).toLowerCase().startsWith('proof-')) {
      res.writeHead(404, { ...buildSecurityHeaders(req), 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    serveStaticFile(req, res, UPLOADS_DIR, rel, { isUpload: true });
    return;
  }

  // 3. Friendly root redirects
  if (pathname === '/' || pathname === '' || pathname === '/customer') {
    res.writeHead(302, { ...buildSecurityHeaders(req), Location: '/customer/index.html' });
    res.end();
    return;
  }
  if (pathname === '/admin') {
    res.writeHead(302, { ...buildSecurityHeaders(req), Location: '/admin/index.html' });
    res.end();
    return;
  }

  // 4. [SEARCH: ADMIN-GATE] Admin portal pages (redirects unauthenticated guests to login.html)
  if (pathname.startsWith('/admin/')) {
    const rel = pathname.slice('/admin/'.length) || 'index.html';
    const fileName = path.basename(rel).toLowerCase();

    if (PROTECTED_ADMIN_HTML.has(fileName) && !authenticateAdmin(req)) {
      const next = encodeURIComponent(`./${fileName}${parsedUrl.search || ''}`);
      res.writeHead(302, {
        ...buildSecurityHeaders(req),
        Location: `/admin/login.html?next=${next}`,
        'Set-Cookie': buildClearSessionCookie(req),
      });
      res.end();
      return;
    }

    serveStaticFile(req, res, path.join(ROOT_DIR, 'admin'), rel);
    return;
  }

  // 5. Customer storefront pages (also logs a unique daily visitor when opening an HTML page)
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

  res.writeHead(404, { ...buildSecurityHeaders(req), 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

function startServer(port = PORT, host = HOST) {
  const onListen = () => {
    const addr = server.address();
    const activePort = typeof addr === 'object' && addr ? addr.port : port;
    const displayHost = host || 'localhost';
    console.log(`\nNIHAYA Server running at http://${displayHost}:${activePort}`);
    console.log(`  Customer Website : http://${displayHost}:${activePort}/customer/`);
    console.log(`  Admin Dashboard  : http://${displayHost}:${activePort}/admin/`);
    console.log(`  Shared API       : http://${displayHost}:${activePort}/api`);
    console.log(`  Mail Transport   : ${getMailStatusSummary()}\n`);
  };

  if (host) server.listen(port, host, onListen);
  else server.listen(port, onListen);
  return server;
}

// Start automatically when launched via `node backend/server.js`
if (require.main === module) {
  startServer();
}

module.exports = { server, startServer };
