// ============================================================================
// FILE: admin/js/shared.js
// WHAT IT DOES:
//   Shared foundation loaded on EVERY Admin Portal page:
//   - Backend API client (cookies, X-CSRF-Token, timeout, error handling)
//   - Admin session & login/logout helpers
//   - Shared UI helpers (toast, modals, confirm dialog, pagination, status pills)
//   - Shared form error display, image reader, drag-and-drop dropzone, and password toggle
//   - Admin app shell bootstrapper (session check, mobile sidebar, profile menu, badges)
//
// SEARCH TAGS:
//   [SEARCH: ADMIN-API]        [SEARCH: ADMIN-SESSION]    [SEARCH: ADMIN-UI]
//   [SEARCH: ADMIN-MODALS]     [SEARCH: ADMIN-FORMS]      [SEARCH: ADMIN-SHELL]
// ============================================================================

'use strict';

// Remove any leftover legacy localStorage keys from older builds
try {
  localStorage.removeItem('nihaya_admin_session_v1');
  sessionStorage.removeItem('nihaya_admin_session_v1');
  localStorage.removeItem('nihaya_local_admin_profile_v1');
  localStorage.removeItem('nihaya_figma_admin_v6');
} catch {
  // Ignore storage access errors
}

// ----------------------------------------------------------------------------
// 1. API BASE URL & AUTHENTICATED FETCH CLIENT
// ----------------------------------------------------------------------------

// [SEARCH: ADMIN-API] Detects the backend /api URL automatically (default localhost:5000).
function resolveAdminApiBase() {
  const override = window.__NIHAYA_ENV__?.API_BASE_URL;
  if (override) return String(override).replace(/\/+$/, '');

  const { protocol, hostname, port, origin } = window.location;
  if ((protocol === 'http:' || protocol === 'https:') && port === '5000') return `${origin}/api`;
  if ((protocol === 'http:' || protocol === 'https:') && hostname === '127.0.0.1') return 'http://127.0.0.1:5000/api';
  if ((protocol === 'http:' || protocol === 'https:') && hostname === 'localhost') return 'http://localhost:5000/api';
  if (hostname && (protocol === 'http:' || protocol === 'https:')) return `${origin}/api`;
  return 'http://localhost:5000/api';
}

const API_BASE_URL = resolveAdminApiBase();
const API_ORIGIN = API_BASE_URL.replace(/\/api\/?$/, '');
const API_TIMEOUT_MS = Number(window.__NIHAYA_ENV__?.API_TIMEOUT_MS) || 15000;

class ApiError extends Error {
  constructor(message, status = 0, details = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

// Builds a full /api/... URL with optional query params (skips blank values and "All").
function buildApiUrl(path, query) {
  const cleanPath = path.startsWith('/') ? path : '/' + path;
  const url = new URL(API_BASE_URL + cleanPath);
  if (query && typeof query === 'object') {
    Object.entries(query).forEach(([key, val]) => {
      if (val !== undefined && val !== null && val !== '' && val !== 'All') {
        url.searchParams.set(key, String(val));
      }
    });
  }
  return url.toString();
}

// In-memory session state (cookie stays safely HttpOnly on the browser; CSRF token stays in RAM)
let currentAdminUser = null;
let currentCsrfToken = null;

function sanitizeUser(user) {
  if (!user || typeof user !== 'object' || Array.isArray(user)) return null;
  const copy = { ...user };
  delete copy.password;
  delete copy.password_hash;
  return copy;
}

// [SEARCH: ADMIN-API] Sends an HTTP request to the backend with session cookie + CSRF header.
async function api(method, path, { body, query, headers = {}, skipAuth = false } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  const upperMethod = String(method || 'GET').toUpperCase();

  const reqHeaders = {
    Accept: 'application/json',
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...headers,
  };

  if (!skipAuth && upperMethod !== 'GET' && upperMethod !== 'HEAD' && currentCsrfToken) {
    reqHeaders['X-CSRF-Token'] = currentCsrfToken;
  }

  try {
    const response = await fetch(buildApiUrl(path, query), {
      method: upperMethod,
      credentials: 'include', // Sends the HttpOnly admin session cookie automatically
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    const contentType = response.headers.get('content-type') || '';
    const payload = contentType.includes('application/json')
      ? await response.json().catch(() => null)
      : await response.text().catch(() => '');

    if (!response.ok) {
      if (response.status === 401 && !skipAuth) {
        currentAdminUser = null;
        currentCsrfToken = null;
      }
      const message =
        (payload && typeof payload === 'object' && (payload.message || payload.error)) ||
        `Request failed with status ${response.status}`;
      throw new ApiError(message, response.status, payload);
    }

    return payload;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err?.name === 'AbortError') {
      throw new ApiError('Request timed out. Please check your connection and try again.', 408);
    }
    throw new ApiError(
      'Unable to reach the server. Please verify the NIHAYA backend server is running.',
      0,
      err
    );
  } finally {
    clearTimeout(timer);
  }
}

// ----------------------------------------------------------------------------
// 2. ADMIN SESSION HELPERS (LOGIN, LOGOUT, VERIFY)
// ----------------------------------------------------------------------------

// [SEARCH: ADMIN-SESSION] Checks GET /api/auth/me to verify the admin's login cookie.
async function verifySession() {
  try {
    const res = await api('GET', '/auth/me');
    const user = sanitizeUser(res?.user);
    if (!user || (!user.id && !user.email && !user.username)) {
      currentAdminUser = null;
      currentCsrfToken = null;
      return { authenticated: false, user: null };
    }
    currentAdminUser = user;
    currentCsrfToken = typeof res.csrfToken === 'string' && res.csrfToken.trim() ? res.csrfToken.trim() : null;
    return { authenticated: true, user: currentAdminUser };
  } catch {
    currentAdminUser = null;
    currentCsrfToken = null;
    return { authenticated: false, user: null };
  }
}

async function login({ identifier, password, remember = false }) {
  if (window.location.protocol === 'file:') {
    throw new ApiError(
      'Secure cookie login cannot run from file://. Open http://localhost:5000/admin/ in your browser.',
      0
    );
  }

  let res;
  try {
    res = await api('POST', '/auth/login', {
      body: { identifier, password, remember: Boolean(remember) },
      skipAuth: true,
    });
  } catch (err) {
    if (err?.status === 0) {
      throw new ApiError(
        'Authentication server is unavailable. Start the NIHAYA backend server (node backend/server.js) to log in.',
        0,
        err
      );
    }
    throw err;
  }

  const user = sanitizeUser(res?.user);
  if (!user || !res.csrfToken) {
    currentAdminUser = null;
    currentCsrfToken = null;
    throw new ApiError('Invalid authentication response from server.', 500, res);
  }
  currentAdminUser = user;
  currentCsrfToken = res.csrfToken.trim();
  return { user: currentAdminUser };
}

async function logout() {
  try {
    await api('POST', '/auth/logout');
  } catch {
    // Even if network fails, clear client state before redirecting
  } finally {
    currentAdminUser = null;
    currentCsrfToken = null;
  }
}

function redirectToLogin() {
  currentAdminUser = null;
  currentCsrfToken = null;

  const fileName = (window.location.pathname || '').split('/').pop() || 'dashboard.html';
  const authFiles = ['index.html', 'login.html', 'forgot-password.html', 'forgot-username.html', 'reset-password.html'];
  if (authFiles.includes(fileName.toLowerCase())) {
    window.location.replace('./login.html');
    return;
  }
  const next = encodeURIComponent(`./${fileName}${window.location.search || ''}`);
  window.location.replace(`./login.html?next=${next}`);
}

// ----------------------------------------------------------------------------
// 3. FORMATTING, STATUS PILLS, LOADING/EMPTY STATES & PAGINATION
// ----------------------------------------------------------------------------

// [SEARCH: ADMIN-UI] Escapes HTML characters so user input is safe to render inside template strings.
function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatPeso(n) {
  return '\u20B1' + (Number(n) || 0).toLocaleString('en-PH', { maximumFractionDigits: 0 });
}

function formatDateTime(iso) {
  if (!iso) return 'Not yet verified';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-PH', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function mediaUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:') || /^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) return `${API_ORIGIN}${trimmed}`;
  return trimmed;
}

const STATUS_PILL_CLASSES = {
  Pending: 'pill-amber',
  Processing: 'pill-blue',
  Shipped: 'pill-purple',
  'Ready to Pickup': 'pill-purple',
  Completed: 'pill-green',
  Delivered: 'pill-green',
  Cancelled: 'pill-red',
  'Payment Pending': 'pill-amber',
  Paid: 'pill-green',
  Published: 'pill-green',
  Hidden: 'pill-gray',
  'Out of Stock': 'pill-red',
  'In stock': 'pill-green',
  'Low stock': 'pill-red',
  'Out of stock': 'pill-gray',
  Active: 'pill-green',
  New: 'pill-mid',
  Inactive: 'pill-gray',
  Scheduled: 'pill-mid',
  Ended: 'pill-gray',
  Unread: 'pill-amber',
  Read: 'pill-blue',
  Resolved: 'pill-green',
};

function statusPill(status) {
  const cls = STATUS_PILL_CLASSES[status] || 'pill-gray';
  return `<span class="status-pill ${cls}">${esc(status)}</span>`;
}

function refreshIcons() {
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons();
  }
}

function loadingCard(label = 'Loading data...') {
  return `
    <div class="card state-card">
      <div class="spinner" aria-hidden="true"></div>
      <p class="state-title">${esc(label)}</p>
    </div>`;
}

function errorCard(message = 'Something went wrong while loading data.') {
  return `
    <div class="card state-card">
      <p class="state-title" style="color:var(--danger)">Unable to load data</p>
      <p class="state-sub">${esc(message)}</p>
      <button type="button" class="btn-solid" data-retry-page style="margin-top:14px">Try again</button>
    </div>`;
}

function emptyState(title = 'No records found', subtitle = 'Try adjusting your search or filter.') {
  return `<div class="state-empty"><strong>${esc(title)}</strong><p>${esc(subtitle)}</p></div>`;
}

function setButtonBusy(btn, busy, busyLabel = 'Saving...') {
  if (!btn) return;
  if (busy) {
    btn.dataset.origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = busyLabel;
  } else {
    btn.disabled = false;
    if (btn.dataset.origText) btn.textContent = btn.dataset.origText;
  }
}

function paginationHtml({ page = 1, totalPages = 1, total = 0, limit = 10, attr = 'data-page-num' } = {}) {
  if (total === 0) return '';
  const start = (page - 1) * limit + 1;
  const end = Math.min(total, page * limit);
  const pages = [];
  const from = Math.max(1, page - 2);
  const to = Math.min(totalPages, page + 2);

  if (from > 1) {
    pages.push(1);
    if (from > 2) pages.push('...');
  }
  for (let i = from; i <= to; i++) pages.push(i);
  if (to < totalPages) {
    if (to < totalPages - 1) pages.push('...');
    pages.push(totalPages);
  }

  return `
    <div class="table-pagination">
      <span class="table-pagination-info">Showing ${start}–${end} of ${total.toLocaleString()}</span>
      ${
        totalPages > 1
          ? `<div class="table-pagination-btns">
               <button type="button" class="page-btn" ${attr}="${page - 1}" ${page <= 1 ? 'disabled' : ''} aria-label="Previous page">&lsaquo; Prev</button>
               ${pages
                 .map((p) =>
                   p === '...'
                     ? '<span class="page-ellipsis">&hellip;</span>'
                     : `<button type="button" class="page-btn ${p === page ? 'active' : ''}" ${attr}="${p}" ${p === page ? 'aria-current="page"' : ''}>${p}</button>`
                 )
                 .join('')}
               <button type="button" class="page-btn" ${attr}="${page + 1}" ${page >= totalPages ? 'disabled' : ''} aria-label="Next page">Next &rsaquo;</button>
             </div>`
          : ''
      }
    </div>`;
}

function sortArrow(activeKey, activeDir, colKey) {
  if (activeKey !== colKey) return '<span class="sort-arrow muted">&#8597;</span>';
  return activeDir === 'asc' ? '<span class="sort-arrow">&#9650;</span>' : '<span class="sort-arrow">&#9660;</span>';
}

// ----------------------------------------------------------------------------
// 4. TOASTS, MODALS & CONFIRMATION DIALOG
// ----------------------------------------------------------------------------

// [SEARCH: ADMIN-MODALS] Floating toast popups + flash toast across page redirects.
function toast(message, type = 'success') {
  const wrap = document.getElementById('toast-container');
  if (!wrap) return;
  const el = document.createElement('div');
  el.className = 'toast' + (type === 'error' ? ' toast-error' : '');
  const icon = type === 'error' ? 'alert-circle' : 'check-circle-2';
  const color = type === 'error' ? '#fca5a5' : '#86efac';
  el.innerHTML = `<i data-lucide="${icon}" style="color:${color}"></i><span>${esc(message)}</span>`;
  wrap.appendChild(el);
  refreshIcons();
  setTimeout(() => el.remove(), 3400);
}

function flashToast(message, type = 'success') {
  try {
    sessionStorage.setItem('nihaya_admin_flash_toast', JSON.stringify({ message, type }));
  } catch {}
}

function consumeFlashToast() {
  try {
    const raw = sessionStorage.getItem('nihaya_admin_flash_toast');
    if (!raw) return;
    sessionStorage.removeItem('nihaya_admin_flash_toast');
    const parsed = JSON.parse(raw);
    if (parsed?.message) toast(parsed.message, parsed.type || 'success');
  } catch {}
}

const MODAL_SIZE_CLASS = {
  sm: ' modal-sm',
  lg: ' modal-lg',
  'figma-customer': ' modal-figma-customer',
  'figma-order': ' modal-figma-order',
};

function openModal({ title, subtitle = '', bodyHTML = '', footerHTML = '', size = 'md' }) {
  const root = document.getElementById('modal-root');
  const box = document.getElementById('modal-box');
  const titleEl = document.getElementById('modal-title');
  const subEl = document.getElementById('modal-subtitle');
  const bodyEl = document.getElementById('modal-body');
  const footerEl = document.getElementById('modal-footer');
  if (!root || !box) return;

  box.className = 'modal-box' + (MODAL_SIZE_CLASS[size] || '');
  titleEl.textContent = title;
  subEl.textContent = subtitle;
  subEl.classList.toggle('hidden', !subtitle);
  bodyEl.innerHTML = bodyHTML;

  footerEl.innerHTML = footerHTML || '';
  footerEl.classList.toggle('hidden', !footerHTML);
  root.classList.remove('hidden');
  refreshIcons();
}

function closeModal() {
  document.getElementById('modal-root')?.classList.add('hidden');
}

let pendingConfirmAction = null;

function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = true, onConfirm }) {
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-message').textContent = message;
  const okBtn = document.getElementById('confirm-ok-btn');
  okBtn.textContent = confirmLabel;
  okBtn.className = danger ? 'btn-danger' : 'btn-solid';
  pendingConfirmAction = onConfirm;
  document.getElementById('confirm-root').classList.remove('hidden');
  refreshIcons();
}

function closeConfirm() {
  document.getElementById('confirm-root')?.classList.add('hidden');
  pendingConfirmAction = null;
}

// Global click + Escape handlers for closing modals and confirm dialogs
document.addEventListener('click', (e) => {
  const confirmRoot = document.getElementById('confirm-root');
  const isConfirmOpen = confirmRoot && !confirmRoot.classList.contains('hidden');

  if (e.target.closest('#confirm-ok-btn')) {
    e.stopPropagation();
    const fn = pendingConfirmAction;
    closeConfirm();
    if (typeof fn === 'function') fn();
    return;
  }
  if (e.target.closest('[data-confirm-close]')) {
    e.stopPropagation();
    closeConfirm();
    return;
  }
  if (isConfirmOpen) return;

  const closeTarget = e.target.closest('[data-modal-close]');
  if (closeTarget) {
    if (closeTarget.classList.contains('modal-backdrop') && e.target !== closeTarget) return;
    closeModal();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const confirmRoot = document.getElementById('confirm-root');
  if (confirmRoot && !confirmRoot.classList.contains('hidden')) {
    closeConfirm();
    return;
  }
  closeModal();
});

// ----------------------------------------------------------------------------
// 5. FORM VALIDATION, IMAGE UPLOAD & PASSWORD SHOW/HIDE HELPERS
// ----------------------------------------------------------------------------

// [SEARCH: ADMIN-FORMS] Simple validation & image helpers shared across admin forms.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isBlank(val) {
  return !String(val ?? '').trim();
}

function isValidEmail(email) {
  return EMAIL_RE.test(String(email ?? '').trim());
}

function clearFormErrors(form) {
  if (!form) return;
  form.querySelectorAll('.field-error-msg').forEach((el) => el.remove());
  form.querySelectorAll('.input-invalid').forEach((el) => el.classList.remove('input-invalid'));
}

function showFormErrors(form, errors) {
  clearFormErrors(form);
  if (!form || !errors) return;
  Object.entries(errors).forEach(([fieldName, message]) => {
    const input = form.querySelector(`[name="${fieldName}"]`);
    if (!input) return;
    input.classList.add('input-invalid');
    const err = document.createElement('p');
    err.className = 'field-error-msg';
    err.textContent = message;
    input.insertAdjacentElement('afterend', err);
  });
}

function bindPasswordToggles(scope = document) {
  scope.querySelectorAll('[data-toggle-pw]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.togglePw);
      if (!input) return;
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.textContent = showing ? 'Show' : 'Hide';
    });
  });
}

// Reads an uploaded image file (<= 5 MB) as a base64 Data URL and passes it to onLoaded(dataUrl).
function readImageFile(file, onLoaded, label = 'Image') {
  if (!file) return;
  if (!file.type || !file.type.startsWith('image/')) {
    toast('Please choose a valid PNG, JPG, or WEBP image file.', 'error');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    toast(`${label} must be 5 MB or smaller.`, 'error');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => onLoaded(String(reader.result));
  reader.readAsDataURL(file);
}

// Wires drag-and-drop image dropping on any dropzone box.
function bindDropzone(boxEl, onFile) {
  if (!boxEl) return;
  boxEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    boxEl.classList.add('drag-over');
  });
  boxEl.addEventListener('dragleave', () => boxEl.classList.remove('drag-over'));
  boxEl.addEventListener('drop', (e) => {
    e.preventDefault();
    boxEl.classList.remove('drag-over');
    onFile(e.dataTransfer?.files?.[0]);
  });
}

// ----------------------------------------------------------------------------
// 6. ADMIN APP SHELL (SIDEBAR, TOPBAR, PROFILE MENU, LIVE BADGES)
// ----------------------------------------------------------------------------

// [SEARCH: ADMIN-SHELL] Fetches unread inquiry & pending order counts for sidebar pills.
async function syncSidebarBadges() {
  try {
    const counts = await api('GET', '/notifications/counts');
    const setBadge = (key, count, singular) => {
      const el = document.querySelector(`[data-badge="${key}"]`);
      if (!el) return;
      const n = Math.max(0, Number(count) || 0);
      if (n > 0) {
        el.textContent = n > 99 ? '99+' : String(n);
        el.title = `${n} ${singular}${n === 1 ? '' : 's'}`;
        el.setAttribute('aria-label', el.title);
        el.classList.remove('hidden');
      } else {
        el.textContent = '';
        el.removeAttribute('title');
        el.removeAttribute('aria-label');
        el.classList.add('hidden');
      }
    };
    setBadge('customers', counts?.unreadInquiries, 'unread inquiry');
    setBadge('orders', counts?.pendingOrders, 'pending order');
  } catch {
    // Non-fatal if badges fail to refresh
  }
}

async function syncTopbarProfile() {
  syncSidebarBadges();
  try {
    const user = currentAdminUser || (await api('GET', '/account/profile'));
    if (!user) return;
    currentAdminUser = sanitizeUser(user);

    const displayName = user.fullName || 'Admin';
    const initial = (displayName[0] || 'A').toUpperCase();

    const setText = (selector, text) => {
      const el = document.querySelector(selector);
      if (el) el.textContent = text;
    };
    setText('#topbar-admin-name', displayName);
    setText('.profile-role', user.role || 'Admin');
    setText('#dropdown-admin-name', displayName);
    setText('#dropdown-admin-email', user.email || '');

    const orb = document.getElementById('topbar-avatar');
    if (orb) {
      orb.innerHTML = user.photo
        ? `<img src="${esc(mediaUrl(user.photo))}" alt="${esc(displayName)}" />`
        : esc(initial);
    }
  } catch {}
}

let shellInitialized = false;
let activePageRenderer = null;

// [SEARCH: ADMIN-SHELL] Called by every protected admin page script (dashboard.js, orders.js, etc.).
// Verifies login session, wires the sidebar/topbar once, then renders the page inside #page-root.
function startAdminPage(renderPageFn) {
  activePageRenderer = renderPageFn;

  document.addEventListener('DOMContentLoaded', async () => {
    if (shellInitialized) return;
    shellInitialized = true;

    const shell = document.getElementById('app-shell');
    const pageRoot = document.getElementById('page-root');
    if (!shell || !pageRoot) return;

    const check = await verifySession();
    if (!check.authenticated) {
      redirectToLogin();
      return;
    }
    document.body.classList.add('auth-ready');

    // Mobile slide-out sidebar drawer
    const backdrop = document.getElementById('mobile-backdrop');
    const menuBtn = document.getElementById('mobile-menu-btn');
    const setMobileNav = (open) => {
      shell.classList.toggle('mobile-open', open);
      backdrop?.classList.toggle('hidden', !open);
      document.body.classList.toggle('mobile-nav-open', open);
      menuBtn?.setAttribute('aria-expanded', String(open));
    };

    menuBtn?.addEventListener('click', () => setMobileNav(!shell.classList.contains('mobile-open')));
    document.getElementById('mobile-close-btn')?.addEventListener('click', () => setMobileNav(false));
    backdrop?.addEventListener('click', () => setMobileNav(false));
    document.querySelectorAll('#sidebar-nav .nav-pill').forEach((a) => a.addEventListener('click', () => setMobileNav(false)));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMobileNav(false); });
    window.addEventListener('resize', () => { if (window.innerWidth > 1024) setMobileNav(false); });

    // Topbar profile popover & logout dialog
    const profileBtn = document.getElementById('profile-btn');
    const popover = document.getElementById('profile-popover');

    profileBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      popover?.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.profile-anchor')) popover?.classList.add('hidden');
    });
    document.getElementById('dropdown-account-btn')?.addEventListener('click', () => {
      popover?.classList.add('hidden');
      window.location.href = './my-account.html';
    });
    document.getElementById('dropdown-logout-btn')?.addEventListener('click', () => {
      popover?.classList.add('hidden');
      confirmDialog({
        title: 'Log out of NIHAYA?',
        message: 'You will be signed out of the admin portal.',
        confirmLabel: 'Log out',
        danger: false,
        onConfirm: async () => {
          await logout();
          window.location.replace('./login.html');
        },
      });
    });

    // Update topbar title for products?view=all
    const bodyPage = document.body.dataset.page;
    if (bodyPage === 'products' && new URLSearchParams(window.location.search).get('view') === 'all') {
      const titleEl = document.querySelector('.topbar-title');
      if (titleEl) titleEl.textContent = 'All Products';
    }

    // Render the page content, sync profile/badges, and show any flash toast
    if (typeof activePageRenderer === 'function') activePageRenderer(pageRoot);
    syncTopbarProfile();
    consumeFlashToast();
    refreshIcons();
  });
}

function refreshCurrentPage() {
  const pageRoot = document.getElementById('page-root');
  if (pageRoot && typeof activePageRenderer === 'function') {
    activePageRenderer(pageRoot);
  }
  syncSidebarBadges();
}

// Export one clean global object used by all admin page scripts
window.Admin = {
  API_BASE_URL,
  API_ORIGIN,
  buildApiUrl,
  api,
  getUser: () => currentAdminUser,
  setUser: (u) => { currentAdminUser = sanitizeUser(u); },
  setCsrfToken: (t) => { currentCsrfToken = typeof t === 'string' && t.trim() ? t.trim() : null; },
  verifySession,
  login,
  logout,
  redirectToLogin,
  esc,
  formatPeso,
  formatDateTime,
  mediaUrl,
  statusPill,
  refreshIcons,
  loadingCard,
  errorCard,
  emptyState,
  paginationHtml,
  sortArrow,
  setButtonBusy,
  toast,
  flashToast,
  openModal,
  closeModal,
  confirmDialog,
  isBlank,
  isValidEmail,
  clearFormErrors,
  showFormErrors,
  bindPasswordToggles,
  readImageFile,
  bindDropzone,
  syncSidebarBadges,
  syncTopbarProfile,
  startAdminPage,
  refreshCurrentPage,
};
