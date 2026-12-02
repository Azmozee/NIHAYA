// ============================================================================
// FILE: customer/js/shop.js
// WHAT IT DOES:
//   Powers the Shop Catalog (customer/shop.html) and Search page (customer/search.html):
//   - Loads live categories and products from /api/public/*
//   - Filters by category chip, live search keyword, In Stock Only, and Max Price
//   - Sorts by Best Selling, Price Low/High, or Newest
//   - Paginates products (8 per page)
//   - Handles search redirects, recent search chips, and recommended picks on search.html
//
// SEARCH TAGS:
//   [SEARCH: SHOP-CATALOG]   [SEARCH: SHOP-FILTERS]   [SEARCH: SHOP-PAGINATION]
//   [SEARCH: SEARCH-PAGE]
// ============================================================================

'use strict';

// Current filter, sort, and pagination settings for shop.html
const ShopState = {
  products: [],
  categories: [],
  activeCategory: 'all',
  searchQuery: '',
  sortBy: 'best-selling',
  inStockOnly: false,
  maxPrice: null,
  currentPage: 1,
  pageSize: 8,
  totalPages: 1,
};

document.addEventListener('DOMContentLoaded', () => {
  const page = document.body.dataset.page;
  if (page === 'shop') {
    initShopToolbar();
    initFilterModal();
    loadShopCatalog();
  } else if (page === 'search') {
    initSearchPage();
  }
});

// ----------------------------------------------------------------------------
// 1. SHOP PAGE (customer/shop.html)
// ----------------------------------------------------------------------------

// [SEARCH: SHOP-CATALOG] Fetches live categories & products and renders the catalog grid.
async function loadShopCatalog() {
  const productsBox = document.querySelector('.products');
  const categoriesBox = document.getElementById('shop-categories') || document.querySelector('.categories');
  const subtitle = document.querySelector('.title-row__subtitle');
  if (subtitle) subtitle.textContent = 'Loading products…';

  try {
    const [categories, products] = await Promise.all([
      Store.ProductStore.listCategories(),
      Store.ProductStore.list(),
    ]);

    ShopState.categories = categories;
    ShopState.products = products;

    // Render category filter chips ("All" + each visible category from the database)
    if (categoriesBox) {
      categoriesBox.innerHTML = [
        '<button class="chip chip--active" data-category="all" type="button">All</button>',
        ...categories.map(
          (cat) =>
            `<button class="chip" data-category="${Store.escapeHtml((cat.slug || cat.name).toLowerCase())}" type="button">${Store.escapeHtml(cat.name)}</button>`
        ),
      ].join('');
    }

    bindCategoryChips();
    applyUrlFilters();
    renderFilteredCatalog();
  } catch (err) {
    if (subtitle) subtitle.textContent = 'Unable to connect to store server';
    if (productsBox) {
      productsBox.innerHTML = `
        <div class="store-state-box">
          <p class="store-state-box__title">Unable to load products</p>
          <p class="store-state-box__desc">${Store.escapeHtml(err.message || 'Could not connect to the NIHAYA backend server.')}</p>
          <button type="button" class="btn btn--primary" id="shop-retry-btn">Try Again</button>
        </div>`;
      document.getElementById('shop-retry-btn')?.addEventListener('click', loadShopCatalog);
    }
  }
}

// Reads ?category=... and ?search=... from the browser URL when arriving from Home or Search.
function applyUrlFilters() {
  const params = new URLSearchParams(window.location.search);
  const category = params.get('category');
  if (category) {
    const normalized = category.toLowerCase();
    const chip =
      document.querySelector(`.chip[data-category="${CSS.escape(normalized)}"]`) ||
      document.querySelector(`.chip[data-category="${CSS.escape(normalized.replace(/s$/, ''))}"]`);

    if (chip) {
      document.querySelectorAll('.chip[data-category]').forEach((c) => c.classList.remove('chip--active'));
      chip.classList.add('chip--active');
      ShopState.activeCategory = chip.dataset.category;
    } else {
      ShopState.activeCategory = normalized;
    }
  }

  const search = params.get('search');
  if (search) {
    ShopState.searchQuery = search;
    const input = document.querySelector('.search-field');
    if (input) input.value = search;
  }
}

// [SEARCH: SHOP-FILTERS] Filters, sorts, paginates, and displays the Shop product grid.
function renderFilteredCatalog() {
  const productsBox = document.querySelector('.products');
  if (!productsBox) return;

  let list = [...ShopState.products];

  // 1. Category filter
  if (ShopState.activeCategory && ShopState.activeCategory !== 'all') {
    const activeCat = ShopState.activeCategory.toLowerCase();
    list = list.filter(
      (p) =>
        p.category.toLowerCase() === activeCat ||
        p.categorySlug === activeCat ||
        p.category.toLowerCase() + 's' === activeCat
    );
  }

  // 2. Keyword search (name, brand, category, description)
  const q = ShopState.searchQuery.trim().toLowerCase();
  if (q) {
    list = list.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.brand.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
    );
  }

  // 3. In Stock Only & Max Price filters
  if (ShopState.inStockOnly) list = list.filter((p) => p.inStock);
  if (ShopState.maxPrice !== null && !Number.isNaN(ShopState.maxPrice)) {
    list = list.filter((p) => p.price <= ShopState.maxPrice);
  }

  // 4. Sort order
  if (ShopState.sortBy === 'price-low') list.sort((a, b) => a.price - b.price);
  else if (ShopState.sortBy === 'price-high') list.sort((a, b) => b.price - a.price);
  else if (ShopState.sortBy === 'newest') list.sort((a, b) => new Date(b.date) - new Date(a.date));
  else list.sort((a, b) => b.sales - a.sales);

  // 5. Pagination slice
  ShopState.totalPages = Math.max(1, Math.ceil(list.length / ShopState.pageSize));
  ShopState.currentPage = Math.min(Math.max(1, ShopState.currentPage), ShopState.totalPages);

  const start = (ShopState.currentPage - 1) * ShopState.pageSize;
  const pageItems = list.slice(start, start + ShopState.pageSize);

  const subtitle = document.querySelector('.title-row__subtitle');
  if (subtitle) subtitle.textContent = `Showing ${pageItems.length} of ${list.length} items`;

  Store.renderProductGrid(pageItems, productsBox, {
    isEmptyStore: ShopState.products.length === 0,
    onResetFilters: resetShopFilters,
  });
  renderShopPagination();
}

function resetShopFilters() {
  ShopState.activeCategory = 'all';
  ShopState.searchQuery = '';
  ShopState.sortBy = 'best-selling';
  ShopState.inStockOnly = false;
  ShopState.maxPrice = null;
  ShopState.currentPage = 1;

  document.querySelectorAll('.chip[data-category]').forEach((c) => {
    c.classList.toggle('chip--active', c.dataset.category === 'all');
  });

  const searchInput = document.querySelector('.search-field');
  if (searchInput) searchInput.value = '';
  const sortSelect = document.querySelector('.sort-select');
  if (sortSelect) sortSelect.value = 'best-selling';
  const stockBox = document.getElementById('filter-stock-only');
  if (stockBox) stockBox.checked = false;
  const maxInput = document.getElementById('filter-price-max');
  if (maxInput) maxInput.value = '';

  const filterBtn = document.querySelector('.filter-btn');
  if (filterBtn) {
    filterBtn.style.borderColor = '';
    filterBtn.style.color = '';
  }

  renderFilteredCatalog();
}

function bindCategoryChips() {
  const chips = document.querySelectorAll('.chip[data-category]');
  chips.forEach((chip) => {
    chip.addEventListener('click', () => {
      chips.forEach((c) => c.classList.remove('chip--active'));
      chip.classList.add('chip--active');

      if (document.body.dataset.page === 'search') {
        window.location.href = `shop.html?category=${encodeURIComponent(chip.dataset.category)}`;
        return;
      }
      ShopState.activeCategory = chip.dataset.category;
      ShopState.currentPage = 1;
      renderFilteredCatalog();
    });
  });
}

function initShopToolbar() {
  const searchInput = document.querySelector('.search-field');
  const searchBtn = document.querySelector('.search-btn');
  const sortSelect = document.querySelector('.sort-select');

  if (searchInput) {
    let timer;
    searchInput.addEventListener('input', (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        ShopState.searchQuery = e.target.value;
        ShopState.currentPage = 1;
        renderFilteredCatalog();
      }, 250);
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        clearTimeout(timer);
        ShopState.searchQuery = searchInput.value;
        ShopState.currentPage = 1;
        renderFilteredCatalog();
      }
    });
  }

  searchBtn?.addEventListener('click', () => {
    ShopState.searchQuery = searchInput?.value || '';
    ShopState.currentPage = 1;
    renderFilteredCatalog();
  });

  sortSelect?.addEventListener('change', (e) => {
    ShopState.sortBy = e.target.value;
    ShopState.currentPage = 1;
    renderFilteredCatalog();
  });
}

// [SEARCH: SHOP-FILTERS] Popup filter modal for "In Stock Only" and "Max Price (₱)".
function initFilterModal() {
  const filterBtn = document.querySelector('.filter-btn');
  if (!filterBtn) return;

  const modal = document.createElement('div');
  modal.id = 'filter-modal';
  modal.className = 'filter-modal-overlay';
  modal.innerHTML = `
    <div class="filter-modal-content">
      <div class="filter-modal-header">
        <h3 style="font-size:18px;font-weight:700;color:var(--color-text-dark);">Filter Products</h3>
        <button type="button" class="filter-modal-close" style="font-size:20px;font-weight:700;color:var(--color-text-muted);cursor:pointer;border:none;background:none;">✕</button>
      </div>
      <div class="divider" style="margin:12px 0;"></div>
      <div style="display:flex;flex-direction:column;gap:16px;">
        <div>
          <label style="font-size:14px;font-weight:600;color:var(--color-text-dark);display:block;margin-bottom:6px;">Availability</label>
          <label style="display:flex;align-items:center;gap:8px;font-size:14px;cursor:pointer;">
            <input type="checkbox" id="filter-stock-only" style="width:18px;height:18px;accent-color:var(--color-primary);cursor:pointer;">
            In Stock Only
          </label>
        </div>
        <div>
          <label for="filter-price-max" style="font-size:14px;font-weight:600;color:var(--color-text-dark);display:block;margin-bottom:6px;">Max Price (₱)</label>
          <input type="number" id="filter-price-max" placeholder="e.g. 20000" class="form-input" style="height:40px;width:100%;border-radius:8px;padding:8px 12px;">
        </div>
      </div>
      <div style="display:flex;gap:10px;margin-top:24px;">
        <button type="button" class="btn btn--primary" id="filter-apply-btn" style="flex:1;padding:10px 16px;font-size:14px;">Apply Filter</button>
        <button type="button" class="btn btn--secondary" id="filter-reset-btn" style="flex:1;padding:10px 16px;font-size:14px;">Clear</button>
      </div>
    </div>`;
  document.body.appendChild(modal);

  const stockBox = modal.querySelector('#filter-stock-only');
  const priceInput = modal.querySelector('#filter-price-max');
  const closeModal = () => modal.classList.remove('active');

  const updateFilterHighlight = () => {
    const active = ShopState.inStockOnly || ShopState.maxPrice !== null;
    filterBtn.style.borderColor = active ? 'var(--color-primary)' : '';
    filterBtn.style.color = active ? 'var(--color-primary)' : '';
  };

  modal.querySelector('.filter-modal-close').addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  modal.querySelector('#filter-apply-btn').addEventListener('click', () => {
    ShopState.inStockOnly = stockBox.checked;
    const maxVal = parseFloat(priceInput.value);
    ShopState.maxPrice = Number.isNaN(maxVal) ? null : maxVal;
    ShopState.currentPage = 1;
    renderFilteredCatalog();
    updateFilterHighlight();
    closeModal();
  });

  modal.querySelector('#filter-reset-btn').addEventListener('click', () => {
    stockBox.checked = false;
    priceInput.value = '';
    ShopState.inStockOnly = false;
    ShopState.maxPrice = null;
    ShopState.currentPage = 1;
    renderFilteredCatalog();
    updateFilterHighlight();
    closeModal();
  });

  filterBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    modal.classList.add('active');
  });
}

// [SEARCH: SHOP-PAGINATION] Renders Prev / Page Numbers / Next buttons below the Shop grid.
function renderShopPagination() {
  const container = document.querySelector('.pagination');
  if (!container) return;

  if (ShopState.totalPages <= 1) {
    container.innerHTML = '';
    return;
  }

  const { currentPage, totalPages } = ShopState;
  const pageButtons = [];
  for (let i = 1; i <= totalPages; i++) {
    pageButtons.push(
      `<button class="pagination__btn ${i === currentPage ? 'pagination__btn--active' : ''}" data-page="${i}" type="button">${i}</button>`
    );
  }

  container.innerHTML = `
    <button class="pagination__btn" data-page="prev" type="button" ${currentPage === 1 ? 'disabled style="opacity:0.5;cursor:not-allowed;"' : ''}>‹</button>
    ${pageButtons.join('')}
    <button class="pagination__btn" data-page="next" type="button" ${currentPage === totalPages ? 'disabled style="opacity:0.5;cursor:not-allowed;"' : ''}>›</button>
  `;

  container.querySelectorAll('.pagination__btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      const target = btn.dataset.page;
      if (target === 'prev' && ShopState.currentPage > 1) ShopState.currentPage--;
      else if (target === 'next' && ShopState.currentPage < ShopState.totalPages) ShopState.currentPage++;
      else if (target !== 'prev' && target !== 'next') ShopState.currentPage = parseInt(target, 10);

      renderFilteredCatalog();
      document.querySelector('.card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
}

// ----------------------------------------------------------------------------
// 2. SEARCH PAGE (customer/search.html)
// ----------------------------------------------------------------------------

// [SEARCH: SEARCH-PAGE] Wires keyword search redirect, recent search chips, category chips, and top picks.
async function initSearchPage() {
  const searchField = document.querySelector('.search-page .search-field');
  const searchBtn = document.querySelector('.search-page .search-btn');

  const goSearch = () => {
    const q = searchField?.value?.trim();
    if (q) window.location.href = `shop.html?search=${encodeURIComponent(q)}`;
  };

  searchField?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      goSearch();
    }
  });
  searchBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    goSearch();
  });

  // Clear recent search chips
  document.querySelector('.recent-searches__clear')?.addEventListener('click', () => {
    const chips = document.querySelector('.recent-chips');
    if (!chips) return;
    chips.style.transition = 'opacity 0.3s';
    chips.style.opacity = '0';
    setTimeout(() => chips.remove(), 300);
  });

  // Clicking a recent search chip opens Shop pre-filtered by that phrase
  document.querySelectorAll('.recent-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const q = chip.querySelector('.recent-chip__text')?.textContent?.trim();
      if (q) window.location.href = `shop.html?search=${encodeURIComponent(q)}`;
    });
  });

  bindCategoryChips();

  // Load 4 popular products into the Recommended section
  const grid = document.getElementById('search-recommended') || document.querySelector('.recommended__grid');
  if (!grid) return;
  try {
    const popular = await Store.ProductStore.getPopular(4);
    if (popular.length === 0) {
      grid.innerHTML = `
        <div class="store-state-box">
          <p class="store-state-box__title">No published products yet</p>
          <p class="store-state-box__desc">Published products from the admin dashboard will show up here.</p>
        </div>`;
      return;
    }
    Store.renderProductGrid(popular, grid);
  } catch (err) {
    grid.innerHTML = `
      <div class="store-state-box">
        <p class="store-state-box__title">Unable to load recommendations</p>
        <p class="store-state-box__desc">${Store.escapeHtml(err.message || 'Please try again later.')}</p>
      </div>`;
  }
}
