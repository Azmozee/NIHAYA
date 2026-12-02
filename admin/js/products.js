// ============================================================================
// FILE: admin/js/products.js
// WHAT IT DOES:
//   Powers the Admin Products page (admin/products.html):
//   - Default view (`products.html`): Category cards grid with stock health bars
//     and Add / Edit / Delete Category modal.
//   - List view (`products.html?view=all`): Searchable, filterable, sortable,
//     paginated products table with CSV export and inline Visibility selector.
//
// SEARCH TAGS:
//   [SEARCH: PAGE-CATEGORIES]   [SEARCH: CATEGORY-MODAL]   [SEARCH: PAGE-PRODUCTS-ALL]
// ============================================================================

'use strict';

const ProdState = {
  catSearch: '',
  search: '',
  filter: 'All',
  category: 'All',
  sortKey: 'name',
  sortDir: 'asc',
  page: 1,
  limit: 10,
  pagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
  summary: { totalProducts: 0, publishedCount: 0, hiddenCount: 0, lowStockCount: 0 },
  urlCategoryApplied: false,
  searchTimer: null,
  products: [],
  categories: [],
};

// ----------------------------------------------------------------------------
// 1. CATEGORIES GRID VIEW (admin/products.html)
// ----------------------------------------------------------------------------

// [SEARCH: PAGE-CATEGORIES] Shows category cards with product counts and green/red/gray stock bars.
async function renderCategoriesGrid(root, skipFetch = false) {
  if (!skipFetch) {
    root.innerHTML = Admin.loadingCard('Loading product categories...');
    try {
      const [prodList, catList] = await Promise.all([
        Admin.api('GET', '/products'),
        Admin.api('GET', '/categories'),
      ]);
      ProdState.products = Array.isArray(prodList) ? prodList : prodList.items || [];
      ProdState.categories = Array.isArray(catList) ? catList : [];
    } catch (err) {
      root.innerHTML = Admin.errorCard(err.message);
      root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderCategoriesGrid(root));
      return;
    }
  }

  const q = ProdState.catSearch.trim().toLowerCase();
  const visibleCats = ProdState.categories.filter((c) => !q || c.name.toLowerCase().includes(q));
  const lowCount = ProdState.products.filter((p) => p.stock > 0 && p.stock <= 9).length;
  const outCount = ProdState.products.filter((p) => p.stock === 0).length;

  root.innerHTML = `
    <div class="page-stack">
      <section class="hero-banner">
        <div>
          <h1>Products</h1>
          <p>${ProdState.products.length} products in ${ProdState.categories.length} categories. ${lowCount} are low on stock and ${outCount} ${outCount === 1 ? 'is' : 'are'} out of stock.</p>
        </div>
        <div class="hero-controls">
          <div class="hero-search">
            <i data-lucide="search"></i>
            <input id="cat-search-input" type="text" value="${Admin.esc(ProdState.catSearch)}" placeholder="Search categories" />
          </div>
          <a href="./add-product.html" class="btn-hero-green">Add Product</a>
        </div>
      </section>

      <section class="grid-3">
        ${visibleCats
          .map((cat) => {
            const items = ProdState.products.filter((p) => p.category === cat.name);
            const ok = items.filter((p) => p.stock > 9).length;
            const low = items.filter((p) => p.stock > 0 && p.stock <= 9).length;
            const out = items.filter((p) => p.stock === 0).length;
            const denom = Math.max(items.length, 1);

            return `
              <div class="card cat-card">
                <div class="cat-preview" data-open-cat="${Admin.esc(cat.name)}">
                  ${
                    cat.image
                      ? `<img class="cat-preview-img" src="${Admin.esc(Admin.mediaUrl(cat.image))}" alt="${Admin.esc(cat.name)}" />`
                      : `<button type="button" class="cat-photo-empty" data-edit-cat="${Admin.esc(cat.id)}">
                           <i data-lucide="image-plus"></i><span>Add picture</span>
                         </button>`
                  }
                  <div class="cat-preview-tools">
                    <button type="button" class="cat-tool-btn" data-edit-cat="${Admin.esc(cat.id)}" title="Edit category"><i data-lucide="pencil"></i></button>
                    <button type="button" class="cat-tool-btn danger" data-del-cat="${Admin.esc(cat.id)}" title="Delete category"><i data-lucide="trash-2"></i></button>
                  </div>
                </div>

                <div class="row-between">
                  <div>
                    <h3 style="margin:0;font-size:18px;font-weight:700">${Admin.esc(cat.name)}</h3>
                    <p style="margin:3px 0 0;font-size:12.5px;color:var(--ink-subtle)">${items.length} ${items.length === 1 ? 'product' : 'products'}</p>
                  </div>
                  <button type="button" class="cat-go-btn" data-open-cat="${Admin.esc(cat.name)}" title="View ${Admin.esc(cat.name)} products">
                    <i data-lucide="chevron-right"></i>
                  </button>
                </div>

                <div class="stock-bar">
                  ${ok > 0 ? `<div class="seg-ok" style="width:${(ok / denom) * 100}%"></div>` : ''}
                  ${low > 0 ? `<div class="seg-low" style="width:${(low / denom) * 100}%"></div>` : ''}
                  ${out > 0 ? `<div class="seg-out" style="width:${(out / denom) * 100}%"></div>` : ''}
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

  // Live category search keeping cursor position & scroll intact
  const searchInput = root.querySelector('#cat-search-input');
  const onCatSearch = (e) => {
    if (e.isComposing) return;
    ProdState.catSearch = e.target.value;
    const pos = e.target.selectionStart;
    const scrollY = window.scrollY;
    renderCategoriesGrid(root, true);
    window.scrollTo(0, scrollY);
    const next = document.getElementById('cat-search-input');
    if (next) {
      next.focus({ preventScroll: true });
      if (pos !== null) next.setSelectionRange(pos, pos);
    }
  };
  searchInput?.addEventListener('input', onCatSearch);
  searchInput?.addEventListener('compositionend', onCatSearch);

  root.querySelector('#dashed-add-cat-btn')?.addEventListener('click', () => openCategoryModal(null, root));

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
      const cat = ProdState.categories.find((c) => c.id === btn.dataset.delCat);
      if (cat) confirmDeleteCategory(cat, root, false);
    });
  });

  Admin.refreshIcons();
}

function confirmDeleteCategory(cat, root, closeParentModal) {
  Admin.confirmDialog({
    title: `Delete "${cat.name}"?`,
    message: 'This category will be removed from the Products grid.',
    confirmLabel: 'Delete',
    danger: true,
    onConfirm: async () => {
      try {
        await Admin.api('DELETE', `/categories/${encodeURIComponent(cat.id)}`);
        if (closeParentModal) Admin.closeModal();
        Admin.toast(`Deleted category "${cat.name}".`);
        renderCategoriesGrid(root);
      } catch (err) {
        Admin.toast(err.message || 'Failed to delete category.', 'error');
      }
    },
  });
}

// [SEARCH: CATEGORY-MODAL] Opens the New / Manage Category modal with drag-and-drop image upload.
function openCategoryModal(catId, root) {
  const existing = catId ? ProdState.categories.find((c) => c.id === catId) : null;
  let categoryImage = existing?.image || '';

  Admin.openModal({
    title: existing ? 'Manage Category' : 'New Category',
    size: 'figma-customer',
    bodyHTML: `
      <form id="cat-form" class="figma-cust-modal" novalidate>
        <div class="figma-modal-head">
          <div>
            <h2 class="figma-cust-name">${existing ? 'Manage Category' : 'New Category'}</h2>
            <p class="figma-cust-email">${existing ? 'Edit the category details or remove it from your shop.' : 'Add a category to organise your products.'}</p>
          </div>
          <button type="button" class="modal-close" data-modal-close aria-label="Close category modal"><i data-lucide="x"></i></button>
        </div>

        <div class="figma-order-status-field">
          <label class="figma-order-status-label">CATEGORY PICTURE</label>
          <div id="cat-upload-box" class="cat-upload-box"></div>
        </div>

        <div class="figma-order-status-field">
          <label class="figma-order-status-label" for="cat-name-input">CATEGORY NAME</label>
          <input id="cat-name-input" name="name" class="figma-order-select" value="${Admin.esc(existing?.name || '')}" placeholder="e.g. Chargers" />
        </div>

        <div class="figma-order-status-field">
          <label class="figma-order-status-label" for="cat-stock-input">STOCK STATUS</label>
          <select id="cat-stock-input" name="stockStatus" class="figma-order-select">
            ${['In stock', 'Low stock', 'Out of stock']
              .map((st) => `<option value="${st}" ${(existing?.stockStatus || 'In stock') === st ? 'selected' : ''}>${st}</option>`)
              .join('')}
          </select>
        </div>

        <div class="figma-order-status-field">
          <label class="figma-order-status-label" for="cat-vis-input">VISIBILITY</label>
          <select id="cat-vis-input" name="visibility" class="figma-order-select">
            ${['Visible in shop', 'Hidden from shop']
              .map((v) => `<option value="${v}" ${(existing?.visibility || 'Visible in shop') === v ? 'selected' : ''}>${v}</option>`)
              .join('')}
          </select>
        </div>

        <div class="figma-cust-actions">
          ${existing ? '<button type="button" id="cat-delete-btn" class="btn-danger-outline">Delete</button>' : ''}
          <button type="button" class="btn-outline" data-modal-close>Cancel</button>
          <button type="submit" id="cat-submit-btn" class="btn-solid">${existing ? 'Save Changes' : 'Create Category'}</button>
        </div>
      </form>
    `,
  });

  const handleFile = (file) => Admin.readImageFile(file, (url) => { categoryImage = url; renderImageBox(); });

  function renderImageBox() {
    const box = document.getElementById('cat-upload-box');
    if (!box) return;
    box.innerHTML = categoryImage
      ? `
        <img class="cat-upload-preview" src="${Admin.esc(Admin.mediaUrl(categoryImage))}" alt="Category preview" />
        <div class="upload-preview-actions">
          <label class="btn-solid" style="height:32px;padding:0 16px;font-size:12.5px;cursor:pointer">
            Change Picture<input id="cat-img-input" type="file" accept="image/*" class="hidden" />
          </label>
          <button type="button" id="cat-img-remove" class="btn-outline" style="height:32px;padding:0 14px;font-size:12.5px">Remove</button>
        </div>`
      : `
        <i data-lucide="image-plus" style="width:24px;height:24px;color:var(--primary)"></i>
        <div style="font-size:12.5px;color:var(--ink-muted)">Drag &amp; drop a category picture here, or</div>
        <label class="btn-solid" style="height:34px;padding:0 18px;font-size:12.5px;cursor:pointer">
          Upload Picture<input id="cat-img-input" type="file" accept="image/*" class="hidden" />
        </label>`;

    document.getElementById('cat-img-input')?.addEventListener('change', (e) => handleFile(e.target.files?.[0]));
    document.getElementById('cat-img-remove')?.addEventListener('click', () => { categoryImage = ''; renderImageBox(); });
    Admin.refreshIcons();
  }

  Admin.bindDropzone(document.getElementById('cat-upload-box'), handleFile);
  renderImageBox();

  document.getElementById('cat-delete-btn')?.addEventListener('click', () => confirmDeleteCategory(existing, root, true));

  document.getElementById('cat-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);
    const payload = {
      name: String(fd.get('name') || '').trim(),
      image: categoryImage,
      stockStatus: fd.get('stockStatus'),
      visibility: fd.get('visibility'),
    };

    const errors = {};
    if (Admin.isBlank(payload.name)) errors.name = 'Category name is required.';
    else if (payload.name.length < 2) errors.name = 'Category name must be at least 2 characters.';
    if (Object.keys(errors).length > 0) {
      Admin.showFormErrors(form, errors);
      return;
    }
    Admin.clearFormErrors(form);

    const btn = document.getElementById('cat-submit-btn');
    Admin.setButtonBusy(btn, true);
    try {
      if (existing) {
        await Admin.api('PUT', `/categories/${encodeURIComponent(existing.id)}`, { body: payload });
        Admin.toast('Category updated.');
      } else {
        await Admin.api('POST', '/categories', { body: payload });
        Admin.toast(`Category "${payload.name}" created.`);
      }
      Admin.closeModal();
      renderCategoriesGrid(root);
    } catch (err) {
      Admin.toast(err.message || 'Failed to save category.', 'error');
      Admin.setButtonBusy(btn, false);
    }
  });
}

// ----------------------------------------------------------------------------
// 2. ALL PRODUCTS TABLE VIEW (admin/products.html?view=all)
// ----------------------------------------------------------------------------

// [SEARCH: PAGE-PRODUCTS-ALL] Renders the paginated products inventory table + CSV export + visibility dropdown.
async function renderAllProductsTable(root, skipFetch = false) {
  if (!ProdState.urlCategoryApplied) {
    const catParam = new URLSearchParams(window.location.search).get('category');
    if (catParam) ProdState.category = catParam;
    ProdState.urlCategoryApplied = true;
  }

  if (!skipFetch) {
    if (!root.querySelector('#prod-all-search')) root.innerHTML = Admin.loadingCard('Loading products...');
    try {
      const [prodRes, catList] = await Promise.all([
        Admin.api('GET', '/products', {
          query: {
            page: ProdState.page,
            limit: ProdState.limit,
            q: ProdState.search.trim(),
            category: ProdState.category,
            filter: ProdState.filter,
            sort: ProdState.sortKey,
            dir: ProdState.sortDir,
          },
        }),
        ProdState.categories.length ? Promise.resolve(ProdState.categories) : Admin.api('GET', '/categories'),
      ]);

      const items = Array.isArray(prodRes) ? prodRes : prodRes.items || [];
      ProdState.products = items;
      ProdState.categories = Array.isArray(catList) ? catList : [];
      ProdState.summary = prodRes.summary || { totalProducts: items.length, publishedCount: 0, hiddenCount: 0, lowStockCount: 0 };
      ProdState.pagination = prodRes.pagination || { page: 1, limit: ProdState.limit, total: items.length, totalPages: 1 };
      ProdState.page = ProdState.pagination.page;
    } catch (err) {
      root.innerHTML = Admin.errorCard(err.message);
      root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderAllProductsTable(root));
      return;
    }
  }

  const { totalProducts, publishedCount, hiddenCount, lowStockCount } = ProdState.summary;
  const activeEl = document.activeElement;
  const wasSearching = activeEl && activeEl.id === 'prod-all-search';
  const selStart = wasSearching ? activeEl.selectionStart : null;
  const selEnd = wasSearching ? activeEl.selectionEnd : null;

  root.innerHTML = `
    <div class="page-stack">
      <section class="hero-banner">
        <div>
          <h1>All products</h1>
          <p>${totalProducts} products across ${ProdState.categories.length} categories &middot; ${publishedCount} published &middot; ${hiddenCount} hidden${ProdState.category !== 'All' ? ` &middot; Filtered: ${Admin.esc(ProdState.category)}` : ''}</p>
        </div>
        <div class="hero-controls">
          <div class="hero-search">
            <i data-lucide="search"></i>
            <input id="prod-all-search" type="text" value="${Admin.esc(ProdState.search)}" placeholder="Search by product name" />
          </div>
          <button type="button" id="prod-export-csv-btn" class="btn-hero-outline"><i data-lucide="download"></i> Export CSV</button>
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
              ProdState.category !== 'All'
                ? `<button type="button" id="clear-cat-filter" class="filter-pill active">${Admin.esc(ProdState.category)} &times;</button>`
                : '<a href="./products.html" class="view-all" style="margin-left:6px">Browse categories <i data-lucide="arrow-right"></i></a>'
            }
          </div>
          <div class="filter-pills">
            ${['All', 'Published', 'Hidden', 'Out of Stock', 'Low stock']
              .map((tab) => `<button type="button" class="filter-pill ${ProdState.filter === tab ? 'active' : ''}" data-pf="${tab}">${tab}</button>`)
              .join('')}
          </div>
        </div>

        <div class="table-scroll">
          <table class="figma-table">
            <thead>
              <tr>
                <th class="sortable" data-psort="name">PRODUCT ${Admin.sortArrow(ProdState.sortKey, ProdState.sortDir, 'name')}</th>
                <th class="sortable" data-psort="category">CATEGORY ${Admin.sortArrow(ProdState.sortKey, ProdState.sortDir, 'category')}</th>
                <th class="sortable" data-psort="price">PRICE ${Admin.sortArrow(ProdState.sortKey, ProdState.sortDir, 'price')}</th>
                <th class="sortable" data-psort="stock">STOCK ${Admin.sortArrow(ProdState.sortKey, ProdState.sortDir, 'stock')}</th>
                <th>VISIBILITY</th>
                <th class="text-right">ACTION</th>
              </tr>
            </thead>
            <tbody>
              ${
                ProdState.products.length === 0
                  ? `<tr><td colspan="6">${Admin.emptyState('No matching products', 'Try clearing filters or add a new product.')}</td></tr>`
                  : ProdState.products
                      .map((p) => {
                        const vis = p.visibilityStatus || (p.showOnWebsite === false ? 'Hidden' : p.stock <= 0 ? 'Out of Stock' : 'Published');
                        const visClass = vis === 'Published' ? 'vis-published' : vis === 'Out of Stock' ? 'vis-out' : 'vis-hidden';
                        const initial = Admin.esc((p.name[0] || 'P').toUpperCase());
                        return `
                          <tr>
                            <td>
                              <div class="name-cell">
                                <span class="initial-badge">${p.image ? `<img src="${Admin.esc(Admin.mediaUrl(p.image))}" alt="" />` : initial}</span>
                                <span>${Admin.esc(p.name)}</span>
                              </div>
                            </td>
                            <td style="color:var(--ink-muted)">${Admin.esc(p.category)}</td>
                            <td class="price-green">${Admin.formatPeso(p.price)}</td>
                            <td style="color:var(--primary);font-weight:600">${p.stock}</td>
                            <td>
                              <select class="visibility-select ${visClass}" data-vis-id="${Admin.esc(p.id)}" aria-label="Visibility for ${Admin.esc(p.name)}">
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
        ${Admin.paginationHtml({ ...ProdState.pagination, attr: 'data-prod-page' })}
      </section>
    </div>
  `;

  // Restore search cursor if the user was typing
  const searchInput = root.querySelector('#prod-all-search');
  if (wasSearching && searchInput) {
    searchInput.focus();
    if (selStart !== null && selEnd !== null) searchInput.setSelectionRange(selStart, selEnd);
  }

  const onSearch = (e) => {
    if (e.isComposing) return;
    ProdState.search = e.target.value;
    ProdState.page = 1;
    clearTimeout(ProdState.searchTimer);
    ProdState.searchTimer = setTimeout(() => {
      const y = window.scrollY;
      renderAllProductsTable(root).then(() => window.scrollTo(0, y));
    }, 220);
  };
  searchInput?.addEventListener('input', onSearch);
  searchInput?.addEventListener('compositionend', onSearch);

  root.querySelector('#prod-export-csv-btn')?.addEventListener('click', () => {
    window.location.href = Admin.buildApiUrl('/products/export', {
      q: ProdState.search.trim(),
      category: ProdState.category,
      filter: ProdState.filter,
    });
    Admin.toast('Exporting inventory CSV...');
  });

  root.querySelector('#clear-cat-filter')?.addEventListener('click', () => {
    ProdState.category = 'All';
    ProdState.page = 1;
    const url = new URL(window.location.href);
    url.searchParams.delete('category');
    window.history.replaceState({}, '', url.toString());
    renderAllProductsTable(root);
  });

  root.querySelectorAll('[data-pf]').forEach((btn) =>
    btn.addEventListener('click', () => {
      ProdState.filter = btn.dataset.pf;
      ProdState.page = 1;
      renderAllProductsTable(root);
    })
  );

  root.querySelectorAll('[data-psort]').forEach((th) =>
    th.addEventListener('click', () => {
      const col = th.dataset.psort;
      if (ProdState.sortKey === col) ProdState.sortDir = ProdState.sortDir === 'asc' ? 'desc' : 'asc';
      else {
        ProdState.sortKey = col;
        ProdState.sortDir = 'asc';
      }
      ProdState.page = 1;
      renderAllProductsTable(root);
    })
  );

  root.querySelectorAll('[data-prod-page]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const next = Number(btn.dataset.prodPage);
      if (Number.isFinite(next) && next >= 1 && next !== ProdState.page) {
        ProdState.page = next;
        renderAllProductsTable(root);
      }
    })
  );

  root.querySelectorAll('[data-vis-id]').forEach((select) => {
    select.addEventListener('change', async (e) => {
      const visibilityStatus = e.target.value;
      select.disabled = true;
      try {
        const updated = await Admin.api('PATCH', `/products/${encodeURIComponent(select.dataset.visId)}/visibility`, {
          body: { visibilityStatus, showOnWebsite: visibilityStatus !== 'Hidden' },
        });
        Admin.toast(`Visibility updated to "${updated.visibilityStatus}".`);
      } catch (err) {
        Admin.toast(err.message || 'Failed to update product visibility.', 'error');
      } finally {
        renderAllProductsTable(root);
      }
    });
  });

  Admin.refreshIcons();
}

// Start either Categories Grid or All Products Table depending on ?view=all
Admin.startAdminPage((root) => {
  const isAllView = new URLSearchParams(window.location.search).get('view') === 'all';
  if (isAllView) renderAllProductsTable(root);
  else renderCategoriesGrid(root);
});
