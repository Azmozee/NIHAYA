// ============================================================================
// FILE: customer/js/product-detail.js
// WHAT IT DOES:
//   Powers the Single Product Page (customer/product-detail.html?id=...):
//   - Fetches one product from GET /api/public/products/:id
//   - Renders main image + clickable thumbnail gallery
//   - Shows stock count, "In the box", and technical specifications table
//   - Handles color swatch selection, stock-capped +/- quantity, and Add to Cart
//
// SEARCH TAGS:
//   [SEARCH: PRODUCT-DETAIL]   [SEARCH: PRODUCT-GALLERY]
//   [SEARCH: PRODUCT-SPECS]    [SEARCH: PRODUCT-ADD-CART]
// ============================================================================

'use strict';

// Friendly display labels for technical spec keys saved in SQLite
const SPEC_LABELS = {
  ram: 'RAM',
  os: 'OS',
  anc: 'ANC',
  driver: 'Driver Size',
  batteryLife: 'Battery Life',
  chargingPort: 'Charging Port',
  waterResistance: 'Water Resistance',
  wattage: 'Output Wattage',
  protocol: 'Fast-Charge Protocol',
  cableIncluded: 'Cable Included',
  capacity: 'Capacity (mAh)',
  outputWattage: 'Output Wattage',
  inputPort: 'Input Port',
};

function formatSpecLabel(key) {
  if (SPEC_LABELS[key]) return SPEC_LABELS[key];
  return String(key || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

document.addEventListener('DOMContentLoaded', () => {
  loadProductDetail();
});

// [SEARCH: PRODUCT-DETAIL] Main loader for product-detail.html?id=<productId>.
async function loadProductDetail() {
  const productId = new URLSearchParams(window.location.search).get('id');
  const detailBox = document.getElementById('product-detail-content');
  const cardEl = document.getElementById('product-detail-card') || document.querySelector('.card[data-product-id]');

  if (!productId) {
    if (detailBox) {
      detailBox.innerHTML = `
        <div class="store-state-box">
          <p class="store-state-box__title">No product selected</p>
          <p class="store-state-box__desc">Browse our shop to view available products.</p>
          <a href="shop.html" class="btn btn--primary">Back to Shop</a>
        </div>`;
    }
    return;
  }

  let product;
  try {
    product = await Store.ProductStore.getById(productId);
  } catch (err) {
    if (detailBox) {
      const notFound = err?.status === 404;
      detailBox.innerHTML = `
        <div class="store-state-box">
          <p class="store-state-box__title">${notFound ? 'Product Unavailable' : 'Unable to load product'}</p>
          <p class="store-state-box__desc">${Store.escapeHtml(
            notFound
              ? 'This product may have been hidden or removed from our store.'
              : err.message || 'Could not connect to the store server. Please try again.'
          )}</p>
          <a href="shop.html" class="btn btn--primary">Back to Shop</a>
        </div>`;
    }
    return;
  }

  if (!product) return;

  // Fill basic product info
  if (cardEl) cardEl.dataset.productId = product.id;
  document.title = `${product.name} — NIHAYA`;

  const setText = (selector, text) => {
    const el = document.querySelector(selector);
    if (el) el.textContent = text;
  };
  setText('.product-detail__name', product.name);
  setText('.product-detail__brand', product.brand);
  setText('.product-detail__price', Store.formatPeso(product.price));
  setText(
    '.product-detail__desc',
    product.description || 'Authentic unit from NIHAYA Daet with guaranteed local store warranty.'
  );

  // Stock availability line
  const stockMeta = document.getElementById('product-detail-stock-meta');
  if (stockMeta) {
    if (product.inStock) {
      stockMeta.textContent = `${product.stock} ${product.stock === 1 ? 'unit' : 'units'} available in stock`;
      stockMeta.className = 'product-detail__stock-meta';
    } else {
      stockMeta.textContent = 'Out of Stock — Currently unavailable for purchase';
      stockMeta.className = 'product-detail__stock-meta product-detail__stock-meta--out';
    }
  }

  // Breadcrumb & smart Back button
  const breadcrumb = document.querySelector('.product-detail__breadcrumb');
  if (breadcrumb) {
    breadcrumb.innerHTML = `<a href="shop.html" style="color:inherit;text-decoration:none;">Shop</a> / <a href="shop.html?category=${encodeURIComponent(product.categorySlug || 'all')}" style="color:inherit;text-decoration:underline;">${Store.escapeHtml(product.category || 'Shop')}</a>`;
  }

  document.getElementById('btn-back-to-shop')?.addEventListener('click', (e) => {
    e.preventDefault();
    const fromStore = /shop\.html|index\.html|search\.html/.test(document.referrer || '');
    if (fromStore) window.history.back();
    else window.location.href = 'shop.html';
  });

  renderPhotoGallery(product);
  renderBoxAndSpecs(product);
  setupColorQtyAndCart(product);
}

// [SEARCH: PRODUCT-GALLERY] Shows the main photo and clickable gallery thumbnails.
function renderPhotoGallery(product) {
  const imageBox = document.getElementById('product-detail-image') || document.querySelector('.product-detail__image');
  const galleryBox = document.getElementById('product-detail-gallery');
  const allImages = [product.image, ...(product.gallery || [])].filter(Boolean);
  let activeImage = allImages[0] || '';

  const showMainPhoto = () => {
    if (!imageBox) return;
    const badge = `<span class="stock-badge ${product.inStock ? '' : 'stock-badge--out'}">${product.inStock ? 'In Stock' : 'Out of Stock'}</span>`;
    imageBox.innerHTML = activeImage
      ? `<img src="${Store.escapeHtml(activeImage)}" alt="${Store.escapeHtml(product.name)}" />${badge}`
      : `<span style="font-size:14px;color:var(--color-text-muted)">No Image</span>${badge}`;
  };

  showMainPhoto();

  if (!galleryBox) return;
  if (allImages.length <= 1) {
    galleryBox.innerHTML = '';
    return;
  }

  galleryBox.innerHTML = allImages
    .map(
      (imgUrl, idx) => `
      <button type="button" class="product-detail__thumb ${idx === 0 ? 'product-detail__thumb--active' : ''}" data-thumb-idx="${idx}" aria-label="View image ${idx + 1}">
        <img src="${Store.escapeHtml(imgUrl)}" alt="${Store.escapeHtml(product.name)} photo ${idx + 1}" />
      </button>`
    )
    .join('');

  galleryBox.querySelectorAll('[data-thumb-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeImage = allImages[Number(btn.dataset.thumbIdx)] || activeImage;
      galleryBox.querySelectorAll('.product-detail__thumb').forEach((b) => b.classList.remove('product-detail__thumb--active'));
      btn.classList.add('product-detail__thumb--active');
      showMainPhoto();
    });
  });
}

// [SEARCH: PRODUCT-SPECS] Renders "In the box" and the product's technical specs grid.
function renderBoxAndSpecs(product) {
  const extraEl = document.getElementById('product-detail-extra');
  if (!extraEl) return;

  let html = '';
  if (product.boxContents) {
    html += `<div class="product-detail__box"><strong>In the box:</strong> ${Store.escapeHtml(product.boxContents)}</div>`;
  }

  const specEntries = Object.entries(product.specs || {}).filter(([, v]) => String(v || '').trim() !== '');
  if (specEntries.length > 0) {
    html += `
      <div class="product-detail__specs">
        ${specEntries
          .map(
            ([k, v]) => `
          <div class="product-detail__spec-item">
            <span class="product-detail__spec-label">${Store.escapeHtml(formatSpecLabel(k))}</span>
            <span class="product-detail__spec-val">${Store.escapeHtml(v)}</span>
          </div>`
          )
          .join('')}
      </div>`;
  }
  extraEl.innerHTML = html;
}

// [SEARCH: PRODUCT-ADD-CART] Wires color pills, +/- quantity buttons, and Add/Remove from Cart.
function setupColorQtyAndCart(product) {
  const qtyWrap = document.getElementById('product-detail-qty-wrap');
  const colorsWrap = document.getElementById('product-detail-colors-wrap');
  const addBtn = document.querySelector('.product-detail__actions .btn--add-to-cart');

  // Hide quantity & disable button if product is out of stock
  if (!product.inStock) {
    if (qtyWrap) qtyWrap.style.display = 'none';
    if (colorsWrap) {
      colorsWrap.hidden = true;
      colorsWrap.innerHTML = '';
    }
    if (addBtn) {
      addBtn.disabled = true;
      addBtn.style.opacity = '0.6';
      addBtn.style.cursor = 'not-allowed';
      addBtn.textContent = 'Out of Stock';
    }
    return;
  }

  // Quantity picker (+/-) capped at live stock and 99 max
  const qtyValueEl = document.querySelector('.product-detail .quantity-control__value');
  const minusBtn = document.querySelector('.product-detail .quantity-control__btn:first-child');
  const plusBtn = document.querySelector('.product-detail .quantity-control__btn:last-child');

  minusBtn?.addEventListener('click', () => {
    const val = parseInt(qtyValueEl.textContent, 10) || 1;
    if (val > 1) qtyValueEl.textContent = val - 1;
  });
  plusBtn?.addEventListener('click', () => {
    const val = parseInt(qtyValueEl.textContent, 10) || 1;
    if (val < Math.min(99, product.stock)) qtyValueEl.textContent = val + 1;
  });

  // Color selector state
  const availableColors = product.colors || [];
  const existingInCart = Store.Cart.items.find((i) => i.id === product.id);
  let selectedColor =
    existingInCart?.color && availableColors.includes(existingInCart.color)
      ? existingInCart.color
      : availableColors.length === 1
        ? availableColors[0]
        : '';

  const updateAddButtonLabel = () => {
    if (!addBtn) return;
    const key = Store.Cart.getKey(product.id, selectedColor);
    const inCart = Store.Cart.items.some((i) => Store.Cart.getKey(i.id, i.color) === key);
    addBtn.classList.toggle('btn--added', inCart);
    addBtn.classList.toggle('btn--primary', !inCart);
    addBtn.textContent = inCart ? (selectedColor ? `✓ Added (${selectedColor})` : '✓ Added') : 'Add to Cart';
  };

  if (colorsWrap) {
    if (availableColors.length > 0) {
      colorsWrap.hidden = false;
      const renderColors = () => {
        colorsWrap.innerHTML = `
          <p class="product-detail__qty-label">
            Color${selectedColor ? `: <strong style="color:var(--color-primary)">${Store.escapeHtml(selectedColor)}</strong>` : ' *'}
          </p>
          <div class="color-options-grid" role="radiogroup" aria-label="Choose product color">
            ${availableColors
              .map((c) => {
                const hex = Store.getColorHex(c);
                const active = selectedColor === c;
                return `
                  <button type="button" class="color-option-btn ${active ? 'color-option-btn--selected' : ''}" data-color-choice="${Store.escapeHtml(c)}" role="radio" aria-checked="${active}">
                    ${hex ? `<span class="color-option-dot" style="background:${hex}"></span>` : ''}
                    <span>${Store.escapeHtml(c)}</span>
                  </button>`;
              })
              .join('')}
          </div>
          <span class="form-error" id="product-color-error" role="alert">Please select a color before adding to cart.</span>
        `;

        colorsWrap.querySelectorAll('[data-color-choice]').forEach((btn) => {
          btn.addEventListener('click', () => {
            selectedColor = btn.dataset.colorChoice || '';
            colorsWrap.classList.remove('has-error');
            renderColors();
            updateAddButtonLabel();
          });
        });
      };
      renderColors();
    } else {
      colorsWrap.hidden = true;
      colorsWrap.innerHTML = '';
    }
  }

  updateAddButtonLabel();

  addBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    if (availableColors.length > 0 && !selectedColor) {
      colorsWrap?.classList.add('has-error');
      colorsWrap?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const cartKey = Store.Cart.getKey(product.id, selectedColor);
    const quantity = Math.min(
      Math.min(99, product.stock),
      Math.max(1, parseInt(qtyValueEl?.textContent || '1', 10))
    );
    const existingIdx = Store.Cart.items.findIndex((i) => Store.Cart.getKey(i.id, i.color) === cartKey);
    const label = selectedColor ? `${product.name} (${selectedColor})` : product.name;

    if (existingIdx > -1) {
      Store.Cart.items.splice(existingIdx, 1);
      Store.showToast('Removed from cart', label);
    } else {
      const otherColorsQty = Store.Cart.getProductQty(product.id, cartKey);
      const remainingStock = Math.max(0, Math.min(99, product.stock) - otherColorsQty);
      if (remainingStock <= 0 || quantity > remainingStock) {
        Store.showToast(
          'Stock limit reached',
          remainingStock <= 0
            ? `You already have all ${product.stock} available units of ${product.name} in your cart.`
            : `Only ${remainingStock} more unit(s) of ${product.name} can be added.`
        );
        return;
      }

      Store.Cart.items.push({
        id: product.id,
        name: product.name,
        brand: product.brand,
        color: selectedColor,
        price: product.price,
        stock: Number(product.stock) || 99,
        image: product.image || '',
        quantity,
        selected: true,
      });
      Store.showToast('Added to Cart!', label, 'View Cart', 'cart.html');
    }

    Store.Cart.save();
    Store.Cart.updateBadge();
    updateAddButtonLabel();
  });
}
