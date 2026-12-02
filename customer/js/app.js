// API Configuration — Shared Backend & Database with Admin Dashboard
function resolveCustomerApiBase() {
  const override = window.__NIHAYA_ENV__?.API_BASE_URL;
  if (override) return String(override).replace(/\/+$/, "");
  const { protocol, hostname, port, origin } = window.location;
  if ((protocol === "http:" || protocol === "https:") && port === "5000") {
    return `${origin}/api`;
  }
  if ((protocol === "http:" || protocol === "https:") && hostname === "127.0.0.1") {
    return "http://127.0.0.1:5000/api";
  }
  if ((protocol === "http:" || protocol === "https:") && hostname === "localhost") {
    return "http://localhost:5000/api";
  }
  if (hostname && (protocol === "http:" || protocol === "https:")) {
    return `${origin}/api`;
  }
  return "http://localhost:5000/api";
}

const API_BASE_URL = resolveCustomerApiBase();
const API_ORIGIN = API_BASE_URL.replace(/\/api\/?$/, "");

const API = {
  products: {
    list: (params = {}) => {
      const qs = new URLSearchParams(params).toString();
      return `${API_BASE_URL}/public/products${qs ? `?${qs}` : ""}`;
    },
    featured: () => `${API_BASE_URL}/public/products/featured`,
    detail: (id) => `${API_BASE_URL}/public/products/${encodeURIComponent(id)}`,
    search: (query) =>
      `${API_BASE_URL}/public/products?q=${encodeURIComponent(query)}`,
  },
  checkout: {
    create: () => `${API_BASE_URL}/public/orders`,
    status: (id, token) =>
      `${API_BASE_URL}/public/orders/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`,
    paymentSettings: () => `${API_BASE_URL}/public/payment-settings`,
  },
  categories: {
    list: () => `${API_BASE_URL}/public/categories`,
  },
  inquiries: {
    create: () => `${API_BASE_URL}/public/inquiries`,
  },
  banner: {
    get: () => `${API_BASE_URL}/public/banner`,
    click: () => `${API_BASE_URL}/public/banner/click`,
  },
  visits: {
    track: () => `${API_BASE_URL}/public/visit`,
  },
};

/** Resolves relative `/uploads/...` media paths returned by the shared backend. */
function resolveMediaUrl(url) {
  if (!url || typeof url !== "string") return "";
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("data:") || /^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/")) return `${API_ORIGIN}${trimmed}`;
  return trimmed;
}

/** Normalizes a product record from the shared backend API for customer rendering. */
function normalizeProduct(p) {
  if (!p || typeof p !== "object") return null;
  const stock = Math.max(0, Number(p.stock) || 0);
  const visibilityStatus = p.visibilityStatus || (stock > 0 ? "Published" : "Out of Stock");
  const inStock = visibilityStatus === "Published" && stock > 0;
  return {
    id: String(p.id),
    name: p.name || "Untitled Product",
    brand: p.brand || p.specs?.brand || "NIHAYA",
    category: p.category || "General",
    categorySlug: (p.categorySlug || p.category || "").toLowerCase(),
    price: Number(p.price) || 0,
    stock,
    inStock,
    visibilityStatus,
    featured: Boolean(p.featured),
    description: p.description || "",
    boxContents: p.boxContents || "",
    specs: p.specs && typeof p.specs === "object" ? p.specs : {},
    image: resolveMediaUrl(p.image),
    gallery: Array.isArray(p.gallery)
      ? p.gallery.map(resolveMediaUrl).filter(Boolean)
      : [],
    sales: Number(p.sales) || 0,
    date: p.createdAt || new Date().toISOString(),
  };
}

// State Management

function loadStoredCart() {
  const isCleaned = localStorage.getItem("nihaya_cart_cleaned");
  if (!isCleaned) {
    localStorage.removeItem("nihaya_cart");
    localStorage.setItem("nihaya_cart_cleaned", "true");
    return [];
  }
  const stored = localStorage.getItem("nihaya_cart");
  if (stored) {
    try {
      return JSON.parse(stored);
    } catch (e) {}
  }
  return [];
}

function saveCart(items) {
  localStorage.setItem("nihaya_cart", JSON.stringify(items));
}

const initialCartItems = loadStoredCart();

const AppState = {
  cart: {
    items: initialCartItems,
    selectedIds: new Set(
      initialCartItems.filter((i) => i.selected).map((i) => i.id),
    ),
  },
  shop: {
    products: [],
    categories: [],
    loaded: false,
    error: null,
    activeCategory: "all",
    currentPage: 1,
    pageSize: 8,
    totalPages: 1,
    searchQuery: "",
    sortBy: "best-selling",
    filterStockOnly: false,
    filterPriceMax: null,
  },
  checkout: {
    step: 1,
    deliveryMethod: "delivery",
    paymentMethod: "qrph",
    paymentSettings: null,
    proofOfPayment: null,
    formData: {
      email: "",
      fullName: "",
      mobileNumber: "",
      deliveryAddress: "",
      notes: "",
    },
  },
};

// Utility Functions

// Format number as Philippine Peso currency (PHP)
function formatCurrency(amount) {
  return "₱" + Number(amount || 0).toLocaleString("en-PH");
}

// Generic fetch wrapper for shared backend API calls
async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
    ...options,
  });

  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json().catch(() => null)
    : await response.text().catch(() => "");

  if (!response.ok) {
    const msg =
      (payload && typeof payload === "object" && payload.message) ||
      `Request failed (${response.status})`;
    const err = new Error(msg);
    err.status = response.status;
    throw err;
  }

  return payload;
}

// Escape text before injecting into innerHTML to prevent XSS
function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Product Service — Fetches live published products exclusively from the shared backend database
const ProductService = {
  cache: new Map(),

  remember(items) {
    const list = Array.isArray(items) ? items : items ? [items] : [];
    list.forEach((raw) => {
      const p = normalizeProduct(raw);
      if (p && p.id) this.cache.set(String(p.id), p);
    });
    return Array.isArray(items)
      ? list.map((raw) => normalizeProduct(raw)).filter(Boolean)
      : normalizeProduct(items);
  },

  find(id) {
    return this.cache.get(String(id)) || null;
  },

  async list(params = {}) {
    const data = await apiRequest(API.products.list(params));
    return this.remember(Array.isArray(data) ? data : []);
  },

  async getById(id) {
    const data = await apiRequest(API.products.detail(id));
    return this.remember(data);
  },

  async getFeatured() {
    const data = await apiRequest(API.products.featured());
    return data ? this.remember(data) : null;
  },

  async getPopular(limit = 4) {
    const data = await apiRequest(
      API.products.list({ sort: "best-selling", limit }),
    );
    return this.remember(Array.isArray(data) ? data : []);
  },

  async listCategories() {
    const data = await apiRequest(API.categories.list());
    return Array.isArray(data) ? data : [];
  },
};

// Navigation

function initNavigation() {
  const toggle = document.querySelector(".nav__toggle");
  const nav = document.querySelector(".nav");

  if (toggle && nav) {
    toggle.addEventListener("click", (e) => {
      e.stopPropagation();
      toggle.classList.toggle("active");
      nav.classList.toggle("nav--open");
    });

    // Close nav on link click (mobile)
    nav.querySelectorAll(".nav__link").forEach((link) => {
      link.addEventListener("click", () => {
        toggle.classList.remove("active");
        nav.classList.remove("nav--open");
      });
    });

    // Close nav when clicking outside
    document.addEventListener("click", (e) => {
      if (!nav.contains(e.target) && !toggle.contains(e.target)) {
        toggle.classList.remove("active");
        nav.classList.remove("nav--open");
      }
    });
  }
}

// Update cart count badge in navbar
function updateCartCount(count) {
  const cartLinks = document.querySelectorAll(".nav__cart-count");
  cartLinks.forEach((link) => {
    if (count > 0) {
      link.innerHTML = `Cart <span class="nav__cart-badge">${count}</span>`;
      const badge = link.querySelector(".nav__cart-badge");
      if (badge) {
        badge.classList.add("badge-bump");
        setTimeout(() => badge.classList.remove("badge-bump"), 250);
      }
    } else {
      link.textContent = "Cart";
    }
  });
}

// Shop Page Functions

// Filter, sort, paginate, and render shop products
function applyShopFilters() {
  const productsContainer = document.querySelector(".products");
  if (!productsContainer) return;

  let filtered = [...AppState.shop.products];

  // 1. Filter by category
  if (AppState.shop.activeCategory && AppState.shop.activeCategory !== "all") {
    const activeCat = AppState.shop.activeCategory.toLowerCase();
    filtered = filtered.filter(
      (p) =>
        p.category.toLowerCase() === activeCat ||
        p.categorySlug === activeCat ||
        p.category.toLowerCase() + "s" === activeCat,
    );
  }

  // 2. Filter by search query
  if (AppState.shop.searchQuery.trim()) {
    const q = AppState.shop.searchQuery.toLowerCase().trim();
    filtered = filtered.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.brand.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q),
    );
  }

  // 3. Filter by stock
  if (AppState.shop.filterStockOnly) {
    filtered = filtered.filter((p) => p.inStock);
  }

  // 4. Filter by max price
  if (
    AppState.shop.filterPriceMax !== null &&
    !isNaN(AppState.shop.filterPriceMax)
  ) {
    filtered = filtered.filter((p) => p.price <= AppState.shop.filterPriceMax);
  }

  // 5. Sort
  switch (AppState.shop.sortBy) {
    case "price-low":
      filtered.sort((a, b) => a.price - b.price);
      break;
    case "price-high":
      filtered.sort((a, b) => b.price - a.price);
      break;
    case "newest":
      filtered.sort((a, b) => new Date(b.date) - new Date(a.date));
      break;
    case "best-selling":
    default:
      filtered.sort((a, b) => b.sales - a.sales);
      break;
  }

  // Update total pages & clamp current page
  const totalItems = filtered.length;
  const pageSize = AppState.shop.pageSize;
  AppState.shop.totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  if (AppState.shop.currentPage > AppState.shop.totalPages) {
    AppState.shop.currentPage = AppState.shop.totalPages;
  }
  if (AppState.shop.currentPage < 1) {
    AppState.shop.currentPage = 1;
  }

  // Update subtitle
  const startIdx = (AppState.shop.currentPage - 1) * pageSize;
  const pageItems = filtered.slice(startIdx, startIdx + pageSize);
  const subtitle = document.querySelector(".title-row__subtitle");
  if (subtitle) {
    subtitle.textContent = `Showing ${pageItems.length} of ${totalItems} items`;
  }

  // Render product grid
  renderProductGrid(pageItems);

  // Render pagination controls
  renderPagination(AppState.shop.totalPages, AppState.shop.currentPage);
}

// Render product cards into grid container
function renderProductGrid(items, container = null) {
  const productsContainer = container || document.querySelector(".products");
  if (!productsContainer) return;

  if (items.length === 0) {
    const isEmptyStore = AppState.shop.products.length === 0 && !container;
    productsContainer.innerHTML = isEmptyStore
      ? `
      <div class="store-state-box">
        <p class="store-state-box__title">No products available yet</p>
        <p class="store-state-box__desc">Published products added in the NIHAYA Admin Dashboard will appear here automatically.</p>
      </div>
    `
      : `
      <div class="store-state-box">
        <p class="store-state-box__title">No products found</p>
        <p class="store-state-box__desc">Try adjusting your search or category filter to find what you're looking for.</p>
        ${!container ? '<button type="button" class="btn btn--secondary" data-action="reset-shop-filters">Reset Filters</button>' : ""}
      </div>
    `;
    productsContainer
      .querySelector('[data-action="reset-shop-filters"]')
      ?.addEventListener("click", () => window.resetShopFilters());
    return;
  }

  let html = '<div class="product-row">';
  items.forEach((product) => {
    const isAdded = AppState.cart.items.some(
      (item) => item.id === String(product.id),
    );
    const imgHtml = product.image
      ? `<img src="${escapeHtml(product.image)}" alt="${escapeHtml(product.name)}" loading="lazy" />`
      : `<span class="product-card__image-placeholder">No Image</span>`;
    html += `
      <div class="product-card" data-product-id="${escapeHtml(product.id)}">
        <div class="product-card__image">
          ${imgHtml}
          <span class="stock-badge ${product.inStock ? "" : "stock-badge--out"}">${product.inStock ? "In Stock" : "Out of Stock"}</span>
        </div>
        <div class="product-card__details">
          <span class="product-card__brand">${escapeHtml(product.brand)}</span>
          <span class="product-card__name">${escapeHtml(product.name)}</span>
          <span class="product-card__price">${formatCurrency(product.price)}</span>
        </div>
        <button class="btn ${isAdded ? "btn--added" : "btn--primary"} btn--add-to-cart" type="button" ${product.inStock ? "" : 'disabled style="opacity:0.6; cursor:not-allowed;"'}>
          ${isAdded ? "✓ Added" : product.inStock ? "Add to Cart" : "Out of Stock"}
        </button>
      </div>
    `;
  });
  html += "</div>";

  productsContainer.innerHTML = html;

  // Re-attach event listeners to new cards
  initAddToCartButtons();
  initProductCardLinks();
}

// Reset all shop filters to default state
window.resetShopFilters = function () {
  AppState.shop.activeCategory = "all";
  AppState.shop.searchQuery = "";
  AppState.shop.sortBy = "best-selling";
  AppState.shop.currentPage = 1;
  AppState.shop.filterStockOnly = false;
  AppState.shop.filterPriceMax = null;

  // Reset category chips UI
  document.querySelectorAll(".chip[data-category]").forEach((c) => {
    c.classList.toggle("chip--active", c.dataset.category === "all");
  });

  // Reset search field UI
  const searchInput = document.querySelector(".search-field");
  if (searchInput) searchInput.value = "";

  // Reset sort UI
  const sortSelect = document.querySelector(".sort-select");
  if (sortSelect) sortSelect.value = "best-selling";

  applyShopFilters();
};

// Render pagination controls and page numbers
function renderPagination(totalPages, currentPage) {
  const pagination = document.querySelector(".pagination");
  if (!pagination) return;

  if (totalPages <= 1) {
    pagination.innerHTML = "";
    return;
  }

  let html = `<button class="pagination__btn" data-page="prev" type="button" ${currentPage === 1 ? 'disabled style="opacity:0.5;cursor:not-allowed;"' : ""}>‹</button>`;

  for (let i = 1; i <= totalPages; i++) {
    html += `<button class="pagination__btn ${i === currentPage ? "pagination__btn--active" : ""}" data-page="${i}" type="button">${i}</button>`;
  }

  html += `<button class="pagination__btn" data-page="next" type="button" ${currentPage === totalPages ? 'disabled style="opacity:0.5;cursor:not-allowed;"' : ""}>›</button>`;

  pagination.innerHTML = html;
  initPagination();
}

// Initialize category chip filtering
function initCategoryChips() {
  const chips = document.querySelectorAll(".chip[data-category]");
  chips.forEach((chip) => {
    chip.addEventListener("click", () => {
      chips.forEach((c) => c.classList.remove("chip--active"));
      chip.classList.add("chip--active");

      const category = chip.dataset.category;
      AppState.shop.activeCategory = category;
      AppState.shop.currentPage = 1;

      applyShopFilters();
    });
  });
}

// Initialize search functionality
function initSearch() {
  const searchField = document.querySelector(".search-field");
  const searchBtn = document.querySelector(".search-btn");

  if (searchField) {
    let searchTimeout;
    searchField.addEventListener("input", (e) => {
      clearTimeout(searchTimeout);
      searchTimeout = setTimeout(() => {
        AppState.shop.searchQuery = e.target.value;
        AppState.shop.currentPage = 1;
        applyShopFilters();
      }, 250);
    });

    searchField.addEventListener("keypress", (e) => {
      if (e.key === "Enter") {
        clearTimeout(searchTimeout);
        AppState.shop.searchQuery = searchField.value;
        AppState.shop.currentPage = 1;
        applyShopFilters();
      }
    });
  }

  if (searchBtn) {
    searchBtn.addEventListener("click", () => {
      const query = document.querySelector(".search-field")?.value || "";
      AppState.shop.searchQuery = query;
      AppState.shop.currentPage = 1;
      applyShopFilters();
    });
  }
}

// Initialize sorting dropdown handler
function initSort() {
  const sortSelect = document.querySelector(".sort-select");
  if (sortSelect) {
    sortSelect.addEventListener("change", (e) => {
      AppState.shop.sortBy = e.target.value;
      AppState.shop.currentPage = 1;
      applyShopFilters();
    });
  }
}

// Initialize filter button (interactive filter popover modal)
function initFilterModal() {
  const filterBtn = document.querySelector(".filter-btn");
  if (!filterBtn) return;

  // Check if modal already exists
  let modal = document.getElementById("filter-modal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "filter-modal";
    modal.className = "filter-modal-overlay";
    modal.innerHTML = `
      <div class="filter-modal-content">
        <div class="filter-modal-header">
          <h3 style="font-size: 18px; font-weight: 700; color: var(--color-text-dark);">Filter Products</h3>
          <button type="button" class="filter-modal-close" style="font-size: 20px; font-weight: 700; color: var(--color-text-muted); cursor: pointer; border:none; background:none;">✕</button>
        </div>
        <div class="divider" style="margin: 12px 0;"></div>
        <div style="display: flex; flex-direction: column; gap: 16px;">
          <div>
            <label style="font-size: 14px; font-weight: 600; color: var(--color-text-dark); display: block; margin-bottom: 6px;">Availability</label>
            <label style="display: flex; align-items: center; gap: 8px; font-size: 14px; cursor: pointer;">
              <input type="checkbox" id="filter-stock-only" style="width: 18px; height: 18px; accent-color: var(--color-primary); cursor: pointer;">
              In Stock Only
            </label>
          </div>
          <div>
            <label for="filter-price-max" style="font-size: 14px; font-weight: 600; color: var(--color-text-dark); display: block; margin-bottom: 6px;">Max Price (₱)</label>
            <input type="number" id="filter-price-max" placeholder="e.g. 20000" class="form-input" style="height: 40px; width: 100%; border-radius: 8px; padding: 8px 12px;">
          </div>
        </div>
        <div style="display: flex; gap: 10px; margin-top: 24px;">
          <button type="button" class="btn btn--primary" id="filter-apply-btn" style="flex: 1; padding: 10px 16px; font-size: 14px;">Apply Filter</button>
          <button type="button" class="btn btn--secondary" id="filter-reset-btn" style="flex: 1; padding: 10px 16px; font-size: 14px;">Clear</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    // Modal listeners
    const closeBtn = modal.querySelector(".filter-modal-close");
    const applyBtn = modal.querySelector("#filter-apply-btn");
    const resetBtn = modal.querySelector("#filter-reset-btn");
    const stockCheckbox = modal.querySelector("#filter-stock-only");
    const priceMaxInput = modal.querySelector("#filter-price-max");

    const closeModal = () => modal.classList.remove("active");
    closeBtn.addEventListener("click", closeModal);
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeModal();
    });

    applyBtn.addEventListener("click", () => {
      AppState.shop.filterStockOnly = stockCheckbox.checked;
      const maxVal = parseFloat(priceMaxInput.value);
      AppState.shop.filterPriceMax = isNaN(maxVal) ? null : maxVal;
      AppState.shop.currentPage = 1;
      applyShopFilters();
      closeModal();
      filterBtn.style.borderColor =
        AppState.shop.filterStockOnly || AppState.shop.filterPriceMax !== null
          ? "var(--color-primary)"
          : "";
      filterBtn.style.color =
        AppState.shop.filterStockOnly || AppState.shop.filterPriceMax !== null
          ? "var(--color-primary)"
          : "";
    });

    resetBtn.addEventListener("click", () => {
      stockCheckbox.checked = false;
      priceMaxInput.value = "";
      AppState.shop.filterStockOnly = false;
      AppState.shop.filterPriceMax = null;
      AppState.shop.currentPage = 1;
      applyShopFilters();
      closeModal();
      filterBtn.style.borderColor = "";
      filterBtn.style.color = "";
    });
  }

  filterBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    modal.classList.add("active");
  });
}

// Initialize pagination
function initPagination() {
  document.querySelectorAll(".pagination__btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      const page = btn.dataset.page;
      if (page === "prev") {
        if (AppState.shop.currentPage > 1) {
          AppState.shop.currentPage--;
        }
      } else if (page === "next") {
        if (AppState.shop.currentPage < AppState.shop.totalPages) {
          AppState.shop.currentPage++;
        }
      } else {
        AppState.shop.currentPage = parseInt(page);
      }

      applyShopFilters();

      // Scroll smoothly back to top of shop
      const shopCard = document.querySelector(".card");
      if (shopCard) {
        shopCard.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  });
}

// Add to cart handler
// Global Notification
function showToast(title, desc = "", actionText = null, actionHref = null) {
  let container = document.querySelector(".toast-container");
  if (!container) {
    container = document.createElement("div");
    container.className = "toast-container";
    document.body.appendChild(container);
  }

  const toast = document.createElement("div");
  toast.className = "toast";

  let actionHtml = "";
  if (actionText && actionHref) {
    actionHtml = `<a href="${actionHref}" class="toast__action">${actionText}</a>`;
  }

  toast.innerHTML = `
    <span class="toast__icon">✓</span>
    <div class="toast__content">
      <span class="toast__title">${escapeHtml(title)}</span>
      ${desc ? `<span class="toast__desc">${escapeHtml(desc)}</span>` : ""}
    </div>
    ${actionHtml}
  `;

  container.appendChild(toast);

  requestAnimationFrame(() => {
    toast.classList.add("toast--visible");
  });

  setTimeout(() => {
    toast.classList.remove("toast--visible");
    setTimeout(() => toast.remove(), 250);
  }, 3200);
}

// Add or remove item from cart
async function addToCart(productId, button) {
  const product = ProductService.find(productId);
  if (!product || !product.inStock) return;

  const existingIdx = AppState.cart.items.findIndex(
    (item) => item.id === String(productId),
  );

  if (existingIdx > -1) {
    // Remove if already added
    AppState.cart.items.splice(existingIdx, 1);
    AppState.cart.selectedIds.delete(String(productId));
    button.classList.remove("btn--added");
    button.classList.add("btn--primary");
    button.textContent = "Add to Cart";
    showToast("Removed from cart", product.name);
  } else {
    // Add to cart
    AppState.cart.items.push({
      id: String(product.id),
      name: product.name,
      brand: product.brand,
      price: product.price,
      image: product.image || "",
      quantity: 1,
      selected: true,
    });
    AppState.cart.selectedIds.add(String(product.id));
    button.classList.remove("btn--primary");
    button.classList.add("btn--added");
    button.textContent = "✓ Added";
    showToast("Added to Cart!", product.name, "View Cart", "cart.html");
  }

  saveCart(AppState.cart.items);
  updateCartCount(AppState.cart.items.length);
}

// Initialize Add to Cart button handlers across cards
function initAddToCartButtons() {
  document.querySelectorAll(".btn--add-to-cart").forEach((btn) => {
    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const productId =
        btn.closest("[data-product-id]")?.dataset.productId || "";
      addToCart(productId, btn);
    };
  });
}

// Cart Page Functions

// Render dynamic cart items from AppState.cart.items
function renderCartPage() {
  const container = document.querySelector(".cart-items");
  if (!container) return;

  const items = AppState.cart.items;
  const countEl = document.querySelector(".title-row__subtitle");
  if (countEl) {
    countEl.textContent = `${items.length} ${items.length === 1 ? "item" : "items"}`;
  }

  if (items.length === 0) {
    window.location.href = "cart-empty.html";
    return;
  }

  const allSelected = items.length > 0 && items.every((i) => i.selected);

  let html = `
    <div class="select-all">
      <div class="checkbox ${allSelected ? "checkbox--checked" : ""}" role="checkbox" aria-checked="${allSelected}" tabindex="0"></div>
      <span>Select all (${items.length})</span>
    </div>
    <div class="divider"></div>
  `;

  items.forEach((item) => {
    const thumbHtml = item.image
      ? `<img src="${escapeHtml(resolveMediaUrl(item.image))}" alt="${escapeHtml(item.name)}" />`
      : `<span style="font-size:12px;color:var(--color-text-muted);">Image</span>`;
    html += `
      <div class="cart-item" data-item-id="${escapeHtml(item.id)}" data-price="${item.price}">
        <div class="checkbox ${item.selected ? "checkbox--checked" : ""}" role="checkbox" aria-checked="${item.selected}" tabindex="0"></div>
        <div class="cart-item__image">
          ${thumbHtml}
        </div>
        <div class="cart-item__info">
          <div class="cart-item__top">
            <span class="cart-item__name">${escapeHtml(item.name)}</span>
            <span class="cart-item__price">${formatCurrency(item.price)}</span>
          </div>
          <span class="cart-item__brand">${escapeHtml(item.brand || "NIHAYA")}</span>
          <div class="quantity-control">
            <span class="quantity-control__btn" role="button" aria-label="Decrease quantity">−</span>
            <span class="quantity-control__value">${item.quantity || 1}</span>
            <span class="quantity-control__btn" role="button" aria-label="Increase quantity">+</span>
          </div>
          <button class="cart-item__remove" type="button">Remove</button>
        </div>
      </div>
      <div class="divider"></div>
    `;
  });

  html += `
    <div style="margin-top: 12px;">
      <a href="shop.html" class="btn btn--secondary">Continue Shopping</a>
    </div>
  `;

  container.innerHTML = html;

  initCheckboxes();
  initQuantityControls();
  initRemoveButtons();
  updateOrderSummary();
}

// Initialize checkbox toggling (click + keyboard Space/Enter + aria-checked sync)
function initCheckboxes() {
  document.querySelectorAll(".checkbox").forEach((checkbox) => {
    const toggle = () => {
      checkbox.classList.toggle("checkbox--checked");
      const isChecked = checkbox.classList.contains("checkbox--checked");
      checkbox.setAttribute("aria-checked", String(isChecked));

      // If this is "select all"
      if (checkbox.closest(".select-all")) {
        AppState.cart.items.forEach((item) => {
          item.selected = isChecked;
        });
        document.querySelectorAll(".cart-item .checkbox").forEach((cb) => {
          cb.classList.toggle("checkbox--checked", isChecked);
          cb.setAttribute("aria-checked", String(isChecked));
        });
      } else {
        const itemEl = checkbox.closest(".cart-item");
        const itemId = itemEl?.dataset.itemId;
        const item = AppState.cart.items.find((i) => i.id === itemId);
        if (item) {
          item.selected = isChecked;
        }
      }

      AppState.cart.selectedIds = new Set(
        AppState.cart.items.filter((i) => i.selected).map((i) => String(i.id)),
      );
      saveCart(AppState.cart.items);
      updateOrderSummary();
    };

    checkbox.onclick = toggle;
    checkbox.onkeydown = (e) => {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        toggle();
      }
    };
  });
}

// Initialize quantity controls
function initQuantityControls() {
  document.querySelectorAll(".quantity-control").forEach((control) => {
    const minusBtn = control.querySelector(
      ".quantity-control__btn:first-child",
    );
    const plusBtn = control.querySelector(".quantity-control__btn:last-child");
    const valueEl = control.querySelector(".quantity-control__value");
    const itemEl = control.closest(".cart-item");
    const itemId = itemEl?.dataset.itemId;

    if (minusBtn) {
      minusBtn.onclick = () => {
        let value = parseInt(valueEl.textContent);
        if (value > 1) {
          value--;
          valueEl.textContent = value;
          const item = AppState.cart.items.find((i) => i.id === itemId);
          if (item) item.quantity = value;
          saveCart(AppState.cart.items);
          updateOrderSummary();
        }
      };
    }

    if (plusBtn) {
      plusBtn.onclick = () => {
        let value = parseInt(valueEl.textContent);
        value++;
        valueEl.textContent = value;
        const item = AppState.cart.items.find((i) => i.id === itemId);
        if (item) item.quantity = value;
        saveCart(AppState.cart.items);
        updateOrderSummary();
      };
    }
  });
}

// Initialize remove item buttons
function initRemoveButtons() {
  document.querySelectorAll(".cart-item__remove").forEach((btn) => {
    btn.onclick = () => {
      const cartItem = btn.closest(".cart-item");
      const itemId = cartItem?.dataset.itemId;
      const divider = cartItem?.nextElementSibling;

      if (cartItem) {
        cartItem.style.transition = "opacity 0.3s, transform 0.3s";
        cartItem.style.opacity = "0";
        cartItem.style.transform = "translateX(-20px)";
        setTimeout(() => {
          const idx = AppState.cart.items.findIndex((i) => i.id === itemId);
          if (idx > -1) {
            AppState.cart.items.splice(idx, 1);
            saveCart(AppState.cart.items);
          }
          cartItem.remove();
          if (divider?.classList.contains("divider")) divider.remove();
          updateOrderSummary();
          updateCartCount(AppState.cart.items.length);
          const countEl = document.querySelector(".title-row__subtitle");
          if (countEl)
            countEl.textContent = `${AppState.cart.items.length} items`;
          checkEmptyCart();
        }, 300);
      }
    };
  });
}

// Recalculate subtotal, shipping fee, and total in cart summary
function updateOrderSummary() {
  const selectedItems = AppState.cart.items.filter((i) => i.selected);
  const selectedCount = selectedItems.length;

  const selectedCountEl = document.querySelector(
    '[data-summary="selected-count"]',
  );
  if (selectedCountEl) selectedCountEl.textContent = selectedCount;

  let subtotal = 0;
  selectedItems.forEach((item) => {
    subtotal += Number(item.price) * Number(item.quantity || 1);
  });

  const settings = getActivePaymentSettings();
  const configuredShipping = Math.max(0, Number(settings.shippingFee) || 0);
  const shippingFee = selectedCount > 0 ? configuredShipping : 0;
  const total = subtotal + shippingFee;

  const subtotalEl = document.querySelector('[data-summary="subtotal"]');
  if (subtotalEl) subtotalEl.textContent = formatCurrency(subtotal);

  const shippingLabelEl = document.querySelector('[data-summary="shipping-label"]');
  if (shippingLabelEl) {
    shippingLabelEl.textContent = settings.pickupEnabled
      ? `Shipping (${settings.deliveryLabel})`
      : `Shipping (${settings.deliveryLabel})`;
  }

  const shippingEl = document.querySelector('[data-summary="shipping"]');
  if (shippingEl) {
    shippingEl.textContent =
      selectedCount > 0 && shippingFee === 0 ? "Free" : formatCurrency(shippingFee);
  }

  const totalEl = document.querySelector('[data-summary="total"]');
  if (totalEl) totalEl.textContent = formatCurrency(total);

  const checkoutBtn = document.querySelector('[data-action="checkout"]');
  if (checkoutBtn) {
    checkoutBtn.textContent = `Checkout (${selectedCount})`;
    if (selectedCount === 0) {
      checkoutBtn.style.opacity = "0.5";
      checkoutBtn.style.pointerEvents = "none";
      checkoutBtn.setAttribute("aria-disabled", "true");
      checkoutBtn.setAttribute("tabindex", "-1");
      checkoutBtn.onclick = (e) => {
        e.preventDefault();
        showToast("No items selected", "Select at least one item to proceed to checkout.");
      };
    } else {
      checkoutBtn.style.opacity = "1";
      checkoutBtn.style.pointerEvents = "auto";
      checkoutBtn.removeAttribute("aria-disabled");
      checkoutBtn.removeAttribute("tabindex");
      checkoutBtn.onclick = null;
    }
  }

  const selectAllCheckbox = document.querySelector(".select-all .checkbox");
  const allSelected =
    AppState.cart.items.length > 0 &&
    selectedCount === AppState.cart.items.length;
  if (selectAllCheckbox) {
    selectAllCheckbox.classList.toggle("checkbox--checked", allSelected);
    selectAllCheckbox.setAttribute("aria-checked", String(allSelected));
  }
}

// Render order summary items and totals on checkout page
function renderCheckoutSummary() {
  const summaryContainer = document.querySelector(
    "#checkout-step-2 .order-summary",
  );
  if (!summaryContainer) return;

  const itemsToRender = AppState.cart.items.filter((i) => i.selected);
  if (itemsToRender.length === 0) {
    window.location.replace(
      AppState.cart.items.length > 0 ? "cart.html" : "cart-empty.html",
    );
    return;
  }

  let itemsHtml = `<h2 class="order-summary__title">Order Summary</h2>`;

  let subtotal = 0;
  itemsToRender.forEach((item) => {
    const itemTotal = Number(item.price) * Number(item.quantity || 1);
    subtotal += itemTotal;
    const thumbImg = item.image
      ? `<img src="${escapeHtml(resolveMediaUrl(item.image))}" alt="" />`
      : "";
    itemsHtml += `
      <div class="order-summary__item">
        <div class="order-summary__thumb">${thumbImg}</div>
        <span class="order-summary__item-name">${escapeHtml(item.name)} × ${item.quantity || 1}</span>
        <span class="order-summary__item-price">${formatCurrency(itemTotal)}</span>
      </div>
    `;
  });

  const settings = getActivePaymentSettings();
  const isPickup = AppState.checkout.deliveryMethod === "pickup";
  const shippingFee = itemsToRender.length > 0 ? getActiveShippingFee() : 0;
  const total = subtotal + shippingFee;
  const shippingLabel = isPickup
    ? settings.pickupLabel
    : `Shipping (${settings.deliveryLabel})`;
  const shippingValueText = shippingFee === 0 ? "Free" : formatCurrency(shippingFee);

  itemsHtml += `
    <div class="divider"></div>
    <div class="order-summary__row">
      <span class="order-summary__label">Subtotal</span>
      <span class="order-summary__value">${formatCurrency(subtotal)}</span>
    </div>
    <div class="order-summary__row">
      <span class="order-summary__label">${escapeHtml(shippingLabel)}</span>
      <span class="order-summary__value">${escapeHtml(shippingValueText)}</span>
    </div>
    <div class="divider"></div>
    <div class="order-summary__row order-summary__total">
      <span class="order-summary__label">Total</span>
      <span class="order-summary__value">${formatCurrency(total)}</span>
    </div>
    <button class="btn btn--primary btn--full" data-action="place-order" type="button">Place Order</button>
    <button class="btn btn--secondary btn--full" id="btn-back-to-step-1" type="button">Back</button>
  `;

  summaryContainer.innerHTML = itemsHtml;
  initPlaceOrder();
  const backBtn = document.getElementById("btn-back-to-step-1");
  if (backBtn) {
    backBtn.onclick = () => {
      document.getElementById("checkout-step-2").style.display = "none";
      document.getElementById("checkout-step-1").style.display = "block";
      window.scrollTo({ top: 0, behavior: "smooth" });
    };
  }
}

// Redirect to empty cart page if no items remain
function checkEmptyCart() {
  const items = document.querySelectorAll(".cart-item");
  if (items.length === 0) {
    window.location.href = "cart-empty.html";
  }
}

// Checkout Page Functions (Step 1: Email -> Step 2: Delivery & Payment)

// Validate customer email format using regex
function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

// Initialize 2-step checkout flow (Step 1 email gate -> Step 2 delivery/payment)
function initCheckoutFlow() {
  const step1Card = document.getElementById("checkout-step-1");
  const step2Card = document.getElementById("checkout-step-2");
  const emailInput = document.getElementById("contact-email-input");
  const emailGroup = document.getElementById("contact-email-group");
  const emailError = document.getElementById("contact-email-error");
  const btnContinue = document.getElementById("btn-step-1-continue");
  const btnBack = document.getElementById("btn-back-to-step-1");
  const btnEditEmail = document.getElementById("btn-edit-email");
  const displayEmail = document.getElementById("display-contact-email");

  if (!step1Card || !step2Card) return;

  // Restore existing email from state / storage if available
  const savedEmail =
    sessionStorage.getItem("nihaya_customer_email") ||
    AppState.checkout.formData.email ||
    "";
  if (savedEmail && emailInput) {
    emailInput.value = savedEmail;
  }

  // Clear email error on input
  if (emailInput) {
    emailInput.addEventListener("input", () => {
      emailGroup?.classList.remove("has-error");
    });

    emailInput.addEventListener("keypress", (e) => {
      if (e.key === "Enter") {
        btnContinue?.click();
      }
    });
  }

  // Continue to Step 2
  if (btnContinue) {
    btnContinue.addEventListener("click", () => {
      const emailValue = emailInput?.value.trim() || "";

      if (!isValidEmail(emailValue)) {
        emailGroup?.classList.add("has-error");
        if (emailError) {
          emailError.textContent = emailValue
            ? "Enter a valid email address, like name@gmail.com"
            : "Email address is required";
        }
        emailInput?.focus();
        return;
      }

      emailGroup?.classList.remove("has-error");
      AppState.checkout.formData.email = emailValue;
      sessionStorage.setItem("nihaya_customer_email", emailValue);

      if (displayEmail) {
        displayEmail.textContent = emailValue;
      }

      // Transition to Step 2
      step1Card.style.display = "none";
      step2Card.style.display = "block";
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  // Back to Step 1
  const goBackToStep1 = () => {
    step2Card.style.display = "none";
    step1Card.style.display = "block";
    window.scrollTo({ top: 0, behavior: "smooth" });
    emailInput?.focus();
  };

  if (btnBack) btnBack.addEventListener("click", goBackToStep1);
  if (btnEditEmail) btnEditEmail.addEventListener("click", goBackToStep1);
}

// Initialize payment method selection
function initPaymentOptions() {
  const proofPaymentLabel = document.getElementById("proof-payment-label");
  document.querySelectorAll(".payment-option").forEach((option) => {
    option.addEventListener("click", () => {
      document
        .querySelectorAll(".payment-option")
        .forEach((o) => o.classList.remove("payment-option--selected"));
      option.classList.add("payment-option--selected");
      AppState.checkout.paymentMethod = option.dataset.payment;
      const labelText = option
        .querySelector(".payment-option__label")
        ?.textContent?.trim();
      if (proofPaymentLabel && labelText) {
        proofPaymentLabel.textContent = labelText;
      }
    });
  });
}

// Proof of payment upload (click, drag-and-drop, preview & validation)
const PROOF_ALLOWED_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
];
const PROOF_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

function setProofError(message) {
  const dropzone = document.getElementById("proof-dropzone");
  const errorEl = document.getElementById("proof-error");
  if (message) {
    dropzone?.classList.add("has-error");
    if (errorEl) {
      errorEl.textContent = message;
      errorEl.classList.add("is-visible");
    }
  } else {
    dropzone?.classList.remove("has-error");
    errorEl?.classList.remove("is-visible");
  }
}

function validateProofOfPayment() {
  const fileInput = document.getElementById("proof-of-payment-input");
  if (!fileInput) return true;
  if (!AppState.checkout.proofOfPayment) {
    setProofError(
      "Please upload your proof of payment before placing your order.",
    );
    return false;
  }
  setProofError("");
  return true;
}

function initProofOfPayment() {
  const fileInput = document.getElementById("proof-of-payment-input");
  const dropzone = document.getElementById("proof-dropzone");
  const preview = document.getElementById("proof-preview");
  const thumb = document.getElementById("proof-thumb");
  const filenameEl = document.getElementById("proof-filename");
  const sizeEl = document.getElementById("proof-size");
  const removeBtn = document.getElementById("proof-remove-btn");

  if (!fileInput || !dropzone || !preview) return;

  const formatSize = (bytes) => {
    const kb = Math.max(1, Math.round(bytes / 1024));
    return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
  };

  const clearFile = () => {
    AppState.checkout.proofOfPayment = null;
    fileInput.value = "";
    preview.hidden = true;
    dropzone.style.display = "flex";
    if (thumb) thumb.innerHTML = "";
    setProofError("");
  };

  const handleFile = (file) => {
    if (!file) return;

    if (!PROOF_ALLOWED_TYPES.includes(file.type)) {
      clearFile();
      setProofError("Unsupported file type. Please upload PNG, JPG, WEBP, or PDF.");
      return;
    }

    if (file.size > PROOF_MAX_BYTES) {
      clearFile();
      setProofError("File is too large. Maximum allowed size is 5 MB.");
      return;
    }

    AppState.checkout.proofOfPayment = file;
    setProofError("");
    if (filenameEl) filenameEl.textContent = file.name;
    if (sizeEl) sizeEl.textContent = `${formatSize(file.size)} · Ready to submit`;

    if (thumb) {
      if (file.type.startsWith("image/")) {
        const reader = new FileReader();
        reader.onload = (ev) => {
          thumb.innerHTML = `<img src="${ev.target.result}" alt="Proof of payment preview" />`;
        };
        reader.readAsDataURL(file);
      } else {
        thumb.textContent = "PDF";
      }
    }

    dropzone.style.display = "none";
    preview.hidden = false;
  };

  fileInput.addEventListener("change", (e) => {
    handleFile(e.target.files?.[0]);
  });

  ["dragenter", "dragover"].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.add("is-dragover");
    });
  });

  ["dragleave", "drop"].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragover");
    });
  });

  dropzone.addEventListener("drop", (e) => {
    const file = e.dataTransfer?.files?.[0];
    handleFile(file);
  });

  removeBtn?.addEventListener("click", clearFile);
}

// Validate individual form field
function validateField(field) {
  const group = field.closest(".form-group");
  const value = field.value.trim();
  let valid = true;

  if (field.dataset.field === "mobile") {
    const cleaned = value.replace(/\s/g, "");
    valid = /^09\d{9}$/.test(cleaned);
  } else if (field.dataset.field === "fullname") {
    valid = value.length >= 2;
  } else if (field.dataset.field === "address") {
    valid = value.length >= 5;
  } else {
    valid = value.length > 0;
  }

  if (!valid) {
    group?.classList.add("has-error");
    group?.classList.remove("is-valid");
  } else {
    group?.classList.remove("has-error");
    group?.classList.add("is-valid");
  }

  return valid;
}

// Default QR Ph / InstaPay & fulfillment settings (overridden live from GET /api/public/payment-settings)
const DEFAULT_QRPH_SETTINGS = {
  methodLabel: "QR Ph / InstaPay",
  accountName: "NIHAYA Cellphone & Accessories",
  accountNumber: "",
  bankOrWallet: "QR Ph · InstaPay",
  qrImage: "assets/images/qr-instapay.jpg",
  instructions:
    "Scan or save our QR code on the next step. Works with GCash, Maya, GoTyme, SeaBank, BDO, BPI, and other InstaPay apps.",
  shippingFee: 250,
  deliveryLabel: "Delivery (LBC)",
  pickupEnabled: true,
  pickupLabel: "Store Pickup (Daet)",
  pickupAddress: "Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte",
  pickupHours: "Mon – Sun, 9:00 AM – 9:00 PM",
};

let paymentCountdownInterval = null;

function getCheckoutTotalText() {
  return (
    document
      .querySelector(
        "#checkout-step-2 .order-summary__total .order-summary__value",
      )
      ?.textContent?.trim() || "₱0"
  );
}

function getActivePaymentSettings() {
  const remote = AppState.checkout.paymentSettings || {};
  const rawFee = Number(remote.shippingFee);
  const shippingFee =
    remote.shippingFee !== undefined && Number.isFinite(rawFee) && rawFee >= 0
      ? rawFee
      : DEFAULT_QRPH_SETTINGS.shippingFee;
  return {
    methodLabel: remote.methodLabel || DEFAULT_QRPH_SETTINGS.methodLabel,
    accountName: remote.accountName || DEFAULT_QRPH_SETTINGS.accountName,
    accountNumber: remote.accountNumber || DEFAULT_QRPH_SETTINGS.accountNumber,
    bankOrWallet: remote.bankOrWallet || DEFAULT_QRPH_SETTINGS.bankOrWallet,
    qrImage: remote.qrImage
      ? resolveMediaUrl(remote.qrImage)
      : DEFAULT_QRPH_SETTINGS.qrImage,
    instructions: remote.instructions || DEFAULT_QRPH_SETTINGS.instructions,
    shippingFee,
    deliveryLabel: remote.deliveryLabel || DEFAULT_QRPH_SETTINGS.deliveryLabel,
    pickupEnabled:
      remote.pickupEnabled === undefined
        ? DEFAULT_QRPH_SETTINGS.pickupEnabled
        : Boolean(remote.pickupEnabled),
    pickupLabel: remote.pickupLabel || DEFAULT_QRPH_SETTINGS.pickupLabel,
    pickupAddress: remote.pickupAddress || DEFAULT_QRPH_SETTINGS.pickupAddress,
    pickupHours: remote.pickupHours || DEFAULT_QRPH_SETTINGS.pickupHours,
  };
}

function getActiveShippingFee() {
  if (AppState.checkout.deliveryMethod === "pickup") return 0;
  const settings = getActivePaymentSettings();
  return Math.max(0, Number(settings.shippingFee) || 0);
}

function syncDeliveryMethodUI() {
  const settings = getActivePaymentSettings();
  if (!settings.pickupEnabled && AppState.checkout.deliveryMethod === "pickup") {
    AppState.checkout.deliveryMethod = "delivery";
  }

  const isPickup = AppState.checkout.deliveryMethod === "pickup";
  const deliveryOpt = document.getElementById("fulfillment-option-delivery");
  const pickupOpt = document.getElementById("fulfillment-option-pickup");
  const deliveryLabelEl = document.getElementById("checkout-delivery-label");
  const deliveryFeeBadge = document.getElementById("checkout-delivery-fee-badge");
  const pickupLabelEl = document.getElementById("checkout-pickup-label");
  const pickupAddrEl = document.getElementById("pickup-location-address");
  const pickupHoursEl = document.getElementById("pickup-location-hours");
  const addressGroup = document.getElementById("delivery-address-group");
  const pickupCard = document.getElementById("pickup-location-card");
  const detailsHeading = document.getElementById("checkout-details-heading");

  if (deliveryLabelEl) deliveryLabelEl.textContent = settings.deliveryLabel;
  if (deliveryFeeBadge) {
    deliveryFeeBadge.textContent =
      settings.shippingFee === 0 ? "FREE" : formatCurrency(settings.shippingFee);
    deliveryFeeBadge.classList.toggle(
      "fulfillment-option__badge--free",
      settings.shippingFee === 0,
    );
  }
  if (pickupLabelEl) pickupLabelEl.textContent = settings.pickupLabel;
  if (pickupAddrEl) pickupAddrEl.textContent = settings.pickupAddress;
  if (pickupHoursEl) pickupHoursEl.textContent = `Hours: ${settings.pickupHours}`;

  if (pickupOpt) {
    pickupOpt.hidden = !settings.pickupEnabled;
    pickupOpt.style.display = settings.pickupEnabled ? "" : "none";
  }

  if (deliveryOpt) {
    deliveryOpt.classList.toggle("payment-option--selected", !isPickup);
    deliveryOpt.setAttribute("aria-checked", String(!isPickup));
  }
  if (pickupOpt) {
    pickupOpt.classList.toggle("payment-option--selected", isPickup);
    pickupOpt.setAttribute("aria-checked", String(isPickup));
  }

  if (addressGroup) {
    addressGroup.style.display = isPickup ? "none" : "";
    if (isPickup) {
      addressGroup.classList.remove("has-error");
    }
  }
  if (pickupCard) {
    pickupCard.hidden = !isPickup;
  }
  if (detailsHeading) {
    detailsHeading.textContent = isPickup ? "Pickup contact details" : "Delivery details";
  }

  renderCheckoutSummary();
  renderPaymentStep({ startTimer: false });
}

function initDeliveryOptions() {
  const options = document.querySelectorAll(".fulfillment-option[data-delivery]");
  if (!options.length) return;

  const selectMethod = (method) => {
    const settings = getActivePaymentSettings();
    if (method === "pickup" && !settings.pickupEnabled) return;
    AppState.checkout.deliveryMethod = method === "pickup" ? "pickup" : "delivery";
    syncDeliveryMethodUI();
  };

  options.forEach((opt) => {
    opt.addEventListener("click", () => selectMethod(opt.dataset.delivery));
    opt.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        selectMethod(opt.dataset.delivery);
      }
    });
  });

  syncDeliveryMethodUI();
}

// Fetch live QRPh, shipping & store pickup settings configured in Admin My Account
async function loadPaymentSettings() {
  try {
    const data = await apiRequest(API.checkout.paymentSettings());
    if (data && typeof data === "object") {
      AppState.checkout.paymentSettings = data;
      const labelEl = document.getElementById("checkout-qrph-label");
      const subEl = document.getElementById("checkout-qrph-sub");
      if (labelEl && data.methodLabel) {
        labelEl.textContent = data.methodLabel;
      }
      if (subEl && data.instructions) {
        subEl.textContent = data.instructions;
      }
      if (document.body.dataset.page === "cart") {
        updateOrderSummary();
      } else {
        syncDeliveryMethodUI();
      }
    }
  } catch {
    // Keep default fallback if backend is temporarily unreachable
  }
}

function startPaymentCountdown() {
  const timerEl = document.getElementById("payment-countdown");
  if (!timerEl) return;

  if (paymentCountdownInterval) {
    clearInterval(paymentCountdownInterval);
  }

  let secondsLeft = 15 * 60 - 1;
  const renderTimer = () => {
    const mins = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
    const secs = String(secondsLeft % 60).padStart(2, "0");
    timerEl.textContent = `${mins}:${secs}`;
  };

  renderTimer();
  paymentCountdownInterval = setInterval(() => {
    if (secondsLeft > 0) {
      secondsLeft--;
      renderTimer();
    } else {
      clearInterval(paymentCountdownInterval);
      paymentCountdownInterval = null;
    }
  }, 1000);
}

// Save a clean downloadable QR slip PNG (falls back to raw QR image if canvas export is blocked)
function savePaymentQRCode() {
  const settings = getActivePaymentSettings();
  const img = document.getElementById("payment-qr-img");
  const totalText = getCheckoutTotalText();

  if (img && img.complete && img.naturalWidth > 0) {
    try {
      const canvas = document.createElement("canvas");
      const w = 900;
      const h = 1080;
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = "#12301f";
      ctx.font = "600 34px Inter, Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(settings.accountName, w / 2, 76);

      ctx.fillStyle = "#295b53";
      ctx.font = "500 22px Inter, Arial, sans-serif";
      ctx.fillText(settings.methodLabel, w / 2, 114);

      const qrSize = 720;
      ctx.drawImage(img, (w - qrSize) / 2, 150, qrSize, qrSize);

      ctx.fillStyle = "#0f6b36";
      ctx.font = "700 32px Inter, Arial, sans-serif";
      ctx.fillText(`Total: ${totalText}`, w / 2, 945);

      ctx.fillStyle = "#295b53";
      ctx.font = "400 20px Inter, Arial, sans-serif";
      ctx.fillText(
        "Scan or upload in GCash, Maya, GoTyme, or any InstaPay app",
        w / 2,
        988,
      );

      const link = document.createElement("a");
      link.download = "NIHAYA-QRPh-InstaPay.png";
      link.href = canvas.toDataURL("image/png");
      link.click();
      showToast("QR code saved", "Upload it in your e-wallet's QR scanner.");
      return;
    } catch (err) {
      // Fallback for file:// tainted canvas restriction
    }
  }

  const link = document.createElement("a");
  link.download = "NIHAYA-QRPh-InstaPay.jpg";
  link.href = settings.qrImage;
  link.click();
  showToast("QR code saved", "Upload it in your e-wallet's QR scanner.");
}

// Populate Step 3 with live QRPh settings, order total, and optional payment countdown
function renderPaymentStep({ startTimer = true } = {}) {
  const settings = getActivePaymentSettings();
  const totalText = getCheckoutTotalText();

  const headingEl = document.getElementById("payment-step-heading");
  const totalEl = document.getElementById("payment-step-total");
  const howTotalEl = document.getElementById("payment-how-total");
  const modalTotalEl = document.getElementById("qr-modal-total");
  const accNameEl = document.getElementById("payment-account-name");
  const qrSubEl = document.getElementById("payment-qr-sub");
  const qrImgEl = document.getElementById("payment-qr-img");
  const modalImgEl = document.getElementById("qr-modal-img");
  const modalMerchantEl = document.getElementById("qr-modal-merchant");
  const shippingNoteEl = document.getElementById("payment-shipping-note");

  if (headingEl) headingEl.textContent = `Pay with ${settings.methodLabel}`;
  if (totalEl) totalEl.textContent = totalText;
  if (howTotalEl) howTotalEl.textContent = totalText;
  if (modalTotalEl) modalTotalEl.textContent = totalText;
  if (accNameEl) accNameEl.textContent = settings.accountName;
  if (qrSubEl) qrSubEl.textContent = settings.bankOrWallet;
  if (modalMerchantEl) modalMerchantEl.textContent = settings.accountName;
  if (qrImgEl && settings.qrImage) qrImgEl.src = settings.qrImage;
  if (modalImgEl && settings.qrImage) modalImgEl.src = settings.qrImage;
  if (shippingNoteEl) {
    if (AppState.checkout.deliveryMethod === "pickup") {
      shippingNoteEl.textContent = `${settings.pickupLabel} (Free)`;
    } else {
      const fee = Math.max(0, Number(settings.shippingFee) || 0);
      shippingNoteEl.textContent =
        fee === 0
          ? `${settings.deliveryLabel} (Free shipping)`
          : `Includes ${formatCurrency(fee)} ${settings.deliveryLabel}`;
    }
  }

  if (startTimer) {
    startPaymentCountdown();
  }
}

// Initialize Step 3 controls (Copy amount, Save QR, Enlarge QR modal, Back, Confirm)
function initPaymentStep() {
  const step2Card = document.getElementById("checkout-step-2");
  const step3Card = document.getElementById("checkout-step-3");
  const copyAmountBtn = document.getElementById("btn-copy-amount");
  const saveQrBtn = document.getElementById("btn-save-qr");
  const modalSaveQrBtn = document.getElementById("btn-modal-save-qr");
  const qrSurfaceBtn = document.getElementById("btn-qr-surface");
  const enlargeQrBtn = document.getElementById("btn-enlarge-qr");
  const qrModal = document.getElementById("qr-lightbox-modal");
  const closeQrModalBtn = document.getElementById("btn-close-qr-modal");
  const backBtn = document.getElementById("btn-back-to-step-2");
  const confirmBtn = document.getElementById("btn-confirm-payment");

  if (copyAmountBtn) {
    copyAmountBtn.addEventListener("click", () => {
      const totalText = getCheckoutTotalText();
      const numericAmount = totalText.replace(/[^\d.]/g, "");
      navigator.clipboard?.writeText(numericAmount || totalText).catch(() => {});
      copyAmountBtn.textContent = "Copied";
      showToast("Amount copied", `${totalText} copied to clipboard.`);
      setTimeout(() => {
        copyAmountBtn.textContent = "Copy";
      }, 1500);
    });
  }

  saveQrBtn?.addEventListener("click", savePaymentQRCode);
  modalSaveQrBtn?.addEventListener("click", savePaymentQRCode);

  if (qrModal) {
    let lastTrigger = null;
    const openModal = (trigger) => {
      lastTrigger = trigger || null;
      qrModal.hidden = false;
      closeQrModalBtn?.focus();
    };
    const closeModal = () => {
      qrModal.hidden = true;
      lastTrigger?.focus();
    };

    qrSurfaceBtn?.addEventListener("click", (e) => openModal(e.currentTarget));
    enlargeQrBtn?.addEventListener("click", (e) => openModal(e.currentTarget));
    closeQrModalBtn?.addEventListener("click", closeModal);
    qrModal.addEventListener("click", (e) => {
      if (e.target === qrModal) closeModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !qrModal.hidden) closeModal();
    });
  }

  if (backBtn && step2Card && step3Card) {
    backBtn.addEventListener("click", () => {
      if (paymentCountdownInterval) {
        clearInterval(paymentCountdownInterval);
        paymentCountdownInterval = null;
      }
      step3Card.style.display = "none";
      step2Card.style.display = "block";
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  if (confirmBtn) {
    confirmBtn.addEventListener("click", (e) => {
      e.preventDefault();
      submitPaymentAndOrder();
    });
  }
}

// Validate checkout delivery form (Step 2)
function validateCheckoutForm() {
  let isValid = true;
  const isPickup = AppState.checkout.deliveryMethod === "pickup";
  const requiredFields = document.querySelectorAll(
    "#checkout-step-2 [data-required]",
  );

  requiredFields.forEach((field) => {
    if (isPickup && field.dataset.field === "address") {
      field.closest(".form-group")?.classList.remove("has-error");
      return;
    }
    if (!validateField(field)) {
      isValid = false;
    }
  });

  return isValid;
}

// Initialize form validation on input and blur
function initFormValidation() {
  const requiredFields = document.querySelectorAll(
    "#checkout-step-2 [data-required]",
  );

  requiredFields.forEach((field) => {
    field.addEventListener("blur", () => {
      validateField(field);
    });

    field.addEventListener("input", () => {
      const group = field.closest(".form-group");
      if (group?.classList.contains("has-error")) {
        validateField(field);
      }
    });
  });
}

// Step 2 -> Step 3: Validate delivery form and show designated payment QR/details
function placeOrder() {
  if (!validateCheckoutForm()) {
    return;
  }

  const step2Card = document.getElementById("checkout-step-2");
  const step3Card = document.getElementById("checkout-step-3");
  if (step2Card && step3Card) {
    renderPaymentStep();
    step2Card.style.display = "none";
    step3Card.style.display = "block";
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }

  submitPaymentAndOrder();
}

// Helper: read an uploaded File as a data URL for backend JSON submission
function readFileAsDataUrl(file) {
  return new Promise((resolve) => {
    if (!file) return resolve("");
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => resolve("");
    reader.readAsDataURL(file);
  });
}

// Step 3: Validate proof of payment and submit order to the shared backend database
async function submitPaymentAndOrder() {
  if (!validateProofOfPayment()) {
    return;
  }

  const confirmBtn = document.getElementById("btn-confirm-payment");
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.textContent = "Submitting order...";
  }

  try {
    const itemsToOrder = AppState.cart.items.filter((i) => i.selected);
    if (itemsToOrder.length === 0) {
      throw new Error("No items selected for checkout. Please return to your cart and select items.");
    }

    const proofDataUrl = AppState.checkout.proofOfPayment
      ? await readFileAsDataUrl(AppState.checkout.proofOfPayment)
      : "";

    const payload = {
      email:
        AppState.checkout.formData.email ||
        sessionStorage.getItem("nihaya_customer_email") ||
        "",
      fullName:
        document.querySelector('#checkout-step-2 [data-field="fullname"]')
          ?.value || "",
      mobileNumber:
        document.querySelector('#checkout-step-2 [data-field="mobile"]')
          ?.value || "",
      deliveryMethod: AppState.checkout.deliveryMethod || "delivery",
      deliveryAddress:
        AppState.checkout.deliveryMethod === "pickup"
          ? ""
          : document.querySelector('#checkout-step-2 [data-field="address"]')
              ?.value || "",
      notes:
        document.querySelector('#checkout-step-2 [data-field="notes"]')?.value ||
        "",
      paymentMethod: "QRPh",
      proofOfPayment: proofDataUrl,
      items: itemsToOrder.map((i) => ({
        id: i.id,
        name: i.name,
        quantity: Number(i.quantity || 1),
      })),
    };

    // Reuse one idempotency key per checkout attempt to prevent duplicate orders on retries/double-clicks
    if (!AppState.checkout.idempotencyKey) {
      AppState.checkout.idempotencyKey =
        "ord_" +
        Date.now().toString(36) +
        "_" +
        Math.random().toString(36).slice(2, 12);
    }

    const createdOrder = await apiRequest(API.checkout.create(), {
      method: "POST",
      headers: { "Idempotency-Key": AppState.checkout.idempotencyKey },
      body: JSON.stringify(payload),
    });

    sessionStorage.setItem(
      "nihaya_order",
      JSON.stringify({
        orderId: createdOrder.id,
        orderNumber: createdOrder.orderNumber || `#${createdOrder.id}`,
        trackingToken: createdOrder.trackingToken || "",
        status: createdOrder.status || "Pending",
        deliveryMethod: createdOrder.deliveryMethod || "Delivery (LBC)",
        paymentStatus: createdOrder.paymentStatus || "Payment Pending",
        paymentMethod: createdOrder.paymentMethod,
        total: formatCurrency(createdOrder.total),
        date: createdOrder.date || new Date().toLocaleDateString(),
      }),
    );

    AppState.checkout.idempotencyKey = null;
    AppState.checkout.proofOfPayment = null;

    // Remove only the items that were checked out, keeping any unselected items in the cart
    const orderedIds = new Set(itemsToOrder.map((i) => String(i.id)));
    AppState.cart.items = AppState.cart.items.filter(
      (i) => !orderedIds.has(String(i.id)),
    );
    AppState.cart.selectedIds = new Set(
      AppState.cart.items.filter((i) => i.selected).map((i) => String(i.id)),
    );
    saveCart(AppState.cart.items);
    updateCartCount(AppState.cart.items.length);

    window.location.href = createdOrder.trackingToken
      ? `order-confirmation.html?id=${encodeURIComponent(createdOrder.id)}&token=${encodeURIComponent(createdOrder.trackingToken)}`
      : "order-confirmation.html";
  } catch (err) {
    setProofError(
      err.message ||
        "Unable to submit your order. Please verify the store server is running and try again.",
    );
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = "Confirm & Submit Order";
    }
  }
}

// Attach click handler to Place Order button
function initPlaceOrder() {
  const placeOrderBtn = document.querySelector('[data-action="place-order"]');
  if (placeOrderBtn) {
    placeOrderBtn.onclick = (e) => {
      e.preventDefault();
      placeOrder();
    };
  }
}

// Order Confirmation Page — Fetches live Order Status & Payment Status from shared backend

async function initOrderConfirmation() {
  const params = new URLSearchParams(window.location.search);
  const urlOrderId = (params.get("id") || "").trim();
  const urlToken = (params.get("token") || "").trim();

  const savedOrderRaw = sessionStorage.getItem("nihaya_order");
  let savedOrder = null;
  if (savedOrderRaw) {
    try {
      savedOrder = JSON.parse(savedOrderRaw);
    } catch {
      savedOrder = null;
    }
  }

  const orderId = urlOrderId || savedOrder?.orderId || "";
  const trackingToken = urlToken || savedOrder?.trackingToken || "";
  if (!orderId && !savedOrder) return;

  const titleEl = document.querySelector(".confirmation__title");
  const textEl = document.querySelector(".confirmation__text");
  const numEl = document.getElementById("confirm-order-number");
  const statusEl = document.getElementById("confirm-order-status");
  const payStatusEl = document.getElementById("confirm-payment-status");
  const deliveryEl = document.getElementById("confirm-delivery-method");
  const trackingRowEl = document.getElementById("confirm-tracking-row");
  const trackingNumEl = document.getElementById("confirm-tracking-number");
  const payEl = document.getElementById("confirm-payment-method");
  const totalEl = document.getElementById("confirm-total");

  // Populate cached details immediately when matching sessionStorage exists
  if (savedOrder && (!urlOrderId || savedOrder.orderId === urlOrderId)) {
    if (numEl) numEl.textContent = savedOrder.orderNumber || "—";
    if (statusEl) statusEl.textContent = savedOrder.status || "Pending";
    if (payStatusEl) payStatusEl.textContent = savedOrder.paymentStatus || "Payment Pending";
    if (deliveryEl) deliveryEl.textContent = savedOrder.deliveryMethod || "Delivery (LBC)";
    if (payEl) payEl.textContent = savedOrder.paymentMethod || "—";
    if (totalEl) totalEl.textContent = savedOrder.total || "—";
  } else if (urlOrderId) {
    if (titleEl) titleEl.textContent = "Order status";
    if (textEl) textEl.textContent = "Loading live status for your NIHAYA order…";
    if (numEl) numEl.textContent = `#${urlOrderId}`;
  }

  // Sync live order & payment status from the shared database using the order's secret trackingToken
  if (orderId && trackingToken) {
    try {
      const live = await apiRequest(
        API.checkout.status(orderId, trackingToken),
      );
      if (live) {
        if (numEl) numEl.textContent = live.orderNumber || `#${live.id}`;
        if (statusEl) statusEl.textContent = live.status;
        if (payStatusEl) payStatusEl.textContent = live.paymentStatus;
        if (deliveryEl) deliveryEl.textContent = live.deliveryMethod || "Delivery (LBC)";
        const isPickupOrder = String(live.deliveryMethod || "").toLowerCase().includes("pickup");
        if (trackingRowEl && trackingNumEl) {
          if (!isPickupOrder && live.trackingNumber) {
            trackingNumEl.textContent = live.trackingNumber;
            trackingRowEl.hidden = false;
          } else {
            trackingRowEl.hidden = true;
          }
        }
        if (payEl) payEl.textContent = live.paymentMethod;
        if (totalEl) totalEl.textContent = formatCurrency(live.total);
        if (urlOrderId && (!savedOrder || savedOrder.orderId !== urlOrderId)) {
          if (titleEl) titleEl.textContent = `Order ${live.orderNumber || `#${live.id}`}`;
          if (textEl) {
            textEl.textContent =
              "Here is the latest live status for your NIHAYA order.";
          }
        }
      }
    } catch (err) {
      if (!savedOrder || (urlOrderId && savedOrder.orderId !== urlOrderId)) {
        if (titleEl) titleEl.textContent = "Order not found";
        if (textEl) {
          textEl.textContent =
            err?.message ||
            "We could not verify this order tracking link. Please check the link from your email or contact us.";
        }
        if (statusEl) statusEl.textContent = "—";
        if (payStatusEl) payStatusEl.textContent = "—";
      }
    }
  }
}

// Search Page Functions

// Clear recent search chips on search page
function initClearRecentSearches() {
  const clearBtn = document.querySelector(".recent-searches__clear");
  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      const chipsContainer = document.querySelector(".recent-chips");
      if (chipsContainer) {
        chipsContainer.style.transition = "opacity 0.3s";
        chipsContainer.style.opacity = "0";
        setTimeout(() => chipsContainer.remove(), 300);
      }
    });
  }
}

// Navigate to shop with search query when clicking recent chips
function initRecentChips() {
  document.querySelectorAll(".recent-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const query = chip
        .querySelector(".recent-chip__text")
        ?.textContent?.trim();
      if (!query) return;

      const page = document.body.dataset.page;
      if (page === "search") {
        window.location.href = `shop.html?search=${encodeURIComponent(query)}`;
      } else {
        const searchField = document.querySelector(".search-field");
        if (searchField) {
          searchField.value = query;
          AppState.shop.searchQuery = query;
          applyShopFilters();
        }
      }
    });
  });
}

// Handle search input and button submissions on search page
function initSearchPage() {
  const searchField = document.querySelector(".search-page .search-field");
  const searchBtn = document.querySelector(".search-page .search-btn");

  const executeSearch = () => {
    const query = searchField?.value?.trim();
    if (query) {
      window.location.href = `shop.html?search=${encodeURIComponent(query)}`;
    }
  };

  if (searchField) {
    searchField.addEventListener("keypress", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        executeSearch();
      }
    });
  }

  if (searchBtn) {
    searchBtn.addEventListener("click", (e) => {
      e.preventDefault();
      executeSearch();
    });
  }
}

// Product Detail Page Functions — Always fetches latest product details from shared backend

async function initProductDetail() {
  const urlParams = new URLSearchParams(window.location.search);
  const productId = urlParams.get("id");
  const detailContainer = document.getElementById("product-detail-content");
  const cardEl = document.getElementById("product-detail-card") || document.querySelector(".card[data-product-id]");

  if (!productId) {
    if (detailContainer) {
      detailContainer.innerHTML = `
        <div class="store-state-box">
          <p class="store-state-box__title">No product selected</p>
          <p class="store-state-box__desc">Browse our shop to view available products.</p>
          <a href="shop.html" class="btn btn--primary">Back to Shop</a>
        </div>
      `;
    }
    return;
  }

  let product = null;
  try {
    product = await ProductService.getById(productId);
  } catch (err) {
    if (detailContainer) {
      const notFound = err && err.status === 404;
      detailContainer.innerHTML = `
        <div class="store-state-box">
          <p class="store-state-box__title">${notFound ? "Product Unavailable" : "Unable to load product"}</p>
          <p class="store-state-box__desc">${escapeHtml(
            notFound
              ? "This product may have been hidden or removed from our store."
              : err.message || "Could not connect to the store server. Please try again.",
          )}</p>
          <a href="shop.html" class="btn btn--primary">Back to Shop</a>
        </div>
      `;
    }
    return;
  }

  if (!product) return;

  // Populate dynamic product details
  const nameEl = document.querySelector(".product-detail__name");
  const brandEl = document.querySelector(".product-detail__brand");
  const priceEl = document.querySelector(".product-detail__price");
  const descEl = document.querySelector(".product-detail__desc");
  const breadcrumbEl = document.querySelector(".product-detail__breadcrumb");
  const imageBox = document.getElementById("product-detail-image") || document.querySelector(".product-detail__image");
  const galleryBox = document.getElementById("product-detail-gallery");
  const stockMetaEl = document.getElementById("product-detail-stock-meta");
  const extraEl = document.getElementById("product-detail-extra");
  const qtyWrapEl = document.getElementById("product-detail-qty-wrap");

  if (cardEl) cardEl.dataset.productId = product.id;
  if (nameEl) nameEl.textContent = product.name;
  if (brandEl) brandEl.textContent = product.brand;
  if (priceEl) priceEl.textContent = formatCurrency(product.price);
  if (descEl) {
    descEl.textContent =
      product.description ||
      "Authentic unit from NIHAYA Daet with guaranteed local store warranty.";
  }

  if (stockMetaEl) {
    if (product.inStock) {
      stockMetaEl.textContent = `${product.stock} ${product.stock === 1 ? "unit" : "units"} available in stock`;
      stockMetaEl.className = "product-detail__stock-meta";
    } else {
      stockMetaEl.textContent = "Out of Stock — Currently unavailable for purchase";
      stockMetaEl.className = "product-detail__stock-meta product-detail__stock-meta--out";
    }
  }

  // Render main image + interactive gallery thumbnails
  const allImages = [product.image, ...(product.gallery || [])].filter(Boolean);
  let activeImage = allImages[0] || "";

  function renderDetailImage() {
    if (!imageBox) return;
    const badgeHtml = `<span class="stock-badge ${product.inStock ? "" : "stock-badge--out"}">${product.inStock ? "In Stock" : "Out of Stock"}</span>`;
    imageBox.innerHTML = activeImage
      ? `<img src="${escapeHtml(activeImage)}" alt="${escapeHtml(product.name)}" />${badgeHtml}`
      : `<span style="font-size: 14px; color: var(--color-text-muted)">No Image</span>${badgeHtml}`;
  }

  renderDetailImage();

  if (galleryBox) {
    if (allImages.length > 1) {
      galleryBox.innerHTML = allImages
        .map(
          (imgUrl, idx) => `
          <button type="button" class="product-detail__thumb ${idx === 0 ? "product-detail__thumb--active" : ""}" data-thumb-idx="${idx}" aria-label="View image ${idx + 1}">
            <img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(product.name)} photo ${idx + 1}" />
          </button>
        `,
        )
        .join("");

      galleryBox.querySelectorAll("[data-thumb-idx]").forEach((thumbBtn) => {
        thumbBtn.addEventListener("click", () => {
          const idx = Number(thumbBtn.dataset.thumbIdx);
          activeImage = allImages[idx] || activeImage;
          galleryBox
            .querySelectorAll(".product-detail__thumb")
            .forEach((b) => b.classList.remove("product-detail__thumb--active"));
          thumbBtn.classList.add("product-detail__thumb--active");
          renderDetailImage();
        });
      });
    } else {
      galleryBox.innerHTML = "";
    }
  }

  // Render box contents & specifications if provided by admin
  if (extraEl) {
    let extraHtml = "";
    if (product.boxContents) {
      extraHtml += `<div class="product-detail__box"><strong>In the box:</strong> ${escapeHtml(product.boxContents)}</div>`;
    }
    const specEntries = Object.entries(product.specs || {}).filter(
      ([, v]) => String(v || "").trim() !== "",
    );
    const SPEC_LABEL_MAP = {
      ram: "RAM",
      os: "OS",
      anc: "ANC",
      driver: "Driver Size",
      batteryLife: "Battery Life",
      chargingPort: "Charging Port",
      waterResistance: "Water Resistance",
      wattage: "Output Wattage",
      protocol: "Fast-Charge Protocol",
      cableIncluded: "Cable Included",
      capacity: "Capacity (mAh)",
      outputWattage: "Output Wattage",
      inputPort: "Input Port",
    };
    const formatSpecLabel = (key) => {
      if (SPEC_LABEL_MAP[key]) return SPEC_LABEL_MAP[key];
      return String(key || "")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/[_-]+/g, " ")
        .replace(/\b\w/g, (ch) => ch.toUpperCase());
    };
    if (specEntries.length > 0) {
      extraHtml += `
        <div class="product-detail__specs">
          ${specEntries
            .map(
              ([k, v]) => `
            <div class="product-detail__spec-item">
              <span class="product-detail__spec-label">${escapeHtml(formatSpecLabel(k))}</span>
              <span class="product-detail__spec-val">${escapeHtml(v)}</span>
            </div>
          `,
            )
            .join("")}
        </div>
      `;
    }
    extraEl.innerHTML = extraHtml;
  }

  if (breadcrumbEl) {
    const catLabel = product.category || "Shop";
    breadcrumbEl.innerHTML = `<a href="shop.html" style="color:inherit;text-decoration:none;">Shop</a> / <a href="shop.html?category=${encodeURIComponent(product.categorySlug || "all")}" style="color:inherit;text-decoration:underline;">${escapeHtml(catLabel)}</a>`;
  }

  // Smart back button: return to previous page if it was shop, else shop.html
  const backBtn = document.getElementById("btn-back-to-shop");
  if (backBtn) {
    backBtn.onclick = (e) => {
      e.preventDefault();
      if (
        document.referrer &&
        (document.referrer.includes("shop.html") ||
          document.referrer.includes("index.html") ||
          document.referrer.includes("search.html"))
      ) {
        window.history.back();
      } else {
        window.location.href = "shop.html";
      }
    };
  }

  document.title = `${product.name} — NIHAYA`;

  // Quantity controls capped to available stock
  const qtyControl = document.querySelector(".product-detail .quantity-control");
  if (qtyControl) {
    const minusBtn = qtyControl.querySelector(".quantity-control__btn:first-child");
    const plusBtn = qtyControl.querySelector(".quantity-control__btn:last-child");
    const valueEl = qtyControl.querySelector(".quantity-control__value");
    if (minusBtn) {
      minusBtn.onclick = () => {
        const val = parseInt(valueEl.textContent, 10) || 1;
        if (val > 1) valueEl.textContent = val - 1;
      };
    }
    if (plusBtn) {
      plusBtn.onclick = () => {
        const val = parseInt(valueEl.textContent, 10) || 1;
        if (val < product.stock) valueEl.textContent = val + 1;
      };
    }
  }

  if (qtyWrapEl && !product.inStock) {
    qtyWrapEl.style.display = "none";
  }

  const addBtn = document.querySelector(
    ".product-detail__actions .btn--add-to-cart",
  );

  if (addBtn) {
    if (!product.inStock) {
      addBtn.disabled = true;
      addBtn.style.opacity = "0.6";
      addBtn.style.cursor = "not-allowed";
      addBtn.textContent = "Out of Stock";
      addBtn.onclick = null;
      return;
    }

    const isAlreadyInCart = AppState.cart.items.some((i) => i.id === product.id);
    if (isAlreadyInCart) {
      addBtn.classList.add("btn--added");
      addBtn.textContent = "✓ Added";
    }

    addBtn.onclick = (e) => {
      e.preventDefault();
      const quantity = Math.min(
        product.stock,
        Math.max(
          1,
          parseInt(
            document.querySelector(".quantity-control__value")?.textContent || "1",
            10,
          ),
        ),
      );

      const existingIdx = AppState.cart.items.findIndex(
        (i) => i.id === product.id,
      );
      if (existingIdx > -1) {
        AppState.cart.items.splice(existingIdx, 1);
        AppState.cart.selectedIds.delete(product.id);
        addBtn.classList.remove("btn--added");
        addBtn.classList.add("btn--primary");
        addBtn.textContent = "Add to Cart";
        showToast("Removed from cart", product.name);
      } else {
        AppState.cart.items.push({
          id: product.id,
          name: product.name,
          brand: product.brand,
          price: product.price,
          image: product.image || "",
          quantity,
          selected: true,
        });
        AppState.cart.selectedIds.add(product.id);
        addBtn.classList.remove("btn--primary");
        addBtn.classList.add("btn--added");
        addBtn.textContent = "✓ Added";
        showToast("Added to Cart!", product.name, "View Cart", "cart.html");
      }

      saveCart(AppState.cart.items);
      updateCartCount(AppState.cart.items.length);
    };
  }
}

// Product Card Click (Navigate to detail)

function initProductCardLinks() {
  document
    .querySelectorAll(".product-card[data-product-id]")
    .forEach((card) => {
      card.onclick = (e) => {
        if (e.target.closest(".btn--add-to-cart")) return;
        const productId = card.dataset.productId;
        window.location.href = `product-detail.html?id=${encodeURIComponent(productId)}`;
      };
    });
}

// Homepage (index.html) — Live Featured & Popular Published Products from Shared Database

async function initHomePage() {
  // 0. Live Marketing Banner (managed from Admin Marketing page)
  const promoBannerEl = document.getElementById("home-promo-banner");
  if (promoBannerEl) {
    try {
      const banner = await apiRequest(API.banner.get());
      if (banner && banner.active && banner.title) {
        const titleEl = document.getElementById("home-promo-title");
        const subEl = document.getElementById("home-promo-subtitle");
        const ctaEl = document.getElementById("home-promo-cta");
        if (titleEl) titleEl.textContent = banner.title;
        if (subEl) {
          subEl.textContent = banner.subtitle || "";
          subEl.style.display = banner.subtitle ? "" : "none";
        }
        if (ctaEl) {
          ctaEl.textContent = banner.cta || "Shop now";
          ctaEl.addEventListener("click", () => {
            fetch(API.banner.click(), {
              method: "POST",
              keepalive: true,
            }).catch(() => {});
          });
        }
        promoBannerEl.hidden = false;
      } else {
        promoBannerEl.hidden = true;
      }
    } catch {
      promoBannerEl.hidden = true;
    }
  }

  // 1. Featured product (hero spotlight)
  const spotlight = document.getElementById("home-featured");
  if (spotlight) {
    try {
      const featured = await ProductService.getFeatured();
      if (!featured) {
        spotlight.querySelector(".spotlight__title").textContent = "New arrivals coming soon";
        spotlight.querySelector(".spotlight__title").classList.remove("skeleton-text");
        spotlight.querySelector(".spotlight__desc").textContent =
          "Check back soon or browse our store catalog.";
        spotlight.querySelector(".spotlight__price").textContent = "";
      } else {
        spotlight.href = `product-detail.html?id=${encodeURIComponent(featured.id)}`;
        const existingThumb = spotlight.querySelector(".spotlight__thumb");
        if (existingThumb) existingThumb.remove();
        if (featured.image) {
          const img = document.createElement("img");
          img.className = "spotlight__thumb";
          img.src = featured.image;
          img.alt = featured.name;
          spotlight.insertBefore(img, spotlight.querySelector(".spotlight__title"));
        }
        spotlight.querySelector(".spotlight__title").textContent = featured.name;
        spotlight
          .querySelector(".spotlight__title")
          .classList.remove("skeleton-text");
        spotlight.querySelector(".spotlight__desc").textContent =
          featured.description ||
          (featured.inStock
            ? "In stock now at our Daet store."
            : "Currently out of stock.");
        spotlight.querySelector(".spotlight__price").textContent = formatCurrency(
          featured.price,
        );
      }
    } catch (e) {
      spotlight.querySelector(".spotlight__title").textContent = "Storefront offline";
      spotlight.querySelector(".spotlight__title").classList.remove("skeleton-text");
      spotlight.querySelector(".spotlight__desc").textContent =
        "Start the NIHAYA backend server to view live featured products.";
    }
  }

  // 2. Popular products grid
  const popularGrid = document.getElementById("home-popular");
  if (popularGrid) {
    try {
      const popular = await ProductService.getPopular(4);
      if (popular.length === 0) {
        popularGrid.innerHTML = `
          <div class="store-state-box">
            <p class="store-state-box__title">No published products yet</p>
            <p class="store-state-box__desc">Products published from the Admin Dashboard will appear here automatically.</p>
          </div>
        `;
      } else {
        renderProductGrid(popular, popularGrid);
      }
    } catch (e) {
      popularGrid.innerHTML = `
        <div class="store-state-box">
          <p class="store-state-box__title">Unable to load products</p>
          <p class="store-state-box__desc">${escapeHtml(e.message || "Please ensure the NIHAYA backend server is running and refresh.")}</p>
        </div>
      `;
    }
  }
}

// Shop Page Initialization — Loads live categories & published products from Shared Database

async function initShopPage() {
  const productsContainer = document.querySelector(".products");
  const categoriesContainer = document.getElementById("shop-categories") || document.querySelector(".categories");
  const subtitle = document.querySelector(".title-row__subtitle");

  if (subtitle) subtitle.textContent = "Loading products…";

  try {
    const [categories, products] = await Promise.all([
      ProductService.listCategories(),
      ProductService.list(),
    ]);

    AppState.shop.categories = categories;
    AppState.shop.products = products;
    AppState.shop.loaded = true;
    AppState.shop.error = null;

    if (categoriesContainer) {
      categoriesContainer.innerHTML = [
        `<button class="chip chip--active" data-category="all" type="button">All</button>`,
        ...categories.map(
          (cat) =>
            `<button class="chip" data-category="${escapeHtml((cat.slug || cat.name).toLowerCase())}" type="button">${escapeHtml(cat.name)}</button>`,
        ),
      ].join("");
    }

    initCategoryChips();
    applyCategoryFromUrl();
    applyShopFilters();
  } catch (err) {
    AppState.shop.error = err;
    if (subtitle) subtitle.textContent = "Unable to connect to store server";
    if (productsContainer) {
      productsContainer.innerHTML = `
        <div class="store-state-box">
          <p class="store-state-box__title">Unable to load products</p>
          <p class="store-state-box__desc">${escapeHtml(err.message || "Could not connect to the NIHAYA backend server.")}</p>
          <button type="button" class="btn btn--primary" id="shop-retry-btn">Try Again</button>
        </div>
      `;
      document.getElementById("shop-retry-btn")?.addEventListener("click", () => initShopPage());
    }
  }
}

// Search Page Recommendations — Loads live published products from Shared Database

async function loadSearchRecommendations() {
  const grid = document.getElementById("search-recommended") || document.querySelector(".recommended__grid");
  if (!grid) return;
  try {
    const recommended = await ProductService.getPopular(4);
    if (recommended.length === 0) {
      grid.innerHTML = `
        <div class="store-state-box">
          <p class="store-state-box__title">No published products yet</p>
          <p class="store-state-box__desc">Published products from the admin dashboard will show up here.</p>
        </div>
      `;
      return;
    }
    renderProductGrid(recommended, grid);
  } catch (err) {
    grid.innerHTML = `
      <div class="store-state-box">
        <p class="store-state-box__title">Unable to load recommendations</p>
        <p class="store-state-box__desc">${escapeHtml(err.message || "Please try again later.")}</p>
      </div>
    `;
  }
}

// Read category and search parameters from URL query string
function applyCategoryFromUrl() {
  const urlParams = new URLSearchParams(window.location.search);
  const category = urlParams.get("category");
  if (category) {
    const normalized = category.toLowerCase();
    const chip =
      document.querySelector(`.chip[data-category="${CSS.escape(normalized)}"]`) ||
      document.querySelector(`.chip[data-category="${CSS.escape(normalized.replace(/s$/, ""))}"]`);
    if (chip) {
      document
        .querySelectorAll(".chip[data-category]")
        .forEach((c) => c.classList.remove("chip--active"));
      chip.classList.add("chip--active");
      AppState.shop.activeCategory = chip.dataset.category;
    } else {
      AppState.shop.activeCategory = normalized;
    }
  }

  const search = urlParams.get("search");
  if (search) {
    AppState.shop.searchQuery = search;
    const searchField = document.querySelector(".search-field");
    if (searchField) searchField.value = search;
  }
}

// Contact Page Functions — Submits customer inquiries to the shared backend database
function initContactPage() {
  const form =
    document.getElementById("contact-inquiry-form") ||
    document.querySelector(".inquiry-form");
  if (!form) return;

  const submitBtn = form.querySelector('button[type="submit"]');

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = document.getElementById("contact-name")?.value.trim() || "";
    const email = document.getElementById("contact-email")?.value.trim() || "";
    const message = document.getElementById("contact-msg")?.value.trim() || "";

    if (name.length < 2) {
      showToast("Invalid name", "Please enter at least 2 characters for your name.");
      return;
    }
    if (!isValidEmail(email)) {
      showToast("Invalid email", "Please enter a valid email address.");
      return;
    }
    if (message.length < 5) {
      showToast("Message too short", "Please enter at least 5 characters.");
      return;
    }

    const originalText = submitBtn?.textContent || "Send Message";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Sending...";
    }

    try {
      await apiRequest(API.inquiries.create(), {
        method: "POST",
        body: JSON.stringify({ name, email, message }),
      });

      showToast(
        "Message sent!",
        "Thank you for reaching out. Our Daet store team will get back to you shortly.",
      );
      form.reset();
    } catch (err) {
      showToast(
        "Unable to send message",
        err.message || "Please try again in a moment.",
      );
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = originalText;
      }
    }
  });
}

// Record one deduplicated storefront visit per browser/day for Admin Dashboard analytics
function trackStorefrontVisit() {
  try {
    const today = new Date().toLocaleDateString("en-CA");
    if (sessionStorage.getItem("nihaya_visit_tracked") === today) return;
    sessionStorage.setItem("nihaya_visit_tracked", today);
    fetch(API.visits.track(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ page: window.location.pathname || "/" }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // ignore storage or network errors
  }
}

// Initialization (guarded against accidental duplicate initialization)
let nihayaCustomerInitialized = false;

document.addEventListener("DOMContentLoaded", () => {
  if (nihayaCustomerInitialized) return;
  nihayaCustomerInitialized = true;
  initNavigation();
  updateCartCount(AppState.cart.items.length);
  trackStorefrontVisit();

  const page = document.body.dataset.page;

  switch (page) {
    case "home":
      initHomePage();
      break;

    case "shop":
      initSearch();
      initSort();
      initFilterModal();
      initShopPage();
      break;

    case "product-detail":
      initProductDetail();
      break;

    case "cart":
      renderCartPage();
      loadPaymentSettings();
      break;

    case "cart-empty":
      if (AppState.cart.items.length > 0) {
        window.location.href = "cart.html";
      }
      break;

    case "checkout":
      if (!AppState.cart.items || AppState.cart.items.length === 0) {
        window.location.replace("cart-empty.html");
        break;
      }
      if (!AppState.cart.items.some((i) => i.selected)) {
        window.location.replace("cart.html");
        break;
      }
      initCheckoutFlow();
      initDeliveryOptions();
      initPaymentOptions();
      initProofOfPayment();
      initPaymentStep();
      loadPaymentSettings();
      initFormValidation();
      break;

    case "order-confirmation":
      initOrderConfirmation();
      break;

    case "search":
      initSearchPage();
      initClearRecentSearches();
      initRecentChips();
      initCategoryChips();
      loadSearchRecommendations();
      break;

    case "contact":
      initContactPage();
      break;
  }
});
