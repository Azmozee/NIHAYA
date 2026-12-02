# NIHAYA — Full-Stack E-Commerce Storefront & Admin Portal

Pure **Node.js (v22.5+, zero npm packages)** REST API + SQLite database (`node:sqlite`), paired with a vanilla HTML/CSS/JS **Customer Storefront** and **Admin Dashboard**.

---

## How to Run

1. Make sure `backend/.env` is configured (already set up locally).
2. Start the server:
   ```bash
   node backend/server.js
   ```
3. Open in your browser:
   - **Customer Website:** `http://localhost:5000/customer/`
   - **Admin Dashboard:** `http://localhost:5000/admin/`
   - **Health Check:** `http://localhost:5000/api/health`
4. Run the automated self-check test suite (uses a temporary DB so your real data stays untouched):
   ```bash
   node backend/self-check.js
   ```

---

## Defense Quick-Find Code Map (Where Everything Lives)

### 1. Backend (`backend/`) — Node.js + SQLite
| File | What It Does | Search Tags (`Ctrl+Shift+F`) |
|---|---|---|
| `backend/server.js` | Main entry point: routes `/api/*`, `/uploads/*`, auth-gated `/admin/*`, and `/customer/*` | `[SEARCH: SERVER-ENTRY]`, `[SEARCH: API-ROUTER]`, `[SEARCH: ADMIN-GATE]` |
| `backend/db.js` | Loads `.env`, opens SQLite, creates all 12 tables, hashes passwords (Argon2id), validates uploads by magic bytes, converts DB rows to JSON | `[SEARCH: ENV-LOADER]`, `[SEARCH: PASSWORD-HASH]`, `[SEARCH: FILE-UPLOAD]`, `[SEARCH: DB-SCHEMA]`, `[SEARCH: DB-SEED]`, `[SEARCH: DB-SERIALIZERS]` |
| `backend/helpers.js` | Security headers (CSP/CORS), rate limiter, session & CSRF verification, input cleaners, CSV export, promo discount math, SQL pagination | `[SEARCH: SECURITY-HEADERS]`, `[SEARCH: RATE-LIMIT]`, `[SEARCH: ADMIN-AUTH]`, `[SEARCH: INPUT-VALIDATION]`, `[SEARCH: PROMO-CALC]`, `[SEARCH: CSV-EXPORT]`, `[SEARCH: PAGINATION]` |
| `backend/mailer.js` | Sends emails via Resend API, SMTP (TLS/STARTTLS), or Console preview + HTML email templates | `[SEARCH: MAIL-CONFIG]`, `[SEARCH: MAIL-SMTP]`, `[SEARCH: EMAIL-AUTH]`, `[SEARCH: EMAIL-ORDER]`, `[SEARCH: EMAIL-INQUIRY]` |
| `backend/routes/auth.js` | Admin login (with 5-attempt lockout), session check (`/api/auth/me`), logout, forgot password/username, reset password | `[SEARCH: ROUTE-LOGIN]`, `[SEARCH: ROUTE-LOGOUT]`, `[SEARCH: ROUTE-FORGOT-PW]`, `[SEARCH: ROUTE-RESET-PW]` |
| `backend/routes/public.js` | Customer API: catalog, featured product, banner, Contact Us inquiry, promo validation, transactional checkout, live order tracking | `[SEARCH: PUBLIC-CATALOG]`, `[SEARCH: PUBLIC-PROMO]`, `[SEARCH: PUBLIC-CHECKOUT]`, `[SEARCH: PUBLIC-TRACKING]`, `[SEARCH: PUBLIC-INQUIRY]` |
| `backend/routes/products.js` | Admin categories & products CRUD, CSV export, visibility status | `[SEARCH: ADMIN-CATEGORIES]`, `[SEARCH: ADMIN-PRODUCTS]`, `[SEARCH: PRODUCTS-CSV]` |
| `backend/routes/orders.js` | Admin orders list, CSV export, LBC tracking, status updates (auto stock restore on cancel), payment verification, private receipt file | `[SEARCH: ADMIN-ORDERS]`, `[SEARCH: ORDER-STATUS]`, `[SEARCH: ORDER-PAYMENT]`, `[SEARCH: ORDER-TRACKING]`, `[SEARCH: ORDER-PROOF]` |
| `backend/routes/customers.js` | Dashboard KPIs & charts, sidebar badges, customer directory, inquiries list & email reply | `[SEARCH: ADMIN-DASHBOARD]`, `[SEARCH: SIDEBAR-BADGES]`, `[SEARCH: ADMIN-CUSTOMERS]`, `[SEARCH: ADMIN-INQUIRIES]` |
| `backend/routes/marketing.js` | Promotions CRUD, homepage banner settings, admin profile, change password, QRPh & shipping/pickup settings | `[SEARCH: ADMIN-PROMOS]`, `[SEARCH: ADMIN-BANNER]`, `[SEARCH: ADMIN-PROFILE]`, `[SEARCH: ADMIN-PASSWORD]`, `[SEARCH: PAYMENT-SETTINGS]` |
| `backend/self-check.js` | Automated end-to-end verification tests for auth, CSRF, products, checkout, stock math, promos, orders, and inquiries | Run via `node backend/self-check.js` |

### 2. Customer Storefront (`customer/js/`)
| File | Used By | What It Does | Search Tags |
|---|---|---|---|
| `customer/js/shared.js` | All customer pages | API fetch helper, cart storage & live stock sync, ₱ currency, color swatches, product cards, toasts, mobile nav, visit tracking | `[SEARCH: STORE-API]`, `[SEARCH: STORE-CART]`, `[SEARCH: STORE-COLORS]`, `[SEARCH: STORE-CARDS]` |
| `customer/js/home.js` | `index.html` | Homepage promo banner, Featured Arrival card, Popular Products | `[SEARCH: HOME-BANNER]`, `[SEARCH: HOME-FEATURED]`, `[SEARCH: HOME-POPULAR]` |
| `customer/js/shop.js` | `shop.html`, `search.html` | Live search, category chips, Filter modal (In Stock + Max Price), sort, pagination, recent search chips | `[SEARCH: SHOP-CATALOG]`, `[SEARCH: SHOP-FILTERS]`, `[SEARCH: SEARCH-PAGE]` |
| `customer/js/product-detail.js` | `product-detail.html` | Photo gallery, specs grid, color picker, stock-capped quantity, Add to Cart | `[SEARCH: PRODUCT-DETAIL]`, `[SEARCH: PRODUCT-SPECS]`, `[SEARCH: PRODUCT-ADD-CART]` |
| `customer/js/cart.js` | `cart.html`, `cart-empty.html` | Cart line items, Select All / item checkboxes, +/- quantity, order summary | `[SEARCH: CART-RENDER]`, `[SEARCH: CART-QUANTITY]`, `[SEARCH: CART-SUMMARY]` |
| `customer/js/checkout.js` | `checkout.html` | 3-step checkout: email, Delivery vs Store Pickup, promo code, QRPh countdown/Save PNG/lightbox, receipt upload, order submit | `[SEARCH: CHECKOUT-STEP1]`, `[SEARCH: CHECKOUT-DELIVERY]`, `[SEARCH: CHECKOUT-PROMO]`, `[SEARCH: CHECKOUT-QR]`, `[SEARCH: CHECKOUT-PROOF]`, `[SEARCH: CHECKOUT-SUBMIT]` |
| `customer/js/order-confirmation.js` | `order-confirmation.html` | Live order status, payment status, fulfillment & LBC tracking lookup | `[SEARCH: ORDER-CONFIRMATION]` |
| `customer/js/contact.js` | `contact.html` | Contact Us inquiry form submission | `[SEARCH: CONTACT-INQUIRY]` |

### 3. Admin Dashboard (`admin/js/`)
| File | Used By | What It Does | Search Tags |
|---|---|---|---|
| `admin/js/shared.js` | All admin pages | Authenticated API client (cookie + CSRF), session state, modals, toasts, pagination, image dropzones, sidebar/topbar shell | `[SEARCH: ADMIN-API]`, `[SEARCH: ADMIN-SESSION]`, `[SEARCH: ADMIN-MODALS]`, `[SEARCH: ADMIN-SHELL]` |
| `admin/js/auth.js` | `index.html`, `login.html`, `forgot-*.html`, `reset-password.html` | Login, entry redirect, forgot password/username, token-based password reset | `[SEARCH: ADMIN-LOGIN]`, `[SEARCH: ADMIN-FORGOT-PW]`, `[SEARCH: ADMIN-RESET-PW]` |
| `admin/js/dashboard.js` | `dashboard.html` | 30-day revenue KPIs, 7-day order bar chart, visitors, recent orders, alerts, stock watch | `[SEARCH: PAGE-DASHBOARD]` |
| `admin/js/products.js` | `products.html` | Categories grid + Category modal + All Products table (`?view=all`), CSV export, visibility switcher | `[SEARCH: PAGE-CATEGORIES]`, `[SEARCH: CATEGORY-MODAL]`, `[SEARCH: PAGE-PRODUCTS-ALL]` |
| `admin/js/product-editor.js` | `add-product.html` | Add/Edit product form, main + gallery uploads, color tags, category-adaptive specs | `[SEARCH: PRODUCT-EDITOR]`, `[SEARCH: EDITOR-COLORS]`, `[SEARCH: EDITOR-SPECS]` |
| `admin/js/orders.js` | `orders.html` | Orders table, KPIs, order/payment filters, sorting, pagination, CSV export | `[SEARCH: PAGE-ORDERS]` |
| `admin/js/order-modal.js` | `dashboard.html`, `orders.html` | Order detail modal, payment verification, LBC tracking editor, printable packing slip | `[SEARCH: ORDER-MODAL]`, `[SEARCH: ORDER-VERIFY-PAY]`, `[SEARCH: PRINT-SLIP]` |
| `admin/js/customers.js` | `customers.html` | Customers directory & detail modal + Inquiries table & email reply modal | `[SEARCH: PAGE-CUSTOMERS]`, `[SEARCH: CUSTOMER-MODAL]`, `[SEARCH: INQUIRY-MODAL]` |
| `admin/js/marketing.js` | `marketing.html` | Promo codes CRUD & homepage hero banner editor/toggle | `[SEARCH: PAGE-MARKETING]`, `[SEARCH: PROMO-MODAL]`, `[SEARCH: BANNER-MODAL]` |
| `admin/js/account.js` | `my-account.html` | Admin profile, password change, QRPh settings, shipping fee & store pickup settings | `[SEARCH: PAGE-ACCOUNT]`, `[SEARCH: ACCOUNT-PASSWORD]`, `[SEARCH: ACCOUNT-QRPH]`, `[SEARCH: ACCOUNT-SHIPPING]` |
