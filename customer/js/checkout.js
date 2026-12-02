// ============================================================================
// FILE: customer/js/checkout.js
// WHAT IT DOES:
//   Powers the 3-Step Checkout Page (customer/checkout.html):
//   - Step 1: Contact Email validation
//   - Step 2: Delivery (LBC) vs Store Pickup toggle, customer details validation,
//             QRPh selection, Promo Code apply/remove, and Order Summary
//   - Step 3: Exact amount banner, 15-min countdown, Copy Amount, Save QR PNG,
//             Enlarge QR Lightbox, Proof-of-Payment upload (drag/drop + preview),
//             and submitting the order to POST /api/public/orders
//
// SEARCH TAGS:
//   [SEARCH: CHECKOUT-STEP1]   [SEARCH: CHECKOUT-DELIVERY]  [SEARCH: CHECKOUT-PROMO]
//   [SEARCH: CHECKOUT-QR]      [SEARCH: CHECKOUT-PROOF]     [SEARCH: CHECKOUT-SUBMIT]
// ============================================================================

'use strict';

const PROOF_ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];
const PROOF_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

const CheckoutState = {
  email: '',
  deliveryMethod: 'delivery', // 'delivery' or 'pickup'
  paymentMethod: '',          // 'qrph'
  promo: null,                // { code, name, discountLabel, discountAmount }
  promoError: '',
  proofFile: null,
  idempotencyKey: null,
  countdownTimer: null,
};

document.addEventListener('DOMContentLoaded', () => {
  // Guard: do not allow checkout with an empty cart or zero selected items
  if (Store.Cart.items.length === 0) {
    window.location.replace('cart-empty.html');
    return;
  }
  if (!Store.Cart.items.some((i) => i.selected)) {
    window.location.replace('cart.html');
    return;
  }

  initStep1Email();
  initDeliveryToggle();
  initPaymentMethodSelector();
  initStep2FieldValidation();
  initProofOfPaymentUpload();
  initStep3PaymentControls();

  // Refresh cart prices/stock and live QRPh/shipping settings from backend
  Store.Cart.syncWithLiveProducts({
    onUpdated: () => {
      renderOrderSummary();
      const step3 = document.getElementById('checkout-step-3');
      if (step3 && step3.style.display !== 'none') renderPaymentStep({ startTimer: false });
    },
  });

  Store.PaymentConfig.load().then((settings) => {
    const labelEl = document.getElementById('checkout-qrph-label');
    const subEl = document.getElementById('checkout-qrph-sub');
    if (labelEl && settings.methodLabel) labelEl.textContent = settings.methodLabel;
    if (subEl && settings.instructions) subEl.textContent = settings.instructions;
    syncDeliveryUI();
  });
});

// Helper: returns ₱0 for Store Pickup or the configured shipping fee for Delivery
function getCurrentShippingFee() {
  if (CheckoutState.deliveryMethod === 'pickup') return 0;
  return Math.max(0, Number(Store.PaymentConfig.get().shippingFee) || 0);
}

function getSelectedCartItems() {
  return Store.Cart.items.filter((i) => i.selected && !i.unavailable);
}

function getDisplayedGrandTotalText() {
  return (
    document.querySelector('#checkout-step-2 .order-summary__total .order-summary__value')?.textContent?.trim() || '₱0'
  );
}

function showStep(stepNumber) {
  const s1 = document.getElementById('checkout-step-1');
  const s2 = document.getElementById('checkout-step-2');
  const s3 = document.getElementById('checkout-step-3');
  if (s1) s1.style.display = stepNumber === 1 ? 'block' : 'none';
  if (s2) s2.style.display = stepNumber === 2 ? 'block' : 'none';
  if (s3) s3.style.display = stepNumber === 3 ? 'block' : 'none';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ----------------------------------------------------------------------------
// 1. STEP 1 — CONTACT EMAIL
// ----------------------------------------------------------------------------

// [SEARCH: CHECKOUT-STEP1] Validates customer email before advancing to Step 2.
function initStep1Email() {
  const emailInput = document.getElementById('contact-email-input');
  const emailGroup = document.getElementById('contact-email-group');
  const emailError = document.getElementById('contact-email-error');
  const btnContinue = document.getElementById('btn-step-1-continue');
  const btnEditEmail = document.getElementById('btn-edit-email');
  const displayEmail = document.getElementById('display-contact-email');

  const savedEmail = sessionStorage.getItem('nihaya_customer_email') || '';
  if (savedEmail && emailInput) emailInput.value = savedEmail;

  emailInput?.addEventListener('input', () => emailGroup?.classList.remove('has-error'));
  emailInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') btnContinue?.click();
  });

  btnContinue?.addEventListener('click', () => {
    const emailValue = emailInput?.value.trim() || '';
    if (!Store.isValidEmail(emailValue)) {
      emailGroup?.classList.add('has-error');
      if (emailError) {
        emailError.textContent = emailValue
          ? 'Enter a valid email address, like name@gmail.com'
          : 'Email address is required';
      }
      emailInput?.focus();
      return;
    }

    emailGroup?.classList.remove('has-error');
    CheckoutState.email = emailValue;
    sessionStorage.setItem('nihaya_customer_email', emailValue);
    if (displayEmail) displayEmail.textContent = emailValue;
    showStep(2);
  });

  btnEditEmail?.addEventListener('click', () => {
    showStep(1);
    emailInput?.focus();
  });
}

// ----------------------------------------------------------------------------
// 2. STEP 2 — DELIVERY / STORE PICKUP, FORM VALIDATION & PROMO CODE
// ----------------------------------------------------------------------------

// [SEARCH: CHECKOUT-DELIVERY] Switches between Home Delivery (LBC) and Free Store Pickup.
function syncDeliveryUI() {
  const settings = Store.PaymentConfig.get();
  if (!settings.pickupEnabled && CheckoutState.deliveryMethod === 'pickup') {
    CheckoutState.deliveryMethod = 'delivery';
  }

  const isPickup = CheckoutState.deliveryMethod === 'pickup';
  const deliveryOpt = document.getElementById('fulfillment-option-delivery');
  const pickupOpt = document.getElementById('fulfillment-option-pickup');
  const deliveryLabel = document.getElementById('checkout-delivery-label');
  const deliveryBadge = document.getElementById('checkout-delivery-fee-badge');
  const pickupLabel = document.getElementById('checkout-pickup-label');
  const pickupAddr = document.getElementById('pickup-location-address');
  const pickupHours = document.getElementById('pickup-location-hours');
  const addressGroup = document.getElementById('delivery-address-group');
  const pickupCard = document.getElementById('pickup-location-card');
  const detailsHeading = document.getElementById('checkout-details-heading');

  if (deliveryLabel) deliveryLabel.textContent = settings.deliveryLabel;
  if (deliveryBadge) {
    deliveryBadge.textContent = settings.shippingFee === 0 ? 'FREE' : Store.formatPeso(settings.shippingFee);
    deliveryBadge.classList.toggle('fulfillment-option__badge--free', settings.shippingFee === 0);
  }
  if (pickupLabel) pickupLabel.textContent = settings.pickupLabel;
  if (pickupAddr) pickupAddr.textContent = settings.pickupAddress;
  if (pickupHours) pickupHours.textContent = `Hours: ${settings.pickupHours}`;

  if (pickupOpt) {
    pickupOpt.hidden = !settings.pickupEnabled;
    pickupOpt.style.display = settings.pickupEnabled ? '' : 'none';
  }

  deliveryOpt?.classList.toggle('payment-option--selected', !isPickup);
  deliveryOpt?.setAttribute('aria-checked', String(!isPickup));
  pickupOpt?.classList.toggle('payment-option--selected', isPickup);
  pickupOpt?.setAttribute('aria-checked', String(isPickup));

  if (addressGroup) {
    addressGroup.style.display = isPickup ? 'none' : '';
    if (isPickup) addressGroup.classList.remove('has-error');
  }
  if (pickupCard) pickupCard.hidden = !isPickup;
  if (detailsHeading) detailsHeading.textContent = isPickup ? 'Pickup contact details' : 'Delivery details';

  renderOrderSummary();
  renderPaymentStep({ startTimer: false });

  // Re-evaluate any applied promo code (e.g. "Free shipping" changes when switching to Pickup)
  if (CheckoutState.promo?.code) {
    applyPromoCode(CheckoutState.promo.code, { silent: true });
  }
}

function initDeliveryToggle() {
  const options = document.querySelectorAll('.fulfillment-option[data-delivery]');
  const pick = (method) => {
    if (method === 'pickup' && !Store.PaymentConfig.get().pickupEnabled) return;
    CheckoutState.deliveryMethod = method === 'pickup' ? 'pickup' : 'delivery';
    syncDeliveryUI();
  };

  options.forEach((opt) => {
    opt.addEventListener('click', () => pick(opt.dataset.delivery));
    opt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pick(opt.dataset.delivery);
      }
    });
  });
  syncDeliveryUI();
}

function initPaymentMethodSelector() {
  const section = document.getElementById('payment-method-section');
  const options = document.querySelectorAll('.payment-option[data-payment]');

  const pick = (option) => {
    options.forEach((o) => {
      o.classList.remove('payment-option--selected');
      o.setAttribute('aria-checked', 'false');
    });
    option.classList.add('payment-option--selected');
    option.setAttribute('aria-checked', 'true');
    CheckoutState.paymentMethod = option.dataset.payment || '';
    section?.classList.remove('has-error');
  };

  options.forEach((opt) => {
    opt.addEventListener('click', () => pick(opt));
    opt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pick(opt);
      }
    });
  });
}

// Validates one Step 2 input (Full Name >= 2 chars, PH Mobile 09XXXXXXXXX, Address >= 5 chars).
function validateInputField(field) {
  const group = field.closest('.form-group');
  const value = field.value.trim();
  let valid = value.length > 0;

  if (field.dataset.field === 'mobile') valid = /^09\d{9}$/.test(value.replace(/\s/g, ''));
  else if (field.dataset.field === 'fullname') valid = value.length >= 2;
  else if (field.dataset.field === 'address') valid = value.length >= 5;

  group?.classList.toggle('has-error', !valid);
  group?.classList.toggle('is-valid', valid);
  return valid;
}

function initStep2FieldValidation() {
  document.querySelectorAll('#checkout-step-2 [data-required]').forEach((field) => {
    field.addEventListener('blur', () => validateInputField(field));
    field.addEventListener('input', () => {
      if (field.closest('.form-group')?.classList.contains('has-error')) {
        validateInputField(field);
      }
    });
  });
}

function validateStep2Form() {
  let ok = true;
  const isPickup = CheckoutState.deliveryMethod === 'pickup';

  document.querySelectorAll('#checkout-step-2 [data-required]').forEach((field) => {
    if (isPickup && field.dataset.field === 'address') {
      field.closest('.form-group')?.classList.remove('has-error');
      return;
    }
    if (!validateInputField(field)) ok = false;
  });

  const paySection = document.getElementById('payment-method-section');
  const selectedPay = document.querySelector('.payment-option[data-payment].payment-option--selected');
  if (!CheckoutState.paymentMethod || !selectedPay) {
    paySection?.classList.add('has-error');
    if (ok) paySection?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    ok = false;
  } else {
    paySection?.classList.remove('has-error');
  }
  return ok;
}

// [SEARCH: CHECKOUT-PROMO] Calls POST /api/public/promotions/validate to check a coupon code.
async function applyPromoCode(rawCode, { silent = false } = {}) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) {
    CheckoutState.promoError = 'Enter a promo code first.';
    renderOrderSummary();
    return false;
  }

  const items = getSelectedCartItems();
  if (items.length === 0) return false;

  try {
    const res = await Store.apiFetch('/public/promotions/validate', {
      method: 'POST',
      body: JSON.stringify({
        code,
        deliveryMethod: CheckoutState.deliveryMethod,
        items: items.map((i) => ({ id: i.id, quantity: Number(i.quantity || 1) })),
      }),
    });

    CheckoutState.promo = {
      code: res.code,
      name: res.name,
      discountLabel: res.discountLabel,
      discountAmount: Number(res.discountAmount) || 0,
    };
    CheckoutState.promoError = '';
    renderOrderSummary();
    renderPaymentStep({ startTimer: false });

    if (!silent) {
      Store.showToast('Promo code applied!', `${res.code} saved ${Store.formatPeso(res.discountAmount)}.`);
    }
    return true;
  } catch (err) {
    CheckoutState.promo = null;
    CheckoutState.promoError = err?.message || 'Invalid promo code.';
    renderOrderSummary();
    renderPaymentStep({ startTimer: false });
    return false;
  }
}

// Renders the right-hand Order Summary box on Step 2 (items, promo code input, subtotal, total, Place Order button).
function renderOrderSummary() {
  const box = document.querySelector('#checkout-step-2 .order-summary');
  if (!box) return;

  const items = getSelectedCartItems();
  if (items.length === 0) {
    window.location.replace(Store.Cart.items.length > 0 ? 'cart.html' : 'cart-empty.html');
    return;
  }

  const subtotal = items.reduce((sum, i) => sum + Number(i.price) * Number(i.quantity || 1), 0);
  const settings = Store.PaymentConfig.get();
  const isPickup = CheckoutState.deliveryMethod === 'pickup';
  const shippingFee = getCurrentShippingFee();
  const promo = CheckoutState.promo;
  const discount = promo ? Math.min(subtotal + shippingFee, Math.max(0, Number(promo.discountAmount) || 0)) : 0;
  const total = Math.max(0, Math.round((subtotal - discount + shippingFee) * 100) / 100);

  const itemsHtml = items
    .map((item) => {
      const lineTotal = Number(item.price) * Number(item.quantity || 1);
      const thumb = item.image ? `<img src="${Store.escapeHtml(Store.resolveMediaUrl(item.image))}" alt="" />` : '';
      return `
        <div class="order-summary__item">
          <div class="order-summary__thumb">${thumb}</div>
          <span class="order-summary__item-name">${Store.escapeHtml(item.name)}${item.color ? ` (${Store.escapeHtml(item.color)})` : ''} × ${item.quantity || 1}</span>
          <span class="order-summary__item-price">${Store.formatPeso(lineTotal)}</span>
        </div>`;
    })
    .join('');

  const promoHtml = promo
    ? `
      <div class="checkout-promo-applied">
        <div class="checkout-promo-applied__info">
          <span class="checkout-promo-applied__badge">${Store.escapeHtml(promo.code)}</span>
          <span class="checkout-promo-applied__desc">${Store.escapeHtml(promo.discountLabel || promo.name)}</span>
        </div>
        <button type="button" id="btn-remove-promo" class="checkout-promo-remove">Remove</button>
      </div>`
    : `
      <div class="checkout-promo-box">
        <div class="checkout-promo-row">
          <input type="text" id="checkout-promo-input" class="form-input checkout-promo-input" placeholder="Promo code (optional)" maxlength="30" aria-label="Promo code" />
          <button type="button" id="btn-apply-promo" class="btn btn--secondary checkout-promo-btn">Apply</button>
        </div>
        ${CheckoutState.promoError ? `<span class="form-error" style="display:block">${Store.escapeHtml(CheckoutState.promoError)}</span>` : ''}
      </div>`;

  box.innerHTML = `
    <h2 class="order-summary__title">Order Summary</h2>
    ${itemsHtml}
    <div class="divider"></div>
    ${promoHtml}
    <div class="divider"></div>
    <div class="order-summary__row">
      <span class="order-summary__label">Subtotal</span>
      <span class="order-summary__value">${Store.formatPeso(subtotal)}</span>
    </div>
    ${
      discount > 0
        ? `<div class="order-summary__row order-summary__row--discount">
             <span class="order-summary__label">Discount (${Store.escapeHtml(promo.code)})</span>
             <span class="order-summary__value">-${Store.formatPeso(discount)}</span>
           </div>`
        : ''
    }
    <div class="order-summary__row">
      <span class="order-summary__label">${Store.escapeHtml(isPickup ? settings.pickupLabel : `Shipping (${settings.deliveryLabel})`)}</span>
      <span class="order-summary__value">${shippingFee === 0 ? 'Free' : Store.formatPeso(shippingFee)}</span>
    </div>
    <div class="divider"></div>
    <div class="order-summary__row order-summary__total">
      <span class="order-summary__label">Total</span>
      <span class="order-summary__value">${Store.formatPeso(total)}</span>
    </div>
    <button class="btn btn--primary btn--full" data-action="place-order" type="button">Place Order</button>
    <button class="btn btn--secondary btn--full" id="btn-back-to-step-1" type="button">Back</button>
  `;

  // Wire promo Apply / Remove buttons
  const promoInput = document.getElementById('checkout-promo-input');
  const applyBtn = document.getElementById('btn-apply-promo');
  const triggerPromo = async () => {
    if (!promoInput || !applyBtn) return;
    applyBtn.disabled = true;
    applyBtn.textContent = 'Checking...';
    await applyPromoCode(promoInput.value);
  };
  applyBtn?.addEventListener('click', triggerPromo);
  promoInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      triggerPromo();
    }
  });
  document.getElementById('btn-remove-promo')?.addEventListener('click', () => {
    CheckoutState.promo = null;
    CheckoutState.promoError = '';
    renderOrderSummary();
    renderPaymentStep({ startTimer: false });
  });

  // Wire "Back" and "Place Order" (advances Step 2 -> Step 3 QRPh Payment)
  document.getElementById('btn-back-to-step-1')?.addEventListener('click', () => showStep(1));
  box.querySelector('[data-action="place-order"]')?.addEventListener('click', (e) => {
    e.preventDefault();
    if (!validateStep2Form()) return;
    renderPaymentStep({ startTimer: true });
    showStep(3);
  });
}

// ----------------------------------------------------------------------------
// 3. STEP 3 — QRPh PAYMENT, COUNTDOWN, SAVE QR & PROOF OF PAYMENT UPLOAD
// ----------------------------------------------------------------------------

// [SEARCH: CHECKOUT-QR] Populates the Step 3 QRPh payment card with live totals and merchant details.
function renderPaymentStep({ startTimer = true } = {}) {
  const settings = Store.PaymentConfig.get();
  const totalText = getDisplayedGrandTotalText();

  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };

  setText('payment-step-heading', `Pay with ${settings.methodLabel}`);
  setText('payment-step-total', totalText);
  setText('payment-how-total', totalText);
  setText('qr-modal-total', totalText);
  setText('payment-account-name', settings.accountName);
  setText('payment-qr-sub', settings.bankOrWallet);
  setText('qr-modal-merchant', settings.accountName);

  const qrImg = document.getElementById('payment-qr-img');
  const modalImg = document.getElementById('qr-modal-img');
  if (qrImg && settings.qrImage) qrImg.src = settings.qrImage;
  if (modalImg && settings.qrImage) modalImg.src = settings.qrImage;

  const shippingNote = document.getElementById('payment-shipping-note');
  if (shippingNote) {
    if (CheckoutState.deliveryMethod === 'pickup') {
      shippingNote.textContent = `${settings.pickupLabel} (Free)`;
    } else {
      const fee = Math.max(0, Number(settings.shippingFee) || 0);
      shippingNote.textContent =
        fee === 0 ? `${settings.deliveryLabel} (Free shipping)` : `Includes ${Store.formatPeso(fee)} ${settings.deliveryLabel}`;
    }
  }

  if (startTimer) startPaymentCountdown();
}

function startPaymentCountdown() {
  const timerEl = document.getElementById('payment-countdown');
  if (!timerEl) return;

  if (CheckoutState.countdownTimer) clearInterval(CheckoutState.countdownTimer);
  let secondsLeft = 15 * 60 - 1;
  timerEl.style.color = '';

  const showClock = () => {
    const mins = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
    const secs = String(secondsLeft % 60).padStart(2, '0');
    timerEl.textContent = `${mins}:${secs}`;
  };

  showClock();
  CheckoutState.countdownTimer = setInterval(() => {
    if (secondsLeft > 0) {
      secondsLeft--;
      showClock();
    } else {
      clearInterval(CheckoutState.countdownTimer);
      CheckoutState.countdownTimer = null;
      timerEl.textContent = 'Expired';
      timerEl.style.color = 'var(--color-danger)';
      Store.showToast(
        'Payment session timer ended',
        'You can still submit your proof of payment or go back to review your order.'
      );
    }
  }, 1000);
}

// Draws the QR image + merchant name + exact order total onto a PNG so buyers can upload it into GCash/Maya.
function downloadPaymentQrPng() {
  const settings = Store.PaymentConfig.get();
  const img = document.getElementById('payment-qr-img');
  const totalText = getDisplayedGrandTotalText();

  if (img && img.complete && img.naturalWidth > 0) {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 900;
      canvas.height = 1080;
      const ctx = canvas.getContext('2d');

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 900, 1080);

      ctx.fillStyle = '#12301f';
      ctx.font = '600 34px Inter, Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(settings.accountName, 450, 76, 820);

      ctx.fillStyle = '#295b53';
      ctx.font = '500 22px Inter, Arial, sans-serif';
      ctx.fillText(settings.methodLabel, 450, 114, 820);

      const scale = Math.min(720 / img.naturalWidth, 720 / img.naturalHeight);
      const drawW = img.naturalWidth * scale;
      const drawH = img.naturalHeight * scale;
      ctx.drawImage(img, 90 + (720 - drawW) / 2, 150 + (720 - drawH) / 2, drawW, drawH);

      ctx.fillStyle = '#0f6b36';
      ctx.font = '700 32px Inter, Arial, sans-serif';
      ctx.fillText(`Total: ${totalText}`, 450, 945, 820);

      ctx.fillStyle = '#295b53';
      ctx.font = '400 20px Inter, Arial, sans-serif';
      ctx.fillText('Scan or upload in GCash, Maya, GoTyme, or any InstaPay app', 450, 988, 820);

      const link = document.createElement('a');
      link.download = 'NIHAYA-QRPh-InstaPay.png';
      link.href = canvas.toDataURL('image/png');
      link.click();
      Store.showToast('QR code saved', "Upload it in your e-wallet's QR scanner.");
      return;
    } catch {
      // Fallback to direct image link below if canvas export is blocked
    }
  }

  const link = document.createElement('a');
  link.download = 'NIHAYA-QRPh-InstaPay.jpg';
  link.href = settings.qrImage;
  link.click();
  Store.showToast('QR code saved', "Upload it in your e-wallet's QR scanner.");
}

function setProofError(message) {
  const dropzone = document.getElementById('proof-dropzone');
  const errorEl = document.getElementById('proof-error');
  dropzone?.classList.toggle('has-error', Boolean(message));
  if (errorEl) {
    if (message) errorEl.textContent = message;
    errorEl.classList.toggle('is-visible', Boolean(message));
  }
}

// [SEARCH: CHECKOUT-PROOF] Drag-and-drop & file picker upload for the customer's payment receipt.
function initProofOfPaymentUpload() {
  const fileInput = document.getElementById('proof-of-payment-input');
  const dropzone = document.getElementById('proof-dropzone');
  const preview = document.getElementById('proof-preview');
  const thumb = document.getElementById('proof-thumb');
  const filenameEl = document.getElementById('proof-filename');
  const sizeEl = document.getElementById('proof-size');
  const removeBtn = document.getElementById('proof-remove-btn');
  if (!fileInput || !dropzone || !preview) return;

  const formatFileSize = (bytes) => {
    const kb = Math.max(1, Math.round(bytes / 1024));
    return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
  };

  const clearFile = () => {
    CheckoutState.proofFile = null;
    fileInput.value = '';
    preview.hidden = true;
    dropzone.style.display = 'flex';
    if (thumb) thumb.innerHTML = '';
    setProofError('');
  };

  const acceptFile = (file) => {
    if (!file) return;
    if (!PROOF_ALLOWED_TYPES.includes(file.type)) {
      clearFile();
      setProofError('Unsupported file type. Please upload PNG, JPG, WEBP, or PDF.');
      return;
    }
    if (file.size > PROOF_MAX_BYTES) {
      clearFile();
      setProofError('File is too large. Maximum allowed size is 5 MB.');
      return;
    }

    CheckoutState.proofFile = file;
    setProofError('');
    if (filenameEl) filenameEl.textContent = file.name;
    if (sizeEl) sizeEl.textContent = `${formatFileSize(file.size)} · Ready to submit`;

    if (thumb) {
      if (file.type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = (ev) => {
          thumb.innerHTML = `<img src="${ev.target.result}" alt="Proof of payment preview" />`;
        };
        reader.readAsDataURL(file);
      } else {
        thumb.textContent = 'PDF';
      }
    }

    dropzone.style.display = 'none';
    preview.hidden = false;
  };

  fileInput.addEventListener('change', (e) => acceptFile(e.target.files?.[0]));
  ['dragenter', 'dragover'].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.add('is-dragover');
    });
  });
  ['dragleave', 'drop'].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.remove('is-dragover');
    });
  });
  dropzone.addEventListener('drop', (e) => acceptFile(e.dataTransfer?.files?.[0]));
  removeBtn?.addEventListener('click', clearFile);
}

function initStep3PaymentControls() {
  const copyBtn = document.getElementById('btn-copy-amount');
  copyBtn?.addEventListener('click', () => {
    const totalText = getDisplayedGrandTotalText();
    const digitsOnly = totalText.replace(/[^\d.]/g, '');
    navigator.clipboard?.writeText(digitsOnly || totalText).catch(() => {});
    copyBtn.textContent = 'Copied';
    Store.showToast('Amount copied', `${totalText} copied to clipboard.`);
    setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
  });

  document.getElementById('btn-save-qr')?.addEventListener('click', downloadPaymentQrPng);
  document.getElementById('btn-modal-save-qr')?.addEventListener('click', downloadPaymentQrPng);

  // Enlarged QR Lightbox modal
  const qrModal = document.getElementById('qr-lightbox-modal');
  const closeModalBtn = document.getElementById('btn-close-qr-modal');
  if (qrModal) {
    let lastTrigger = null;
    const openQr = (trigger) => {
      lastTrigger = trigger;
      qrModal.hidden = false;
      closeModalBtn?.focus();
    };
    const closeQr = () => {
      qrModal.hidden = true;
      lastTrigger?.focus();
    };
    document.getElementById('btn-qr-surface')?.addEventListener('click', (e) => openQr(e.currentTarget));
    document.getElementById('btn-enlarge-qr')?.addEventListener('click', (e) => openQr(e.currentTarget));
    closeModalBtn?.addEventListener('click', closeQr);
    qrModal.addEventListener('click', (e) => { if (e.target === qrModal) closeQr(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !qrModal.hidden) closeQr(); });
  }

  document.getElementById('btn-back-to-step-2')?.addEventListener('click', () => {
    if (CheckoutState.countdownTimer) {
      clearInterval(CheckoutState.countdownTimer);
      CheckoutState.countdownTimer = null;
    }
    showStep(2);
  });

  document.getElementById('btn-confirm-payment')?.addEventListener('click', (e) => {
    e.preventDefault();
    submitFinalOrder();
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve) => {
    if (!file) return resolve('');
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
}

// [SEARCH: CHECKOUT-SUBMIT] Sends the finished order + proof of payment to POST /api/public/orders,
// removes ordered items from the cart, and opens order-confirmation.html with the live tracking link.
async function submitFinalOrder() {
  if (!CheckoutState.proofFile) {
    setProofError('Please upload your proof of payment before placing your order.');
    return;
  }
  setProofError('');

  const confirmBtn = document.getElementById('btn-confirm-payment');
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Submitting order...';
  }

  try {
    const itemsToOrder = getSelectedCartItems();
    if (itemsToOrder.length === 0) {
      throw new Error('No items selected for checkout. Please return to your cart and select items.');
    }

    const proofDataUrl = await readFileAsDataUrl(CheckoutState.proofFile);
    const readVal = (field) => document.querySelector(`#checkout-step-2 [data-field="${field}"]`)?.value || '';

    const payload = {
      email: CheckoutState.email || sessionStorage.getItem('nihaya_customer_email') || '',
      fullName: readVal('fullname'),
      mobileNumber: readVal('mobile'),
      deliveryMethod: CheckoutState.deliveryMethod,
      deliveryAddress: CheckoutState.deliveryMethod === 'pickup' ? '' : readVal('address'),
      notes: readVal('notes'),
      paymentMethod: 'QRPh',
      promoCode: CheckoutState.promo?.code || '',
      proofOfPayment: proofDataUrl,
      items: itemsToOrder.map((i) => ({
        id: i.id,
        name: i.name,
        color: i.color || '',
        quantity: Number(i.quantity || 1),
      })),
    };

    // Reuse one Idempotency-Key per checkout attempt so double-clicks never create 2 orders
    if (!CheckoutState.idempotencyKey) {
      CheckoutState.idempotencyKey = `ord_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    }

    const createdOrder = await Store.apiFetch('/public/orders', {
      method: 'POST',
      headers: { 'Idempotency-Key': CheckoutState.idempotencyKey },
      body: JSON.stringify(payload),
    });

    // Save receipt summary for order-confirmation.html
    sessionStorage.setItem(
      'nihaya_order',
      JSON.stringify({
        orderId: createdOrder.id,
        orderNumber: createdOrder.orderNumber || `#${createdOrder.id}`,
        trackingToken: createdOrder.trackingToken || '',
        status: createdOrder.status || 'Pending',
        deliveryMethod: createdOrder.deliveryMethod || 'Delivery (LBC)',
        paymentStatus: createdOrder.paymentStatus || 'Payment Pending',
        paymentMethod: createdOrder.paymentMethod,
        total: Store.formatPeso(createdOrder.total),
        date: createdOrder.date || new Date().toLocaleDateString(),
      })
    );

    // Clear only the ordered items from the cart (leave any unselected cart items alone)
    const orderedKeys = new Set(itemsToOrder.map((i) => Store.Cart.getKey(i.id, i.color)));
    Store.Cart.items = Store.Cart.items.filter((i) => !orderedKeys.has(Store.Cart.getKey(i.id, i.color)));
    Store.Cart.save();
    Store.Cart.updateBadge();

    CheckoutState.idempotencyKey = null;
    CheckoutState.proofFile = null;
    CheckoutState.promo = null;

    window.location.href = createdOrder.trackingToken
      ? `order-confirmation.html?id=${encodeURIComponent(createdOrder.id)}&token=${encodeURIComponent(createdOrder.trackingToken)}`
      : 'order-confirmation.html';
  } catch (err) {
    setProofError(
      err.message || 'Unable to submit your order. Please verify the store server is running and try again.'
    );
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = 'Confirm & Submit Order';
    }
  }
}
