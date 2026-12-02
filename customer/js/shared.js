// ============================================================================
// FILE: customer/js/shared.js
// WHAT IT DOES:
//   Shared storefront helpers loaded on EVERY customer page:
//   - Backend API URL detection & apiFetch() helper
//   - Currency formatting (₱), HTML escaping, email validation, and color swatches
//   - Shopping cart storage (localStorage), stock sync, and header Cart badge
//   - Store QRPh/shipping settings loader
//   - Mobile navigation menu, toast popups, product cards, and quick color picker
//   - Daily storefront visitor tracking
//
// SEARCH TAGS:
//   [SEARCH: STORE-API]        [SEARCH: STORE-CART]       [SEARCH: STORE-COLORS]
//   [SEARCH: STORE-CARDS]      [SEARCH: STORE-TOAST]      [SEARCH: STORE-NAV]
// ============================================================================

'use strict';

// ----------------------------------------------------------------------------
// 1. BACKEND API CONFIGURATION & FETCH HELPER
// ----------------------------------------------------------------------------

// [SEARCH: STORE-API] Automatically picks the backend URL (default http://localhost:5000/api).
function getApiBaseUrl() {
  const override = window.__NIHAYA_ENV__?.API_BASE_URL;
  if (override) return String(override).replace(/\/+$/, '');

  const { protocol, hostname, port, origin } = window.location;
  if ((protocol === 'http:' || protocol === 'https:') && port === '5000') return `${origin}/api`;
  if ((protocol === 'http:' || protocol === 'https:') && hostname === '127.0.0.1') return 'http://127.0.0.1:5000/api';
  if ((protocol === 'http:' || protocol === 'https:') && hostname === 'localhost') return 'http://localhost:5000/api';
  if (hostname && (protocol === 'http:' || protocol === 'https:')) return `${origin}/api`;
  return 'http://localhost:5000/api';
}

const API_BASE_URL = getApiBaseUrl();
const API_ORIGIN = API_BASE_URL.replace(/\/api\/?$/, '');

// Sends a JSON HTTP request to /api/... and throws a clear error message if the server replies with an error.
async function apiFetch(path, options = {}) {
  const url = path.startsWith('http') ? path : `${API_BASE_URL}${path}`;
  const response = await fetch(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });

  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json')
    ? await response.json().catch(() => null)
    : await response.text().catch(() => '');

  if (!response.ok) {
    const msg = (payload && typeof payload === 'object' && payload.message) || `Request failed (${response.status})`;
    const err = new Error(msg);
    err.status = response.status;
    throw err;
  }
  return payload;
}

// Converts a relative "/uploads/..." path into a full URL pointing at the backend server.
function resolveMediaUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:') || /^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/')) return `${API_ORIGIN}${trimmed}`;
  return trimmed;
}

// ----------------------------------------------------------------------------
// 2. FORMATTING, VALIDATION & COLOR SWATCH HELPERS
// ----------------------------------------------------------------------------

function formatPeso(amount) {
  return '₱' + Number(amount || 0).toLocaleString('en-PH');
}

// Escapes special HTML characters (< > & " ') so database text can never inject scripts (XSS protection).
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

// [SEARCH: STORE-COLORS] Single shared color map used by Product Cards, Quick Color Modal, and Product Detail.
const COLOR_SWATCHES = {
  black: '#1f2937',
  white: '#f9fafb',
  silver: '#cbd5e1',
  gray: '#94a3b8',
  grey: '#94a3b8',
  'space gray': '#4b5563',
  gold: '#d4af37',
  yellow: '#facc15',
  blue: '#2563eb',
  navy: '#1e3a8a',
  green: '#15803d',
  purple: '#7e22ce',
  lavender: '#c084fc',
  pink: '#ec4899',
  red: '#dc2626',
  orange: '#f97316',
  titanium: '#9ca3af',
  midnight: '#111827',
  starlight: '#f3f0e6',
};

function getColorHex(colorName) {
  const lower = String(colorName || '').trim().toLowerCase();
  if (COLOR_SWATCHES[lower]) return COLOR_SWATCHES[lower];
  for (const [key, hex] of Object.entries(COLOR_SWATCHES)) {
    if (lower.includes(key)) return hex;
  }
  return '';
}

// ----------------------------------------------------------------------------
// 3. PRODUCT DATA CACHE & NORMALIZER
// ----------------------------------------------------------------------------

function normalizeProduct(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const stock = Math.max(0, Number(raw.stock) || 0);
  const visibilityStatus = raw.visibilityStatus || (stock > 0 ? 'Published' : 'Out of Stock');
  return {
    id: String(raw.id),
    name: raw.name || 'Untitled Product',
    brand: raw.brand || raw.specs?.brand || 'NIHAYA',
    category: raw.category || 'General',
    categorySlug: (raw.categorySlug || raw.category || '').toLowerCase(),
    price: Number(raw.price) || 0,
    stock,
    inStock: visibilityStatus === 'Published' && stock > 0,
    visibilityStatus,
    featured: Boolean(raw.featured),
    description: raw.description || '',
    boxContents: raw.boxContents || '',
    specs: raw.specs && typeof raw.specs === 'object' ? raw.specs : {},
    image: resolveMediaUrl(raw.image),
    gallery: Array.isArray(raw.gallery) ? raw.gallery.map(resolveMediaUrl).filter(Boolean) : [],
    colors: Array.isArray(raw.colors) ? raw.colors.map((c) => String(c || '').trim()).filter(Boolean) : [],
    sales: Number(raw.sales) || 0,
    date: raw.createdAt || new Date().toISOString(),
  };
}

// [SEARCH: STORE-API] Fetches public products and categories from backend and remembers them in memory.
const ProductStore = {
  cache: new Map(),

  remember(data) {
    if (Array.isArray(data)) {
      return data
        .map((raw) => {
          const p = normalizeProduct(raw);
          if (p) this.cache.set(p.id, p);
          return p;
        })
        .filter(Boolean);
    }
    const p = normalizeProduct(data);
    if (p) this.cache.set(p.id, p);
    return p;
  },

  find(id) {
    return this.cache.get(String(id)) || null;
  },

  async list(params = {}) {
    const qs = new URLSearchParams(params).toString();
    const data = await apiFetch(`/public/products${qs ? `?${qs}` : ''}`);
    return this.remember(Array.isArray(data) ? data : []);
  },

  async getById(id) {
    const data = await apiFetch(`/public/products/${encodeURIComponent(id)}`);
    return this.remember(data);
  },

  async getFeatured() {
    const data = await apiFetch('/public/products/featured');
    return data ? this.remember(data) : null;
  },

  async getPopular(limit = 4) {
    return this.list({ sort: 'best-selling', limit });
  },

  async listCategories() {
    const data = await apiFetch('/public/categories');
    return Array.isArray(data) ? data : [];
  },
};

// ----------------------------------------------------------------------------
// 4. PAYMENT & SHIPPING SETTINGS (QRPh + LBC Delivery + Store Pickup)
// ----------------------------------------------------------------------------

const DEFAULT_PAYMENT_SETTINGS = {
  methodLabel: 'QR Ph / InstaPay',
  accountName: 'NIHAYA Cellphone & Accessories',
  accountNumber: '',
  bankOrWallet: 'QR Ph · InstaPay',
  qrImage: 'assets/images/qr-instapay.jpg',
  instructions:
    'Scan or save our QR code on the next step. Works with GCash, Maya, GoTyme, SeaBank, BDO, BPI, and other InstaPay apps.',
  shippingFee: 250,
  deliveryLabel: 'Delivery (LBC)',
  pickupEnabled: true,
  pickupLabel: 'Store Pickup (Daet)',
  pickupAddress: 'Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte',
  pickupHours: 'Mon – Sun, 9:00 AM – 9:00 PM',
};

const PaymentConfig = {
  remote: null,

  get() {
    const r = this.remote || {};
    const rawFee = Number(r.shippingFee);
    const shippingFee = r.shippingFee !== undefined && Number.isFinite(rawFee) && rawFee >= 0
      ? rawFee
      : DEFAULT_PAYMENT_SETTINGS.shippingFee;

    return {
      methodLabel: r.methodLabel || DEFAULT_PAYMENT_SETTINGS.methodLabel,
      accountName: r.accountName || DEFAULT_PAYMENT_SETTINGS.accountName,
      accountNumber: r.accountNumber || DEFAULT_PAYMENT_SETTINGS.accountNumber,
      bankOrWallet: r.bankOrWallet || DEFAULT_PAYMENT_SETTINGS.bankOrWallet,
      qrImage: r.qrImage ? resolveMediaUrl(r.qrImage) : DEFAULT_PAYMENT_SETTINGS.qrImage,
      instructions: r.instructions || DEFAULT_PAYMENT_SETTINGS.instructions,
      shippingFee,
      deliveryLabel: r.deliveryLabel || DEFAULT_PAYMENT_SETTINGS.deliveryLabel,
      pickupEnabled: r.pickupEnabled === undefined ? DEFAULT_PAYMENT_SETTINGS.pickupEnabled : Boolean(r.pickupEnabled),
      pickupLabel: r.pickupLabel || DEFAULT_PAYMENT_SETTINGS.pickupLabel,
      pickupAddress: r.pickupAddress || DEFAULT_PAYMENT_SETTINGS.pickupAddress,
      pickupHours: r.pickupHours || DEFAULT_PAYMENT_SETTINGS.pickupHours,
    };
  },

  async load() {
    try {
      const data = await apiFetch('/public/payment-settings');
      if (data && typeof data === 'object') {
        this.remote = data;
      }
    } catch {
      // Keep safe defaults if server cannot be reached
    }
    return this.get();
  },
};

// ----------------------------------------------------------------------------
// 5. SHOPPING CART (localStorage + Live Inventory Sync + Navbar Counter)
// ----------------------------------------------------------------------------

// [SEARCH: STORE-CART] Loads cart safely from localStorage (resets once if legacy broken data exists).
function loadStoredCart() {
  if (!localStorage.getItem('nihaya_cart_cleaned')) {
    localStorage.removeItem('nihaya_cart');
    localStorage.setItem('nihaya_cart_cleaned', 'true');
    return [];
  }
  try {
    const parsed = JSON.parse(localStorage.getItem('nihaya_cart') || '[]');
    if (Array.isArray(parsed)) {
      return parsed.filter((item) => item && typeof item === 'object' && item.id);
    }
  } catch {
    localStorage.removeItem('nihaya_cart');
  }
  return [];
}

const Cart = {
  items: loadStoredCart(),

  // Unique key per cart row so the same phone in "Black" and "Gold" stay separate lines.
  getKey(productId, color = '') {
    return `${String(productId || '')}::${String(color || '').trim().toLowerCase()}`;
  },

  // Counts total quantity of one product across ALL its selected colors in the cart.
  getProductQty(productId, excludeKey = null) {
    const pid = String(productId || '');
    return this.items.reduce((sum, item) => {
      if (String(item.id) !== pid) return sum;
      if (excludeKey && this.getKey(item.id, item.color) === excludeKey) return sum;
      return sum + Math.max(1, Number(item.quantity) || 1);
    }, 0);
  },

  getTotalCount() {
    return this.items.reduce((sum, item) => sum + Math.max(1, Number(item?.quantity) || 1), 0);
  },

  save() {
    localStorage.setItem('nihaya_cart', JSON.stringify(this.items));
  },

  // Updates the "Cart [N]" badge in the top navigation bar.
  updateBadge() {
    const totalQty = this.getTotalCount();
    document.querySelectorAll('.nav__cart-count').forEach((link) => {
      if (totalQty > 0) {
        link.innerHTML = `Cart <span class="nav__cart-badge">${totalQty}</span>`;
        const badge = link.querySelector('.nav__cart-badge');
        if (badge) {
          badge.classList.add('badge-bump');
          setTimeout(() => badge.classList.remove('badge-bump'), 250);
        }
      } else {
        link.textContent = 'Cart';
      }
    });
  },

  // Refreshes prices, stock limits, and color availability in the cart against live backend products.
  async syncWithLiveProducts({ notifyOnChange = true, onUpdated = null } = {}) {
    if (this.items.length === 0) return false;

    let liveProducts = [];
    try {
      liveProducts = await ProductStore.list();
    } catch {
      return false;
    }

    const byId = new Map(liveProducts.map((p) => [String(p.id), p]));
    const usedQtyByProduct = new Map();
    let changed = false;

    for (const item of this.items) {
      const pid = String(item.id);
      const live = byId.get(pid);

      // Mark item unavailable if deleted, hidden, or out of stock
      if (!live || !live.inStock) {
        const reason = !live ? 'No longer available' : 'Out of stock';
        if (!item.unavailable || item.unavailableReason !== reason || item.selected || item.stock !== 0) {
          changed = true;
        }
        item.unavailable = true;
        item.unavailableReason = reason;
        item.stock = 0;
        item.selected = false;
        continue;
      }

      // Check if the customer's chosen color still exists on the product
      if (live.colors.length > 0 && item.color) {
        const matched = live.colors.find((c) => c.toLowerCase() === String(item.color).trim().toLowerCase());
        if (!matched) {
          if (!item.unavailable || item.selected) changed = true;
          item.unavailable = true;
          item.unavailableReason = `Color "${item.color}" is no longer available`;
          item.stock = 0;
          item.selected = false;
          continue;
        }
        item.color = matched;
      }

      // Update price/name/stock if admin edited the product
      if (
        Number(item.price) !== Number(live.price) ||
        item.name !== live.name ||
        item.brand !== live.brand ||
        Number(item.stock) !== Number(live.stock) ||
        item.unavailable
      ) {
        changed = true;
      }

      item.price = live.price;
      item.name = live.name;
      item.brand = live.brand;
      if (live.image) item.image = live.image;
      item.stock = live.stock;
      item.unavailable = false;
      item.unavailableReason = '';

      // Cap total quantity across all colors of this product to available stock
      const maxTotal = Math.max(1, Math.min(99, Number(live.stock) || 1));
      const alreadyUsed = usedQtyByProduct.get(pid) || 0;
      const remaining = Math.max(0, maxTotal - alreadyUsed);
      const currentQty = Math.max(1, Number(item.quantity) || 1);

      if (remaining <= 0) {
        item.unavailable = true;
        item.unavailableReason = 'Exceeds available stock';
        item.selected = false;
        changed = true;
        continue;
      }

      if (currentQty > remaining) {
        item.quantity = remaining;
        changed = true;
      }
      usedQtyByProduct.set(pid, alreadyUsed + item.quantity);
    }

    if (changed) {
      this.save();
      this.updateBadge();
      if (typeof onUpdated === 'function') onUpdated();
      if (notifyOnChange) {
        showToast('Cart updated', 'Prices or availability were refreshed to match current store inventory.');
      }
    }
    return changed;
  },
};

// ----------------------------------------------------------------------------
// 6. SHARED UI COMPONENTS (TOAST, PRODUCT CARDS, QUICK COLOR PICKER, NAV)
// ----------------------------------------------------------------------------

// [SEARCH: STORE-TOAST] Shows a green slide-in notification at the bottom-right corner.
function showToast(title, desc = '', actionText = null, actionHref = null) {
  let container = document.querySelector('.toast-container');
  if (!container) {
    container = document.createElement('div');
    container.className = 'toast-container';
    document.body.appendChild(container);
  }

  const toast = document.createElement('div');
  toast.className = 'toast';
  const actionHtml = actionText && actionHref
    ? `<a href="${escapeHtml(actionHref)}" class="toast__action">${escapeHtml(actionText)}</a>`
    : '';

  toast.innerHTML = `
    <span class="toast__icon">✓</span>
    <div class="toast__content">
      <span class="toast__title">${escapeHtml(title)}</span>
      ${desc ? `<span class="toast__desc">${escapeHtml(desc)}</span>` : ''}
    </div>
    ${actionHtml}
  `;

  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('toast--visible'));

  setTimeout(() => {
    toast.classList.remove('toast--visible');
    setTimeout(() => toast.remove(), 250);
  }, 3200);
}

// [SEARCH: STORE-COLORS] Popup modal asking the buyer to pick a color when clicking "Add to Cart"
// on a catalog card that has 2 or more color choices.
function openQuickColorModal(product, triggerButton) {
  document.getElementById('quick-color-modal')?.remove();

  let pickedColor = '';
  const overlay = document.createElement('div');
  overlay.id = 'quick-color-modal';
  overlay.className = 'quick-color-modal';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', `Choose color for ${product.name}`);

  const imgHtml = product.image
    ? `<img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.name)}" class="quick-color-modal__img" />`
    : '';

  overlay.innerHTML = `
    <div class="quick-color-modal__box">
      <div class="quick-color-modal__head">
        <div class="quick-color-modal__prod">
          ${imgHtml}
          <div>
            <div class="quick-color-modal__title">${escapeHtml(product.name)}</div>
            <div class="quick-color-modal__price">${formatPeso(product.price)}</div>
          </div>
        </div>
        <button type="button" class="quick-color-modal__close" aria-label="Close">&times;</button>
      </div>
      <div class="quick-color-modal__body">
        <p class="product-detail__qty-label" id="quick-color-label">Choose a color *</p>
        <div class="color-options-grid" role="radiogroup" aria-label="Choose product color">
          ${product.colors
            .map((color) => {
              const hex = getColorHex(color);
              return `
                <button type="button" class="color-option-btn" data-quick-color="${escapeHtml(color)}" role="radio" aria-checked="false">
                  ${hex ? `<span class="color-option-dot" style="background:${hex}"></span>` : ''}
                  <span>${escapeHtml(color)}</span>
                </button>`;
            })
            .join('')}
        </div>
        <span class="form-error" id="quick-color-error" role="alert">Please select a color to add to cart.</span>
      </div>
      <div class="quick-color-modal__actions">
        <button type="button" class="btn btn--secondary" data-quick-cancel>Cancel</button>
        <button type="button" class="btn btn--primary" id="quick-color-confirm">Add to Cart</button>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);
  const close = () => overlay.remove();

  overlay.querySelector('.quick-color-modal__close')?.addEventListener('click', close);
  overlay.querySelector('[data-quick-cancel]')?.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });

  const labelEl = overlay.querySelector('#quick-color-label');
  const bodyEl = overlay.querySelector('.quick-color-modal__body');

  overlay.querySelectorAll('[data-quick-color]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pickedColor = btn.dataset.quickColor || '';
      overlay.querySelectorAll('[data-quick-color]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('color-option-btn--selected', active);
        b.setAttribute('aria-checked', String(active));
      });
      bodyEl?.classList.remove('has-error');
      if (labelEl) {
        labelEl.innerHTML = `Color: <strong style="color:var(--color-primary)">${escapeHtml(pickedColor)}</strong>`;
      }
    });
  });

  overlay.querySelector('#quick-color-confirm')?.addEventListener('click', () => {
    if (!pickedColor) {
      bodyEl?.classList.add('has-error');
      return;
    }

    const maxStock = Math.max(1, Math.min(99, Number(product.stock) || 99));
    if (Cart.getProductQty(product.id) >= maxStock) {
      showToast('Stock limit reached', `Only ${maxStock} total available for ${product.name}.`);
      return;
    }

    const cartKey = Cart.getKey(product.id, pickedColor);
    const existing = Cart.items.find((i) => Cart.getKey(i.id, i.color) === cartKey);
    if (existing) {
      existing.quantity = (Number(existing.quantity) || 1) + 1;
      existing.selected = true;
      existing.stock = maxStock;
    } else {
      Cart.items.push({
        id: String(product.id),
        name: product.name,
        brand: product.brand,
        color: pickedColor,
        price: product.price,
        stock: maxStock,
        image: product.image || '',
        quantity: 1,
        selected: true,
      });
    }

    if (triggerButton) {
      triggerButton.classList.remove('btn--primary');
      triggerButton.classList.add('btn--added');
      triggerButton.textContent = '✓ Added';
    }
    Cart.save();
    Cart.updateBadge();
    showToast('Added to Cart!', `${product.name} (${pickedColor})`, 'View Cart', 'cart.html');
    close();
  });
}

// Adds or removes a product when clicking the "Add to Cart" button on a product card.
async function toggleCartFromCard(productId, button) {
  let product = ProductStore.find(productId);
  if (!product && productId) {
    try {
      product = await ProductStore.getById(productId);
    } catch {
      product = null;
    }
  }
  if (!product || !product.inStock) return;

  // Multi-color products ask the user which color they want first
  if (product.colors.length > 1) {
    openQuickColorModal(product, button);
    return;
  }

  const defaultColor = product.colors.length === 1 ? product.colors[0] : '';
  const cartKey = Cart.getKey(product.id, defaultColor);
  const existingIdx = Cart.items.findIndex((item) => Cart.getKey(item.id, item.color) === cartKey);

  if (existingIdx > -1) {
    Cart.items.splice(existingIdx, 1);
    button.classList.remove('btn--added');
    button.classList.add('btn--primary');
    button.textContent = 'Add to Cart';
    showToast('Removed from cart', product.name);
  } else {
    Cart.items.push({
      id: String(product.id),
      name: product.name,
      brand: product.brand,
      color: defaultColor,
      price: product.price,
      stock: Number(product.stock) || 99,
      image: product.image || '',
      quantity: 1,
      selected: true,
    });
    button.classList.remove('btn--primary');
    button.classList.add('btn--added');
    button.textContent = '✓ Added';
    showToast(
      'Added to Cart!',
      defaultColor ? `${product.name} (${defaultColor})` : product.name,
      'View Cart',
      'cart.html'
    );
  }

  Cart.save();
  Cart.updateBadge();
}

// [SEARCH: STORE-CARDS] Renders product cards inside any container (Home, Shop, or Search).
function renderProductGrid(items, container, { isEmptyStore = false, onResetFilters = null } = {}) {
  const target = container || document.querySelector('.products');
  if (!target) return;

  if (items.length === 0) {
    target.innerHTML = isEmptyStore
      ? `
        <div class="store-state-box">
          <p class="store-state-box__title">No products available yet</p>
          <p class="store-state-box__desc">Published products added in the NIHAYA Admin Dashboard will appear here automatically.</p>
        </div>`
      : `
        <div class="store-state-box">
          <p class="store-state-box__title">No products found</p>
          <p class="store-state-box__desc">Try adjusting your search or category filter to find what you're looking for.</p>
          ${onResetFilters ? '<button type="button" class="btn btn--secondary" data-action="reset-shop-filters">Reset Filters</button>' : ''}
        </div>`;

    if (onResetFilters) {
      target.querySelector('[data-action="reset-shop-filters"]')?.addEventListener('click', onResetFilters);
    }
    return;
  }

  const cardsHtml = items
    .map((product) => {
      const isAdded = Cart.items.some((item) => item.id === String(product.id));
      const imgHtml = product.image
        ? `<img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.name)}" loading="lazy" />`
        : '<span class="product-card__image-placeholder">No Image</span>';

      return `
        <div class="product-card" data-product-id="${escapeHtml(product.id)}">
          <div class="product-card__image">
            ${imgHtml}
            <span class="stock-badge ${product.inStock ? '' : 'stock-badge--out'}">${product.inStock ? 'In Stock' : 'Out of Stock'}</span>
          </div>
          <div class="product-card__details">
            <span class="product-card__brand">${escapeHtml(product.brand)}</span>
            <span class="product-card__name">${escapeHtml(product.name)}</span>
            <span class="product-card__price">${formatPeso(product.price)}</span>
          </div>
          <button
            class="btn ${isAdded ? 'btn--added' : 'btn--primary'} btn--add-to-cart"
            type="button"
            ${product.inStock ? '' : 'disabled style="opacity:0.6; cursor:not-allowed;"'}
          >
            ${isAdded ? '✓ Added' : product.inStock ? 'Add to Cart' : 'Out of Stock'}
          </button>
        </div>`;
    })
    .join('');

  target.innerHTML = `<div class="product-row">${cardsHtml}</div>`;

  // Wire "Add to Cart" clicks and card navigation to product-detail.html
  target.querySelectorAll('.btn--add-to-cart').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const productId = btn.closest('[data-product-id]')?.dataset.productId || '';
      toggleCartFromCard(productId, btn);
    });
  });

  target.querySelectorAll('.product-card[data-product-id]').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.btn--add-to-cart')) return;
      window.location.href = `product-detail.html?id=${encodeURIComponent(card.dataset.productId)}`;
    });
  });
}

// [SEARCH: STORE-NAV] Opens/closes the mobile hamburger menu on small screens.
function initMobileNav() {
  const toggle = document.querySelector('.nav__toggle');
  const nav = document.querySelector('.nav');
  if (!toggle || !nav) return;

  const closeMenu = () => {
    toggle.classList.remove('active');
    nav.classList.remove('nav--open');
  };

  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    toggle.classList.toggle('active');
    nav.classList.toggle('nav--open');
  });

  nav.querySelectorAll('.nav__link').forEach((link) => link.addEventListener('click', closeMenu));
  document.addEventListener('click', (e) => {
    if (!nav.contains(e.target) && !toggle.contains(e.target)) closeMenu();
  });
}

// Logs one daily storefront visit per browser session for the Admin Dashboard visitor stats.
function trackStorefrontVisit() {
  try {
    const today = new Date().toLocaleDateString('en-CA');
    if (sessionStorage.getItem('nihaya_visit_tracked') === today) return;
    sessionStorage.setItem('nihaya_visit_tracked', today);
    fetch(`${API_BASE_URL}/public/visit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: window.location.pathname || '/' }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Ignore storage/network errors
  }
}

// Run shared startup logic on every customer page
document.addEventListener('DOMContentLoaded', () => {
  initMobileNav();
  Cart.updateBadge();
  trackStorefrontVisit();
});

// Expose a clean global object so every page script (home.js, shop.js, checkout.js, etc.) can use these helpers
window.Store = {
  API_BASE_URL,
  apiFetch,
  resolveMediaUrl,
  formatPeso,
  escapeHtml,
  isValidEmail,
  getColorHex,
  ProductStore,
  PaymentConfig,
  Cart,
  showToast,
  renderProductGrid,
};
