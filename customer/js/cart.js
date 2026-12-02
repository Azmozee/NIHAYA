// ============================================================================
// FILE: customer/js/cart.js
// WHAT IT DOES:
//   Powers the Shopping Cart (customer/cart.html) and Empty Cart (customer/cart-empty.html):
//   - Renders every item in localStorage with checkboxes, color labels, and +/- quantity
//   - Syncs prices, stock limits, and colors against live backend inventory
//   - Calculates selected item count, subtotal, shipping estimate, and total
//   - Redirects smoothly between cart.html and cart-empty.html when empty/non-empty
//
// SEARCH TAGS:
//   [SEARCH: CART-RENDER]   [SEARCH: CART-CHECKBOX]   [SEARCH: CART-QUANTITY]
//   [SEARCH: CART-SUMMARY]
// ============================================================================

'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const page = document.body.dataset.page;

  if (page === 'cart-empty') {
    if (Store.Cart.items.length > 0) window.location.replace('cart.html');
    return;
  }

  if (page === 'cart') {
    renderCartPage();
    Store.Cart.syncWithLiveProducts({ onUpdated: renderCartPage });
    Store.PaymentConfig.load().then(updateCartSummary);
  }
});

// [SEARCH: CART-RENDER] Draws all cart line items, Select All bar, and wires controls.
function renderCartPage() {
  const container = document.querySelector('.cart-items');
  if (!container) return;

  const items = Store.Cart.items;
  const countEl = document.querySelector('.title-row__subtitle');
  if (countEl) countEl.textContent = `${items.length} ${items.length === 1 ? 'item' : 'items'}`;

  if (items.length === 0) {
    window.location.replace('cart-empty.html');
    return;
  }

  const selectableItems = items.filter((i) => !i.unavailable);
  const allSelected = selectableItems.length > 0 && selectableItems.every((i) => i.selected);

  const rowsHtml = items
    .map((item) => {
      const cartKey = Store.Cart.getKey(item.id, item.color);
      const isUnavailable = Boolean(item.unavailable);
      const thumbHtml = item.image
        ? `<img src="${Store.escapeHtml(Store.resolveMediaUrl(item.image))}" alt="${Store.escapeHtml(item.name)}" />`
        : '<span style="font-size:12px;color:var(--color-text-muted);">Image</span>';

      return `
        <div class="cart-item ${isUnavailable ? 'cart-item--unavailable' : ''}" data-item-id="${Store.escapeHtml(item.id)}" data-cart-key="${Store.escapeHtml(cartKey)}">
          <div
            class="checkbox ${!isUnavailable && item.selected ? 'checkbox--checked' : ''} ${isUnavailable ? 'checkbox--disabled' : ''}"
            role="checkbox"
            aria-checked="${!isUnavailable && item.selected}"
            aria-disabled="${isUnavailable}"
            tabindex="${isUnavailable ? '-1' : '0'}"
          ></div>
          <div class="cart-item__image">${thumbHtml}</div>
          <div class="cart-item__info">
            <div class="cart-item__top">
              <span class="cart-item__name">${Store.escapeHtml(item.name)}</span>
              <span class="cart-item__price">${Store.formatPeso(item.price)}</span>
            </div>
            <span class="cart-item__brand">${Store.escapeHtml(item.brand || 'NIHAYA')}</span>
            ${item.color ? `<span class="cart-item__color">Color: ${Store.escapeHtml(item.color)}</span>` : ''}
            ${isUnavailable ? `<span class="cart-item__unavailable-badge">${Store.escapeHtml(item.unavailableReason || 'Unavailable')}</span>` : ''}
            <div class="quantity-control ${isUnavailable ? 'quantity-control--disabled' : ''}">
              <span class="quantity-control__btn" role="button" aria-label="Decrease quantity">−</span>
              <span class="quantity-control__value">${item.quantity || 1}</span>
              <span class="quantity-control__btn" role="button" aria-label="Increase quantity">+</span>
            </div>
            <button class="cart-item__remove" type="button">Remove</button>
          </div>
        </div>
        <div class="divider"></div>`;
    })
    .join('');

  container.innerHTML = `
    <div class="select-all">
      <div class="checkbox ${allSelected ? 'checkbox--checked' : ''}" role="checkbox" aria-checked="${allSelected}" tabindex="0"></div>
      <span>Select all (${items.length})</span>
    </div>
    <div class="divider"></div>
    ${rowsHtml}
    <div style="margin-top:12px;">
      <a href="shop.html" class="btn btn--secondary">Continue Shopping</a>
    </div>
  `;

  bindCartCheckboxes();
  bindCartQuantityControls();
  bindCartRemoveButtons();
  updateCartSummary();
}

// [SEARCH: CART-CHECKBOX] Handles clicking or pressing Enter/Space on Select All and item checkboxes.
function bindCartCheckboxes() {
  document.querySelectorAll('.checkbox').forEach((checkbox) => {
    const toggle = () => {
      if (checkbox.classList.contains('checkbox--disabled')) return;
      const isChecked = !checkbox.classList.contains('checkbox--checked');
      checkbox.classList.toggle('checkbox--checked', isChecked);
      checkbox.setAttribute('aria-checked', String(isChecked));

      if (checkbox.closest('.select-all')) {
        Store.Cart.items.forEach((item) => {
          item.selected = item.unavailable ? false : isChecked;
        });
        document.querySelectorAll('.cart-item .checkbox').forEach((cb) => {
          if (cb.classList.contains('checkbox--disabled')) return;
          cb.classList.toggle('checkbox--checked', isChecked);
          cb.setAttribute('aria-checked', String(isChecked));
        });
      } else {
        const cartKey = checkbox.closest('.cart-item')?.dataset.cartKey;
        const item = Store.Cart.items.find((i) => Store.Cart.getKey(i.id, i.color) === cartKey);
        if (item && !item.unavailable) item.selected = isChecked;
      }

      Store.Cart.save();
      updateCartSummary();
    };

    checkbox.addEventListener('click', toggle);
    checkbox.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        toggle();
      }
    });
  });
}

// [SEARCH: CART-QUANTITY] Handles +/- buttons while respecting live stock across all colors of a product.
function bindCartQuantityControls() {
  document.querySelectorAll('.quantity-control').forEach((control) => {
    const minusBtn = control.querySelector('.quantity-control__btn:first-child');
    const plusBtn = control.querySelector('.quantity-control__btn:last-child');
    const valueEl = control.querySelector('.quantity-control__value');
    const itemEl = control.closest('.cart-item');
    const itemId = itemEl?.dataset.itemId;
    const cartKey = itemEl?.dataset.cartKey;

    minusBtn?.addEventListener('click', () => {
      let value = parseInt(valueEl.textContent, 10) || 1;
      if (value <= 1) return;
      value--;
      valueEl.textContent = value;
      const item = Store.Cart.items.find((i) => Store.Cart.getKey(i.id, i.color) === cartKey);
      if (item) item.quantity = value;
      Store.Cart.save();
      Store.Cart.updateBadge();
      updateCartSummary();
    });

    plusBtn?.addEventListener('click', () => {
      const item = Store.Cart.items.find((i) => Store.Cart.getKey(i.id, i.color) === cartKey);
      const liveProd = Store.ProductStore.find(itemId);
      const knownStock =
        liveProd && Number.isFinite(Number(liveProd.stock))
          ? Number(liveProd.stock)
          : Number(item?.stock) > 0
            ? Number(item.stock)
            : 99;

      const maxTotal = Math.max(1, Math.min(99, knownStock));
      const otherColorsQty = Store.Cart.getProductQty(itemId, cartKey);
      const maxForThisRow = Math.max(1, maxTotal - otherColorsQty);
      let value = parseInt(valueEl.textContent, 10) || 1;

      if (value >= maxForThisRow) {
        Store.showToast(
          'Stock limit reached',
          knownStock < 99
            ? `Only ${maxTotal} available for ${item?.name || 'this item'}.`
            : 'Maximum quantity is 99 per item.'
        );
        return;
      }

      value++;
      valueEl.textContent = value;
      if (item) item.quantity = value;
      Store.Cart.save();
      Store.Cart.updateBadge();
      updateCartSummary();
    });
  });
}

// Removes a line item with a smooth slide-out animation and redirects if the cart becomes empty.
function bindCartRemoveButtons() {
  document.querySelectorAll('.cart-item__remove').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      const cartItem = btn.closest('.cart-item');
      if (!cartItem) return;

      btn.disabled = true;
      const cartKey = cartItem.dataset.cartKey;
      const divider = cartItem.nextElementSibling;
      const idx = Store.Cart.items.findIndex((i) => Store.Cart.getKey(i.id, i.color) === cartKey);
      if (idx > -1) Store.Cart.items.splice(idx, 1);

      Store.Cart.save();
      Store.Cart.updateBadge();
      updateCartSummary();

      const remaining = Store.Cart.items.length;
      const countEl = document.querySelector('.title-row__subtitle');
      if (countEl) countEl.textContent = `${remaining} ${remaining === 1 ? 'item' : 'items'}`;
      const selectAllText = document.querySelector('.select-all span');
      if (selectAllText) selectAllText.textContent = `Select all (${remaining})`;

      cartItem.style.transition = 'opacity 0.25s, transform 0.25s';
      cartItem.style.opacity = '0';
      cartItem.style.transform = 'translateX(-20px)';
      setTimeout(() => {
        cartItem.remove();
        if (divider?.classList.contains('divider')) divider.remove();
        if (Store.Cart.items.length === 0) window.location.replace('cart-empty.html');
      }, 250);
    });
  });
}

// [SEARCH: CART-SUMMARY] Updates the right-side Order Summary card and Checkout button count.
function updateCartSummary() {
  const selectedItems = Store.Cart.items.filter((i) => i.selected && !i.unavailable);
  const selectedCount = selectedItems.length;
  const subtotal = selectedItems.reduce((sum, i) => sum + Number(i.price) * Number(i.quantity || 1), 0);

  const settings = Store.PaymentConfig.get();
  const shippingFee = selectedCount > 0 ? Math.max(0, Number(settings.shippingFee) || 0) : 0;
  const total = subtotal + shippingFee;

  const setSummary = (key, text) => {
    const el = document.querySelector(`[data-summary="${key}"]`);
    if (el) el.textContent = text;
  };

  setSummary('selected-count', String(selectedCount));
  setSummary('subtotal', Store.formatPeso(subtotal));
  setSummary(
    'shipping-label',
    settings.pickupEnabled
      ? `Shipping (${settings.deliveryLabel} / Free pickup)`
      : `Shipping (${settings.deliveryLabel})`
  );
  setSummary('shipping', selectedCount > 0 && shippingFee === 0 ? 'Free' : Store.formatPeso(shippingFee));
  setSummary('total', Store.formatPeso(total));

  const checkoutBtn = document.querySelector('[data-action="checkout"]');
  if (checkoutBtn) {
    checkoutBtn.textContent = `Checkout (${selectedCount})`;
    if (selectedCount === 0) {
      checkoutBtn.style.opacity = '0.5';
      checkoutBtn.style.pointerEvents = 'none';
      checkoutBtn.setAttribute('aria-disabled', 'true');
      checkoutBtn.setAttribute('tabindex', '-1');
      checkoutBtn.onclick = (e) => {
        e.preventDefault();
        Store.showToast('No items selected', 'Select at least one item to proceed to checkout.');
      };
    } else {
      checkoutBtn.style.opacity = '1';
      checkoutBtn.style.pointerEvents = 'auto';
      checkoutBtn.removeAttribute('aria-disabled');
      checkoutBtn.removeAttribute('tabindex');
      checkoutBtn.onclick = null;
    }
  }

  // Keep the Select All checkbox synced against all selectable (in-stock) items
  const selectAllBox = document.querySelector('.select-all .checkbox');
  const selectable = Store.Cart.items.filter((i) => !i.unavailable);
  const allSelected = selectable.length > 0 && selectedCount === selectable.length;
  if (selectAllBox) {
    selectAllBox.classList.toggle('checkbox--checked', allSelected);
    selectAllBox.setAttribute('aria-checked', String(allSelected));
  }
}
