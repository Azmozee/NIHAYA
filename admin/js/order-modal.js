// ============================================================================
// FILE: admin/js/order-modal.js
// WHAT IT DOES:
//   Shared Order Detail Modal used by both Dashboard and Orders pages:
//   - Shows ordered items, discounts, customer contact, delivery/pickup info, & receipt link
//   - Lets admin verify QRPh payment (Paid <-> Payment Pending)
//   - Lets admin save an LBC tracking number & update order status
//   - Generates a printable Official Receipt & Packing Slip (window.print())
//
// SEARCH TAGS:
//   [SEARCH: ORDER-MODAL]   [SEARCH: ORDER-VERIFY-PAY]   [SEARCH: PRINT-SLIP]
// ============================================================================

'use strict';

let activeOrderRequestId = 0;

// [SEARCH: ORDER-VERIFY-PAY] Confirms and switches an order between Payment Pending and Paid.
function toggleOrderPayment(order, onDone) {
  const isPaid = order.paymentStatus === 'Paid';
  const nextStatus = isPaid ? 'Payment Pending' : 'Paid';
  const customerLabel = order.fullCustomer || order.customerName || 'Customer';

  const runUpdate = async () => {
    try {
      await Admin.api('PATCH', `/orders/${encodeURIComponent(order.id)}/payment-status`, {
        body: { paymentStatus: nextStatus },
      });
      Admin.syncSidebarBadges();
      Admin.toast(
        nextStatus === 'Paid'
          ? `Order #${order.id} payment verified as Paid.`
          : `Order #${order.id} set to Payment Pending.`
      );
      if (typeof onDone === 'function') onDone();
    } catch (err) {
      Admin.toast(err.message || 'Failed to update payment status.', 'error');
    }
  };

  if (nextStatus === 'Paid') {
    Admin.confirmDialog({
      title: `Verify Payment for Order #${order.id}?`,
      message: `Confirm that payment of ${Admin.formatPeso(order.total)} from ${customerLabel} (${order.paymentMethod}) has been received?`,
      confirmLabel: 'Mark as Paid',
      danger: false,
      onConfirm: runUpdate,
    });
  } else {
    runUpdate();
  }
}

// [SEARCH: PRINT-SLIP] Builds the hidden print-only receipt/packing slip and opens the browser print dialog.
function printOrderSlip(order) {
  let sheet = document.getElementById('nihaya-print-sheet');
  if (!sheet) {
    sheet = document.createElement('div');
    sheet.id = 'nihaya-print-sheet';
    sheet.setAttribute('aria-hidden', 'true');
    document.body.appendChild(sheet);
  }

  const shipping = Number(order.shipping ?? order.shippingFee ?? 0);
  const subtotal = order.subtotal !== undefined ? Number(order.subtotal) : Math.max(0, Number(order.total || 0) - shipping);
  const items = Array.isArray(order.items) && order.items.length > 0
    ? order.items
    : [{ name: order.item || 'Order Item', qty: order.qty || 1, price: subtotal }];
  const isPickup = String(order.deliveryMethod || '').toLowerCase().includes('pickup');

  sheet.innerHTML = `
    <div class="print-sheet-header">
      <div class="print-sheet-brand">
        <h1>NIHAYA</h1>
        <p>Cellphone and Accessories</p>
        <p>Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte</p>
      </div>
      <div class="print-sheet-meta">
        <p><strong>OFFICIAL RECEIPT &amp; PACKING SLIP</strong></p>
        <p>Order #: <strong>#${Admin.esc(order.id)}</strong></p>
        <p>Date: ${Admin.esc(order.date || new Date().toLocaleDateString('en-PH'))}</p>
        <p>Status: ${Admin.esc(order.status || 'Pending')} &middot; ${Admin.esc(order.paymentStatus || 'Payment Pending')}</p>
      </div>
    </div>

    <div class="print-sheet-grid">
      <div class="print-sheet-box">
        <h3>Customer Details</h3>
        <p><strong>${Admin.esc(order.fullCustomer || order.customerName || 'Customer')}</strong></p>
        <p>Mobile: ${Admin.esc(order.phone || order.mobile || 'Not provided')}</p>
        <p>Email: ${Admin.esc(order.email || 'Not provided')}</p>
      </div>
      <div class="print-sheet-box">
        <h3>${isPickup ? 'Store Pickup Details' : 'LBC Delivery Details'}</h3>
        <p><strong>${Admin.esc(order.deliveryMethod || 'Delivery (LBC)')}</strong></p>
        <p>${Admin.esc(order.address || 'Not provided')}</p>
        ${!isPickup && order.trackingNumber ? `<p><strong>LBC Tracking #:</strong> ${Admin.esc(order.trackingNumber)}</p>` : ''}
        ${order.notes ? `<p>Notes: ${Admin.esc(order.notes)}</p>` : ''}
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
        ${items
          .map((it) => {
            const qty = Math.max(1, Number(it.qty ?? it.quantity) || 1);
            const unit = Number(it.price) || 0;
            return `
              <tr>
                <td>${Admin.esc(it.name || 'Product')}${it.color ? ` (${Admin.esc(it.color)})` : ''}</td>
                <td class="num">${qty}</td>
                <td class="num">${Admin.formatPeso(unit)}</td>
                <td class="num">${Admin.formatPeso(unit * qty)}</td>
              </tr>`;
          })
          .join('')}
      </tbody>
    </table>

    <div class="print-sheet-totals">
      <div class="print-sheet-totals-row"><span>Subtotal</span><span>${Admin.formatPeso(subtotal)}</span></div>
      ${
        Number(order.discount) > 0
          ? `<div class="print-sheet-totals-row"><span>Discount${order.promoCode ? ` (${Admin.esc(order.promoCode)})` : ''}</span><span>-${Admin.formatPeso(order.discount)}</span></div>`
          : ''
      }
      <div class="print-sheet-totals-row">
        <span>${isPickup ? 'Store Pickup' : 'LBC Shipping Fee'}</span>
        <span>${shipping === 0 ? 'Free' : Admin.formatPeso(shipping)}</span>
      </div>
      <div class="print-sheet-totals-row grand"><span>Grand Total</span><span>${Admin.formatPeso(order.total)}</span></div>
    </div>

    <div class="print-sheet-footer">
      <span>Warranty: 3-Day Unit Replacement &middot; 1-Month Service Warranty</span>
      <span>Printed ${Admin.esc(new Date().toLocaleString('en-PH'))}</span>
    </div>
  `;

  window.print();
}

// [SEARCH: ORDER-MODAL] Loads GET /api/orders/:id and displays the interactive Order Details dialog.
async function openOrderModal(orderId) {
  const reqId = ++activeOrderRequestId;

  Admin.openModal({
    title: `Order #${orderId}`,
    size: 'figma-order',
    bodyHTML: Admin.loadingCard('Loading order details...'),
  });

  try {
    const o = await Admin.api('GET', `/orders/${encodeURIComponent(orderId)}`);
    if (reqId !== activeOrderRequestId) return; // Ignore stale response if another order was clicked

    const customerName = o.fullCustomer || o.customerName || 'Customer';
    const phone = o.phone || o.mobile || 'Not provided';
    const shippingFee = Number(o.shipping ?? o.shippingFee ?? 0);
    const subtotal = o.subtotal !== undefined ? Number(o.subtotal) : Math.max(0, Number(o.total || 0) - shippingFee);
    const isPickup = String(o.deliveryMethod || '').toLowerCase().includes('pickup');
    const payStatus = o.paymentStatus === 'Paid' ? 'Paid' : 'Payment Pending';
    const proofUrl = o.proofOfPayment ? Admin.mediaUrl(o.proofOfPayment) : '';

    const warrantyStatus = isPickup
      ? o.status === 'Completed' || o.status === 'Delivered' ? 'Active' : 'Starts on pickup'
      : o.status === 'Delivered' ? 'Active' : 'Starts on delivery';

    const statusOptions = isPickup
      ? ['Pending', 'Processing', 'Ready to Pickup', 'Completed', 'Cancelled']
      : ['Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled'];
    if (o.status && !statusOptions.includes(o.status)) statusOptions.unshift(o.status);

    const itemsList = Array.isArray(o.items) && o.items.length > 0
      ? o.items
      : [{ name: o.item || 'Order Item', qty: o.qty || 1, price: subtotal }];

    const itemsRowsHtml = itemsList
      .map((it) => {
        const qty = Math.max(1, Number(it.qty ?? it.quantity) || 1);
        const colorTag = it.color ? ` (${Admin.esc(it.color)})` : '';
        return `
          <div class="figma-cust-row">
            <span class="figma-cust-label">${Admin.esc(it.name || 'Product')}${colorTag} &times; ${qty}</span>
            <span class="figma-cust-val">${Admin.formatPeso((Number(it.price) || 0) * qty)}</span>
          </div>`;
      })
      .join('');

    Admin.openModal({
      title: `Order #${o.id}`,
      size: 'figma-order',
      bodyHTML: `
        <div class="figma-cust-modal">
          <div class="figma-modal-head">
            <div>
              <h2 class="figma-cust-name">Order #${Admin.esc(o.id)}</h2>
              <p class="figma-cust-email">Placed ${Admin.esc(o.date || '')} by ${Admin.esc(customerName)}</p>
            </div>
            <button type="button" class="modal-close" data-modal-close aria-label="Close order details">
              <i data-lucide="x"></i>
            </button>
          </div>

          <div class="figma-cust-details">
            <div class="figma-cust-row"><span class="figma-cust-label">Status</span>${Admin.statusPill(o.status)}</div>

            <div class="figma-order-section">ITEMS</div>
            ${itemsRowsHtml}
            <div class="figma-cust-row"><span class="figma-cust-label">Subtotal</span><span class="figma-cust-val">${Admin.formatPeso(subtotal)}</span></div>
            ${
              Number(o.discount) > 0
                ? `<div class="figma-cust-row"><span class="figma-cust-label">Discount${o.promoCode ? ` (${Admin.esc(o.promoCode)})` : ''}</span><span class="figma-cust-val" style="color:var(--primary)">-${Admin.formatPeso(o.discount)}</span></div>`
                : ''
            }
            <div class="figma-cust-row"><span class="figma-cust-label">Shipping fee</span><span class="figma-cust-val">${shippingFee === 0 ? 'Free' : Admin.formatPeso(shippingFee)}</span></div>
            <div class="figma-cust-row"><span class="figma-cust-label">Total</span><span class="figma-cust-val">${Admin.formatPeso(o.total)}</span></div>

            <div class="figma-order-section">CUSTOMER</div>
            <div class="figma-cust-row"><span class="figma-cust-label">Name</span><span class="figma-cust-val">${Admin.esc(customerName)}</span></div>
            <div class="figma-cust-row"><span class="figma-cust-label">Mobile</span><span class="figma-cust-val">${Admin.esc(phone)}</span></div>
            <div class="figma-cust-row"><span class="figma-cust-label">Email</span><span class="figma-cust-val">${Admin.esc(o.email || '')}</span></div>

            <div class="figma-order-section">${isPickup ? 'STORE PICKUP' : 'LBC DELIVERY'}</div>
            <div class="figma-cust-row"><span class="figma-cust-label">Method</span><span class="figma-cust-val">${Admin.esc(o.deliveryMethod || 'Delivery (LBC)')}</span></div>
            <div class="figma-cust-row"><span class="figma-cust-label">${isPickup ? 'Pickup location' : 'Address'}</span><span class="figma-cust-val">${Admin.esc(o.address || 'Not provided')}</span></div>
            <div class="figma-cust-row"><span class="figma-cust-label">Notes</span><span class="figma-cust-val">${Admin.esc(o.notes || 'None')}</span></div>
            ${
              !isPickup
                ? `<div class="tracking-editor-card">
                     <span class="figma-order-status-label" style="margin:0">LBC TRACKING NUMBER</span>
                     <div class="tracking-form-row">
                       <input id="figma-ord-tracking" type="text" maxlength="80" value="${Admin.esc(o.trackingNumber || '')}" placeholder="e.g. LBC-1234-5678-9012" aria-label="LBC tracking number" />
                       <button type="button" id="figma-ord-save-tracking" class="tracking-save-btn">Save</button>
                     </div>
                     <p class="tracking-hint">Included automatically in the customer&rsquo;s Shipped email &amp; order tracking page.</p>
                   </div>`
                : ''
            }

            <div class="figma-order-section">PAYMENT</div>
            <div class="figma-cust-row"><span class="figma-cust-label">Method</span><span class="figma-cust-val">${Admin.esc(o.paymentMethod || '')}</span></div>
            <div class="figma-cust-row">
              <span class="figma-cust-label">Payment status</span>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end">
                ${Admin.statusPill(payStatus)}
                <button type="button" id="figma-ord-pay-toggle" class="payment-verify-btn">
                  ${payStatus === 'Paid' ? 'Set Pending' : 'Verify Payment'}
                </button>
              </div>
            </div>
            ${
              proofUrl
                ? `<div class="figma-cust-row"><span class="figma-cust-label">Proof of payment</span><a href="${Admin.esc(proofUrl)}" target="_blank" rel="noopener noreferrer" class="order-proof-link">View attachment</a></div>`
                : ''
            }
            ${
              payStatus === 'Paid' && o.paymentVerifiedAt
                ? `<div class="figma-cust-row"><span class="figma-cust-label">Verified at</span><span class="figma-cust-val">${Admin.esc(Admin.formatDateTime(o.paymentVerifiedAt))}</span></div>`
                : ''
            }

            <div class="figma-order-section">WARRANTY &amp; RETURNS</div>
            <div class="figma-cust-row"><span class="figma-cust-label">Replacement (3 days)</span><span class="figma-cust-val">${warrantyStatus}</span></div>
            <div class="figma-cust-row"><span class="figma-cust-label">Service warranty (1 month)</span><span class="figma-cust-val">${warrantyStatus}</span></div>
          </div>

          <div class="figma-order-status-field">
            <label class="figma-order-status-label" for="figma-ord-status-select">UPDATE STATUS</label>
            <select id="figma-ord-status-select" class="figma-order-select">
              ${statusOptions.map((st) => `<option value="${st}" ${o.status === st ? 'selected' : ''}>${st}</option>`).join('')}
            </select>
          </div>

          <div class="figma-cust-actions">
            <button type="button" id="figma-ord-print-btn" class="btn-outline btn-print-slip"><i data-lucide="printer"></i> Print Slip</button>
            <button type="button" class="btn-outline" data-modal-close>Close</button>
            <button type="button" id="figma-ord-primary-btn" class="btn-solid">Done</button>
          </div>
        </div>
      `,
    });

    const getTrackingDraft = () => {
      if (isPickup) return {};
      const el = document.getElementById('figma-ord-tracking');
      return { courier: 'LBC', trackingNumber: el ? el.value.trim() : o.trackingNumber || '' };
    };

    // Save LBC tracking number button
    document.getElementById('figma-ord-save-tracking')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const btn = e.currentTarget;
      const draft = getTrackingDraft();
      Admin.setButtonBusy(btn, true, 'Saving...');
      try {
        const updated = await Admin.api('PATCH', `/orders/${encodeURIComponent(o.id)}/tracking`, { body: draft });
        o.courier = updated.courier;
        o.trackingNumber = updated.trackingNumber;
        Admin.toast(updated.trackingNumber ? `Saved LBC tracking #${updated.trackingNumber}.` : 'LBC tracking number cleared.');
        Admin.refreshCurrentPage();
      } catch (err) {
        Admin.toast(err.message || 'Failed to save LBC tracking number.', 'error');
      } finally {
        Admin.setButtonBusy(btn, false);
      }
    });

    // Print packing slip button
    document.getElementById('figma-ord-print-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      printOrderSlip({ ...o, ...getTrackingDraft() });
    });

    // Verify payment button
    document.getElementById('figma-ord-pay-toggle')?.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleOrderPayment(o, () => {
        Admin.refreshCurrentPage();
        openOrderModal(o.id);
      });
    });

    // Done button: saves status and/or tracking changes if modified
    document.getElementById('figma-ord-primary-btn')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const btn = e.currentTarget;
      const nextStatus = document.getElementById('figma-ord-status-select')?.value || o.status;
      const draft = getTrackingDraft();
      const statusChanged = nextStatus !== o.status;
      const trackingChanged = !isPickup && draft.trackingNumber !== (o.trackingNumber || '');

      if (!statusChanged && !trackingChanged) {
        Admin.closeModal();
        return;
      }

      Admin.setButtonBusy(btn, true, 'Saving...');
      try {
        if (statusChanged) {
          await Admin.api('PATCH', `/orders/${encodeURIComponent(o.id)}/status`, {
            body: { status: nextStatus, ...draft },
          });
          Admin.toast(`Order #${o.id} updated to ${nextStatus}.`);
        } else if (trackingChanged) {
          await Admin.api('PATCH', `/orders/${encodeURIComponent(o.id)}/tracking`, { body: draft });
          Admin.toast(draft.trackingNumber ? `Saved LBC tracking #${draft.trackingNumber}.` : 'LBC tracking number cleared.');
        }
        Admin.refreshCurrentPage();
        Admin.closeModal();
      } catch (err) {
        Admin.toast(err.message || 'Failed to save order changes.', 'error');
        Admin.setButtonBusy(btn, false);
      }
    });
  } catch (err) {
    if (reqId !== activeOrderRequestId) return;
    Admin.openModal({
      title: `Order #${orderId}`,
      size: 'figma-order',
      bodyHTML: `
        <div class="figma-cust-modal">
          <div class="figma-modal-head">
            <div>
              <h2 class="figma-cust-name">Order #${Admin.esc(orderId)}</h2>
              <p class="figma-cust-email" style="color:var(--danger)">${Admin.esc(err.message || 'Failed to load order details.')}</p>
            </div>
            <button type="button" class="modal-close" data-modal-close aria-label="Close"><i data-lucide="x"></i></button>
          </div>
          <div class="figma-cust-actions">
            <button type="button" class="btn-outline" data-modal-close>Close</button>
            <button type="button" id="retry-order-modal-btn" class="btn-solid">Retry</button>
          </div>
        </div>`,
    });
    document.getElementById('retry-order-modal-btn')?.addEventListener('click', () => openOrderModal(orderId));
    Admin.toast(err.message || 'Failed to load order details.', 'error');
  }
}

// Share with dashboard.js and orders.js
window.OrderModal = { open: openOrderModal, togglePayment: toggleOrderPayment };
