/* =========================================================
   NIHAYA Admin - Secure Backend-Connected Application Script
   =========================================================
   Structure (all inside one file, mirroring customer/js/app.js):
   1. CONFIG           - API base URL & REST endpoints
   2. API CLIENT       - Centralized fetch wrapper with HttpOnly cookies
                         (credentials: 'include') and X-CSRF-Token protection
   3. AUTH SERVICE     - Server-verified cookie session & route guards
                         (zero tokens or credentials stored in JS storage)
   4. DOMAIN SERVICES  - Live REST API CRUD for Dashboard, Products, Categories,
                         Orders, Customers, Marketing, and Account
   5. VALIDATORS       - Reusable form validation & inline error helpers
   6. UI HELPERS       - Formatters, badges, modals, confirms, toasts, states
   7. PAGE CONTROLLERS - Render & event logic for each HTML page
   8. APP BOOTSTRAP    - Verifies admin session via backend before rendering
   ========================================================= */

/* ---------------------------------------------------------
   1. CONFIG - Centralized Environment & API Endpoints
   --------------------------------------------------------- */

(function () {
  const overrides = window.__NIHAYA_ENV__ || {};

  function resolveDefaultApiBase() {
    if (overrides.API_BASE_URL) {
      return String(overrides.API_BASE_URL).replace(/\/+$/, '');
    }
    const { protocol, hostname, port, origin } = window.location;
    if ((protocol === 'http:' || protocol === 'https:') && port === '5000') {
      return `${origin}/api`;
    }
    if ((protocol === 'http:' || protocol === 'https:') && hostname === '127.0.0.1') {
      return 'http://127.0.0.1:5000/api';
    }
    if ((protocol === 'http:' || protocol === 'https:') && hostname === 'localhost') {
      return 'http://localhost:5000/api';
    }
    if (hostname && (protocol === 'http:' || protocol === 'https:')) {
      return `${origin}/api`;
    }
    return 'http://localhost:5000/api';
  }

  const apiBaseUrl = resolveDefaultApiBase();
  const apiOrigin = apiBaseUrl.replace(/\/api\/?$/, '');

  const CONFIG = Object.freeze({
    API_BASE_URL: apiBaseUrl,
    API_ORIGIN: apiOrigin,
    API_TIMEOUT_MS: Number(overrides.API_TIMEOUT_MS) || 15000,
    REQUIRE_AUTH: true,
    ROLES: Object.freeze({
      ADMIN: 'admin',
      MANAGER: 'manager',
      STAFF: 'staff',
    }),
    ENDPOINTS: Object.freeze({
      AUTH: Object.freeze({
        LOGIN: '/auth/login',
        LOGOUT: '/auth/logout',
        ME: '/auth/me',
        FORGOT_PASSWORD: '/auth/forgot-password',
        FORGOT_USERNAME: '/auth/forgot-username',
        RESET_PASSWORD: '/auth/reset-password',
      }),
      DASHBOARD: '/dashboard/overview',
      PRODUCTS: '/products',
      CATEGORIES: '/categories',
      ORDERS: '/orders',
      CUSTOMERS: '/customers',
      INQUIRIES: '/inquiries',
      PROMOTIONS: '/marketing/promotions',
      BANNER: '/marketing/banner',
      ACCOUNT_PROFILE: '/account/profile',
      ACCOUNT_PASSWORD: '/account/password',
      PAYMENT_SETTINGS: '/settings/payment',
      NOTIFICATION_COUNTS: '/notifications/counts',
    }),
  });

  window.NIHAYA = window.NIHAYA || {};
  window.NIHAYA.config = CONFIG;
})();


/* =========================================================
   2. NIHAYA Admin - Centralized Secure HTTP API Client
   Uses HttpOnly session cookies (`credentials: 'include'`) and
   attaches per-session `X-CSRF-Token` on all mutating requests.
   Never stores authentication tokens in localStorage/sessionStorage.
   ========================================================= */

(function () {
  class ApiError extends Error {
    constructor(message, status = 0, details = null) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.details = details;
    }
  }

  /** Builds a full API URL by combining API_BASE_URL, path, and optional query params. */
  function buildUrl(path, query) {
    const base = window.NIHAYA.config.API_BASE_URL;
    const cleanPath = path.startsWith('/') ? path : '/' + path;
    const url = new URL(base + cleanPath);
    if (query && typeof query === 'object') {
      Object.entries(query).forEach(([key, val]) => {
        if (val !== undefined && val !== null && val !== '' && val !== 'All') {
          url.searchParams.set(key, String(val));
        }
      });
    }
    return url.toString();
  }

  /**
   * Sends an HTTP request with HttpOnly cookie credentials, CSRF header, timeout, and safe error handling.
   */
  async function request(method, path, { body, query, headers = {}, skipAuth = false } = {}) {
    const controller = new AbortController();
    const timeoutMs = window.NIHAYA.config.API_TIMEOUT_MS || 15000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const upperMethod = String(method || 'GET').toUpperCase();

    const requestHeaders = Object.assign(
      { Accept: 'application/json' },
      body !== undefined ? { 'Content-Type': 'application/json' } : {},
      headers
    );

    // Attach in-memory CSRF token on state-changing requests
    if (!skipAuth && upperMethod !== 'GET' && upperMethod !== 'HEAD' && window.NIHAYA.auth) {
      const csrf = window.NIHAYA.auth.getCsrfToken();
      if (csrf) {
        requestHeaders['X-CSRF-Token'] = csrf;
      }
    }

    try {
      const response = await fetch(buildUrl(path, query), {
        method: upperMethod,
        credentials: 'include',
        headers: requestHeaders,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      const contentType = response.headers.get('content-type') || '';
      const payload = contentType.includes('application/json')
        ? await response.json().catch(() => null)
        : await response.text().catch(() => '');

      if (!response.ok) {
        if (response.status === 401 && window.NIHAYA.auth && !skipAuth) {
          window.NIHAYA.auth.clearSession();
        }
        const message =
          (payload && typeof payload === 'object' && (payload.message || payload.error)) ||
          `Request failed with status ${response.status}`;
        throw new ApiError(message, response.status, payload);
      }

      return payload;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err && err.name === 'AbortError') {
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

  window.NIHAYA = window.NIHAYA || {};
  window.NIHAYA.ApiError = ApiError;
  window.NIHAYA.apiClient = {
    buildUrl,
    request,
    get: (path, options) => request('GET', path, options),
    post: (path, body, options) => request('POST', path, Object.assign({}, options, { body })),
    put: (path, body, options) => request('PUT', path, Object.assign({}, options, { body })),
    patch: (path, body, options) => request('PATCH', path, Object.assign({}, options, { body })),
    del: (path, options) => request('DELETE', path, options),
  };
})();


/* =========================================================
   3. NIHAYA Admin - Secure Server-Backed Auth & Session Service
   - Session ID lives ONLY in an HttpOnly cookie managed by the server.
   - Only non-sensitive user profile metadata and the per-session
     CSRF token are held in memory (never written to localStorage).
   - Backend enforces authentication, RBAC, rate limiting, and CSRF
     on every protected API endpoint and admin HTML page.
   ========================================================= */

(function () {
  // Purge any legacy client-side session/mock keys from older versions
  try {
    window.localStorage.removeItem('nihaya_admin_session_v1');
    window.sessionStorage.removeItem('nihaya_admin_session_v1');
    window.localStorage.removeItem('nihaya_local_admin_profile_v1');
    window.localStorage.removeItem('nihaya_figma_admin_v6');
  } catch {
    // ignore storage errors
  }

  let currentUser = null;
  let csrfToken = null;

  function sanitizeUser(user) {
    if (!user || typeof user !== 'object' || Array.isArray(user)) return null;
    const copy = Object.assign({}, user);
    delete copy.password;
    delete copy.password_hash;
    return copy;
  }

  function clearSession() {
    currentUser = null;
    csrfToken = null;
  }

  function getUser() {
    return currentUser;
  }

  function getCsrfToken() {
    return csrfToken;
  }

  function setCsrfToken(token) {
    csrfToken = typeof token === 'string' && token.trim() ? token.trim() : null;
  }

  function updateSessionUser(user) {
    const clean = sanitizeUser(user);
    if (!clean) return;
    currentUser = Object.assign({}, currentUser || {}, clean);
  }

  function isAuthenticated() {
    return Boolean(currentUser && currentUser.id);
  }

  function hasRole(allowedRoles = []) {
    if (!allowedRoles.length) return true;
    if (!currentUser) return false;
    const role = String(currentUser.roleCode || currentUser.role || '').toLowerCase();
    return allowedRoles.map((r) => String(r).toLowerCase()).includes(role);
  }

  function buildLoginRedirectUrl() {
    const currentPath = window.location.pathname || '';
    const fileName = currentPath.split('/').pop() || 'dashboard.html';
    const isAdminPage =
      fileName &&
      !['index.html', 'login.html', 'forgot-password.html', 'forgot-username.html', 'reset-password.html'].includes(
        fileName.toLowerCase()
      );
    if (!isAdminPage) return './login.html';
    const next = encodeURIComponent(`./${fileName}${window.location.search || ''}`);
    return `./login.html?next=${next}`;
  }

  function redirectToLogin() {
    clearSession();
    window.location.replace(buildLoginRedirectUrl());
  }

  /**
   * Verifies the HttpOnly admin session cookie with the backend (GET /api/auth/me).
   * Populates in-memory user profile and CSRF token on success.
   */
  async function verifySession() {
    const cfg = window.NIHAYA.config;
    try {
      const res = await window.NIHAYA.apiClient.get(cfg.ENDPOINTS.AUTH.ME);
      const user = sanitizeUser(res && typeof res === 'object' && res.user ? res.user : null);
      if (!user || (!user.id && !user.email && !user.username)) {
        clearSession();
        return { authenticated: false, user: null };
      }
      currentUser = user;
      setCsrfToken(res.csrfToken);
      return { authenticated: true, user: currentUser };
    } catch {
      clearSession();
      return { authenticated: false, user: null };
    }
  }

  /**
   * Authenticates an admin against POST /api/auth/login.
   * Server sets the HttpOnly session cookie and returns { user, csrfToken }.
   */
  async function login({ identifier, password, remember = false }) {
    if (window.location.protocol === 'file:') {
      throw new window.NIHAYA.ApiError(
        'Secure cookie login cannot run from file://. Open http://localhost:5000/admin/ in your browser.',
        0
      );
    }
    const cfg = window.NIHAYA.config;
    let res;
    try {
      res = await window.NIHAYA.apiClient.post(
        cfg.ENDPOINTS.AUTH.LOGIN,
        { identifier, password, remember: Boolean(remember) },
        { skipAuth: true }
      );
    } catch (err) {
      if (err && err.status === 0) {
        throw new window.NIHAYA.ApiError(
          'Authentication server is unavailable. Start the NIHAYA backend server (node backend/server.js) to log in.',
          0,
          err
        );
      }
      throw err;
    }

    const user = sanitizeUser(res && typeof res === 'object' ? res.user : null);
    if (!user || !res.csrfToken) {
      clearSession();
      throw new window.NIHAYA.ApiError('Invalid authentication response from server.', 500, res);
    }

    currentUser = user;
    setCsrfToken(res.csrfToken);
    return { user: currentUser };
  }

  /** Logs the admin out on the server (revoking session & clearing HttpOnly cookie). */
  async function logout() {
    const cfg = window.NIHAYA.config;
    try {
      await window.NIHAYA.apiClient.post(cfg.ENDPOINTS.AUTH.LOGOUT);
    } catch {
      // Clear local state regardless of network failure
    } finally {
      clearSession();
    }
  }

  async function requestPasswordReset(email) {
    const cfg = window.NIHAYA.config;
    return window.NIHAYA.apiClient.post(cfg.ENDPOINTS.AUTH.FORGOT_PASSWORD, { email }, { skipAuth: true });
  }

  async function requestUsernameReminder(email) {
    const cfg = window.NIHAYA.config;
    return window.NIHAYA.apiClient.post(cfg.ENDPOINTS.AUTH.FORGOT_USERNAME, { email }, { skipAuth: true });
  }

  async function resetPassword({ token, newPassword }) {
    const cfg = window.NIHAYA.config;
    return window.NIHAYA.apiClient.post(
      cfg.ENDPOINTS.AUTH.RESET_PASSWORD,
      { token, newPassword },
      { skipAuth: true }
    );
  }

  window.NIHAYA = window.NIHAYA || {};
  window.NIHAYA.auth = {
    clearSession,
    getUser,
    getCsrfToken,
    setCsrfToken,
    updateSessionUser,
    isAuthenticated,
    hasRole,
    redirectToLogin,
    verifySession,
    login,
    logout,
    requestPasswordReset,
    requestUsernameReminder,
    resetPassword,
  };
})();


/* =========================================================
   4. NIHAYA Admin - Domain REST API Services
   All operations talk directly to the shared SQLite backend API.
   ========================================================= */

(function () {
  const cfg = () => window.NIHAYA.config;
  const api = () => window.NIHAYA.apiClient;

  const dashboardService = {
    async getOverview() {
      return api().get(cfg().ENDPOINTS.DASHBOARD);
    },
  };

  const productService = {
    async list(filters = {}) {
      return api().get(cfg().ENDPOINTS.PRODUCTS, { query: filters });
    },

    async getById(id) {
      return api().get(`${cfg().ENDPOINTS.PRODUCTS}/${encodeURIComponent(id)}`);
    },

    async create(payload) {
      return api().post(cfg().ENDPOINTS.PRODUCTS, payload);
    },

    async update(id, updates) {
      return api().put(`${cfg().ENDPOINTS.PRODUCTS}/${encodeURIComponent(id)}`, updates);
    },

    async updateVisibility(id, { visibilityStatus, showOnWebsite }) {
      return api().patch(`${cfg().ENDPOINTS.PRODUCTS}/${encodeURIComponent(id)}/visibility`, {
        visibilityStatus,
        showOnWebsite,
      });
    },

    async remove(id) {
      return api().del(`${cfg().ENDPOINTS.PRODUCTS}/${encodeURIComponent(id)}`);
    },

    exportUrl(filters = {}) {
      return api().buildUrl(`${cfg().ENDPOINTS.PRODUCTS}/export`, filters);
    },
  };

  const categoryService = {
    async list() {
      return api().get(cfg().ENDPOINTS.CATEGORIES);
    },

    async create(payload) {
      return api().post(cfg().ENDPOINTS.CATEGORIES, payload);
    },

    async update(id, updates) {
      return api().put(`${cfg().ENDPOINTS.CATEGORIES}/${encodeURIComponent(id)}`, updates);
    },

    async remove(id) {
      return api().del(`${cfg().ENDPOINTS.CATEGORIES}/${encodeURIComponent(id)}`);
    },
  };

  const orderService = {
    async list(filters = {}) {
      return api().get(cfg().ENDPOINTS.ORDERS, { query: filters });
    },

    async getById(id) {
      return api().get(`${cfg().ENDPOINTS.ORDERS}/${encodeURIComponent(id)}`);
    },

    async updateStatus(id, status, extra = {}) {
      const payload = Object.assign({ status }, extra);
      const res = await api().patch(`${cfg().ENDPOINTS.ORDERS}/${encodeURIComponent(id)}/status`, payload);
      window.NIHAYA.app?.refreshBadges?.();
      return res;
    },

    async updateTracking(id, { courier, trackingNumber }) {
      return api().patch(`${cfg().ENDPOINTS.ORDERS}/${encodeURIComponent(id)}/tracking`, {
        courier,
        trackingNumber,
      });
    },

    async updatePaymentStatus(id, paymentStatus) {
      const res = await api().patch(`${cfg().ENDPOINTS.ORDERS}/${encodeURIComponent(id)}/payment-status`, {
        paymentStatus,
      });
      window.NIHAYA.app?.refreshBadges?.();
      return res;
    },

    exportUrl(filters = {}) {
      return api().buildUrl(`${cfg().ENDPOINTS.ORDERS}/export`, filters);
    },
  };

  const customerService = {
    async list(filters = {}) {
      return api().get(cfg().ENDPOINTS.CUSTOMERS, { query: filters });
    },

    async getById(id) {
      return api().get(`${cfg().ENDPOINTS.CUSTOMERS}/${encodeURIComponent(id)}`);
    },
  };

  const inquiryService = {
    async list(filters = {}) {
      return api().get(cfg().ENDPOINTS.INQUIRIES, { query: filters });
    },

    async updateStatus(id, status) {
      const res = await api().patch(`${cfg().ENDPOINTS.INQUIRIES}/${encodeURIComponent(id)}/status`, { status });
      window.NIHAYA.app?.refreshBadges?.();
      return res;
    },

    async reply(id, payload) {
      const res = await api().post(`${cfg().ENDPOINTS.INQUIRIES}/${encodeURIComponent(id)}/reply`, payload);
      window.NIHAYA.app?.refreshBadges?.();
      return res;
    },

    async remove(id) {
      const res = await api().del(`${cfg().ENDPOINTS.INQUIRIES}/${encodeURIComponent(id)}`);
      window.NIHAYA.app?.refreshBadges?.();
      return res;
    },
  };

  const marketingService = {
    async getOverview() {
      const [promotions, banner] = await Promise.all([
        api().get(cfg().ENDPOINTS.PROMOTIONS),
        api().get(cfg().ENDPOINTS.BANNER),
      ]);
      return { promotions, banner };
    },

    async createPromotion(payload) {
      return api().post(cfg().ENDPOINTS.PROMOTIONS, payload);
    },

    async updatePromotion(id, updates) {
      return api().put(`${cfg().ENDPOINTS.PROMOTIONS}/${encodeURIComponent(id)}`, updates);
    },

    async deletePromotion(id) {
      return api().del(`${cfg().ENDPOINTS.PROMOTIONS}/${encodeURIComponent(id)}`);
    },

    async updateBanner(updates) {
      return api().put(cfg().ENDPOINTS.BANNER, updates);
    },
  };

  const accountService = {
    async getProfile() {
      const res = await api().get(cfg().ENDPOINTS.ACCOUNT_PROFILE);
      const profile = res && typeof res === 'object' && res.user ? res.user : res;
      if (profile && typeof profile === 'object') {
        window.NIHAYA.auth.updateSessionUser(profile);
      }
      return profile;
    },

    async updateProfile(updates) {
      const res = await api().put(cfg().ENDPOINTS.ACCOUNT_PROFILE, updates);
      const profile = res && typeof res === 'object' && res.user ? res.user : res;
      if (profile && typeof profile === 'object') {
        window.NIHAYA.auth.updateSessionUser(profile);
      }
      return profile;
    },

    async changePassword({ currentPassword, newPassword }) {
      const res = await api().put(cfg().ENDPOINTS.ACCOUNT_PASSWORD, { currentPassword, newPassword });
      if (res && res.csrfToken) {
        window.NIHAYA.auth.setCsrfToken(res.csrfToken);
      }
      return res;
    },

    async getPaymentSettings() {
      return api().get(cfg().ENDPOINTS.PAYMENT_SETTINGS);
    },

    async updatePaymentSettings(updates) {
      return api().put(cfg().ENDPOINTS.PAYMENT_SETTINGS, updates);
    },
  };

  const notificationsService = {
    async getCounts() {
      return api().get(cfg().ENDPOINTS.NOTIFICATION_COUNTS);
    },
  };

  window.NIHAYA = window.NIHAYA || {};
  window.NIHAYA.services = {
    dashboard: dashboardService,
    products: productService,
    categories: categoryService,
    orders: orderService,
    customers: customerService,
    inquiries: inquiryService,
    marketing: marketingService,
    account: accountService,
    notifications: notificationsService,
  };
})();


/* =========================================================
   NIHAYA Admin - Centralized Form Validation Helpers
   ========================================================= */

(function () {
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const CODE_RE = /^[A-Z0-9_-]{3,24}$/;

  function isBlank(val) {
    return !String(val ?? '').trim();
  }

  function isValidEmail(email) {
    return EMAIL_RE.test(String(email ?? '').trim());
  }

  /** Validates the Add/Edit Product form (name, category, positive price, whole-number stock). */
  function validateProduct(data) {
    const errors = {};
    if (isBlank(data.name)) errors.name = 'Product name is required.';
    else if (String(data.name).trim().length < 2) errors.name = 'Product name must be at least 2 characters.';

    if (isBlank(data.category)) errors.category = 'Please select a category.';

    const price = Number(data.price);
    if (data.price === '' || data.price === null || Number.isNaN(price)) {
      errors.price = 'Price is required.';
    } else if (price <= 0) {
      errors.price = 'Price must be greater than 0.';
    }

    const stock = Number(data.stock);
    if (data.stock === '' || data.stock === null || Number.isNaN(stock)) {
      errors.stock = 'Stock quantity is required.';
    } else if (!Number.isInteger(stock) || stock < 0) {
      errors.stock = 'Stock must be a whole number (0 or more).';
    }

    return { valid: Object.keys(errors).length === 0, errors };
  }

  function validateCategory(data) {
    const errors = {};
    if (isBlank(data.name)) errors.name = 'Category name is required.';
    else if (String(data.name).trim().length < 2) errors.name = 'Category name must be at least 2 characters.';
    return { valid: Object.keys(errors).length === 0, errors };
  }

  function validatePromotion(data) {
    const errors = {};
    if (isBlank(data.name)) errors.name = 'Promotion name is required.';
    const code = String(data.code || '').trim().toUpperCase();
    if (!code) errors.code = 'Coupon code is required.';
    else if (!CODE_RE.test(code)) errors.code = 'Use 3-24 uppercase letters, numbers, - or _.';
    if (isBlank(data.discount)) errors.discount = 'Discount value is required.';
    if (isBlank(data.period)) errors.period = 'Promotion period is required.';
    return { valid: Object.keys(errors).length === 0, errors };
  }

  function validateBanner(data) {
    const errors = {};
    if (isBlank(data.title)) errors.title = 'Banner headline is required.';
    if (isBlank(data.subtitle)) errors.subtitle = 'Subheadline is required.';
    if (isBlank(data.cta)) errors.cta = 'Button label is required.';
    if (isBlank(data.schedule)) errors.schedule = 'Schedule is required.';
    return { valid: Object.keys(errors).length === 0, errors };
  }

  function validateProfile(data) {
    const errors = {};
    if (isBlank(data.fullName)) errors.fullName = 'Full name is required.';
    else if (String(data.fullName).trim().length < 2) errors.fullName = 'Full name must be at least 2 characters.';
    if (isBlank(data.username)) errors.username = 'Username is required.';
    else if (String(data.username).trim().length < 3) errors.username = 'Username must be at least 3 characters.';
    if (!isValidEmail(data.email)) errors.email = 'Please enter a valid email address.';
    return { valid: Object.keys(errors).length === 0, errors };
  }

  function validatePaymentSettings(data) {
    const errors = {};
    if (isBlank(data.accountName)) errors.accountName = 'Account / merchant name is required.';
    else if (String(data.accountName).trim().length < 2) {
      errors.accountName = 'Account name must be at least 2 characters.';
    }
    return { valid: Object.keys(errors).length === 0, errors };
  }

  function validateFulfillmentSettings(data) {
    const errors = {};
    const fee = Number(data.shippingFee);
    if (data.shippingFee === '' || data.shippingFee === null || !Number.isFinite(fee) || fee < 0 || fee > 100000) {
      errors.shippingFee = 'Shipping fee must be between 0 and 100,000.';
    }
    if (isBlank(data.deliveryLabel) || String(data.deliveryLabel).trim().length < 2) {
      errors.deliveryLabel = 'Delivery label must be at least 2 characters.';
    }
    if (isBlank(data.pickupLabel) || String(data.pickupLabel).trim().length < 2) {
      errors.pickupLabel = 'Store pickup label must be at least 2 characters.';
    }
    if (isBlank(data.pickupAddress) || String(data.pickupAddress).trim().length < 5) {
      errors.pickupAddress = 'Pickup store address must be at least 5 characters.';
    }
    return { valid: Object.keys(errors).length === 0, errors };
  }

  function validatePasswordChange(data) {
    const errors = {};
    if (isBlank(data.currentPassword)) errors.currentPassword = 'Current password is required.';
    const np = String(data.newPassword || '');
    if (np.length < 10) errors.newPassword = 'New password must be at least 10 characters.';
    if (np !== String(data.confirmPassword || '')) {
      errors.confirmPassword = 'Passwords do not match.';
    }
    return { valid: Object.keys(errors).length === 0, errors };
  }

  function validateLogin(data) {
    const errors = {};
    if (isBlank(data.identifier)) errors.identifier = 'Please enter your username or email.';
    if (isBlank(data.password)) errors.password = 'Please enter your password.';
    return { valid: Object.keys(errors).length === 0, errors };
  }

  function validateResetPassword(data) {
    const errors = {};
    const np = String(data.newPassword || '');
    if (np.length < 10) errors.newPassword = 'Password must be at least 10 characters.';
    if (np !== String(data.confirmPassword || '')) {
      errors.confirmPassword = 'Passwords do not match.';
    }
    return { valid: Object.keys(errors).length === 0, errors };
  }

  function clearFormErrors(form) {
    if (!form) return;
    form.querySelectorAll('.field-error-msg').forEach((el) => el.remove());
    form.querySelectorAll('.input-invalid').forEach((el) => el.classList.remove('input-invalid'));
  }

  /** Displays inline red error messages below invalid inputs inside a form. */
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

  window.NIHAYA = window.NIHAYA || {};
  window.NIHAYA.validators = {
    isBlank,
    isValidEmail,
    validateProduct,
    validateCategory,
    validatePromotion,
    validateBanner,
    validateProfile,
    validatePaymentSettings,
    validateFulfillmentSettings,
    validatePasswordChange,
    validateLogin,
    validateResetPassword,
    clearFormErrors,
    showFormErrors,
  };
})();


/* =========================================================
   NIHAYA Admin - Shared UI Helpers, Modals, Toasts & States
   ========================================================= */

(function () {
  const ICON_MAP = {
    Cellphone: 'smartphone',
    Laptop: 'laptop',
    Airbuds: 'headphones',
    Charger: 'plug-zap',
    Powerbank: 'battery-charging',
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Formats a number as Philippine Pesos (e.g. 1299 -> ₱1,299). */
  function formatPeso(n) {
    return '\u20B1' + (Number(n) || 0).toLocaleString('en-PH', { maximumFractionDigits: 0 });
  }

  /** Computes stock label ('Out of stock', 'Low stock', or 'In stock') from quantity. */
  function getStockLabel(stock) {
    const q = Number(stock) || 0;
    if (q <= 0) return 'Out of stock';
    if (q <= 9) return 'Low stock';
    return 'In stock';
  }

  /** Formats an ISO timestamp into a readable local date and time string. */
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

  /** Resolves uploaded `/uploads/...` URLs against the shared backend origin. */
  function mediaUrl(url) {
    if (!url || typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('data:') || /^https?:\/\//i.test(trimmed)) return trimmed;
    if (trimmed.startsWith('/')) {
      return `${window.NIHAYA.config.API_ORIGIN}${trimmed}`;
    }
    return trimmed;
  }

  /** Renders a color-coded status badge for order, payment, visibility, stock, customer, or promo statuses. */
  function statusPill(status) {
    const map = {
      // Order statuses
      Pending: 'pill-amber',
      Processing: 'pill-blue',
      Shipped: 'pill-purple',
      Delivered: 'pill-green',
      Cancelled: 'pill-red',
      // Payment statuses
      'Payment Pending': 'pill-amber',
      Paid: 'pill-green',
      // Product visibility statuses
      Published: 'pill-green',
      Hidden: 'pill-gray',
      'Out of Stock': 'pill-red',
      // Stock, customer & promo statuses
      'In stock': 'pill-green',
      'Low stock': 'pill-red',
      'Out of stock': 'pill-gray',
      Active: 'pill-green',
      New: 'pill-mid',
      Inactive: 'pill-gray',
      Scheduled: 'pill-mid',
      Ended: 'pill-gray',
      // Inquiry statuses
      Unread: 'pill-amber',
      Read: 'pill-blue',
      Resolved: 'pill-green',
    };
    const cls = map[status] || 'pill-gray';
    return `<span class="status-pill ${cls}">${esc(status)}</span>`;
  }

  function categoryIcon(nameOrIcon) {
    return ICON_MAP[nameOrIcon] || nameOrIcon || 'package';
  }

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  function loadingStateHTML(label = 'Loading data...') {
    return `
      <div class="card state-card">
        <div class="spinner" aria-hidden="true"></div>
        <p class="state-title">${esc(label)}</p>
      </div>
    `;
  }

  function errorStateHTML(message = 'Something went wrong while loading data.') {
    return `
      <div class="card state-card">
        <p class="state-title" style="color:var(--danger)">Unable to load data</p>
        <p class="state-sub">${esc(message)}</p>
        <button type="button" class="btn-solid" data-retry-page style="margin-top:14px">Try again</button>
      </div>
    `;
  }

  function emptyStateHTML(title = 'No records found', subtitle = 'Try adjusting your search or filter.') {
    return `
      <div class="state-empty">
        <strong>${esc(title)}</strong>
        <p>${esc(subtitle)}</p>
      </div>
    `;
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

  /** Opens the shared modal overlay with the requested title, body HTML, footer, and size preset. */
  function openModal({ title, subtitle = '', bodyHTML = '', footerHTML = '', size = 'md' }) {
    const root = document.getElementById('modal-root');
    const box = document.getElementById('modal-box');
    const titleEl = document.getElementById('modal-title');
    const subEl = document.getElementById('modal-subtitle');
    const bodyEl = document.getElementById('modal-body');
    const footerEl = document.getElementById('modal-footer');

    box.className =
      'modal-box' +
      (size === 'sm'
        ? ' modal-sm'
        : size === 'lg'
        ? ' modal-lg'
        : size === 'figma-customer'
        ? ' modal-figma-customer'
        : size === 'figma-order'
        ? ' modal-figma-order'
        : '');

    titleEl.textContent = title;
    subEl.textContent = subtitle;
    subEl.classList.toggle('hidden', !subtitle);
    bodyEl.innerHTML = bodyHTML;

    if (footerHTML) {
      footerEl.innerHTML = footerHTML;
      footerEl.classList.remove('hidden');
    } else {
      footerEl.innerHTML = '';
      footerEl.classList.add('hidden');
    }
    root.classList.remove('hidden');
    refreshIcons();
  }

  function closeModal() {
    document.getElementById('modal-root')?.classList.add('hidden');
  }

  let confirmCb = null;
  function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = true, onConfirm }) {
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-message').textContent = message;
    const okBtn = document.getElementById('confirm-ok-btn');
    okBtn.textContent = confirmLabel;
    okBtn.className = danger ? 'btn-danger' : 'btn-solid';
    confirmCb = onConfirm;
    document.getElementById('confirm-root').classList.remove('hidden');
    refreshIcons();
  }

  function closeConfirm() {
    document.getElementById('confirm-root')?.classList.add('hidden');
    confirmCb = null;
  }

  document.addEventListener('click', (e) => {
    const confirmRoot = document.getElementById('confirm-root');
    const isConfirmOpen = confirmRoot && !confirmRoot.classList.contains('hidden');

    if (e.target.closest('#confirm-ok-btn')) {
      e.stopPropagation();
      const cb = confirmCb;
      closeConfirm();
      if (typeof cb === 'function') cb();
      return;
    }

    if (e.target.closest('[data-confirm-close]')) {
      e.stopPropagation();
      closeConfirm();
      return;
    }

    // Never close the underlying modal while a confirmation dialog is open above it
    if (isConfirmOpen) return;

    const modalCloseTarget = e.target.closest('[data-modal-close]');
    if (modalCloseTarget) {
      if (
        modalCloseTarget.classList.contains('modal-backdrop') &&
        e.target !== modalCloseTarget
      ) {
        return;
      }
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

  /** Renders a responsive pagination bar for server-paginated admin tables. */
  function paginationHTML({ page = 1, totalPages = 1, total = 0, limit = 10, attr = 'data-page-num' } = {}) {
    if (total === 0) return '';
    const start = (page - 1) * limit + 1;
    const end = Math.min(total, page * limit);
    const pages = [];
    const windowSize = 2;
    const from = Math.max(1, page - windowSize);
    const to = Math.min(totalPages, page + windowSize);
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
                       ? `<span class="page-ellipsis">&hellip;</span>`
                       : `<button type="button" class="page-btn ${p === page ? 'active' : ''}" ${attr}="${p}" ${p === page ? 'aria-current="page"' : ''}>${p}</button>`
                   )
                   .join('')}
                 <button type="button" class="page-btn" ${attr}="${page + 1}" ${page >= totalPages ? 'disabled' : ''} aria-label="Next page">Next &rsaquo;</button>
               </div>`
            : ''
        }
      </div>
    `;
  }

  function sortIndicator(activeKey, activeDir, colKey) {
    if (activeKey !== colKey) return '<span class="sort-arrow muted">&#8597;</span>';
    return activeDir === 'asc'
      ? '<span class="sort-arrow">&#9650;</span>'
      : '<span class="sort-arrow">&#9660;</span>';
  }

  window.NIHAYA = window.NIHAYA || {};
  window.NIHAYA.ui = {
    esc,
    mediaUrl,
    formatPeso,
    formatDateTime,
    getStockLabel,
    statusPill,
    categoryIcon,
    refreshIcons,
    loadingStateHTML,
    errorStateHTML,
    emptyStateHTML,
    paginationHTML,
    sortIndicator,
    setButtonBusy,
    toast,
    openModal,
    closeModal,
    confirmDialog,
  };
})();


/* =========================================================
   NIHAYA Admin - Dashboard Page Controller
   ========================================================= */

(function () {
  /** Renders the Dashboard Overview page (Revenue, Weekly Orders, Visitors, Recent Orders, Alerts, Best Sellers, Stock Watch). */
  async function renderDashboard(root) {
    const UI = window.NIHAYA.ui;
    const { dashboard } = window.NIHAYA.services;

    root.innerHTML = UI.loadingStateHTML('Loading dashboard overview...');

    try {
      const data = await dashboard.getOverview();
      const maxBar = Math.max(...data.weeklyOrders.map((w) => w.count), 1);
      const adminName = data.account?.fullName || window.NIHAYA.auth.getUser()?.fullName || 'Admin';

      root.innerHTML = `
        <div class="page-stack">
          <section class="hero-banner">
            <div>
              <h1>Overview</h1>
              <p>Welcome back, ${UI.esc(adminName)}. Here is how Nihaya is doing over the last 30 days.</p>
            </div>
          </section>

          <section class="grid-dash-row1">
            <div class="card">
              <div class="card-head">
                <span class="chip">Revenue</span>
                <a href="./orders.html" class="view-all">View all <i data-lucide="arrow-right"></i></a>
              </div>
              <p class="rev-big">${UI.formatPeso(data.totalRevenue)}</p>
              <p class="rev-sub">${UI.esc(data.revenueGrowthLabel)}</p>
              <div class="mini-stats-3">
                <div>
                  <div class="mini-stat-val">${data.totalOrders.toLocaleString()}</div>
                  <div class="mini-stat-lbl">Orders</div>
                </div>
                <div>
                  <div class="mini-stat-val">${UI.formatPeso(data.avgOrder)}</div>
                  <div class="mini-stat-lbl">Avg. order</div>
                </div>
                <div>
                  <div class="mini-stat-val">${UI.esc(data.conversionRate)}</div>
                  <div class="mini-stat-lbl">Conversion</div>
                </div>
              </div>
            </div>

            <div class="card">
              <div class="card-head">
                <span class="chip">Weekly Orders</span>
                <a href="./orders.html" class="view-all">View all <i data-lucide="arrow-right"></i></a>
              </div>
              <div class="weekly-bars">
                ${data.weeklyOrders
                  .map((w) => {
                    const pct = Math.max(18, Math.round((w.count / maxBar) * 100));
                    return `
                      <div class="bar-col">
                        <span class="bar-num">${w.count}</span>
                        <div class="bar-fill" style="height:${pct}%"></div>
                        <span class="bar-day">${UI.esc(w.day)}</span>
                      </div>`;
                  })
                  .join('')}
              </div>
            </div>

            <div class="card">
              <div class="card-head">
                <span class="chip">Average visitors</span>
                <a href="./customers.html" class="view-all">View all <i data-lucide="arrow-right"></i></a>
              </div>
              <div class="visitors-grid">
                <div>
                  <div class="visitors-val">${data.visitors.perDay.toLocaleString()}</div>
                  <div class="visitors-lbl">Per day</div>
                </div>
                <div>
                  <div class="visitors-val">${data.visitors.perWeek.toLocaleString()}</div>
                  <div class="visitors-lbl">Per week</div>
                </div>
                <div>
                  <div class="visitors-val">${data.visitors.perMonth.toLocaleString()}</div>
                  <div class="visitors-lbl">Per month</div>
                </div>
              </div>
            </div>
          </section>

          <section class="grid-dash-row2">
            <div class="card">
              <div class="card-head">
                <span class="chip">Recent orders</span>
                <a href="./orders.html" class="view-all">View all <i data-lucide="arrow-right"></i></a>
              </div>
              <div class="clean-list">
                ${
                  data.recentOrders.length === 0
                    ? UI.emptyStateHTML('No recent orders', 'Orders will appear here once placed.')
                    : data.recentOrders
                        .map(
                          (o) => `
                          <div class="row-between clickable-row dash-order-row" data-dash-order="${UI.esc(o.id)}">
                            <span class="dash-order-label" style="font-size:13.5px;font-weight:500">#${UI.esc(o.id)} &middot; ${UI.esc(o.customerName)}</span>
                            <div class="dash-order-meta">
                              <span class="price-green" style="font-size:13.5px">${UI.formatPeso(o.total)}</span>
                              ${UI.statusPill(o.status)}
                            </div>
                          </div>`
                        )
                        .join('')
                }
              </div>
            </div>

            <div class="card">
              <div class="card-head">
                <span class="chip">Alerts</span>
                <a href="./products.html?view=all" class="view-all">View all <i data-lucide="arrow-right"></i></a>
              </div>
              <div class="clean-list">
                <a href="./products.html?view=all" class="row-between clickable-row">
                  <span style="font-size:13.5px;color:var(--ink-dark)">Low stock</span>
                  <span style="display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--primary)">
                    <span class="dot" style="background:var(--primary)"></span>${data.alerts.lowStockCount} items
                  </span>
                </a>
                <a href="./orders.html" class="row-between clickable-row">
                  <span style="font-size:13.5px;color:var(--ink-dark)">Pending payments</span>
                  <span style="display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--danger)">
                    <span class="dot" style="background:var(--danger)"></span>${data.alerts.pendingPaymentsCount ?? data.alerts.failedPaymentsCount}
                  </span>
                </a>
                <a href="./orders.html" class="row-between clickable-row">
                  <span style="font-size:13.5px;color:var(--ink-dark)">Pending orders</span>
                  <span style="display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--primary)">
                    <span class="dot" style="background:var(--primary)"></span>${data.alerts.pendingOrdersCount}
                  </span>
                </a>
              </div>
            </div>
          </section>

          <section class="grid-dash-row2">
            <div class="card">
              <div class="card-head">
                <span class="chip">Best sellers</span>
                <a href="./products.html?view=all" class="view-all">View all <i data-lucide="arrow-right"></i></a>
              </div>
              <div class="clean-list">
                ${data.bestSellers
                  .map(
                    (p) => `
                    <div class="row-between">
                      <span style="font-size:13.5px">${UI.esc(p.name)}</span>
                      <span style="font-size:13px;font-weight:600;color:var(--primary)">${p.sales} sold</span>
                    </div>`
                  )
                  .join('')}
              </div>
            </div>

            <div class="card">
              <div class="card-head">
                <span class="chip">Stock watch</span>
                <a href="./products.html?view=all" class="view-all">View all <i data-lucide="arrow-right"></i></a>
              </div>
              <div class="clean-list">
                ${data.stockWatch
                  .map((p) => {
                    const isLow = p.stock <= 5;
                    return `
                      <div class="row-between" style="padding:7px 0">
                        <span style="font-size:13px">${UI.esc(p.name)}</span>
                        <span class="status-pill ${isLow ? 'pill-red' : 'pill-green'}">${p.stock === 0 ? 'Out of stock' : p.stock + ' left'}</span>
                      </div>`;
                  })
                  .join('')}
              </div>
            </div>
          </section>
        </div>
      `;

      root.querySelectorAll('[data-dash-order]').forEach((el) => {
        el.addEventListener('click', () =>
          window.NIHAYA.pages.openOrderModal(el.dataset.dashOrder)
        );
      });
      UI.refreshIcons();
    } catch (err) {
      root.innerHTML = UI.errorStateHTML(err.message);
      root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderDashboard(root));
    }
  }

  window.NIHAYA = window.NIHAYA || {};
  window.NIHAYA.pages = window.NIHAYA.pages || {};
  window.NIHAYA.pages.dashboard = renderDashboard;
})();


/* =========================================================
   NIHAYA Admin - Products, Categories & Add/Edit Product
   ========================================================= */

(function () {
  const uiState = {
    catSearch: '',
    prodSearch: '',
    prodFilter: 'All',
    prodCategory: 'All',
    prodSortKey: 'name',
    prodSortDir: 'asc',
    prodPage: 1,
    prodLimit: 10,
    prodPagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
    prodSummary: { totalProducts: 0, publishedCount: 0, hiddenCount: 0, lowStockCount: 0 },
    urlCategoryApplied: false,
    searchTimer: null,
    cachedProducts: [],
    cachedCategories: [],
  };

  /* -------------------------------------------------------
     Categories Grid View (products.html)
     ------------------------------------------------------- */
  /** Renders the Products Categories grid with stock distribution bars and Add Category card. */
  async function renderProductsCategories(root, skipFetch = false) {
    const UI = window.NIHAYA.ui;
    const { products, categories } = window.NIHAYA.services;

    if (!skipFetch) {
      root.innerHTML = UI.loadingStateHTML('Loading product categories...');
      try {
        const [prodList, catList] = await Promise.all([products.list(), categories.list()]);
        uiState.cachedProducts = prodList;
        uiState.cachedCategories = catList;
      } catch (err) {
        root.innerHTML = UI.errorStateHTML(err.message);
        root.querySelector('[data-retry-page]')?.addEventListener('click', () =>
          renderProductsCategories(root)
        );
        return;
      }
    }

    const q = uiState.catSearch.trim().toLowerCase();
    const filtered = uiState.cachedCategories.filter((c) => !q || c.name.toLowerCase().includes(q));
    const lowCount = uiState.cachedProducts.filter((p) => p.stock > 0 && p.stock <= 9).length;
    const outCount = uiState.cachedProducts.filter((p) => p.stock === 0).length;

    root.innerHTML = `
      <div class="page-stack">
        <section class="hero-banner">
          <div>
            <h1>Products</h1>
            <p>${uiState.cachedProducts.length} products in ${uiState.cachedCategories.length} categories. ${lowCount} are low on stock and ${outCount} ${outCount === 1 ? 'is' : 'are'} out of stock.</p>
          </div>
          <div class="hero-controls">
            <div class="hero-search">
              <i data-lucide="search"></i>
              <input id="cat-search-input" type="text" value="${UI.esc(uiState.catSearch)}" placeholder="Search categories" />
            </div>
            <a href="./add-product.html" class="btn-hero-green">Add Product</a>
          </div>
        </section>

        <section class="grid-3">
          ${filtered
            .map((cat) => {
              const items = uiState.cachedProducts.filter((p) => p.category === cat.name);
              const ok = items.filter((p) => p.stock > 9).length;
              const low = items.filter((p) => p.stock > 0 && p.stock <= 9).length;
              const out = items.filter((p) => p.stock === 0).length;
              const total = Math.max(items.length, 1);

              return `
                <div class="card cat-card">
                  <div class="cat-preview" data-open-cat="${UI.esc(cat.name)}">
                    ${
                      cat.image
                        ? `<img class="cat-preview-img" src="${UI.esc(UI.mediaUrl(cat.image))}" alt="${UI.esc(cat.name)}" />`
                        : `<button type="button" class="cat-photo-empty" data-edit-cat="${UI.esc(cat.id)}">
                             <i data-lucide="image-plus"></i>
                             <span>Add picture</span>
                           </button>`
                    }
                    <div class="cat-preview-tools">
                      <button type="button" class="cat-tool-btn" data-edit-cat="${UI.esc(cat.id)}" title="Edit category"><i data-lucide="pencil"></i></button>
                      <button type="button" class="cat-tool-btn danger" data-del-cat="${UI.esc(cat.id)}" title="Delete category"><i data-lucide="trash-2"></i></button>
                    </div>
                  </div>

                  <div class="row-between">
                    <div>
                      <h3 style="margin:0;font-size:18px;font-weight:700">${UI.esc(cat.name)}</h3>
                      <p style="margin:3px 0 0;font-size:12.5px;color:var(--ink-subtle)">${items.length} ${items.length === 1 ? 'product' : 'products'}</p>
                    </div>
                    <button type="button" class="cat-go-btn" data-open-cat="${UI.esc(cat.name)}" title="View ${UI.esc(cat.name)} products">
                      <i data-lucide="chevron-right"></i>
                    </button>
                  </div>

                  <div class="stock-bar">
                    ${ok > 0 ? `<div class="seg-ok" style="width:${(ok / total) * 100}%"></div>` : ''}
                    ${low > 0 ? `<div class="seg-low" style="width:${(low / total) * 100}%"></div>` : ''}
                    ${out > 0 ? `<div class="seg-out" style="width:${(out / total) * 100}%"></div>` : ''}
                  </div>
                  <div class="stock-legend">
                    <span><span class="dot" style="background:var(--primary)"></span>${ok} in stock</span>
                    ${low > 0 ? `<span><span class="dot" style="background:var(--danger)"></span>${low} low stock</span>` : ''}
                    ${out > 0 ? `<span><span class="dot" style="background:#9ca3af"></span>${out} out of stock</span>` : ''}
                  </div>
                </div>`;
            })
            .join('')}

          <button type="button" id="dashed-add-cat-btn" class="cat-add-dashed">
            <span class="cat-add-plus"><i data-lucide="plus"></i></span>
            <span>Add category</span>
          </button>
        </section>
      </div>
    `;

    root.querySelector('#cat-search-input').addEventListener('input', (e) => {
      uiState.catSearch = e.target.value;
      const pos = e.target.selectionStart;
      renderProductsCategories(root, true);
      const next = document.getElementById('cat-search-input');
      if (next) {
        next.focus();
        next.setSelectionRange(pos, pos);
      }
    });

    root.querySelector('#dashed-add-cat-btn').addEventListener('click', () => openCategoryModal(null, root));

    root.querySelectorAll('[data-open-cat]').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('.cat-preview-tools') || e.target.closest('.cat-photo-empty')) return;
        window.location.href = './products.html?view=all&category=' + encodeURIComponent(el.dataset.openCat);
      });
    });

    root.querySelectorAll('[data-edit-cat]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openCategoryModal(btn.dataset.editCat, root);
      });
    });

    root.querySelectorAll('[data-del-cat]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const cat = uiState.cachedCategories.find((c) => c.id === btn.dataset.delCat);
        if (!cat) return;
        UI.confirmDialog({
          title: `Delete "${cat.name}"?`,
          message: 'This category will be removed from the Products grid.',
          confirmLabel: 'Delete',
          danger: true,
          onConfirm: async () => {
            try {
              await categories.remove(cat.id);
              UI.toast(`Deleted category "${cat.name}".`);
              renderProductsCategories(root);
            } catch (err) {
              UI.toast(err.message || 'Failed to delete category.', 'error');
            }
          },
        });
      });
    });

    UI.refreshIcons();
  }

  /** Opens the Figma Manage Category / New Category overlay with custom category picture upload. */
  function openCategoryModal(catId, root) {
    const UI = window.NIHAYA.ui;
    const V = window.NIHAYA.validators;
    const { categories } = window.NIHAYA.services;
    const existing = catId ? uiState.cachedCategories.find((c) => c.id === catId) : null;
    const stockStatus = existing?.stockStatus || 'In stock';
    const visibility = existing?.visibility || 'Visible in shop';
    let categoryImage = existing?.image || '';

    function readCategoryImage(file) {
      if (!file) return;
      if (!file.type || !file.type.startsWith('image/')) {
        UI.toast('Please choose a valid PNG or JPG image file.', 'error');
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        UI.toast('Image must be 5 MB or smaller.', 'error');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        categoryImage = String(reader.result);
        renderCatImageBox();
      };
      reader.readAsDataURL(file);
    }

    UI.openModal({
      title: existing ? 'Manage Category' : 'New Category',
      size: 'figma-customer',
      bodyHTML: `
        <form id="cat-form" class="figma-cust-modal" novalidate>
          <h2 class="figma-cust-name">${existing ? 'Manage Category' : 'New Category'}</h2>
          <p class="figma-cust-email">${
            existing
              ? 'Edit the category details or remove it from your shop.'
              : 'Add a category to organise your products.'
          }</p>

          <div class="figma-order-status-field">
            <label class="figma-order-status-label">CATEGORY PICTURE</label>
            <div id="cat-upload-box" class="cat-upload-box"></div>
          </div>

          <div class="figma-order-status-field">
            <label class="figma-order-status-label" for="cat-name-input">CATEGORY NAME</label>
            <input
              id="cat-name-input"
              name="name"
              class="figma-order-select"
              value="${UI.esc(existing?.name || '')}"
              placeholder="e.g. Chargers"
            />
          </div>

          <div class="figma-order-status-field">
            <label class="figma-order-status-label" for="cat-stock-input">STOCK STATUS</label>
            <select id="cat-stock-input" name="stockStatus" class="figma-order-select">
              ${['In stock', 'Low stock', 'Out of stock']
                .map((st) => `<option value="${st}" ${stockStatus === st ? 'selected' : ''}>${st}</option>`)
                .join('')}
            </select>
          </div>

          <div class="figma-order-status-field">
            <label class="figma-order-status-label" for="cat-vis-input">VISIBILITY</label>
            <select id="cat-vis-input" name="visibility" class="figma-order-select">
              ${['Visible in shop', 'Hidden from shop']
                .map((v) => `<option value="${v}" ${visibility === v ? 'selected' : ''}>${v}</option>`)
                .join('')}
            </select>
          </div>

          <div class="figma-cust-actions">
            ${
              existing
                ? `<button type="button" id="cat-delete-btn" class="btn-danger-outline">Delete</button>`
                : ''
            }
            <button type="button" class="btn-outline" data-modal-close>Cancel</button>
            <button type="submit" id="cat-submit-btn" class="btn-solid">${
              existing ? 'Save Changes' : 'Create Category'
            }</button>
          </div>
        </form>
      `,
    });

    function renderCatImageBox() {
      const box = document.getElementById('cat-upload-box');
      if (!box) return;
      box.innerHTML = categoryImage
        ? `
          <img class="cat-upload-preview" src="${UI.esc(UI.mediaUrl(categoryImage))}" alt="Category preview" />
          <div class="upload-preview-actions">
            <label class="btn-solid" style="height:32px;padding:0 16px;font-size:12.5px;cursor:pointer">
              Change Picture
              <input id="cat-img-input" type="file" accept="image/*" class="hidden" />
            </label>
            <button type="button" id="cat-img-remove" class="btn-outline" style="height:32px;padding:0 14px;font-size:12.5px">Remove</button>
          </div>
        `
        : `
          <i data-lucide="image-plus" style="width:24px;height:24px;color:var(--primary)"></i>
          <div style="font-size:12.5px;color:var(--ink-muted)">Drag &amp; drop a category picture here, or</div>
          <label class="btn-solid" style="height:34px;padding:0 18px;font-size:12.5px;cursor:pointer">
            Upload Picture
            <input id="cat-img-input" type="file" accept="image/*" class="hidden" />
          </label>
        `;

      document.getElementById('cat-img-input')?.addEventListener('change', (e) => {
        readCategoryImage(e.target.files?.[0]);
      });
      document.getElementById('cat-img-remove')?.addEventListener('click', () => {
        categoryImage = '';
        renderCatImageBox();
      });
      UI.refreshIcons();
    }

    const uploadBox = document.getElementById('cat-upload-box');
    uploadBox?.addEventListener('dragover', (e) => {
      e.preventDefault();
      uploadBox.classList.add('drag-over');
    });
    uploadBox?.addEventListener('dragleave', () => uploadBox.classList.remove('drag-over'));
    uploadBox?.addEventListener('drop', (e) => {
      e.preventDefault();
      uploadBox.classList.remove('drag-over');
      readCategoryImage(e.dataTransfer?.files?.[0]);
    });

    renderCatImageBox();

    document.getElementById('cat-delete-btn')?.addEventListener('click', () => {
      UI.confirmDialog({
        title: `Delete "${existing.name}"?`,
        message: 'This category will be removed from the Products grid.',
        confirmLabel: 'Delete',
        danger: true,
        onConfirm: async () => {
          try {
            await categories.remove(existing.id);
            UI.closeModal();
            UI.toast(`Deleted category "${existing.name}".`);
            renderProductsCategories(root);
          } catch (err) {
            UI.toast(err.message || 'Failed to delete category.', 'error');
          }
        },
      });
    });

    document.getElementById('cat-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const fd = new FormData(form);
      const payload = {
        name: String(fd.get('name') || '').trim(),
        image: categoryImage,
        stockStatus: fd.get('stockStatus'),
        visibility: fd.get('visibility'),
      };

      const check = V.validateCategory(payload);
      if (!check.valid) {
        V.showFormErrors(form, check.errors);
        return;
      }
      V.clearFormErrors(form);

      const btn = document.getElementById('cat-submit-btn');
      UI.setButtonBusy(btn, true);
      try {
        if (existing) {
          await categories.update(existing.id, payload);
          UI.toast('Category updated.');
        } else {
          await categories.create(payload);
          UI.toast(`Category "${payload.name}" created.`);
        }
        UI.closeModal();
        renderProductsCategories(root);
      } catch (err) {
        UI.toast(err.message || 'Failed to save category.', 'error');
        UI.setButtonBusy(btn, false);
      }
    });
  }

  /* -------------------------------------------------------
     All Products Table View (products.html?view=all)
     ------------------------------------------------------- */
  /** Renders the server-paginated, filterable, sortable All Products table. */
  async function renderProductsAll(root, skipFetch = false) {
    const UI = window.NIHAYA.ui;
    const { products, categories } = window.NIHAYA.services;

    if (!uiState.urlCategoryApplied) {
      const catParam = new URLSearchParams(window.location.search).get('category');
      if (catParam) uiState.prodCategory = catParam;
      uiState.urlCategoryApplied = true;
    }

    if (!skipFetch) {
      if (!root.querySelector('#prod-all-search')) {
        root.innerHTML = UI.loadingStateHTML('Loading products...');
      }
      try {
        const [prodRes, catList] = await Promise.all([
          products.list({
            page: uiState.prodPage,
            limit: uiState.prodLimit,
            q: uiState.prodSearch.trim(),
            category: uiState.prodCategory,
            filter: uiState.prodFilter,
            sort: uiState.prodSortKey,
            dir: uiState.prodSortDir,
          }),
          uiState.cachedCategories.length ? Promise.resolve(uiState.cachedCategories) : categories.list(),
        ]);
        const items = Array.isArray(prodRes) ? prodRes : prodRes.items || [];
        uiState.cachedProducts = items;
        uiState.cachedCategories = catList;
        uiState.prodSummary = prodRes.summary || {
          totalProducts: items.length,
          publishedCount: items.filter((p) => p.visibilityStatus === 'Published').length,
          hiddenCount: items.filter((p) => p.visibilityStatus === 'Hidden').length,
          lowStockCount: items.filter((p) => p.stock > 0 && p.stock <= 9).length,
        };
        uiState.prodPagination = prodRes.pagination || {
          page: 1,
          limit: uiState.prodLimit,
          total: items.length,
          totalPages: 1,
        };
        uiState.prodPage = uiState.prodPagination.page;
      } catch (err) {
        root.innerHTML = UI.errorStateHTML(err.message);
        root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderProductsAll(root));
        return;
      }
    }

    const { totalProducts, publishedCount, hiddenCount, lowStockCount } = uiState.prodSummary;
    const filtered = uiState.cachedProducts;
    const activeEl = document.activeElement;
    const wasSearching = activeEl && activeEl.id === 'prod-all-search';
    const selStart = wasSearching ? activeEl.selectionStart : null;
    const selEnd = wasSearching ? activeEl.selectionEnd : null;

    root.innerHTML = `
      <div class="page-stack">
        <section class="hero-banner">
          <div>
            <h1>All products</h1>
            <p>${totalProducts} products across ${uiState.cachedCategories.length} categories &middot; ${publishedCount} published &middot; ${hiddenCount} hidden${uiState.prodCategory !== 'All' ? ` &middot; Filtered: ${UI.esc(uiState.prodCategory)}` : ''}</p>
          </div>
          <div class="hero-controls">
            <div class="hero-search">
              <i data-lucide="search"></i>
              <input id="prod-all-search" type="text" value="${UI.esc(uiState.prodSearch)}" placeholder="Search by product name" />
            </div>
            <button type="button" id="prod-export-csv-btn" class="btn-hero-outline">
              <i data-lucide="download"></i> Export CSV
            </button>
            <a href="./add-product.html" class="btn-hero-green">Add Product</a>
          </div>
        </section>

        <section class="grid-3">
          <div class="card kpi-card"><span class="chip">Total products</span><p class="kpi-value">${totalProducts}</p></div>
          <div class="card kpi-card"><span class="chip">Published on shop</span><p class="kpi-value">${publishedCount}</p></div>
          <div class="card kpi-card"><span class="chip">Hidden / Low stock</span><p class="kpi-value">${hiddenCount} / ${lowStockCount}</p></div>
        </section>

        <section class="card">
          <div class="card-head">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span class="chip">All products</span>
              ${
                uiState.prodCategory !== 'All'
                  ? `<button type="button" id="clear-cat-filter" class="filter-pill active">${UI.esc(uiState.prodCategory)} &times;</button>`
                  : `<a href="./products.html" class="view-all" style="margin-left:6px">Browse categories <i data-lucide="arrow-right"></i></a>`
              }
            </div>
            <div class="filter-pills">
              ${['All', 'Published', 'Hidden', 'Out of Stock', 'Low stock']
                .map((tab) => `<button type="button" class="filter-pill ${uiState.prodFilter === tab ? 'active' : ''}" data-pf="${tab}">${tab}</button>`)
                .join('')}
            </div>
          </div>

          <div class="table-scroll">
            <table class="figma-table">
              <thead>
                <tr>
                  <th class="sortable" data-psort="name">PRODUCT ${UI.sortIndicator(uiState.prodSortKey, uiState.prodSortDir, 'name')}</th>
                  <th class="sortable" data-psort="category">CATEGORY ${UI.sortIndicator(uiState.prodSortKey, uiState.prodSortDir, 'category')}</th>
                  <th class="sortable" data-psort="price">PRICE ${UI.sortIndicator(uiState.prodSortKey, uiState.prodSortDir, 'price')}</th>
                  <th class="sortable" data-psort="stock">STOCK ${UI.sortIndicator(uiState.prodSortKey, uiState.prodSortDir, 'stock')}</th>
                  <th>VISIBILITY</th>
                  <th class="text-right">ACTION</th>
                </tr>
              </thead>
              <tbody>
                ${
                  filtered.length === 0
                    ? `<tr><td colspan="6">${UI.emptyStateHTML('No matching products', 'Try clearing filters or add a new product.')}</td></tr>`
                    : filtered
                        .map((p) => {
                          const vis = p.visibilityStatus || (p.showOnWebsite === false ? 'Hidden' : p.stock <= 0 ? 'Out of Stock' : 'Published');
                          const visClass =
                            vis === 'Published'
                              ? 'vis-published'
                              : vis === 'Out of Stock'
                              ? 'vis-out'
                              : 'vis-hidden';
                          const initial = UI.esc((p.name[0] || 'P').toUpperCase());
                          return `
                            <tr>
                              <td>
                                <div class="name-cell">
                                  <span class="initial-badge">${p.image ? `<img src="${UI.esc(UI.mediaUrl(p.image))}" alt="" />` : initial}</span>
                                  <span>${UI.esc(p.name)}</span>
                                </div>
                              </td>
                              <td style="color:var(--ink-muted)">${UI.esc(p.category)}</td>
                              <td class="price-green">${UI.formatPeso(p.price)}</td>
                              <td style="color:var(--primary);font-weight:600">${p.stock}</td>
                              <td>
                                <select class="visibility-select ${visClass}" data-vis-id="${UI.esc(p.id)}" aria-label="Visibility for ${UI.esc(p.name)}">
                                  ${['Published', 'Hidden', 'Out of Stock']
                                    .map((opt) => `<option value="${opt}" ${vis === opt ? 'selected' : ''}>${opt}</option>`)
                                    .join('')}
                                </select>
                              </td>
                              <td class="text-right">
                                <a href="./add-product.html?id=${encodeURIComponent(p.id)}" class="btn-outline-sm">Edit</a>
                              </td>
                            </tr>`;
                        })
                        .join('')
                }
              </tbody>
            </table>
          </div>
          ${UI.paginationHTML(Object.assign({}, uiState.prodPagination, { attr: 'data-prod-page' }))}
        </section>
      </div>
    `;

    const searchInput = root.querySelector('#prod-all-search');
    if (wasSearching && searchInput) {
      searchInput.focus();
      if (selStart !== null && selEnd !== null) searchInput.setSelectionRange(selStart, selEnd);
    }

    searchInput?.addEventListener('input', (e) => {
      uiState.prodSearch = e.target.value;
      uiState.prodPage = 1;
      clearTimeout(uiState.searchTimer);
      uiState.searchTimer = setTimeout(() => renderProductsAll(root, false), 220);
    });

    root.querySelector('#prod-export-csv-btn')?.addEventListener('click', () => {
      const url = products.exportUrl({
        q: uiState.prodSearch.trim(),
        category: uiState.prodCategory,
        filter: uiState.prodFilter,
      });
      window.location.href = url;
      UI.toast('Exporting inventory CSV...');
    });

    root.querySelector('#clear-cat-filter')?.addEventListener('click', () => {
      uiState.prodCategory = 'All';
      uiState.prodPage = 1;
      const url = new URL(window.location.href);
      url.searchParams.delete('category');
      window.history.replaceState({}, '', url.toString());
      renderProductsAll(root, false);
    });

    root.querySelectorAll('[data-pf]').forEach((b) =>
      b.addEventListener('click', () => {
        uiState.prodFilter = b.dataset.pf;
        uiState.prodPage = 1;
        renderProductsAll(root, false);
      })
    );

    root.querySelectorAll('[data-psort]').forEach((th) =>
      th.addEventListener('click', () => {
        const k = th.dataset.psort;
        if (uiState.prodSortKey === k) uiState.prodSortDir = uiState.prodSortDir === 'asc' ? 'desc' : 'asc';
        else {
          uiState.prodSortKey = k;
          uiState.prodSortDir = 'asc';
        }
        uiState.prodPage = 1;
        renderProductsAll(root, false);
      })
    );

    root.querySelectorAll('[data-prod-page]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const nextPage = Number(btn.dataset.prodPage);
        if (!Number.isFinite(nextPage) || nextPage < 1 || nextPage === uiState.prodPage) return;
        uiState.prodPage = nextPage;
        renderProductsAll(root, false);
      })
    );

    // Inline product visibility status update (Published / Hidden / Out of Stock)
    root.querySelectorAll('[data-vis-id]').forEach((select) => {
      select.addEventListener('change', async (e) => {
        const id = select.dataset.visId;
        const visibilityStatus = e.target.value;
        const showOnWebsite = visibilityStatus !== 'Hidden';
        select.disabled = true;
        try {
          const updated = await products.updateVisibility(id, { visibilityStatus, showOnWebsite });
          UI.toast(`Visibility updated to "${updated.visibilityStatus}".`);
          renderProductsAll(root, false);
        } catch (err) {
          UI.toast(err.message || 'Failed to update product visibility.', 'error');
          renderProductsAll(root, false);
        }
      });
    });

    UI.refreshIcons();
  }

  /* -------------------------------------------------------
     Add / Edit Product Page (add-product.html)
     ------------------------------------------------------- */
  /** Renders the Add/Edit Product form with image preview, specs, validation, and create/update/delete actions. */
  async function renderAddProduct(root) {
    const UI = window.NIHAYA.ui;
    const V = window.NIHAYA.validators;
    const { products, categories } = window.NIHAYA.services;
    const editId = new URLSearchParams(window.location.search).get('id');

    root.innerHTML = UI.loadingStateHTML(editId ? 'Loading product details...' : 'Preparing product form...');

    let editing = null;
    let catList = [];
    try {
      catList = await categories.list();
      if (editId) editing = await products.getById(editId);
    } catch (err) {
      root.innerHTML = UI.errorStateHTML(err.message);
      root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderAddProduct(root));
      return;
    }

    let mainImage = editing?.image || '';
    const existingGallery = Array.isArray(editing?.gallery) ? editing.gallery : [];
    const galleryImages = [existingGallery[0] || '', existingGallery[1] || '', existingGallery[2] || ''];
    let featured = editing ? Boolean(editing.featured) : false;
    let visibilityStatus = editing?.visibilityStatus || (editing?.showOnWebsite === false ? 'Hidden' : 'Published');
    let showOnWebsite = editing ? Boolean(editing.showOnWebsite) && visibilityStatus !== 'Hidden' : true;
    const selectedCategory = editing?.category || catList[0]?.name || 'Cellphone';
    const sp = editing?.specs || {};
    const specDraft = Object.assign({}, sp);

    const SPEC_TEMPLATES = {
      cellphone: [
        { key: 'brand', label: 'Brand', placeholder: 'e.g. Samsung' },
        { key: 'model', label: 'Model', placeholder: 'e.g. Galaxy A55 5G' },
        { key: 'ram', label: 'RAM', placeholder: 'e.g. 8 GB' },
        { key: 'storage', label: 'Storage', placeholder: 'e.g. 256 GB' },
        { key: 'display', label: 'Display', placeholder: 'e.g. 6.6-inch Super AMOLED' },
        { key: 'battery', label: 'Battery', placeholder: 'e.g. 5,000 mAh' },
        { key: 'camera', label: 'Camera', placeholder: 'e.g. 50 MP Triple + 32 MP Selfie' },
        { key: 'color', label: 'Color', placeholder: 'e.g. Awesome Navy' },
        { key: 'warranty', label: 'Warranty', placeholder: 'e.g. 1 year official warranty' },
      ],
      laptop: [
        { key: 'brand', label: 'Brand', placeholder: 'e.g. Lenovo' },
        { key: 'model', label: 'Model', placeholder: 'e.g. IdeaPad Slim 3' },
        { key: 'processor', label: 'Processor', placeholder: 'e.g. Intel Core i5-13420H' },
        { key: 'ram', label: 'RAM', placeholder: 'e.g. 16 GB DDR5' },
        { key: 'storage', label: 'Storage', placeholder: 'e.g. 512 GB NVMe SSD' },
        { key: 'display', label: 'Display', placeholder: 'e.g. 15.6-inch FHD IPS' },
        { key: 'graphics', label: 'Graphics', placeholder: 'e.g. Intel UHD / RTX 4050' },
        { key: 'os', label: 'Operating System', placeholder: 'e.g. Windows 11 Home' },
        { key: 'battery', label: 'Battery', placeholder: 'e.g. 47 Wh (up to 8 hrs)' },
        { key: 'warranty', label: 'Warranty', placeholder: 'e.g. 1 year service warranty' },
      ],
      airbuds: [
        { key: 'brand', label: 'Brand', placeholder: 'e.g. Apple / Soundcore' },
        { key: 'model', label: 'Model', placeholder: 'e.g. AirPods Pro 2' },
        { key: 'driver', label: 'Driver Size', placeholder: 'e.g. 11 mm dynamic driver' },
        { key: 'anc', label: 'Noise Cancellation (ANC)', placeholder: 'e.g. Active Noise Cancellation' },
        { key: 'connectivity', label: 'Connectivity', placeholder: 'e.g. Bluetooth 5.3' },
        { key: 'batteryLife', label: 'Battery Life', placeholder: 'e.g. 6 hrs (30 hrs with case)' },
        { key: 'chargingPort', label: 'Charging Port', placeholder: 'e.g. USB-C / Wireless' },
        { key: 'waterResistance', label: 'Water Resistance', placeholder: 'e.g. IPX4 splash resistant' },
        { key: 'color', label: 'Color', placeholder: 'e.g. White' },
        { key: 'warranty', label: 'Warranty', placeholder: 'e.g. 1 month store warranty' },
      ],
      charger: [
        { key: 'brand', label: 'Brand', placeholder: 'e.g. Anker / UGREEN' },
        { key: 'model', label: 'Model', placeholder: 'e.g. Nexode 65W GaN' },
        { key: 'wattage', label: 'Output Wattage', placeholder: 'e.g. 65W Max' },
        { key: 'ports', label: 'Ports', placeholder: 'e.g. 2x USB-C, 1x USB-A' },
        { key: 'protocol', label: 'Fast-Charge Protocol', placeholder: 'e.g. PD 3.0 / PPS / QC 4.0' },
        { key: 'cableIncluded', label: 'Cable Included', placeholder: 'e.g. 1.5m USB-C to USB-C (100W)' },
        { key: 'compatibility', label: 'Compatibility', placeholder: 'e.g. Phones, Tablets, USB-C Laptops' },
        { key: 'color', label: 'Color', placeholder: 'e.g. Space Gray' },
        { key: 'warranty', label: 'Warranty', placeholder: 'e.g. 3 months replacement' },
      ],
      powerbank: [
        { key: 'brand', label: 'Brand', placeholder: 'e.g. Romoss / Anker' },
        { key: 'model', label: 'Model', placeholder: 'e.g. PowerCore 20K' },
        { key: 'capacity', label: 'Capacity (mAh)', placeholder: 'e.g. 20,000 mAh' },
        { key: 'outputWattage', label: 'Output Wattage', placeholder: 'e.g. 22.5W / 30W PD' },
        { key: 'ports', label: 'Output Ports', placeholder: 'e.g. 2x USB-A, 1x USB-C' },
        { key: 'inputPort', label: 'Input Port', placeholder: 'e.g. USB-C 18W Fast Recharge' },
        { key: 'weight', label: 'Weight', placeholder: 'e.g. 350 g' },
        { key: 'color', label: 'Color', placeholder: 'e.g. Matte Black' },
        { key: 'warranty', label: 'Warranty', placeholder: 'e.g. 3 months warranty' },
      ],
      default: [
        { key: 'brand', label: 'Brand', placeholder: 'e.g. Brand name' },
        { key: 'model', label: 'Model', placeholder: 'e.g. Model number' },
        { key: 'compatibility', label: 'Compatibility', placeholder: 'e.g. Universal / iOS & Android' },
        { key: 'material', label: 'Material', placeholder: 'e.g. Aluminum / Silicone' },
        { key: 'dimensions', label: 'Dimensions', placeholder: 'e.g. 120 x 65 x 15 mm' },
        { key: 'weight', label: 'Weight', placeholder: 'e.g. 150 g' },
        { key: 'color', label: 'Color', placeholder: 'e.g. Black' },
        { key: 'warranty', label: 'Warranty', placeholder: 'e.g. 1 month store warranty' },
      ],
    };

    function resolveSpecTemplate(categoryName) {
      const norm = String(categoryName || '').toLowerCase();
      if (norm.includes('phone') || norm.includes('mobile') || norm.includes('tablet')) return SPEC_TEMPLATES.cellphone;
      if (norm.includes('laptop') || norm.includes('notebook') || norm.includes('computer')) return SPEC_TEMPLATES.laptop;
      if (norm.includes('bud') || norm.includes('ear') || norm.includes('headphone') || norm.includes('audio')) return SPEC_TEMPLATES.airbuds;
      if (norm.includes('powerbank') || norm.includes('power bank')) return SPEC_TEMPLATES.powerbank;
      if (norm.includes('charger') || norm.includes('adapter') || norm.includes('cable')) return SPEC_TEMPLATES.charger;
      return SPEC_TEMPLATES.default;
    }

    function formatFallbackSpecLabel(key) {
      return String(key || '')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/\b\w/g, (c) => c.toUpperCase());
    }

    /** Validates and reads an image file (PNG/JPG/WebP up to 5 MB) as a data URL. */
    function readImageFile(file, onLoaded) {
      if (!file) return;
      if (!file.type || !file.type.startsWith('image/')) {
        UI.toast('Please choose a valid PNG or JPG image file.', 'error');
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        UI.toast('Image must be 5 MB or smaller.', 'error');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => onLoaded(String(reader.result));
      reader.readAsDataURL(file);
    }

    root.innerHTML = `
      <div class="page-stack">
        <section class="hero-banner">
          <div>
            <h1>${editing ? 'Edit Product' : 'Add Product'}</h1>
            <p>${editing ? `Update details for ${UI.esc(editing.name)}.` : 'Fill in the details below to add a new product to your shop.'}</p>
          </div>
          <div class="hero-controls">
            <a href="./products.html?view=all" class="btn-white">Back to Products</a>
          </div>
        </section>

        <form id="figma-add-product-form" class="card" novalidate>
          <div class="grid-add-product">
            <div class="page-stack" style="gap:16px">
              <div>
                <label class="field-label">Product Picture *</label>
                <div class="upload-dropzone" id="ap-dropzone"></div>
              </div>

              <div>
                <label class="field-label">Gallery (Optional)</label>
                <div class="gallery-slots" id="ap-gallery-slots"></div>
                <p style="margin:8px 0 0;font-size:11.5px;color:var(--ink-subtle);line-height:1.4">
                  PNG or JPG, up to 5 MB. Click or drop onto any slot to add gallery photos.
                </p>
              </div>

              <div>
                <label class="field-label">Description</label>
                <textarea name="description" rows="2" class="figma-textarea" placeholder="Key features customers should know">${UI.esc(editing?.description || '')}</textarea>
              </div>

              <div>
                <label class="field-label">What's in the box</label>
                <input name="boxContents" class="figma-input" value="${UI.esc(editing?.boxContents || '')}" placeholder="e.g. Phone, 65W charger, USB-C cable" />
              </div>
            </div>

            <div class="page-stack" style="gap:16px">
              <div>
                <label class="field-label">Product Name *</label>
                <input name="name" class="figma-input" value="${UI.esc(editing?.name || '')}" placeholder="e.g. Samsung Galaxy S24" />
              </div>

              <div class="grid-3" style="gap:12px">
                <div>
                  <label class="field-label">Category *</label>
                  <select id="ap-category" name="category" class="figma-select">
                    ${catList
                      .map((c) => `<option value="${UI.esc(c.name)}" ${selectedCategory === c.name ? 'selected' : ''}>${UI.esc(c.name)}</option>`)
                      .join('')}
                  </select>
                </div>
                <div>
                  <label class="field-label">Price (PHP) *</label>
                  <input name="price" type="number" min="0" step="any" class="figma-input" value="${UI.esc(editing?.price ?? '')}" placeholder="\u20B1 0.00" />
                </div>
                <div>
                  <label class="field-label">Stock *</label>
                  <input name="stock" type="number" min="0" step="1" class="figma-input" value="${UI.esc(editing?.stock ?? '')}" placeholder="0" />
                </div>
              </div>

              <div class="visibility-panel">
                <div class="row-between" style="gap:12px">
                  <div>
                    <div style="font-size:13.5px;font-weight:600;color:var(--primary)">Show on Customer Website</div>
                    <div id="ap-visibility-hint" style="font-size:12px;color:var(--ink-subtle);margin-top:2px"></div>
                  </div>
                  <button type="button" id="ap-show-website-toggle" class="toggle-switch ${showOnWebsite ? 'on' : ''}" aria-label="Show on Customer Website">
                    <span class="toggle-knob"></span>
                  </button>
                </div>

                <div style="margin-top:12px">
                  <label class="field-label" for="ap-visibility-status">Visibility Status</label>
                  <select id="ap-visibility-status" name="visibilityStatus" class="figma-select">
                    ${['Published', 'Hidden', 'Out of Stock']
                      .map((opt) => `<option value="${opt}" ${visibilityStatus === opt ? 'selected' : ''}>${opt}</option>`)
                      .join('')}
                  </select>
                </div>
              </div>

              <div class="row-between" style="padding:4px 0;flex-wrap:wrap;gap:8px">
                <span style="font-size:13px;color:var(--ink-muted)">Feature on homepage</span>
                <div style="display:flex;align-items:center;gap:10px">
                  <button type="button" id="ap-featured-toggle" class="toggle-switch ${featured ? 'on' : ''}">
                    <span class="toggle-knob"></span>
                  </button>
                  <span style="font-size:12.5px;color:var(--ink-dark)">Show as featured arrival</span>
                </div>
              </div>

              <div style="border-top:1px solid #e6f0ea;padding-top:14px">
                <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;flex-wrap:wrap">
                  <strong style="font-size:15px;color:var(--primary)">Specifications</strong>
                  <span id="ap-spec-chip" class="chip" style="font-size:11.5px;padding:3px 10px">${UI.esc(selectedCategory)}</span>
                  <span style="font-size:11.5px;color:var(--ink-subtle)">Fields adapt to category</span>
                </div>

                <div id="ap-spec-fields" class="form-grid-2"></div>
              </div>
            </div>
          </div>

          <div class="row-between" style="margin-top:22px;padding-top:16px;border-top:1px solid #e6f0ea;flex-wrap:wrap">
            <span style="font-size:12px;color:var(--ink-subtle)">* Required fields</span>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              ${editing ? `<button type="button" id="ap-delete-btn" class="btn-danger">Delete</button>` : ''}
              <a href="./products.html?view=all" class="btn-outline">Cancel</a>
              <button type="submit" id="ap-save-btn" class="btn-solid">${editing ? 'Save Changes' : 'Save Product'}</button>
            </div>
          </div>
        </form>
      </div>
    `;

    function renderSpecFields(categoryName) {
      const container = document.getElementById('ap-spec-fields');
      const chip = document.getElementById('ap-spec-chip');
      if (chip) chip.textContent = categoryName;
      if (!container) return;

      const template = resolveSpecTemplate(categoryName);
      const renderedKeys = new Set(template.map((f) => f.key));
      const extraExistingFields = Object.entries(sp)
        .filter(([k, v]) => !renderedKeys.has(k) && String(v || '').trim() !== '')
        .map(([k]) => ({ key: k, label: formatFallbackSpecLabel(k), placeholder: '' }));

      const fields = template.concat(extraExistingFields);
      container.innerHTML = fields
        .map(
          (f) => `
          <div>
            <label class="field-label" for="ap-spec-${UI.esc(f.key)}">${UI.esc(f.label)}</label>
            <input
              id="ap-spec-${UI.esc(f.key)}"
              name="spec_${UI.esc(f.key)}"
              data-spec-key="${UI.esc(f.key)}"
              class="figma-input"
              value="${UI.esc(specDraft[f.key] || '')}"
              placeholder="${UI.esc(f.placeholder || '')}"
            />
          </div>`
        )
        .join('');

      container.querySelectorAll('[data-spec-key]').forEach((input) => {
        input.addEventListener('input', (ev) => {
          specDraft[input.dataset.specKey] = ev.target.value;
        });
      });
    }

    renderSpecFields(selectedCategory);

    root.querySelector('#ap-category').addEventListener('change', (e) => {
      renderSpecFields(e.target.value);
    });

    root.querySelector('#ap-featured-toggle').addEventListener('click', (e) => {
      featured = !featured;
      e.currentTarget.classList.toggle('on', featured);
    });

    const showToggleBtn = root.querySelector('#ap-show-website-toggle');
    const visSelectEl = root.querySelector('#ap-visibility-status');
    const visHintEl = root.querySelector('#ap-visibility-hint');

    function syncVisibilityUi() {
      if (showToggleBtn) showToggleBtn.classList.toggle('on', showOnWebsite);
      if (visSelectEl) visSelectEl.value = visibilityStatus;
      if (visHintEl) {
        if (visibilityStatus === 'Hidden') {
          visHintEl.textContent = 'Hidden — saved in admin inventory only, not visible on customer website.';
        } else if (visibilityStatus === 'Out of Stock') {
          visHintEl.textContent = 'Out of Stock — visible on customer website as unavailable for purchase.';
        } else {
          visHintEl.textContent = 'Published — visible and available to customers on the storefront.';
        }
      }
    }

    showToggleBtn?.addEventListener('click', () => {
      showOnWebsite = !showOnWebsite;
      const currentStock = Number(root.querySelector('input[name="stock"]')?.value ?? 1);
      if (!showOnWebsite) {
        visibilityStatus = 'Hidden';
      } else {
        visibilityStatus = currentStock <= 0 ? 'Out of Stock' : 'Published';
      }
      syncVisibilityUi();
    });

    visSelectEl?.addEventListener('change', (e) => {
      visibilityStatus = e.target.value;
      showOnWebsite = visibilityStatus !== 'Hidden';
      syncVisibilityUi();
    });

    syncVisibilityUi();

    /** Renders the main product picture dropzone with upload, drag-and-drop, replace, and remove controls. */
    function renderMainDropzone() {
      const dz = document.getElementById('ap-dropzone');
      if (!dz) return;
      dz.innerHTML = mainImage
        ? `
          <img src="${UI.esc(UI.mediaUrl(mainImage))}" alt="Product preview" style="max-width:100%;max-height:130px;border-radius:12px;object-fit:contain" />
          <div class="upload-preview-actions">
            <label class="btn-solid" style="height:32px;padding:0 16px;font-size:12.5px;cursor:pointer">
              Replace
              <input id="ap-img-input" type="file" accept="image/*" class="hidden" />
            </label>
            <button type="button" id="ap-img-remove" class="btn-outline" style="height:32px;padding:0 14px;font-size:12.5px">Remove</button>
          </div>
        `
        : `
          <i data-lucide="upload" style="width:28px;height:28px;color:var(--primary)"></i>
          <div style="font-weight:500;color:var(--primary)">Drag &amp; drop an image here</div>
          <div style="font-size:12px;color:var(--ink-subtle)">or</div>
          <label class="btn-solid" style="height:36px;padding:0 20px;font-size:13px;cursor:pointer">
            Browse Files
            <input id="ap-img-input" type="file" accept="image/*" class="hidden" />
          </label>
        `;

      document.getElementById('ap-img-input')?.addEventListener('change', (e) => {
        readImageFile(e.target.files?.[0], (url) => {
          mainImage = url;
          renderMainDropzone();
        });
      });

      document.getElementById('ap-img-remove')?.addEventListener('click', () => {
        mainImage = '';
        renderMainDropzone();
      });

      UI.refreshIcons();
    }

    /** Renders the 3 interactive gallery slots with click-to-upload, drag-and-drop, preview, and remove. */
    function renderGallerySlots() {
      const container = document.getElementById('ap-gallery-slots');
      if (!container) return;

      container.innerHTML = galleryImages
        .map((src, idx) =>
          src
            ? `
              <div class="gallery-slot has-image" data-gallery-idx="${idx}" title="Click to replace gallery image ${idx + 1}">
                <img src="${UI.esc(UI.mediaUrl(src))}" alt="Gallery image ${idx + 1}" />
                <button type="button" class="gallery-remove-btn" data-gallery-remove="${idx}" aria-label="Remove gallery image ${idx + 1}">
                  <i data-lucide="x"></i>
                </button>
                <input type="file" accept="image/*" class="hidden" data-gallery-input="${idx}" />
              </div>
            `
            : `
              <div class="gallery-slot" data-gallery-idx="${idx}" title="Click or drop image to add to gallery">
                <i data-lucide="plus"></i>
                <input type="file" accept="image/*" class="hidden" data-gallery-input="${idx}" />
              </div>
            `
        )
        .join('');

      container.querySelectorAll('.gallery-slot').forEach((slot) => {
        const idx = Number(slot.dataset.galleryIdx);
        const fileInput = slot.querySelector(`[data-gallery-input="${idx}"]`);

        slot.addEventListener('click', (e) => {
          if (e.target.closest('[data-gallery-remove]')) return;
          fileInput?.click();
        });

        fileInput?.addEventListener('change', (e) => {
          readImageFile(e.target.files?.[0], (url) => {
            galleryImages[idx] = url;
            renderGallerySlots();
          });
        });

        slot.addEventListener('dragover', (e) => {
          e.preventDefault();
          slot.classList.add('drag-over');
        });
        slot.addEventListener('dragleave', () => slot.classList.remove('drag-over'));
        slot.addEventListener('drop', (e) => {
          e.preventDefault();
          slot.classList.remove('drag-over');
          readImageFile(e.dataTransfer?.files?.[0], (url) => {
            galleryImages[idx] = url;
            renderGallerySlots();
          });
        });
      });

      container.querySelectorAll('[data-gallery-remove]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const idx = Number(btn.dataset.galleryRemove);
          galleryImages[idx] = '';
          renderGallerySlots();
        });
      });

      UI.refreshIcons();
    }

    const dropzoneEl = document.getElementById('ap-dropzone');
    dropzoneEl?.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzoneEl.classList.add('drag-over');
    });
    dropzoneEl?.addEventListener('dragleave', () => dropzoneEl.classList.remove('drag-over'));
    dropzoneEl?.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzoneEl.classList.remove('drag-over');
      readImageFile(e.dataTransfer?.files?.[0], (url) => {
        mainImage = url;
        renderMainDropzone();
      });
    });

    renderMainDropzone();
    renderGallerySlots();

    root.querySelector('#ap-delete-btn')?.addEventListener('click', () => {
      UI.confirmDialog({
        title: `Delete "${editing.name}"?`,
        message: 'This product will be permanently removed from your store catalog.',
        confirmLabel: 'Delete Product',
        danger: true,
        onConfirm: async () => {
          try {
            await products.remove(editing.id);
            UI.toast(`Deleted "${editing.name}".`);
            window.location.href = './products.html?view=all';
          } catch (err) {
            UI.toast(err.message || 'Failed to delete product.', 'error');
          }
        },
      });
    });

    root.querySelector('#figma-add-product-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const fd = new FormData(form);
      const collectedSpecs = {};
      form.querySelectorAll('[data-spec-key]').forEach((input) => {
        const key = input.dataset.specKey;
        const val = String(input.value || '').trim();
        if (key && val) collectedSpecs[key] = val;
      });
      const payload = {
        name: String(fd.get('name') || '').trim(),
        category: fd.get('category'),
        price: fd.get('price'),
        stock: fd.get('stock'),
        featured,
        showOnWebsite,
        visibilityStatus,
        image: mainImage,
        gallery: galleryImages.filter(Boolean),
        description: fd.get('description'),
        boxContents: fd.get('boxContents'),
        specs: collectedSpecs,
      };

      const check = V.validateProduct(payload);
      if (!check.valid) {
        V.showFormErrors(form, check.errors);
        return;
      }
      V.clearFormErrors(form);

      const btn = document.getElementById('ap-save-btn');
      UI.setButtonBusy(btn, true, editing ? 'Saving...' : 'Creating...');
      try {
        if (editing) {
          await products.update(editing.id, payload);
          UI.toast(`Updated "${payload.name}".`);
        } else {
          await products.create(payload);
          UI.toast(`Added "${payload.name}" to your shop.`);
        }
        window.location.href = './products.html?view=all';
      } catch (err) {
        UI.toast(err.message || 'Failed to save product.', 'error');
        UI.setButtonBusy(btn, false);
      }
    });

    UI.refreshIcons();
  }

  window.NIHAYA = window.NIHAYA || {};
  window.NIHAYA.pages = window.NIHAYA.pages || {};
  window.NIHAYA.pages.products = renderProductsCategories;
  window.NIHAYA.pages['products-all'] = renderProductsAll;
  window.NIHAYA.pages['add-product'] = renderAddProduct;
})();


/* =========================================================
   NIHAYA Admin - Customers Page & Figma Customer Overlay
   ========================================================= */

(function () {
  const uiState = {
    search: '',
    filter: 'All',
    inquiryFilter: 'All',
    custSortKey: 'joined',
    custSortDir: 'desc',
    inqSortKey: 'date',
    inqSortDir: 'desc',
    custPage: 1,
    inqPage: 1,
    limit: 10,
    searchTimer: null,
    cachedItems: [],
    cachedSummary: { totalCustomers: 0, newThisMonth: 0, repeatCustomers: 0 },
    custPagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
    cachedInquiries: [],
    cachedInquirySummary: { totalInquiries: 0, unreadCount: 0, resolvedCount: 0 },
    inqPagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
  };

  /** Renders the Customers & Inquiries page with server-side pagination, filtering, and sorting. */
  async function renderCustomers(root, skipFetch = false) {
    const UI = window.NIHAYA.ui;
    const { customers, inquiries } = window.NIHAYA.services;

    if (!skipFetch) {
      if (!root.querySelector('#cust-search-input')) {
        root.innerHTML = UI.loadingStateHTML('Loading customers & inquiries...');
      }
      try {
        const [res, inqRes] = await Promise.all([
          customers.list({
            page: uiState.custPage,
            limit: uiState.limit,
            q: uiState.search.trim(),
            status: uiState.filter,
            sort: uiState.custSortKey,
            dir: uiState.custSortDir,
          }),
          inquiries.list({
            page: uiState.inqPage,
            limit: uiState.limit,
            q: uiState.search.trim(),
            status: uiState.inquiryFilter,
            sort: uiState.inqSortKey,
            dir: uiState.inqSortDir,
          }),
        ]);
        uiState.cachedItems = res.items || [];
        uiState.cachedSummary = res.summary || {
          totalCustomers: uiState.cachedItems.length,
          newThisMonth: 0,
          repeatCustomers: uiState.cachedItems.filter((c) => c.orders >= 2).length,
        };
        uiState.custPagination = res.pagination || {
          page: 1,
          limit: uiState.limit,
          total: uiState.cachedItems.length,
          totalPages: 1,
        };
        uiState.custPage = uiState.custPagination.page;

        uiState.cachedInquiries = inqRes.items || [];
        uiState.cachedInquirySummary = inqRes.summary || {
          totalInquiries: uiState.cachedInquiries.length,
          unreadCount: uiState.cachedInquiries.filter((i) => i.status === 'Unread').length,
          resolvedCount: uiState.cachedInquiries.filter((i) => i.status === 'Resolved').length,
        };
        uiState.inqPagination = inqRes.pagination || {
          page: 1,
          limit: uiState.limit,
          total: uiState.cachedInquiries.length,
          totalPages: 1,
        };
        uiState.inqPage = uiState.inqPagination.page;
      } catch (err) {
        root.innerHTML = UI.errorStateHTML(err.message);
        root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderCustomers(root));
        return;
      }
    }

    const filtered = uiState.cachedItems;
    const filteredInquiries = uiState.cachedInquiries;
    const { totalCustomers, newThisMonth, repeatCustomers } = uiState.cachedSummary;
    const { unreadCount } = uiState.cachedInquirySummary;
    const activeEl = document.activeElement;
    const wasSearching = activeEl && activeEl.id === 'cust-search-input';
    const selStart = wasSearching ? activeEl.selectionStart : null;
    const selEnd = wasSearching ? activeEl.selectionEnd : null;

    root.innerHTML = `
      <div class="page-stack">
        <section class="hero-banner">
          <div>
            <h1>Customers</h1>
            <p>${totalCustomers.toLocaleString()} customers &middot; ${newThisMonth} joined this month</p>
          </div>
          <div class="hero-controls">
            <div class="hero-search">
              <i data-lucide="search"></i>
              <input id="cust-search-input" type="text" value="${UI.esc(uiState.search)}" placeholder="Search customers or inquiries" />
            </div>
          </div>
        </section>

        <section class="grid-3">
          <div class="card kpi-card"><span class="chip">Total Customers</span><p class="kpi-value">${totalCustomers.toLocaleString()}</p></div>
          <div class="card kpi-card"><span class="chip">New This Month</span><p class="kpi-value">${newThisMonth}</p></div>
          <div class="card kpi-card"><span class="chip">Repeat customers</span><p class="kpi-value">${repeatCustomers}</p></div>
        </section>

        <section class="card">
          <div class="card-head">
            <span class="chip">All customers</span>
            <div class="filter-pills">
              ${['All', 'Active', 'New', 'Inactive']
                .map((tab) => `<button type="button" class="filter-pill ${uiState.filter === tab ? 'active' : ''}" data-cf="${tab}">${tab}</button>`)
                .join('')}
            </div>
          </div>

          <div class="table-scroll">
            <table class="figma-table">
              <thead>
                <tr>
                  <th class="sortable" data-csort="name">CUSTOMER ${UI.sortIndicator(uiState.custSortKey, uiState.custSortDir, 'name')}</th>
                  <th class="sortable" data-csort="email">EMAIL ${UI.sortIndicator(uiState.custSortKey, uiState.custSortDir, 'email')}</th>
                  <th class="sortable" data-csort="orders">ORDERS ${UI.sortIndicator(uiState.custSortKey, uiState.custSortDir, 'orders')}</th>
                  <th class="sortable" data-csort="spent">TOTAL SPENT ${UI.sortIndicator(uiState.custSortKey, uiState.custSortDir, 'spent')}</th>
                  <th>STATUS</th>
                  <th class="text-right">ACTION</th>
                </tr>
              </thead>
              <tbody>
                ${
                  filtered.length === 0
                    ? `<tr><td colspan="6">${UI.emptyStateHTML('No customers match your search', 'Try a different search or status filter.')}</td></tr>`
                    : filtered
                        .map(
                          (c) => `
                          <tr>
                            <td>
                              <div class="name-cell">
                                <span class="initial-badge">${UI.esc((c.name[0] || 'C').toUpperCase())}</span>
                                <span>${UI.esc(c.name)}</span>
                              </div>
                            </td>
                            <td style="color:var(--ink-muted)">${UI.esc(c.email)}</td>
                            <td>${c.orders}</td>
                            <td class="price-green">${UI.formatPeso(c.totalSpent)}</td>
                            <td>${UI.statusPill(c.status)}</td>
                            <td class="text-right">
                              <button type="button" class="btn-outline-sm" data-view-cust="${UI.esc(c.id)}">View</button>
                            </td>
                          </tr>`
                        )
                        .join('')
                }
              </tbody>
            </table>
          </div>
          ${UI.paginationHTML(Object.assign({}, uiState.custPagination, { attr: 'data-cust-page' }))}
        </section>

        <section class="card">
          <div class="card-head">
            <span class="chip">Customer inquiries${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}</span>
            <div class="filter-pills">
              ${['All', 'Unread', 'Read', 'Resolved']
                .map((tab) => `<button type="button" class="filter-pill ${uiState.inquiryFilter === tab ? 'active' : ''}" data-iqf="${tab}">${tab}</button>`)
                .join('')}
            </div>
          </div>

          <div class="table-scroll">
            <table class="figma-table">
              <thead>
                <tr>
                  <th class="sortable" data-iqsort="name">SENDER ${UI.sortIndicator(uiState.inqSortKey, uiState.inqSortDir, 'name')}</th>
                  <th>EMAIL</th>
                  <th>MESSAGE</th>
                  <th class="sortable" data-iqsort="date">DATE ${UI.sortIndicator(uiState.inqSortKey, uiState.inqSortDir, 'date')}</th>
                  <th class="sortable" data-iqsort="status">STATUS ${UI.sortIndicator(uiState.inqSortKey, uiState.inqSortDir, 'status')}</th>
                  <th class="text-right">ACTION</th>
                </tr>
              </thead>
              <tbody>
                ${
                  filteredInquiries.length === 0
                    ? `<tr><td colspan="6">${UI.emptyStateHTML('No customer inquiries yet', 'Messages sent from the Contact Us page will appear here.')}</td></tr>`
                    : filteredInquiries
                        .map((inq) => {
                          const preview =
                            inq.message.length > 68 ? inq.message.slice(0, 68) + '…' : inq.message;
                          return `
                          <tr>
                            <td>
                              <div class="name-cell">
                                <span class="initial-badge">${UI.esc((inq.name[0] || 'M').toUpperCase())}</span>
                                <span>${UI.esc(inq.name)}</span>
                              </div>
                            </td>
                            <td style="color:var(--ink-muted)">${UI.esc(inq.email)}</td>
                            <td style="color:var(--ink-muted);max-width:280px">${UI.esc(preview)}</td>
                            <td style="color:var(--ink-subtle)">${UI.esc(inq.date)}</td>
                            <td>${UI.statusPill(inq.status)}</td>
                            <td class="text-right">
                              <button type="button" class="btn-outline-sm" data-view-inq="${UI.esc(inq.id)}">View</button>
                            </td>
                          </tr>`;
                        })
                        .join('')
                }
              </tbody>
            </table>
          </div>
          ${UI.paginationHTML(Object.assign({}, uiState.inqPagination, { attr: 'data-inq-page' }))}
        </section>
      </div>
    `;

    const searchInput = root.querySelector('#cust-search-input');
    if (wasSearching && searchInput) {
      searchInput.focus();
      if (selStart !== null && selEnd !== null) searchInput.setSelectionRange(selStart, selEnd);
    }

    searchInput?.addEventListener('input', (e) => {
      uiState.search = e.target.value;
      uiState.custPage = 1;
      uiState.inqPage = 1;
      clearTimeout(uiState.searchTimer);
      uiState.searchTimer = setTimeout(() => renderCustomers(root, false), 220);
    });

    root.querySelectorAll('[data-cf]').forEach((b) =>
      b.addEventListener('click', () => {
        uiState.filter = b.dataset.cf;
        uiState.custPage = 1;
        renderCustomers(root, false);
      })
    );

    root.querySelectorAll('[data-iqf]').forEach((b) =>
      b.addEventListener('click', () => {
        uiState.inquiryFilter = b.dataset.iqf;
        uiState.inqPage = 1;
        renderCustomers(root, false);
      })
    );

    root.querySelectorAll('[data-csort]').forEach((th) =>
      th.addEventListener('click', () => {
        const k = th.dataset.csort;
        if (uiState.custSortKey === k) uiState.custSortDir = uiState.custSortDir === 'asc' ? 'desc' : 'asc';
        else {
          uiState.custSortKey = k;
          uiState.custSortDir = k === 'orders' || k === 'spent' ? 'desc' : 'asc';
        }
        uiState.custPage = 1;
        renderCustomers(root, false);
      })
    );

    root.querySelectorAll('[data-iqsort]').forEach((th) =>
      th.addEventListener('click', () => {
        const k = th.dataset.iqsort;
        if (uiState.inqSortKey === k) uiState.inqSortDir = uiState.inqSortDir === 'asc' ? 'desc' : 'asc';
        else {
          uiState.inqSortKey = k;
          uiState.inqSortDir = k === 'date' ? 'desc' : 'asc';
        }
        uiState.inqPage = 1;
        renderCustomers(root, false);
      })
    );

    root.querySelectorAll('[data-cust-page]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const nextPage = Number(btn.dataset.custPage);
        if (!Number.isFinite(nextPage) || nextPage < 1 || nextPage === uiState.custPage) return;
        uiState.custPage = nextPage;
        renderCustomers(root, false);
      })
    );

    root.querySelectorAll('[data-inq-page]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const nextPage = Number(btn.dataset.inqPage);
        if (!Number.isFinite(nextPage) || nextPage < 1 || nextPage === uiState.inqPage) return;
        uiState.inqPage = nextPage;
        renderCustomers(root, false);
      })
    );

    root.querySelectorAll('[data-view-cust]').forEach((b) =>
      b.addEventListener('click', () => openCustomerModal(b.dataset.viewCust))
    );

    root.querySelectorAll('[data-view-inq]').forEach((b) =>
      b.addEventListener('click', () => {
        const inq = uiState.cachedInquiries.find((x) => x.id === b.dataset.viewInq);
        if (inq) openInquiryModal(inq, root);
      })
    );

    UI.refreshIcons();
  }

  /** Opens the Inquiry Details overlay with full message, status controls, reply link, and delete action. */
  async function openInquiryModal(inq, root, { autoMarkRead = true } = {}) {
    const UI = window.NIHAYA.ui;
    const { inquiries } = window.NIHAYA.services;

    let current = Object.assign({}, inq);

    // Automatically mark Unread inquiries as Read when first opened from the list (never when manually set to Unread)
    if (autoMarkRead && current.status === 'Unread') {
      try {
        current = await inquiries.updateStatus(current.id, 'Read');
        const idx = uiState.cachedInquiries.findIndex((x) => x.id === current.id);
        if (idx !== -1) uiState.cachedInquiries[idx] = current;
        uiState.cachedInquirySummary.unreadCount = uiState.cachedInquiries.filter((x) => x.status === 'Unread').length;
        renderCustomers(root, true);
      } catch {
        // Proceed showing modal even if background status update fails
      }
    }

    const defaultSubject = `Re: Your inquiry to NIHAYA (#${current.id})`;
    const mailSubject = encodeURIComponent(defaultSubject);
    const mailToAddr = encodeURIComponent(String(current.email || '').trim());

    UI.openModal({
      title: `Inquiry from ${current.name}`,
      size: 'figma-customer',
      bodyHTML: `
        <div class="figma-cust-modal">
          <div class="figma-modal-head">
            <div>
              <h2 class="figma-cust-name">${UI.esc(current.name)}</h2>
              <p class="figma-cust-email">${UI.esc(current.email)} &middot; ${UI.esc(current.date)}</p>
            </div>
            <button type="button" class="modal-close" data-modal-close aria-label="Close inquiry details">
              <i data-lucide="x"></i>
            </button>
          </div>

          <div class="figma-cust-details">
            <div class="figma-cust-row">
              <span class="figma-cust-label">Inquiry ID</span>
              <span class="figma-cust-val">#${UI.esc(current.id)}</span>
            </div>
            <div class="figma-cust-row">
              <span class="figma-cust-label">Status</span>
              ${UI.statusPill(current.status)}
            </div>
            <div style="margin-top:12px;padding:12px 14px;background:var(--surface,#f4f8f5);border-radius:10px;font-size:13.5px;line-height:1.55;color:var(--ink-dark);white-space:pre-wrap">${UI.esc(current.message)}</div>
          </div>

          <div class="figma-order-status-field" style="margin-top:14px">
            <label class="figma-order-status-label" for="inq-status-select">UPDATE STATUS</label>
            <select id="inq-status-select" class="figma-order-select">
              ${['Unread', 'Read', 'Resolved']
                .map((st) => `<option value="${st}" ${current.status === st ? 'selected' : ''}>${st}</option>`)
                .join('')}
            </select>
          </div>

          <form id="inq-reply-form" novalidate style="display:none;margin-top:14px;padding:14px;border:1px solid var(--border,#dce7e0);border-radius:12px;background:var(--surface,#f8fbf9)">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px">
              <span class="figma-order-status-label" style="margin:0">REPLY TO ${UI.esc(current.email)}</span>
              <a href="mailto:${mailToAddr}?subject=${mailSubject}" style="font-size:12px;color:var(--primary,#0f6b36);text-decoration:underline">Open Mail App</a>
            </div>
            <div style="margin-bottom:10px">
              <label for="inq-reply-subject" style="display:block;font-size:12px;font-weight:600;color:var(--ink-muted);margin-bottom:4px">Subject</label>
              <input id="inq-reply-subject" type="text" maxlength="180" value="${UI.esc(defaultSubject)}" required style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid var(--border,#d5e2da);border-radius:8px;font-size:13.5px;background:#fff;color:var(--ink-dark)" />
            </div>
            <div style="margin-bottom:10px">
              <label for="inq-reply-message" style="display:block;font-size:12px;font-weight:600;color:var(--ink-muted);margin-bottom:4px">Message</label>
              <textarea id="inq-reply-message" rows="4" maxlength="4000" required placeholder="Type your reply to ${UI.esc(current.name)}..." style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid var(--border,#d5e2da);border-radius:8px;font-size:13.5px;line-height:1.5;resize:vertical;background:#fff;color:var(--ink-dark);font-family:inherit"></textarea>
            </div>
            <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--ink-muted);margin-bottom:10px;cursor:pointer">
              <input id="inq-reply-resolve" type="checkbox" checked />
              <span>Mark inquiry as Resolved after sending</span>
            </label>
            <div id="inq-reply-error" style="display:none;margin-bottom:10px;padding:8px 10px;border-radius:8px;background:#fef2f2;color:#b91c1c;font-size:12.5px;border:1px solid #fecaca"></div>
            <div style="display:flex;justify-content:flex-end;gap:8px">
              <button type="button" id="inq-reply-cancel" class="btn-outline">Cancel</button>
              <button type="submit" id="inq-reply-send" class="btn-solid">Send Email Reply</button>
            </div>
          </form>

          <div class="figma-cust-actions" style="flex-wrap:wrap">
            <button type="button" id="inq-delete-btn" class="btn-danger-outline" style="margin-right:auto">Delete</button>
            <button type="button" id="inq-reply-toggle" class="btn-outline">Reply via Email</button>
            <button type="button" class="btn-solid" data-modal-close>Close</button>
          </div>
        </div>
      `,
    });

    const replyForm = document.getElementById('inq-reply-form');
    const replyToggleBtn = document.getElementById('inq-reply-toggle');
    const replyCancelBtn = document.getElementById('inq-reply-cancel');
    const replySendBtn = document.getElementById('inq-reply-send');
    const replySubjectEl = document.getElementById('inq-reply-subject');
    const replyMessageEl = document.getElementById('inq-reply-message');
    const replyResolveEl = document.getElementById('inq-reply-resolve');
    const replyErrorEl = document.getElementById('inq-reply-error');

    const showReplyError = (msg) => {
      if (!replyErrorEl) return;
      replyErrorEl.textContent = msg || '';
      replyErrorEl.style.display = msg ? 'block' : 'none';
    };

    replyToggleBtn?.addEventListener('click', () => {
      if (!replyForm) return;
      const isHidden = replyForm.style.display === 'none';
      replyForm.style.display = isHidden ? 'block' : 'none';
      showReplyError('');
      if (isHidden) {
        replyMessageEl?.focus();
      }
    });

    replyCancelBtn?.addEventListener('click', () => {
      if (replyForm) replyForm.style.display = 'none';
      showReplyError('');
    });

    replyForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      showReplyError('');
      const subject = String(replySubjectEl?.value || '').trim();
      const message = String(replyMessageEl?.value || '').trim();
      const markResolved = Boolean(replyResolveEl?.checked);

      if (!subject || subject.length < 2) {
        showReplyError('Please enter an email subject.');
        replySubjectEl?.focus();
        return;
      }
      if (!message || message.length < 2) {
        showReplyError('Please enter your reply message.');
        replyMessageEl?.focus();
        return;
      }

      if (replySendBtn) {
        replySendBtn.disabled = true;
        replySendBtn.textContent = 'Sending...';
      }

      try {
        const result = await inquiries.reply(current.id, { subject, message, markResolved });
        const modeNote = result?.delivered
          ? `Reply sent to ${result.to || current.email}.`
          : `Reply logged in server console preview (SMTP not configured).`;
        UI.toast(modeNote);
        await renderCustomers(root, false);
        openInquiryModal(result?.inquiry || current, root, { autoMarkRead: false });
      } catch (err) {
        const errMsg = err?.message || 'Failed to send email reply.';
        showReplyError(errMsg);
        UI.toast(errMsg, 'error');
        if (replySendBtn) {
          replySendBtn.disabled = false;
          replySendBtn.textContent = 'Send Email Reply';
        }
      }
    });

    const statusSelect = document.getElementById('inq-status-select');
    statusSelect?.addEventListener('change', async (e) => {
      const nextStatus = e.target.value;
      statusSelect.disabled = true;
      try {
        const updated = await inquiries.updateStatus(current.id, nextStatus);
        UI.toast(`Inquiry #${current.id} marked as ${updated.status}.`);
        await renderCustomers(root, false);
        openInquiryModal(updated, root, { autoMarkRead: false });
      } catch (err) {
        statusSelect.value = current.status;
        statusSelect.disabled = false;
        UI.toast(err.message || 'Failed to update inquiry status.', 'error');
      }
    });

    document.getElementById('inq-delete-btn')?.addEventListener('click', () => {
      UI.confirmDialog({
        title: `Delete inquiry from ${current.name}?`,
        message: 'This customer message will be permanently removed.',
        confirmLabel: 'Delete',
        danger: true,
        onConfirm: async () => {
          try {
            await inquiries.remove(current.id);
            UI.closeModal();
            UI.toast('Inquiry deleted.');
            renderCustomers(root, false);
          } catch (err) {
            UI.toast(err.message || 'Failed to delete inquiry.', 'error');
          }
        },
      });
    });
  }

  /** Opens the Figma Customer Details overlay showing contact info, address, totals, and a View Orders button. */
  async function openCustomerModal(custId) {
    const UI = window.NIHAYA.ui;
    const { customers } = window.NIHAYA.services;

    UI.openModal({
      title: 'Customer',
      size: 'figma-customer',
      bodyHTML: UI.loadingStateHTML('Loading customer details...'),
    });

    try {
      const { customer: c, orders: custOrders } = await customers.getById(custId);
      const latestOrder = custOrders[0]
        ? `#${custOrders[0].id} &middot; ${UI.esc(custOrders[0].date)}`
        : UI.esc(c.lastOrder || 'No orders yet');
      const firstName = c.name.split(' ')[0] || c.name;

      UI.openModal({
        title: c.name,
        size: 'figma-customer',
        bodyHTML: `
          <div class="figma-cust-modal">
            <h2 class="figma-cust-name">${UI.esc(c.name)}</h2>
            <p class="figma-cust-email">${UI.esc(c.email)}</p>

            <div class="figma-cust-details">
              <div class="figma-cust-row">
                <span class="figma-cust-label">Status</span>
                ${UI.statusPill(c.status)}
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Mobile</span>
                <span class="figma-cust-val">${UI.esc(c.phone)}</span>
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Delivery address</span>
                <span class="figma-cust-val">${UI.esc(c.address || 'Not provided')}</span>
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Total orders</span>
                <span class="figma-cust-val">${c.orders}</span>
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Total spent</span>
                <span class="figma-cust-val">${UI.formatPeso(c.totalSpent)}</span>
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Last order</span>
                <span class="figma-cust-val">${latestOrder}</span>
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Member since</span>
                <span class="figma-cust-val">${UI.esc(c.joined)}</span>
              </div>
            </div>

            <div class="figma-cust-actions">
              <button type="button" class="btn-outline" data-modal-close>Close</button>
              <a href="./orders.html?search=${encodeURIComponent(firstName)}" class="btn-solid">View Orders</a>
            </div>
          </div>
        `,
      });
    } catch (err) {
      UI.closeModal();
      UI.toast(err.message || 'Failed to load customer details.', 'error');
    }
  }

  window.NIHAYA = window.NIHAYA || {};
  window.NIHAYA.pages = window.NIHAYA.pages || {};
  window.NIHAYA.pages.customers = renderCustomers;
})();


/* =========================================================
   NIHAYA Admin - Marketing & Homepage Banner Page
   ========================================================= */

(function () {
  let cachedPromos = [];
  let cachedBanner = null;

  /** Renders the Marketing page with active promotions, promotions table, and live Homepage Banner controls. */
  async function renderMarketing(root) {
    const UI = window.NIHAYA.ui;
    const { marketing } = window.NIHAYA.services;

    root.innerHTML = UI.loadingStateHTML('Loading promotions and banner...');

    try {
      const data = await marketing.getOverview();
      cachedPromos = data.promotions || [];
      cachedBanner = data.banner;
    } catch (err) {
      root.innerHTML = UI.errorStateHTML(err.message);
      root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderMarketing(root));
      return;
    }

    const activePromos = cachedPromos.filter((p) => p.status === 'Active');
    const activeUpcoming = cachedPromos.filter((p) => p.status === 'Active' || p.status === 'Scheduled');
    const b = cachedBanner;

    root.innerHTML = `
      <div class="page-stack">
        <section class="hero-banner">
          <div>
            <h1>Marketing</h1>
            <p>Manage your promotions and the homepage banner.</p>
          </div>
        </section>

        <section class="grid-3">
          <div class="card kpi-card"><span class="chip">Active promos</span><p class="kpi-value">${activePromos.length}</p></div>
          <div class="card kpi-card"><span class="chip">Total promos</span><p class="kpi-value">${cachedPromos.length}</p></div>
          <div class="card kpi-card"><span class="chip">Banner status</span><p class="kpi-value">${b.active ? 'Active' : 'Paused'}</p></div>
        </section>

        <section class="grid-marketing">
          <div class="page-stack" style="gap:20px">
            <div class="card">
              <div class="card-head"><span class="chip">Active & upcoming</span></div>
              <div class="page-stack" style="gap:10px">
                ${
                  activeUpcoming.length === 0
                    ? UI.emptyStateHTML('No active promotions', 'Create a promotion to feature here.')
                    : activeUpcoming
                        .map(
                          (p) => `
                          <div class="promo-row">
                            <div>
                              <div style="font-size:14px;font-weight:600;color:var(--primary)">${UI.esc(p.name)}: ${UI.esc(p.subtitle)}</div>
                              <div style="font-size:12px;color:var(--ink-muted);margin-top:2px">${UI.esc(p.period)} &middot; ${UI.esc(p.scope)}</div>
                            </div>
                            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                              <span class="promo-code-chip">${UI.esc(p.code)}</span>
                              ${UI.statusPill(p.status)}
                              <button type="button" class="btn-outline-sm" data-edit-promo="${UI.esc(p.id)}">Edit</button>
                            </div>
                          </div>`
                        )
                        .join('')
                }
              </div>
            </div>

            <div class="card">
              <div class="card-head"><span class="chip">All promotions</span></div>
              <div class="table-scroll">
                <table class="figma-table">
                  <thead>
                    <tr>
                      <th>PROMOTION</th>
                      <th>DISCOUNT</th>
                      <th>PERIOD</th>
                      <th>STATUS</th>
                      <th class="text-right">ACTION</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${
                      cachedPromos.length === 0
                        ? `<tr><td colspan="5">${UI.emptyStateHTML('No promotions yet', 'Click Create Promotion to add one.')}</td></tr>`
                        : cachedPromos
                            .map(
                              (p) => `
                              <tr>
                                <td><strong>${UI.esc(p.name)}</strong></td>
                                <td class="price-green">${UI.esc(p.discount)}</td>
                                <td style="color:var(--ink-muted)">${UI.esc(p.period)}</td>
                                <td>${UI.statusPill(p.status)}</td>
                                <td class="text-right">
                                  <button type="button" class="btn-outline-sm" data-edit-promo="${UI.esc(p.id)}">Edit</button>
                                </td>
                              </tr>`
                            )
                            .join('')
                    }
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-head"><span class="chip">Homepage banner</span></div>

            <div class="banner-preview-box">
              <h3>${UI.esc(b.title)}</h3>
              <p>${UI.esc(b.subtitle)}</p>
              <span class="btn-white" style="height:30px;padding:0 16px;font-size:12px">${UI.esc(b.cta)}</span>
            </div>

            <div class="clean-list" style="margin-bottom:18px">
              <div class="row-between">
                <span style="font-size:13px;color:var(--ink-muted)">Banner status</span>
                <div style="display:flex;align-items:center;gap:8px">
                  <button type="button" id="mkt-banner-toggle" class="toggle-switch ${b.active ? 'on' : ''}">
                    <span class="toggle-knob"></span>
                  </button>
                  <strong style="font-size:13px;color:var(--primary)">${b.active ? 'Active' : 'Paused'}</strong>
                </div>
              </div>
              <div class="row-between"><span style="font-size:13px;color:var(--ink-muted)">Schedule</span><strong style="font-size:13px">${UI.esc(b.schedule)}</strong></div>
              <div class="row-between"><span style="font-size:13px;color:var(--ink-muted)">Impressions</span><strong style="font-size:13px;color:var(--primary)">${b.impressions.toLocaleString()}</strong></div>
              <div class="row-between"><span style="font-size:13px;color:var(--ink-muted)">Clicks</span><strong style="font-size:13px;color:var(--primary)">${b.clicks.toLocaleString()}</strong></div>
              <div class="row-between"><span style="font-size:13px;color:var(--ink-muted)">Click rate</span><strong style="font-size:13px;color:var(--primary)">${UI.esc(b.clickRate)}</strong></div>
            </div>

            <div class="page-stack" style="gap:10px">
              <button type="button" id="mkt-create-promo-btn" class="btn-solid btn-full">Create Promotion</button>
              <button type="button" id="mkt-edit-banner-btn" class="btn-outline btn-full">Edit Banner</button>
            </div>
          </div>
        </section>
      </div>
    `;

    root.querySelector('#mkt-banner-toggle').addEventListener('click', async () => {
      try {
        await marketing.updateBanner({ active: !b.active });
        UI.toast(`Homepage banner ${!b.active ? 'activated' : 'paused'}.`);
        renderMarketing(root);
      } catch (err) {
        UI.toast(err.message || 'Failed to update banner.', 'error');
      }
    });

    root.querySelector('#mkt-create-promo-btn').addEventListener('click', () => openPromoModal(null, root));
    root.querySelector('#mkt-edit-banner-btn').addEventListener('click', () => openBannerModal(root));
    root.querySelectorAll('[data-edit-promo]').forEach((btn) =>
      btn.addEventListener('click', () => openPromoModal(btn.dataset.editPromo, root))
    );

    UI.refreshIcons();
  }

  function openPromoModal(promoId, root) {
    const UI = window.NIHAYA.ui;
    const V = window.NIHAYA.validators;
    const { marketing } = window.NIHAYA.services;
    const existing = promoId ? cachedPromos.find((p) => p.id === promoId) : null;

    UI.openModal({
      title: existing ? `Edit Promotion - ${existing.name}` : 'New Promotion',
      bodyHTML: `
        <form id="promo-form" class="page-stack" style="gap:14px" novalidate>
          <div class="form-grid-2">
            <div><label class="field-label">Promotion Name *</label><input name="name" class="figma-input" value="${UI.esc(existing?.name || '')}" placeholder="e.g. Holiday Sale" /></div>
            <div><label class="field-label">Coupon Code *</label><input name="code" class="figma-input" style="text-transform:uppercase" value="${UI.esc(existing?.code || '')}" placeholder="HOLIDAY20" /></div>
          </div>
          <div class="form-grid-2">
            <div><label class="field-label">Discount *</label><input name="discount" class="figma-input" value="${UI.esc(existing?.discount || '')}" placeholder="20% off" /></div>
            <div><label class="field-label">Period *</label><input name="period" class="figma-input" value="${UI.esc(existing?.period || 'Nov 1 - Dec 31')}" /></div>
          </div>
          <div class="form-grid-2">
            <div><label class="field-label">Short Headline</label><input name="subtitle" class="figma-input" value="${UI.esc(existing?.subtitle || '')}" placeholder="20% off chargers" /></div>
            <div><label class="field-label">Applies To</label><input name="scope" class="figma-input" value="${UI.esc(existing?.scope || 'all products')}" /></div>
          </div>
          <div>
            <label class="field-label">Status</label>
            <select name="status" class="figma-select">
              ${['Active', 'Scheduled', 'Ended']
                .map((s) => `<option value="${s}" ${(existing?.status || 'Active') === s ? 'selected' : ''}>${s}</option>`)
                .join('')}
            </select>
          </div>
        </form>
      `,
      footerHTML: `
        ${existing ? `<button type="button" id="del-promo-btn" class="btn-danger" style="margin-right:auto">Delete</button>` : ''}
        <button type="button" class="btn-outline" data-modal-close>Cancel</button>
        <button type="submit" id="promo-submit-btn" form="promo-form" class="btn-solid">${existing ? 'Save Changes' : 'Create Promotion'}</button>
      `,
    });

    document.getElementById('del-promo-btn')?.addEventListener('click', () => {
      UI.confirmDialog({
        title: `Delete "${existing.name}"?`,
        message: 'This promotion and its coupon code will be removed.',
        confirmLabel: 'Delete',
        danger: true,
        onConfirm: async () => {
          try {
            await marketing.deletePromotion(existing.id);
            UI.closeModal();
            UI.toast(`Deleted promotion "${existing.name}".`);
            renderMarketing(root);
          } catch (err) {
            UI.toast(err.message || 'Failed to delete promotion.', 'error');
          }
        },
      });
    });

    document.getElementById('promo-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const fd = new FormData(form);
      const payload = {
        name: String(fd.get('name') || '').trim(),
        code: String(fd.get('code') || '').trim().toUpperCase(),
        discount: String(fd.get('discount') || '').trim(),
        period: String(fd.get('period') || '').trim(),
        subtitle: String(fd.get('subtitle') || fd.get('discount') || '').trim(),
        scope: String(fd.get('scope') || 'all products').trim(),
        status: fd.get('status'),
      };

      const check = V.validatePromotion(payload);
      if (!check.valid) {
        V.showFormErrors(form, check.errors);
        return;
      }
      V.clearFormErrors(form);

      const btn = document.getElementById('promo-submit-btn');
      UI.setButtonBusy(btn, true);
      try {
        if (existing) {
          await marketing.updatePromotion(existing.id, payload);
          UI.toast('Promotion updated.');
        } else {
          await marketing.createPromotion(payload);
          UI.toast(`Promotion "${payload.name}" created.`);
        }
        UI.closeModal();
        renderMarketing(root);
      } catch (err) {
        UI.toast(err.message || 'Failed to save promotion.', 'error');
        UI.setButtonBusy(btn, false);
      }
    });
  }

  function openBannerModal(root) {
    const UI = window.NIHAYA.ui;
    const V = window.NIHAYA.validators;
    const { marketing } = window.NIHAYA.services;
    const b = cachedBanner;

    UI.openModal({
      title: 'Edit Banner',
      subtitle: 'Update the live storefront hero banner preview.',
      size: 'sm',
      bodyHTML: `
        <form id="banner-form" class="page-stack" style="gap:14px" novalidate>
          <div><label class="field-label">Headline *</label><input name="title" class="figma-input" value="${UI.esc(b.title)}" /></div>
          <div><label class="field-label">Subheadline *</label><input name="subtitle" class="figma-input" value="${UI.esc(b.subtitle)}" /></div>
          <div><label class="field-label">Button Label *</label><input name="cta" class="figma-input" value="${UI.esc(b.cta)}" /></div>
          <div><label class="field-label">Schedule *</label><input name="schedule" class="figma-input" value="${UI.esc(b.schedule)}" /></div>
        </form>
      `,
      footerHTML: `
        <button type="button" class="btn-outline" data-modal-close>Cancel</button>
        <button type="submit" id="banner-submit-btn" form="banner-form" class="btn-solid">Save Banner</button>
      `,
    });

    document.getElementById('banner-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const fd = new FormData(form);
      const payload = {
        title: String(fd.get('title') || '').trim(),
        subtitle: String(fd.get('subtitle') || '').trim(),
        cta: String(fd.get('cta') || '').trim(),
        schedule: String(fd.get('schedule') || '').trim(),
      };
      const check = V.validateBanner(payload);
      if (!check.valid) {
        V.showFormErrors(form, check.errors);
        return;
      }
      V.clearFormErrors(form);

      const btn = document.getElementById('banner-submit-btn');
      UI.setButtonBusy(btn, true);
      try {
        await marketing.updateBanner(payload);
        UI.closeModal();
        UI.toast('Homepage banner updated.');
        renderMarketing(root);
      } catch (err) {
        UI.toast(err.message || 'Failed to update banner.', 'error');
        UI.setButtonBusy(btn, false);
      }
    });
  }

  window.NIHAYA = window.NIHAYA || {};
  window.NIHAYA.pages = window.NIHAYA.pages || {};
  window.NIHAYA.pages.marketing = renderMarketing;
})();


/* =========================================================
   NIHAYA Admin - Orders Page & Figma Order Details Overlay
   ========================================================= */

(function () {
  const uiState = {
    search: '',
    filter: 'All',
    paymentFilter: 'All',
    sortKey: 'date',
    sortDir: 'desc',
    page: 1,
    limit: 10,
    searchTimer: null,
    urlSearchApplied: false,
    cachedItems: [],
    cachedSummary: {
      totalOrders: 0,
      pendingCount: 0,
      processingCount: 0,
      deliveredCount: 0,
      paidCount: 0,
      paymentPendingCount: 0,
    },
    pagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
  };

  /** Builds a readable item summary string from either `o.items` array or `o.item`. */
  function formatOrderItemsSummary(o) {
    if (Array.isArray(o?.items) && o.items.length > 0) {
      const first = o.items[0];
      const qty = Math.max(1, Number(first.qty ?? first.quantity) || 1);
      if (o.items.length === 1) return `${first.name || 'Product'} × ${qty}`;
      return `${first.name || 'Product'} × ${qty} + ${o.items.length - 1} more`;
    }
    return String(o?.item || 'No items');
  }

  /** Renders the Orders page with server-side pagination, sorting, order status & payment status filters. */
  async function renderOrders(root, skipFetch = false) {
    const UI = window.NIHAYA.ui;
    const { orders } = window.NIHAYA.services;

    if (!uiState.urlSearchApplied) {
      const params = new URLSearchParams(window.location.search);
      const urlSearch = params.get('search');
      const urlStatus = params.get('status');
      const urlPay = params.get('paymentStatus');
      if (urlSearch) uiState.search = urlSearch;
      if (urlStatus) uiState.filter = urlStatus;
      if (urlPay) uiState.paymentFilter = urlPay;
      uiState.urlSearchApplied = true;
    }

    if (!skipFetch) {
      if (!root.querySelector('#ord-search-input')) {
        root.innerHTML = UI.loadingStateHTML('Loading orders...');
      }
      try {
        const res = await orders.list({
          page: uiState.page,
          limit: uiState.limit,
          q: uiState.search.trim(),
          status: uiState.filter,
          paymentStatus: uiState.paymentFilter,
          sort: uiState.sortKey,
          dir: uiState.sortDir,
        });
        uiState.cachedItems = res.items || [];
        uiState.cachedSummary = res.summary || {
          totalOrders: uiState.cachedItems.length,
          pendingCount: uiState.cachedItems.filter((o) => o.status === 'Pending').length,
          processingCount: uiState.cachedItems.filter((o) => o.status === 'Processing').length,
          deliveredCount: uiState.cachedItems.filter((o) => o.status === 'Delivered').length,
          paidCount: uiState.cachedItems.filter((o) => o.paymentStatus === 'Paid').length,
          paymentPendingCount: uiState.cachedItems.filter((o) => o.paymentStatus !== 'Paid').length,
        };
        uiState.pagination = res.pagination || {
          page: 1,
          limit: uiState.limit,
          total: uiState.cachedItems.length,
          totalPages: 1,
        };
        uiState.page = uiState.pagination.page;
      } catch (err) {
        root.innerHTML = UI.errorStateHTML(err.message);
        root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderOrders(root));
        return;
      }
    }

    const filtered = uiState.cachedItems;
    const { totalOrders, processingCount, deliveredCount, paymentPendingCount, paidCount } = uiState.cachedSummary;
    const activeEl = document.activeElement;
    const wasSearching = activeEl && activeEl.id === 'ord-search-input';
    const selStart = wasSearching ? activeEl.selectionStart : null;
    const selEnd = wasSearching ? activeEl.selectionEnd : null;

    root.innerHTML = `
      <div class="page-stack">
        <section class="hero-banner">
          <div>
            <h1>Orders</h1>
            <p>${totalOrders.toLocaleString()} orders &middot; ${processingCount} processing &middot; ${deliveredCount} delivered</p>
          </div>
          <div class="hero-controls">
            <div class="hero-search">
              <i data-lucide="search"></i>
              <input id="ord-search-input" type="text" value="${UI.esc(uiState.search)}" placeholder="Search order #, customer, email" />
            </div>
            <button type="button" id="ord-export-csv-btn" class="btn-hero-outline">
              <i data-lucide="download"></i> Export CSV
            </button>
          </div>
        </section>

        <section class="grid-3">
          <div class="card kpi-card"><span class="chip">Total Orders</span><p class="kpi-value">${totalOrders.toLocaleString()}</p></div>
          <div class="card kpi-card"><span class="chip">Processing</span><p class="kpi-value">${processingCount}</p></div>
          <div class="card kpi-card"><span class="chip">Delivered</span><p class="kpi-value">${deliveredCount}</p></div>
        </section>

        <section class="card">
          <div class="filter-toolbar-stack">
            <div class="card-head" style="margin-bottom:0">
              <span class="chip">Recent orders</span>
              <div class="filter-pills">
                ${['All', 'Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled']
                  .map((tab) => `<button type="button" class="filter-pill ${uiState.filter === tab ? 'active' : ''}" data-of="${tab}">${tab}</button>`)
                  .join('')}
              </div>
            </div>
            <div class="filter-row-sub">
              <span class="filter-row-label">Payment:</span>
              <div class="filter-pills">
                ${[
                  { value: 'All', label: 'All Payments' },
                  { value: 'Payment Pending', label: `Payment Pending (${paymentPendingCount ?? 0})` },
                  { value: 'Paid', label: `Paid (${paidCount ?? 0})` },
                ]
                  .map(
                    (tab) =>
                      `<button type="button" class="filter-pill ${uiState.paymentFilter === tab.value ? 'active' : ''}" data-opf="${tab.value}">${tab.label}</button>`
                  )
                  .join('')}
              </div>
            </div>
          </div>

          <div class="table-scroll">
            <table class="figma-table">
              <thead>
                <tr>
                  <th class="sortable" data-osort="id">ORDER ${UI.sortIndicator(uiState.sortKey, uiState.sortDir, 'id')}</th>
                  <th class="sortable" data-osort="customer">CUSTOMER ${UI.sortIndicator(uiState.sortKey, uiState.sortDir, 'customer')}</th>
                  <th>ITEM</th>
                  <th class="sortable" data-osort="total">TOTAL ${UI.sortIndicator(uiState.sortKey, uiState.sortDir, 'total')}</th>
                  <th class="sortable" data-osort="date">DATE ${UI.sortIndicator(uiState.sortKey, uiState.sortDir, 'date')}</th>
                  <th class="sortable" data-osort="payment">PAYMENT ${UI.sortIndicator(uiState.sortKey, uiState.sortDir, 'payment')}</th>
                  <th class="sortable" data-osort="status">STATUS ${UI.sortIndicator(uiState.sortKey, uiState.sortDir, 'status')}</th>
                  <th class="text-right">ACTION</th>
                </tr>
              </thead>
              <tbody>
                ${
                  filtered.length === 0
                    ? `<tr><td colspan="8">${UI.emptyStateHTML('No matching orders', 'Try adjusting your search, order status, or payment filter.')}</td></tr>`
                    : filtered
                        .map((o) => {
                          const payStatus = o.paymentStatus === 'Paid' ? 'Paid' : 'Payment Pending';
                          const payCls = payStatus === 'Paid' ? 'pill-green' : 'pill-amber';
                          const itemLabel = formatOrderItemsSummary(o);
                          return `
                          <tr>
                            <td><strong style="color:var(--primary)">#${UI.esc(o.id)}</strong></td>
                            <td>${UI.esc(o.customerName || o.fullCustomer || 'Customer')}</td>
                            <td style="color:var(--ink-muted)">${UI.esc(itemLabel)}</td>
                            <td class="price-green">${UI.formatPeso(o.total)}</td>
                            <td style="color:var(--ink-subtle)">${UI.esc(o.date || '')}</td>
                            <td>
                              <button
                                type="button"
                                class="status-pill ${payCls} payment-toggle-pill"
                                data-toggle-pay="${UI.esc(o.id)}"
                                title="${payStatus === 'Paid' ? 'Click to mark as Payment Pending' : 'Click to verify payment as Paid'}"
                              >
                                ${UI.esc(payStatus)}
                              </button>
                            </td>
                            <td>${UI.statusPill(o.status)}</td>
                            <td class="text-right">
                              <button type="button" class="btn-outline-sm" data-view-ord="${UI.esc(o.id)}">View</button>
                            </td>
                          </tr>`;
                        })
                        .join('')
                }
              </tbody>
            </table>
          </div>
          ${UI.paginationHTML(Object.assign({}, uiState.pagination, { attr: 'data-ord-page' }))}
        </section>
      </div>
    `;

    const searchInput = root.querySelector('#ord-search-input');
    if (wasSearching && searchInput) {
      searchInput.focus();
      if (selStart !== null && selEnd !== null) searchInput.setSelectionRange(selStart, selEnd);
    }

    searchInput?.addEventListener('input', (e) => {
      uiState.search = e.target.value;
      uiState.page = 1;
      clearTimeout(uiState.searchTimer);
      uiState.searchTimer = setTimeout(() => renderOrders(root, false), 220);
    });

    root.querySelector('#ord-export-csv-btn')?.addEventListener('click', () => {
      const url = orders.exportUrl({
        q: uiState.search.trim(),
        status: uiState.filter,
        paymentStatus: uiState.paymentFilter,
      });
      window.location.href = url;
      UI.toast('Exporting orders CSV...');
    });

    root.querySelectorAll('[data-of]').forEach((b) =>
      b.addEventListener('click', () => {
        uiState.filter = b.dataset.of;
        uiState.page = 1;
        renderOrders(root, false);
      })
    );

    root.querySelectorAll('[data-opf]').forEach((b) =>
      b.addEventListener('click', () => {
        uiState.paymentFilter = b.dataset.opf;
        uiState.page = 1;
        renderOrders(root, false);
      })
    );

    root.querySelectorAll('[data-osort]').forEach((th) =>
      th.addEventListener('click', () => {
        const k = th.dataset.osort;
        if (uiState.sortKey === k) uiState.sortDir = uiState.sortDir === 'asc' ? 'desc' : 'asc';
        else {
          uiState.sortKey = k;
          uiState.sortDir = k === 'date' || k === 'total' ? 'desc' : 'asc';
        }
        uiState.page = 1;
        renderOrders(root, false);
      })
    );

    root.querySelectorAll('[data-ord-page]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const nextPage = Number(btn.dataset.ordPage);
        if (!Number.isFinite(nextPage) || nextPage < 1 || nextPage === uiState.page) return;
        uiState.page = nextPage;
        renderOrders(root, false);
      })
    );

    root.querySelectorAll('[data-toggle-pay]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const ord = uiState.cachedItems.find((x) => x.id === b.dataset.togglePay);
        if (!ord) return;
        requestPaymentToggle(ord, () => renderOrders(root, false));
      })
    );

    root.querySelectorAll('[data-view-ord]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openOrderModal(b.dataset.viewOrd);
      })
    );

    UI.refreshIcons();
  }

  /** Handles toggling payment status with confirmation before verifying as Paid. */
  function requestPaymentToggle(order, onDone) {
    const UI = window.NIHAYA.ui;
    const { orders } = window.NIHAYA.services;
    const isCurrentlyPaid = order.paymentStatus === 'Paid';
    const nextPaymentStatus = isCurrentlyPaid ? 'Payment Pending' : 'Paid';
    const custDisplay = order.fullCustomer || order.customerName || 'Customer';

    const performUpdate = async () => {
      try {
        await orders.updatePaymentStatus(order.id, nextPaymentStatus);
        UI.toast(
          nextPaymentStatus === 'Paid'
            ? `Order #${order.id} payment verified as Paid.`
            : `Order #${order.id} set to Payment Pending.`
        );
        if (typeof onDone === 'function') onDone();
      } catch (err) {
        UI.toast(err.message || 'Failed to update payment status.', 'error');
      }
    };

    if (nextPaymentStatus === 'Paid') {
      UI.confirmDialog({
        title: `Verify Payment for Order #${order.id}?`,
        message: `Confirm that payment of ${UI.formatPeso(order.total)} from ${custDisplay} (${order.paymentMethod}) has been received?`,
        confirmLabel: 'Mark as Paid',
        danger: false,
        onConfirm: performUpdate,
      });
    } else {
      performUpdate();
    }
  }

  let activeOrderModalReqId = 0;

  /** Opens the Figma Order Details overlay with Items, Customer, Delivery, Payment, Warranty, and status updates. */
  async function openOrderModal(orderId) {
    const UI = window.NIHAYA.ui;
    const { orders } = window.NIHAYA.services;
    const reqId = ++activeOrderModalReqId;

    UI.openModal({
      title: `Order #${orderId}`,
      size: 'figma-order',
      bodyHTML: UI.loadingStateHTML('Loading order details...'),
    });

    try {
      const o = await orders.getById(orderId);
      if (reqId !== activeOrderModalReqId) return;

      const customerName = o.fullCustomer || o.customerName || 'Customer';
      const phone = o.phone || o.mobile || 'Not provided';
      const shippingFee = o.shipping !== undefined ? Number(o.shipping) : Number(o.shippingFee || 0);
      const subtotal = o.subtotal !== undefined ? Number(o.subtotal) : Math.max(0, Number(o.total || 0) - shippingFee);
      const warrantyStatus = o.status === 'Delivered' ? 'Active' : 'Starts on delivery';
      const payStatus = o.paymentStatus === 'Paid' ? 'Paid' : 'Payment Pending';

      const itemsList =
        Array.isArray(o.items) && o.items.length > 0
          ? o.items
          : [{ name: o.item || 'Order Item', qty: o.qty || 1, price: subtotal }];

      const itemsRowsHtml = itemsList
        .map((it) => {
          const itemQty = Math.max(1, Number(it.qty ?? it.quantity) || 1);
          const lineTotal = (Number(it.price) || 0) * itemQty;
          return `
            <div class="figma-cust-row">
              <span class="figma-cust-label">${UI.esc(it.name || 'Product')} &times; ${itemQty}</span>
              <span class="figma-cust-val">${UI.formatPeso(lineTotal)}</span>
            </div>`;
        })
        .join('');

      const proofUrl = o.proofOfPayment ? UI.mediaUrl(o.proofOfPayment) : '';

      const nextStepMap = {
        Pending: { next: 'Processing', label: 'Mark as Processing' },
        Processing: { next: 'Shipped', label: 'Mark as Shipped' },
        Shipped: { next: 'Delivered', label: 'Mark as Delivered' },
        Delivered: { next: 'Delivered', label: 'Save Status' },
        Cancelled: { next: 'Cancelled', label: 'Save Status' },
      };
      const nextAction = nextStepMap[o.status] || { next: 'Shipped', label: 'Mark as Shipped' };

      const isPickupOrder = String(o.deliveryMethod || '').toLowerCase().includes('pickup');

      const printOrderSlip = (orderObj) => {
        let sheet = document.getElementById('nihaya-print-sheet');
        if (!sheet) {
          sheet = document.createElement('div');
          sheet.id = 'nihaya-print-sheet';
          sheet.setAttribute('aria-hidden', 'true');
          document.body.appendChild(sheet);
        }
        const slipItems =
          Array.isArray(orderObj.items) && orderObj.items.length > 0
            ? orderObj.items
            : [{ name: orderObj.item || 'Order Item', qty: orderObj.qty || 1, price: subtotal }];
        const slipShipping =
          orderObj.shipping !== undefined ? Number(orderObj.shipping) : Number(orderObj.shippingFee || 0);
        const slipSubtotal =
          orderObj.subtotal !== undefined
            ? Number(orderObj.subtotal)
            : Math.max(0, Number(orderObj.total || 0) - slipShipping);
        const slipPickup = String(orderObj.deliveryMethod || '').toLowerCase().includes('pickup');
        const slipTracking = !slipPickup && orderObj.trackingNumber
          ? `<p><strong>LBC Tracking #:</strong> ${UI.esc(orderObj.trackingNumber)}</p>`
          : '';

        sheet.innerHTML = `
          <div class="print-sheet-header">
            <div class="print-sheet-brand">
              <h1>NIHAYA</h1>
              <p>Cellphone and Accessories</p>
              <p>Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte</p>
            </div>
            <div class="print-sheet-meta">
              <p><strong>OFFICIAL RECEIPT &amp; PACKING SLIP</strong></p>
              <p>Order #: <strong>#${UI.esc(orderObj.id)}</strong></p>
              <p>Date: ${UI.esc(orderObj.date || new Date().toLocaleDateString('en-PH'))}</p>
              <p>Status: ${UI.esc(orderObj.status || 'Pending')} &middot; ${UI.esc(orderObj.paymentStatus || 'Payment Pending')}</p>
            </div>
          </div>

          <div class="print-sheet-grid">
            <div class="print-sheet-box">
              <h3>Customer Details</h3>
              <p><strong>${UI.esc(orderObj.fullCustomer || orderObj.customerName || 'Customer')}</strong></p>
              <p>Mobile: ${UI.esc(orderObj.phone || orderObj.mobile || 'Not provided')}</p>
              <p>Email: ${UI.esc(orderObj.email || 'Not provided')}</p>
            </div>
            <div class="print-sheet-box">
              <h3>${slipPickup ? 'Store Pickup Details' : 'LBC Delivery Details'}</h3>
              <p><strong>${UI.esc(orderObj.deliveryMethod || 'Delivery (LBC)')}</strong></p>
              <p>${UI.esc(orderObj.address || 'Not provided')}</p>
              ${slipTracking}
              ${orderObj.notes ? `<p>Notes: ${UI.esc(orderObj.notes)}</p>` : ''}
            </div>
          </div>

          <table class="print-sheet-table">
            <thead>
              <tr>
                <th>Item Description</th>
                <th class="num">Qty</th>
                <th class="num">Unit Price</th>
                <th class="num">Line Total</th>
              </tr>
            </thead>
            <tbody>
              ${slipItems
                .map((it) => {
                  const qty = Math.max(1, Number(it.qty ?? it.quantity) || 1);
                  const unit = Number(it.price) || 0;
                  return `
                    <tr>
                      <td>${UI.esc(it.name || 'Product')}</td>
                      <td class="num">${qty}</td>
                      <td class="num">${UI.formatPeso(unit)}</td>
                      <td class="num">${UI.formatPeso(unit * qty)}</td>
                    </tr>`;
                })
                .join('')}
            </tbody>
          </table>

          <div class="print-sheet-totals">
            <div class="print-sheet-totals-row">
              <span>Subtotal</span>
              <span>${UI.formatPeso(slipSubtotal)}</span>
            </div>
            <div class="print-sheet-totals-row">
              <span>${slipPickup ? 'Store Pickup' : 'LBC Shipping Fee'}</span>
              <span>${slipShipping === 0 ? 'Free' : UI.formatPeso(slipShipping)}</span>
            </div>
            <div class="print-sheet-totals-row grand">
              <span>Grand Total</span>
              <span>${UI.formatPeso(orderObj.total)}</span>
            </div>
          </div>

          <div class="print-sheet-footer">
            <span>Warranty: 3-Day Unit Replacement &middot; 1-Month Service Warranty</span>
            <span>Printed ${UI.esc(new Date().toLocaleString('en-PH'))}</span>
          </div>
        `;
        window.print();
      };

      UI.openModal({
        title: `Order #${o.id}`,
        size: 'figma-order',
        bodyHTML: `
          <div class="figma-cust-modal">
            <div class="figma-modal-head">
              <div>
                <h2 class="figma-cust-name">Order #${UI.esc(o.id)}</h2>
                <p class="figma-cust-email">Placed ${UI.esc(o.date || '')} by ${UI.esc(customerName)}</p>
              </div>
              <button type="button" class="modal-close" data-modal-close aria-label="Close order details">
                <i data-lucide="x"></i>
              </button>
            </div>

            <div class="figma-cust-details">
              <div class="figma-cust-row">
                <span class="figma-cust-label">Status</span>
                ${UI.statusPill(o.status)}
              </div>

              <div class="figma-order-section">ITEMS</div>
              ${itemsRowsHtml}
              <div class="figma-cust-row">
                <span class="figma-cust-label">Subtotal</span>
                <span class="figma-cust-val">${UI.formatPeso(subtotal)}</span>
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Shipping fee</span>
                <span class="figma-cust-val">${shippingFee === 0 ? 'Free' : UI.formatPeso(shippingFee)}</span>
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Total</span>
                <span class="figma-cust-val">${UI.formatPeso(o.total)}</span>
              </div>

              <div class="figma-order-section">CUSTOMER</div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Name</span>
                <span class="figma-cust-val">${UI.esc(customerName)}</span>
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Mobile</span>
                <span class="figma-cust-val">${UI.esc(phone)}</span>
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Email</span>
                <span class="figma-cust-val">${UI.esc(o.email || '')}</span>
              </div>

              <div class="figma-order-section">${isPickupOrder ? 'STORE PICKUP' : 'LBC DELIVERY'}</div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Method</span>
                <span class="figma-cust-val">${UI.esc(o.deliveryMethod || 'Delivery (LBC)')}</span>
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">${isPickupOrder ? 'Pickup location' : 'Address'}</span>
                <span class="figma-cust-val">${UI.esc(o.address || 'Not provided')}</span>
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Notes</span>
                <span class="figma-cust-val">${UI.esc(o.notes || 'None')}</span>
              </div>
              ${
                !isPickupOrder
                  ? `<div class="tracking-editor-card">
                       <span class="figma-order-status-label" style="margin:0">LBC TRACKING NUMBER</span>
                       <div class="tracking-form-row">
                         <input
                           id="figma-ord-tracking"
                           type="text"
                           maxlength="80"
                           value="${UI.esc(o.trackingNumber || '')}"
                           placeholder="e.g. LBC-1234-5678-9012"
                           aria-label="LBC tracking number"
                         />
                         <button type="button" id="figma-ord-save-tracking" class="tracking-save-btn">Save</button>
                       </div>
                       <p class="tracking-hint">Included automatically in the customer&rsquo;s Shipped email &amp; order tracking page.</p>
                     </div>`
                  : ''
              }

              <div class="figma-order-section">PAYMENT</div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Method</span>
                <span class="figma-cust-val">${UI.esc(o.paymentMethod || '')}</span>
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Payment status</span>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end">
                  ${UI.statusPill(payStatus)}
                  <button type="button" id="figma-ord-pay-toggle" class="payment-verify-btn">
                    ${payStatus === 'Paid' ? 'Set Pending' : 'Verify Payment'}
                  </button>
                </div>
              </div>
              ${
                proofUrl
                  ? `<div class="figma-cust-row">
                       <span class="figma-cust-label">Proof of payment</span>
                       <a href="${UI.esc(proofUrl)}" target="_blank" rel="noopener noreferrer" class="order-proof-link">View attachment</a>
                     </div>`
                  : ''
              }
              ${
                payStatus === 'Paid' && o.paymentVerifiedAt
                  ? `<div class="figma-cust-row">
                       <span class="figma-cust-label">Verified at</span>
                       <span class="figma-cust-val">${UI.esc(UI.formatDateTime(o.paymentVerifiedAt))}</span>
                     </div>`
                  : ''
              }

              <div class="figma-order-section">WARRANTY &amp; RETURNS</div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Replacement (3 days)</span>
                <span class="figma-cust-val">${warrantyStatus}</span>
              </div>
              <div class="figma-cust-row">
                <span class="figma-cust-label">Service warranty (1 month)</span>
                <span class="figma-cust-val">${warrantyStatus}</span>
              </div>
            </div>

            <div class="figma-order-status-field">
              <label class="figma-order-status-label" for="figma-ord-status-select">UPDATE STATUS</label>
              <select id="figma-ord-status-select" class="figma-order-select">
                ${['Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled']
                  .map((st) => `<option value="${st}" ${o.status === st ? 'selected' : ''}>${st}</option>`)
                  .join('')}
              </select>
            </div>

            <div class="figma-cust-actions">
              <button type="button" id="figma-ord-print-btn" class="btn-outline btn-print-slip">
                <i data-lucide="printer"></i> Print Slip
              </button>
              <button type="button" class="btn-outline" data-modal-close>Close</button>
              <button type="button" id="figma-ord-primary-btn" class="btn-solid">${nextAction.label}</button>
            </div>
          </div>
        `,
      });

      const readTrackingDraft = () => {
        if (isPickupOrder) return {};
        const trackingEl = document.getElementById('figma-ord-tracking');
        return {
          courier: 'LBC',
          trackingNumber: trackingEl ? trackingEl.value.trim() : o.trackingNumber || '',
        };
      };

      const applyStatus = async (status, triggerBtn) => {
        if (triggerBtn) UI.setButtonBusy(triggerBtn, true, 'Updating...');
        try {
          await orders.updateStatus(o.id, status, readTrackingDraft());
          UI.toast(`Order #${o.id} updated to ${status}.`);
          window.NIHAYA.app.refreshCurrentPage(true);
          openOrderModal(o.id);
        } catch (err) {
          UI.toast(err.message || 'Failed to update order status.', 'error');
          if (triggerBtn) UI.setButtonBusy(triggerBtn, false);
        }
      };

      document.getElementById('figma-ord-save-tracking')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        const btn = e.currentTarget;
        const draft = readTrackingDraft();
        UI.setButtonBusy(btn, true, 'Saving...');
        try {
          const updated = await orders.updateTracking(o.id, draft);
          o.courier = updated.courier;
          o.trackingNumber = updated.trackingNumber;
          UI.toast(
            updated.trackingNumber
              ? `Saved LBC tracking #${updated.trackingNumber}.`
              : 'LBC tracking number cleared.'
          );
          window.NIHAYA.app.refreshCurrentPage(true);
        } catch (err) {
          UI.toast(err.message || 'Failed to save LBC tracking number.', 'error');
        } finally {
          UI.setButtonBusy(btn, false);
        }
      });

      document.getElementById('figma-ord-print-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const draft = readTrackingDraft();
        printOrderSlip(Object.assign({}, o, draft));
      });

      document.getElementById('figma-ord-pay-toggle')?.addEventListener('click', (e) => {
        e.stopPropagation();
        requestPaymentToggle(o, () => {
          window.NIHAYA.app.refreshCurrentPage(true);
          openOrderModal(o.id);
        });
      });

      document.getElementById('figma-ord-status-select')?.addEventListener('change', (e) => {
        applyStatus(e.target.value, null);
      });

      document.getElementById('figma-ord-primary-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        applyStatus(nextAction.next, e.currentTarget);
      });
    } catch (err) {
      if (reqId !== activeOrderModalReqId) return;
      UI.openModal({
        title: `Order #${orderId}`,
        size: 'figma-order',
        bodyHTML: `
          <div class="figma-cust-modal">
            <div class="figma-modal-head">
              <div>
                <h2 class="figma-cust-name">Order #${UI.esc(orderId)}</h2>
                <p class="figma-cust-email" style="color:var(--danger)">${UI.esc(err.message || 'Failed to load order details.')}</p>
              </div>
              <button type="button" class="modal-close" data-modal-close aria-label="Close">
                <i data-lucide="x"></i>
              </button>
            </div>
            <div class="figma-cust-actions">
              <button type="button" class="btn-outline" data-modal-close>Close</button>
              <button type="button" id="retry-order-modal-btn" class="btn-solid">Retry</button>
            </div>
          </div>
        `,
      });
      document.getElementById('retry-order-modal-btn')?.addEventListener('click', () => openOrderModal(orderId));
      UI.toast(err.message || 'Failed to load order details.', 'error');
    }
  }

  window.NIHAYA = window.NIHAYA || {};
  window.NIHAYA.pages = window.NIHAYA.pages || {};
  window.NIHAYA.pages.orders = renderOrders;
  window.NIHAYA.pages.openOrderModal = openOrderModal;
})();


/* =========================================================
   NIHAYA Admin - My Account Page Controller
   ========================================================= */

(function () {
  /** Renders the My Account page for updating admin profile details, photo, and password. */
  async function renderAccount(root) {
    const UI = window.NIHAYA.ui;
    const V = window.NIHAYA.validators;
    const { account } = window.NIHAYA.services;

    root.innerHTML = UI.loadingStateHTML('Loading account settings...');

    let profile = null;
    let paymentSettings = null;
    try {
      [profile, paymentSettings] = await Promise.all([
        account.getProfile(),
        account.getPaymentSettings(),
      ]);
    } catch (err) {
      root.innerHTML = UI.errorStateHTML(err.message);
      root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderAccount(root));
      return;
    }

    let photo = profile?.photo || '';
    let qrImage = paymentSettings?.qrImage || '';
    const displayName = profile?.fullName || 'Admin';
    const initial = (displayName[0] || 'A').toUpperCase();

    root.innerHTML = `
      <div class="page-stack">
        <section class="hero-banner">
          <div>
            <h1>My account</h1>
            <p>Manage your profile and sign-in details.</p>
          </div>
        </section>

        <section class="grid-account">
          <form id="acct-profile-form" class="card page-stack" style="gap:16px" novalidate>
            <div><span class="chip">Profile</span></div>

            <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
              <div class="account-avatar-lg" id="acct-avatar-box">
                ${photo ? `<img src="${UI.esc(UI.mediaUrl(photo))}" alt="" />` : UI.esc(initial)}
              </div>
              <div>
                <div style="font-size:16px;font-weight:700;color:var(--primary)">${UI.esc(displayName)}</div>
                <div style="font-size:12.5px;color:var(--ink-subtle)">${UI.esc(profile?.role || 'Admin')}</div>
              </div>
              <label class="btn-outline" style="height:38px;padding:0 20px;font-size:13px;cursor:pointer">
                Change photo
                <input id="acct-photo-input" type="file" accept="image/*" class="hidden" />
              </label>
            </div>

            <div class="form-grid-2">
              <div><label class="field-label">Full Name *</label><input name="fullName" class="figma-input" value="${UI.esc(profile?.fullName || '')}" /></div>
              <div><label class="field-label">Username *</label><input name="username" class="figma-input" value="${UI.esc(profile?.username || '')}" /></div>
            </div>

            <div><label class="field-label">Email Address *</label><input name="email" type="email" class="figma-input" value="${UI.esc(profile?.email || '')}" /></div>
            <div><label class="field-label">Mobile Number</label><input name="mobile" class="figma-input" value="${UI.esc(profile?.mobile || '')}" /></div>

            <div style="display:flex;justify-content:flex-end;gap:10px;padding-top:6px;flex-wrap:wrap">
              <a href="./dashboard.html" class="btn-outline">Cancel</a>
              <button type="submit" id="acct-save-btn" class="btn-solid">Save changes</button>
            </div>
          </form>

          <form id="acct-password-form" class="card page-stack" style="gap:14px" novalidate>
            <div><span class="chip">Password</span></div>

            <div><label class="field-label">Current Password *</label><input name="currentPassword" type="password" class="figma-input" placeholder="Enter current password" /></div>
            <div>
              <label class="field-label">New Password *</label>
              <input name="newPassword" type="password" class="figma-input" placeholder="Enter a new password" />
              <p style="margin:6px 0 0;font-size:11.5px;color:var(--ink-subtle)">Use a long, unique password you don't use elsewhere.</p>
            </div>
            <div><label class="field-label">Confirm New Password *</label><input name="confirmPassword" type="password" class="figma-input" placeholder="Re-enter the new password" /></div>

            <button type="submit" id="acct-pw-btn" class="btn-solid btn-full" style="margin-top:4px">Update password</button>
          </form>
        </section>

        <form id="acct-payment-form" class="card page-stack" style="gap:16px" novalidate>
          <div class="row-between" style="flex-wrap:wrap;gap:8px">
            <div>
              <span class="chip">Payment &amp; QRPh Settings</span>
              <p style="margin:8px 0 0;font-size:13px;color:var(--ink-subtle)">
                Shown on customer checkout. Works with GCash, Maya, GoTyme, and any QRPh-supported Philippine bank.
              </p>
            </div>
          </div>

          <div class="grid-account" style="gap:20px;align-items:start">
            <div>
              <label class="field-label">QRPh Code Image</label>
              <div class="upload-dropzone" id="qrph-dropzone" style="min-height:220px"></div>
              <p style="margin:8px 0 0;font-size:11.5px;color:var(--ink-subtle)">
                Upload your official QRPh image (PNG, JPG, or WEBP, up to 5 MB).
              </p>
            </div>

            <div class="page-stack" style="gap:14px">
              <div>
                <label class="field-label">Account / Merchant Name *</label>
                <input name="accountName" class="figma-input" value="${UI.esc(paymentSettings?.accountName || '')}" placeholder="e.g. NIHAYA Cellphone & Accessories" />
              </div>
              <div>
                <label class="field-label">Account / Reference Number</label>
                <input name="accountNumber" class="figma-input" value="${UI.esc(paymentSettings?.accountNumber || '')}" placeholder="e.g. 0917 123 4567" />
              </div>
              <div>
                <label class="field-label">Supported Apps Label</label>
                <input name="bankOrWallet" class="figma-input" value="${UI.esc(paymentSettings?.bankOrWallet || 'QRPh (GCash, Maya, GoTyme & PH Banks)')}" placeholder="QRPh (GCash, Maya, GoTyme & PH Banks)" />
              </div>
              <div>
                <label class="field-label">Checkout Instructions</label>
                <textarea name="instructions" rows="2" class="figma-textarea" placeholder="Scan the QRPh code using GCash, Maya, GoTyme, or any PH banking app and upload your receipt.">${UI.esc(paymentSettings?.instructions || '')}</textarea>
              </div>
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;gap:10px;padding-top:6px">
            <button type="submit" id="acct-payment-save-btn" class="btn-solid">Save QRPh settings</button>
          </div>
        </form>

        <form id="acct-fulfillment-form" class="card page-stack" style="gap:16px" novalidate>
          <div class="row-between" style="flex-wrap:wrap;gap:12px">
            <div>
              <span class="chip">Shipping &amp; Store Pickup</span>
              <p style="margin:8px 0 0;font-size:13px;color:var(--ink-subtle)">
                Configure your flat shipping fee and whether customers can choose free in-store pickup at checkout.
              </p>
            </div>
            <div style="display:flex;align-items:center;gap:10px">
              <span style="font-size:13px;font-weight:600;color:var(--primary)">Enable Store Pickup (Free)</span>
              <button
                type="button"
                id="acct-pickup-toggle"
                class="toggle-switch ${paymentSettings?.pickupEnabled !== false ? 'on' : ''}"
                role="switch"
                aria-checked="${paymentSettings?.pickupEnabled !== false ? 'true' : 'false'}"
                aria-label="Enable Store Pickup"
              >
                <span class="toggle-knob"></span>
              </button>
            </div>
          </div>

          <div class="form-grid-2">
            <div>
              <label class="field-label" for="acct-shipping-fee">Standard Shipping Fee (PHP) *</label>
              <input
                id="acct-shipping-fee"
                name="shippingFee"
                type="number"
                min="0"
                max="100000"
                step="1"
                class="figma-input"
                value="${UI.esc(paymentSettings?.shippingFee ?? 250)}"
                placeholder="250"
              />
            </div>
            <div>
              <label class="field-label" for="acct-delivery-label">Delivery Method Label *</label>
              <input
                id="acct-delivery-label"
                name="deliveryLabel"
                class="figma-input"
                value="${UI.esc(paymentSettings?.deliveryLabel || 'Delivery (LBC)')}"
                placeholder="e.g. Delivery (LBC)"
              />
            </div>
          </div>

          <div class="form-grid-2">
            <div>
              <label class="field-label" for="acct-pickup-label">Store Pickup Label *</label>
              <input
                id="acct-pickup-label"
                name="pickupLabel"
                class="figma-input"
                value="${UI.esc(paymentSettings?.pickupLabel || 'Store Pickup (Daet)')}"
                placeholder="e.g. Store Pickup (Daet)"
              />
            </div>
            <div>
              <label class="field-label" for="acct-pickup-hours">Pickup Hours</label>
              <input
                id="acct-pickup-hours"
                name="pickupHours"
                class="figma-input"
                value="${UI.esc(paymentSettings?.pickupHours || 'Mon – Sun, 9:00 AM – 9:00 PM')}"
                placeholder="e.g. Mon – Sun, 9:00 AM – 9:00 PM"
              />
            </div>
          </div>

          <div>
            <label class="field-label" for="acct-pickup-address">Pickup Store Address *</label>
            <input
              id="acct-pickup-address"
              name="pickupAddress"
              class="figma-input"
              value="${UI.esc(paymentSettings?.pickupAddress || 'Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte')}"
              placeholder="Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte"
            />
          </div>

          <div style="display:flex;justify-content:flex-end;gap:10px;padding-top:6px">
            <button type="submit" id="acct-fulfillment-save-btn" class="btn-solid">Save shipping &amp; pickup</button>
          </div>
        </form>
      </div>
    `;

    root.querySelector('#acct-photo-input').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        photo = String(reader.result);
        document.getElementById('acct-avatar-box').innerHTML = `<img src="${UI.esc(photo)}" alt="" />`;
      };
      reader.readAsDataURL(file);
    });

    root.querySelector('#acct-profile-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const fd = new FormData(form);
      const payload = {
        fullName: String(fd.get('fullName') || '').trim(),
        username: String(fd.get('username') || '').trim(),
        email: String(fd.get('email') || '').trim(),
        mobile: String(fd.get('mobile') || '').trim(),
        photo,
      };

      const check = V.validateProfile(payload);
      if (!check.valid) {
        V.showFormErrors(form, check.errors);
        return;
      }
      V.clearFormErrors(form);

      const btn = document.getElementById('acct-save-btn');
      UI.setButtonBusy(btn, true);
      try {
        await account.updateProfile(payload);
        UI.toast('Profile changes saved.');
        window.NIHAYA.app.syncShell();
      } catch (err) {
        UI.toast(err.message || 'Failed to update profile.', 'error');
      } finally {
        UI.setButtonBusy(btn, false);
      }
    });

    root.querySelector('#acct-password-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const fd = new FormData(form);
      const payload = {
        currentPassword: String(fd.get('currentPassword') || ''),
        newPassword: String(fd.get('newPassword') || ''),
        confirmPassword: String(fd.get('confirmPassword') || ''),
      };

      const check = V.validatePasswordChange(payload);
      if (!check.valid) {
        V.showFormErrors(form, check.errors);
        return;
      }
      V.clearFormErrors(form);

      const btn = document.getElementById('acct-pw-btn');
      UI.setButtonBusy(btn, true, 'Updating...');
      try {
        await account.changePassword({
          currentPassword: payload.currentPassword,
          newPassword: payload.newPassword,
        });
        form.reset();
        UI.toast('Password updated.');
      } catch (err) {
        UI.toast(err.message || 'Failed to update password.', 'error');
      } finally {
        UI.setButtonBusy(btn, false);
      }
    });

    function readQrFile(file) {
      if (!file) return;
      if (!file.type || !file.type.startsWith('image/')) {
        UI.toast('Please choose a valid PNG, JPG, or WEBP image file.', 'error');
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        UI.toast('QRPh image must be 5 MB or smaller.', 'error');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        qrImage = String(reader.result);
        renderQrDropzone();
      };
      reader.readAsDataURL(file);
    }

    function renderQrDropzone() {
      const dz = document.getElementById('qrph-dropzone');
      if (!dz) return;
      dz.innerHTML = qrImage
        ? `
          <img src="${UI.esc(UI.mediaUrl(qrImage))}" alt="QRPh preview" style="max-width:100%;max-height:170px;border-radius:12px;object-fit:contain;background:#fff;padding:6px" />
          <div class="upload-preview-actions">
            <label class="btn-solid" style="height:32px;padding:0 16px;font-size:12.5px;cursor:pointer">
              Replace QR
              <input id="qrph-img-input" type="file" accept="image/png,image/jpeg,image/webp" class="hidden" />
            </label>
            <button type="button" id="qrph-img-remove" class="btn-outline" style="height:32px;padding:0 14px;font-size:12.5px">Remove</button>
          </div>
        `
        : `
          <i data-lucide="qr-code" style="width:32px;height:32px;color:var(--primary)"></i>
          <div style="font-weight:500;color:var(--primary)">Drag &amp; drop your QRPh image here</div>
          <div style="font-size:12px;color:var(--ink-subtle)">or</div>
          <label class="btn-solid" style="height:36px;padding:0 20px;font-size:13px;cursor:pointer">
            Upload QRPh Image
            <input id="qrph-img-input" type="file" accept="image/png,image/jpeg,image/webp" class="hidden" />
          </label>
        `;

      document.getElementById('qrph-img-input')?.addEventListener('change', (e) => {
        readQrFile(e.target.files?.[0]);
      });

      document.getElementById('qrph-img-remove')?.addEventListener('click', () => {
        qrImage = '';
        renderQrDropzone();
      });

      UI.refreshIcons();
    }

    const qrDropzoneEl = document.getElementById('qrph-dropzone');
    qrDropzoneEl?.addEventListener('dragover', (e) => {
      e.preventDefault();
      qrDropzoneEl.classList.add('drag-over');
    });
    qrDropzoneEl?.addEventListener('dragleave', () => qrDropzoneEl.classList.remove('drag-over'));
    qrDropzoneEl?.addEventListener('drop', (e) => {
      e.preventDefault();
      qrDropzoneEl.classList.remove('drag-over');
      readQrFile(e.dataTransfer?.files?.[0]);
    });

    renderQrDropzone();

    root.querySelector('#acct-payment-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const fd = new FormData(form);
      const payload = {
        methodLabel: 'QRPh',
        accountName: String(fd.get('accountName') || '').trim(),
        accountNumber: String(fd.get('accountNumber') || '').trim(),
        bankOrWallet: String(fd.get('bankOrWallet') || '').trim(),
        instructions: String(fd.get('instructions') || '').trim(),
        qrImage,
      };

      const check = V.validatePaymentSettings(payload);
      if (!check.valid) {
        V.showFormErrors(form, check.errors);
        return;
      }
      V.clearFormErrors(form);

      const btn = document.getElementById('acct-payment-save-btn');
      UI.setButtonBusy(btn, true, 'Saving...');
      try {
        const updated = await account.updatePaymentSettings(payload);
        qrImage = updated?.qrImage || qrImage;
        renderQrDropzone();
        UI.toast('QRPh payment settings saved.');
      } catch (err) {
        UI.toast(err.message || 'Failed to save QRPh settings.', 'error');
      } finally {
        UI.setButtonBusy(btn, false);
      }
    });

    let pickupEnabled = paymentSettings?.pickupEnabled !== false;
    const pickupToggleBtn = root.querySelector('#acct-pickup-toggle');
    pickupToggleBtn?.addEventListener('click', () => {
      pickupEnabled = !pickupEnabled;
      pickupToggleBtn.classList.toggle('on', pickupEnabled);
      pickupToggleBtn.setAttribute('aria-checked', String(pickupEnabled));
    });

    root.querySelector('#acct-fulfillment-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const fd = new FormData(form);
      const payload = {
        shippingFee: fd.get('shippingFee') === '' ? '' : Number(fd.get('shippingFee')),
        deliveryLabel: String(fd.get('deliveryLabel') || '').trim(),
        pickupEnabled,
        pickupLabel: String(fd.get('pickupLabel') || '').trim(),
        pickupAddress: String(fd.get('pickupAddress') || '').trim(),
        pickupHours: String(fd.get('pickupHours') || '').trim(),
      };

      const check = V.validateFulfillmentSettings(payload);
      if (!check.valid) {
        V.showFormErrors(form, check.errors);
        return;
      }
      V.clearFormErrors(form);

      const btn = document.getElementById('acct-fulfillment-save-btn');
      UI.setButtonBusy(btn, true, 'Saving...');
      try {
        await account.updatePaymentSettings(payload);
        UI.toast('Shipping & store pickup settings saved.');
      } catch (err) {
        UI.toast(err.message || 'Failed to save shipping & pickup settings.', 'error');
      } finally {
        UI.setButtonBusy(btn, false);
      }
    });

    UI.refreshIcons();
  }

  window.NIHAYA = window.NIHAYA || {};
  window.NIHAYA.pages = window.NIHAYA.pages || {};
  window.NIHAYA.pages.account = renderAccount;
})();


/* =========================================================
   NIHAYA Admin - Auth Pages Controller
   (login, forgot-password, forgot-username, reset-password)
   ========================================================= */

(function () {
  /** Validates a post-login redirect target so only safe local admin pages are allowed. */
  function resolvePostLoginUrl(rawNext) {
    if (!rawNext || typeof rawNext !== 'string') return './dashboard.html';
    const trimmed = rawNext.trim();
    const isSafeRelative =
      (trimmed.startsWith('./') || trimmed.startsWith('/')) &&
      !trimmed.startsWith('//') &&
      !/login\.html|index\.html/i.test(trimmed);
    return isSafeRelative ? trimmed : './dashboard.html';
  }

  /** Initializes form validation and authService handlers for Entry, Login, and Account Recovery pages. */
  async function initAuthPage(authPage) {
    const auth = window.NIHAYA.auth;
    const UI = window.NIHAYA.ui;
    const V = window.NIHAYA.validators;

    // Application entry point (index.html): check authentication first; default to login.html
    if (authPage === 'entry') {
      const verification = await auth.verifySession();
      window.location.replace(verification.authenticated ? './dashboard.html' : './login.html');
      return;
    }

    document.querySelectorAll('[data-toggle-pw]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = document.getElementById(btn.dataset.togglePw);
        if (!input) return;
        const showing = input.type === 'text';
        input.type = showing ? 'password' : 'text';
        btn.textContent = showing ? 'Show' : 'Hide';
      });
    });

    if (authPage === 'login') {
      // Never auto-redirect unauthenticated users; clear any in-memory session state on login page

      document.getElementById('login-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const identifier = document.getElementById('login-id').value.trim();
        const password = document.getElementById('login-pw').value;
        const remember = Boolean(document.getElementById('login-keep')?.checked);
        const idErr = document.getElementById('login-id-error');
        const pwErr = document.getElementById('login-pw-error');
        const submitBtn = e.target.querySelector('button[type="submit"]');

        idErr.classList.add('hidden');
        pwErr.classList.add('hidden');

        const check = V.validateLogin({ identifier, password });
        if (!check.valid) {
          if (check.errors.identifier) {
            idErr.textContent = check.errors.identifier;
            idErr.classList.remove('hidden');
          }
          if (check.errors.password) {
            pwErr.textContent = check.errors.password;
            pwErr.classList.remove('hidden');
          }
          return;
        }

        UI.setButtonBusy(submitBtn, true, 'Signing in...');
        try {
          await auth.login({ identifier, password, remember });
          const next = new URLSearchParams(window.location.search).get('next');
          window.location.replace(resolvePostLoginUrl(next));
        } catch (err) {
          pwErr.textContent = err.message || 'Sign-in failed. Please check your credentials.';
          pwErr.classList.remove('hidden');
          UI.setButtonBusy(submitBtn, false);
        }
      });
    }

    if (authPage === 'forgot-password') {
      document.getElementById('fp-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = document.getElementById('fp-email').value.trim();
        const errEl = document.getElementById('fp-email-error');
        const submitBtn = e.target.querySelector('button[type="submit"]');

        if (!V.isValidEmail(email)) {
          errEl.textContent = 'Please enter a valid email address.';
          errEl.classList.remove('hidden');
          return;
        }
        errEl.classList.add('hidden');

        UI.setButtonBusy(submitBtn, true, 'Sending...');
        try {
          await auth.requestPasswordReset(email);
          document.getElementById('fp-form').classList.add('hidden');
          document.getElementById('fp-sent').classList.remove('hidden');
        } catch (err) {
          errEl.textContent = err.message || 'Unable to send reset link.';
          errEl.classList.remove('hidden');
        } finally {
          UI.setButtonBusy(submitBtn, false);
        }
      });
    }

    if (authPage === 'forgot-username') {
      document.getElementById('fu-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = document.getElementById('fu-email').value.trim();
        const errEl = document.getElementById('fu-email-error');
        const submitBtn = e.target.querySelector('button[type="submit"]');

        if (!V.isValidEmail(email)) {
          errEl.textContent = 'Please enter a valid email address.';
          errEl.classList.remove('hidden');
          return;
        }
        errEl.classList.add('hidden');

        UI.setButtonBusy(submitBtn, true, 'Sending...');
        try {
          await auth.requestUsernameReminder(email);
          document.getElementById('fu-form').classList.add('hidden');
          document.getElementById('fu-sent').classList.remove('hidden');
        } catch (err) {
          errEl.textContent = err.message || 'Unable to send username reminder.';
          errEl.classList.remove('hidden');
        } finally {
          UI.setButtonBusy(submitBtn, false);
        }
      });

      document.getElementById('fu-different')?.addEventListener('click', () => {
        document.getElementById('fu-sent').classList.add('hidden');
        document.getElementById('fu-form').classList.remove('hidden');
      });
    }

    if (authPage === 'reset-password') {
      document.getElementById('rp-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const newPassword = document.getElementById('rp-new').value;
        const confirmPassword = document.getElementById('rp-confirm').value;
        const newErr = document.getElementById('rp-new-error');
        const confErr = document.getElementById('rp-confirm-error');
        const submitBtn = e.target.querySelector('button[type="submit"]');

        newErr.classList.add('hidden');
        confErr.classList.add('hidden');

        const check = V.validateResetPassword({ newPassword, confirmPassword });
        if (!check.valid) {
          if (check.errors.newPassword) {
            newErr.textContent = check.errors.newPassword;
            newErr.classList.remove('hidden');
          }
          if (check.errors.confirmPassword) {
            confErr.textContent = check.errors.confirmPassword;
            confErr.classList.remove('hidden');
          }
          return;
        }

        const token = new URLSearchParams(window.location.search).get('token') || '';
        UI.setButtonBusy(submitBtn, true, 'Resetting...');
        try {
          await auth.resetPassword({ token, newPassword });
          document.getElementById('rp-form').classList.add('hidden');
          document.getElementById('rp-done').classList.remove('hidden');
        } catch (err) {
          confErr.textContent = err.message || 'Unable to reset password.';
          confErr.classList.remove('hidden');
        } finally {
          UI.setButtonBusy(submitBtn, false);
        }
      });
    }
  }

  window.NIHAYA = window.NIHAYA || {};
  window.NIHAYA.pages = window.NIHAYA.pages || {};
  window.NIHAYA.pages.initAuthPage = initAuthPage;
})();


/* =========================================================
   NIHAYA Admin - Application Bootstrap & Shell Controller
   ========================================================= */

(function () {
  let hasBooted = false;

  /** Main application entry point: enforces authentication, binds sidebar/topbar events, and renders the active HTML page. */
  async function boot() {
    if (hasBooted) return;
    hasBooted = true;
    const { auth, ui: UI, pages, services } = window.NIHAYA;

    // 1. Entry & Auth pages (index, login, forgot-password, forgot-username, reset-password)
    const authPage = document.body?.dataset?.authPage;
    if (authPage) {
      await pages.initAuthPage(authPage);
      return;
    }

    // 2. Protected route guard for all admin modules (dashboard, products, orders, customers, marketing, account)
    // Note: Frontend guards prevent unauthenticated UI access only; the backend must enforce auth on all API endpoints.
    const shell = document.getElementById('app-shell');
    const pageRoot = document.getElementById('page-root');
    if (!shell || !pageRoot) return;
    // Verify HttpOnly session cookie against the backend auth API before revealing admin UI
    const verification = await auth.verifySession();
    if (!verification.authenticated) {
      auth.redirectToLogin();
      return;
    }
    document.body.classList.add('auth-ready');

    const mobileBackdrop = document.getElementById('mobile-backdrop');
    const mobileMenuBtn = document.getElementById('mobile-menu-btn');
    const profileBtn = document.getElementById('profile-btn');
    const profilePopover = document.getElementById('profile-popover');

    function openMobile() {
      shell.classList.add('mobile-open');
      mobileBackdrop?.classList.remove('hidden');
      document.body.classList.add('mobile-nav-open');
      mobileMenuBtn?.setAttribute('aria-expanded', 'true');
    }

    function closeMobile() {
      shell.classList.remove('mobile-open');
      mobileBackdrop?.classList.add('hidden');
      document.body.classList.remove('mobile-nav-open');
      mobileMenuBtn?.setAttribute('aria-expanded', 'false');
    }

    /** Updates sidebar unread inquiry & pending order notification badges from /api/notifications/counts. */
    async function syncSidebarBadges() {
      try {
        const counts = await services.notifications.getCounts();
        const setBadge = (key, count, singularLabel) => {
          const el = document.querySelector(`[data-badge="${key}"]`);
          if (!el) return;
          const n = Math.max(0, Number(count) || 0);
          if (n > 0) {
            el.textContent = n > 99 ? '99+' : String(n);
            el.title = `${n} ${singularLabel}${n === 1 ? '' : 's'}`;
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
        // fail silently so navigation remains uninterrupted
      }
    }

    /** Syncs topbar admin profile name, role, uploaded profile photo, and sidebar notification badges. */
    async function syncShell() {
      syncSidebarBadges();
      try {
        const user = auth.getUser() || (await services.account.getProfile());
        if (!user) return;
        const displayName = user.fullName || 'Admin';
        const initial = (displayName[0] || 'A').toUpperCase();

        const nameEl = document.getElementById('topbar-admin-name');
        const ddName = document.getElementById('dropdown-admin-name');
        const ddEmail = document.getElementById('dropdown-admin-email');
        const orb = document.getElementById('topbar-avatar');

        if (nameEl) nameEl.textContent = displayName;
        if (ddName) ddName.textContent = displayName;
        if (ddEmail) ddEmail.textContent = user.email || '';
        if (orb) {
          if (user.photo) {
            orb.innerHTML = `<img src="${UI.esc(UI.mediaUrl(user.photo))}" alt="${UI.esc(displayName)}" />`;
          } else {
            orb.textContent = initial;
          }
        }
      } catch {
        // fallback silently if profile header fails
      }
    }

    const PAGE_TITLES = {
      dashboard: 'Dashboard',
      products: 'Products',
      'products-all': 'All Products',
      'add-product': 'Product Editor',
      customers: 'Customers',
      marketing: 'Marketing',
      orders: 'Orders',
      account: 'My Account',
    };

    function resolvePageKey() {
      const bodyPage = document.body?.dataset?.page || 'dashboard';
      const params = new URLSearchParams(window.location.search);
      if (bodyPage === 'products' && params.get('view') === 'all') {
        return 'products-all';
      }
      return bodyPage;
    }

    function refreshCurrentPage(skipShellSync = false) {
      const key = resolvePageKey();
      const activeNav = key === 'products-all' || key === 'add-product' ? 'products' : key;

      document.querySelectorAll('#sidebar-nav .nav-pill').forEach((link) => {
        link.classList.toggle('active', link.dataset.page === activeNav);
      });

      const titleEl = document.querySelector('.topbar-title');
      if (titleEl && PAGE_TITLES[key]) {
        titleEl.textContent = PAGE_TITLES[key];
      }

      const renderer = pages[key] || pages.dashboard;
      if (typeof renderer === 'function') {
        renderer(pageRoot);
      }
      if (!skipShellSync) syncShell();
      else syncSidebarBadges();
      UI.refreshIcons();
    }

    // Mobile drawer bindings
    mobileMenuBtn?.addEventListener('click', () => {
      if (shell.classList.contains('mobile-open')) {
        closeMobile();
      } else {
        openMobile();
      }
    });
    document.getElementById('mobile-close-btn')?.addEventListener('click', closeMobile);
    mobileBackdrop?.addEventListener('click', closeMobile);
    document.querySelectorAll('#sidebar-nav .nav-pill').forEach((a) =>
      a.addEventListener('click', closeMobile)
    );
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && shell.classList.contains('mobile-open')) {
        closeMobile();
      }
    });
    window.addEventListener('resize', () => {
      if (window.innerWidth > 1024 && shell.classList.contains('mobile-open')) {
        closeMobile();
      }
    });

    // Profile dropdown bindings
    profileBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      profilePopover?.classList.toggle('hidden');
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.profile-anchor')) profilePopover?.classList.add('hidden');
    });

    document.getElementById('dropdown-account-btn')?.addEventListener('click', () => {
      profilePopover?.classList.add('hidden');
      window.location.href = './my-account.html';
    });

    document.getElementById('dropdown-logout-btn')?.addEventListener('click', () => {
      profilePopover?.classList.add('hidden');
      UI.confirmDialog({
        title: 'Log out of NIHAYA?',
        message: 'You will be signed out of the admin portal.',
        confirmLabel: 'Log out',
        danger: false,
        onConfirm: async () => {
          await auth.logout();
          window.location.replace('./login.html');
        },
      });
    });

    window.NIHAYA.app = {
      refreshCurrentPage,
      syncShell,
      refreshBadges: syncSidebarBadges,
    };

    refreshCurrentPage();
  }

  window.addEventListener('DOMContentLoaded', boot);
})();
