// ============================================================================
// FILE: customer/js/order-confirmation.js
// WHAT IT DOES:
//   Powers the Order Confirmation & Live Order Tracking page
//   (customer/order-confirmation.html?id=...&token=...):
//   - Displays the instant order summary right after checkout
//   - Calls GET /api/public/orders/:id?token=... to load live order status,
//     payment status, delivery/pickup method, and LBC tracking number
//
// SEARCH TAGS:
//   [SEARCH: ORDER-CONFIRMATION]
// ============================================================================

'use strict';

document.addEventListener('DOMContentLoaded', () => {
  loadOrderConfirmation();
});

// [SEARCH: ORDER-CONFIRMATION] Shows saved checkout info, then refreshes live status from the server.
async function loadOrderConfirmation() {
  const params = new URLSearchParams(window.location.search);
  const urlOrderId = (params.get('id') || '').trim();
  const urlToken = (params.get('token') || '').trim();

  let savedOrder = null;
  try {
    savedOrder = JSON.parse(sessionStorage.getItem('nihaya_order') || 'null');
  } catch {
    savedOrder = null;
  }

  const orderId = urlOrderId || savedOrder?.orderId || '';
  const trackingToken = urlToken || savedOrder?.trackingToken || '';
  if (!orderId && !savedOrder) return;

  const titleEl = document.querySelector('.confirmation__title');
  const textEl = document.querySelector('.confirmation__text');
  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };

  // Show cached order immediately if coming straight from checkout
  const matchesSaved = savedOrder && (!urlOrderId || savedOrder.orderId === urlOrderId);
  if (matchesSaved) {
    setText('confirm-order-number', savedOrder.orderNumber || '—');
    setText('confirm-order-status', savedOrder.status || 'Pending');
    setText('confirm-payment-status', savedOrder.paymentStatus || 'Payment Pending');
    setText('confirm-delivery-method', savedOrder.deliveryMethod || 'Delivery (LBC)');
    setText('confirm-payment-method', savedOrder.paymentMethod || '—');
    setText('confirm-total', savedOrder.total || '—');
  } else if (urlOrderId) {
    if (!trackingToken) {
      if (titleEl) titleEl.textContent = 'Tracking link incomplete';
      if (textEl) {
        textEl.textContent =
          'This order link is missing its security token. Please open the full tracking link from your confirmation email or contact our store.';
      }
      setText('confirm-order-number', `#${urlOrderId}`);
      setText('confirm-order-status', '—');
      setText('confirm-payment-status', '—');
      return;
    }
    if (titleEl) titleEl.textContent = 'Order status';
    if (textEl) textEl.textContent = 'Loading live status for your NIHAYA order…';
    setText('confirm-order-number', `#${urlOrderId}`);
  }

  if (!orderId || !trackingToken) return;

  // Fetch the latest live status from the backend
  try {
    const live = await Store.apiFetch(
      `/public/orders/${encodeURIComponent(orderId)}?token=${encodeURIComponent(trackingToken)}`
    );
    if (!live) return;

    setText('confirm-order-number', live.orderNumber || `#${live.id}`);
    setText('confirm-order-status', live.status);
    setText('confirm-payment-status', live.paymentStatus);
    setText('confirm-delivery-method', live.deliveryMethod || 'Delivery (LBC)');
    setText('confirm-payment-method', live.paymentMethod);
    setText('confirm-total', Store.formatPeso(live.total));

    const trackingRow = document.getElementById('confirm-tracking-row');
    const isPickup = String(live.deliveryMethod || '').toLowerCase().includes('pickup');
    if (trackingRow) {
      if (!isPickup && live.trackingNumber) {
        setText('confirm-tracking-number', live.trackingNumber);
        trackingRow.hidden = false;
      } else {
        trackingRow.hidden = true;
      }
    }

    if (urlOrderId && !matchesSaved) {
      if (titleEl) titleEl.textContent = `Order ${live.orderNumber || `#${live.id}`}`;
      if (textEl) textEl.textContent = 'Here is the latest live status for your NIHAYA order.';
    }
  } catch (err) {
    if (!matchesSaved) {
      if (titleEl) titleEl.textContent = 'Order not found';
      if (textEl) {
        textEl.textContent =
          err?.message || 'We could not verify this order tracking link. Please check the link from your email or contact us.';
      }
      setText('confirm-order-status', '—');
      setText('confirm-payment-status', '—');
    }
  }
}
