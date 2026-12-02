// ============================================================================
// FILE: admin/js/orders.js
// WHAT IT DOES:
//   Powers the Admin Orders Management page (admin/orders.html):
//   - Displays order KPIs (Total, Processing, Delivered / Completed)
//   - Filters by Order Status, Payment Status, search keyword, sorting, and pagination
//   - Exports filtered orders as CSV
//   - Quick Payment Verified toggle pill + View button opening OrderModal
//
// SEARCH TAGS:
//   [SEARCH: PAGE-ORDERS]
// ============================================================================

'use strict';

const OrdersState = {
  search: '',
  statusFilter: 'All',
  paymentFilter: 'All',
  sortKey: 'date',
  sortDir: 'desc',
  page: 1,
  limit: 10,
  urlApplied: false,
  searchTimer: null,
  items: [],
  summary: { totalOrders: 0, pendingCount: 0, processingCount: 0, deliveredCount: 0, paidCount: 0, paymentPendingCount: 0 },
  pagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
};

function formatOrderItemsLabel(order) {
  if (Array.isArray(order?.items) && order.items.length > 0) {
    const first = order.items[0];
    const qty = Math.max(1, Number(first.qty ?? first.quantity) || 1);
    const label = `${first.name || 'Product'}${first.color ? ` (${first.color})` : ''}`;
    return order.items.length === 1 ? `${label} × ${qty}` : `${label} × ${qty} + ${order.items.length - 1} more`;
  }
  return String(order?.item || 'No items');
}

// [SEARCH: PAGE-ORDERS] Fetches GET /api/orders and renders KPIs, filter bars, and table rows.
async function renderOrdersPage(root) {
  if (!OrdersState.urlApplied) {
    const params = new URLSearchParams(window.location.search);
    if (params.get('search')) OrdersState.search = params.get('search');
    if (params.get('status')) OrdersState.statusFilter = params.get('status');
    if (params.get('paymentStatus')) OrdersState.paymentFilter = params.get('paymentStatus');
    OrdersState.urlApplied = true;
  }

  if (!root.querySelector('#ord-search-input')) {
    root.innerHTML = Admin.loadingCard('Loading orders...');
  }

  try {
    const res = await Admin.api('GET', '/orders', {
      query: {
        page: OrdersState.page,
        limit: OrdersState.limit,
        q: OrdersState.search.trim(),
        status: OrdersState.statusFilter,
        paymentStatus: OrdersState.paymentFilter,
        sort: OrdersState.sortKey,
        dir: OrdersState.sortDir,
      },
    });
    OrdersState.items = res.items || [];
    OrdersState.summary = res.summary || OrdersState.summary;
    OrdersState.pagination = res.pagination || { page: 1, limit: OrdersState.limit, total: OrdersState.items.length, totalPages: 1 };
    OrdersState.page = OrdersState.pagination.page;
  } catch (err) {
    root.innerHTML = Admin.errorCard(err.message);
    root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderOrdersPage(root));
    return;
  }

  const { totalOrders, processingCount, deliveredCount, paymentPendingCount, paidCount } = OrdersState.summary;
  const activeEl = document.activeElement;
  const wasSearching = activeEl && activeEl.id === 'ord-search-input';
  const selStart = wasSearching ? activeEl.selectionStart : null;
  const selEnd = wasSearching ? activeEl.selectionEnd : null;

  root.innerHTML = `
    <div class="page-stack">
      <section class="hero-banner">
        <div>
          <h1>Orders</h1>
          <p>${totalOrders.toLocaleString()} orders &middot; ${processingCount} processing &middot; ${deliveredCount} delivered / completed</p>
        </div>
        <div class="hero-controls">
          <div class="hero-search">
            <i data-lucide="search"></i>
            <input id="ord-search-input" type="text" value="${Admin.esc(OrdersState.search)}" placeholder="Search order #, customer, email" />
          </div>
          <button type="button" id="ord-export-csv-btn" class="btn-hero-outline"><i data-lucide="download"></i> Export CSV</button>
        </div>
      </section>

      <section class="grid-3">
        <div class="card kpi-card"><span class="chip">Total Orders</span><p class="kpi-value">${totalOrders.toLocaleString()}</p></div>
        <div class="card kpi-card"><span class="chip">Processing</span><p class="kpi-value">${processingCount}</p></div>
        <div class="card kpi-card"><span class="chip">Delivered / Completed</span><p class="kpi-value">${deliveredCount}</p></div>
      </section>

      <section class="card">
        <div class="filter-toolbar-stack">
          <div class="card-head" style="margin-bottom:0">
            <span class="chip">Recent orders</span>
            <div class="filter-pills">
              ${['All', 'Pending', 'Processing', 'Shipped', 'Ready to Pickup', 'Completed', 'Delivered', 'Cancelled']
                .map((tab) => `<button type="button" class="filter-pill ${OrdersState.statusFilter === tab ? 'active' : ''}" data-of="${tab}">${tab}</button>`)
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
                .map((tab) => `<button type="button" class="filter-pill ${OrdersState.paymentFilter === tab.value ? 'active' : ''}" data-opf="${tab.value}">${tab.label}</button>`)
                .join('')}
            </div>
          </div>
        </div>

        <div class="table-scroll">
          <table class="figma-table">
            <thead>
              <tr>
                <th class="sortable" data-osort="id">ORDER ${Admin.sortArrow(OrdersState.sortKey, OrdersState.sortDir, 'id')}</th>
                <th class="sortable" data-osort="customer">CUSTOMER ${Admin.sortArrow(OrdersState.sortKey, OrdersState.sortDir, 'customer')}</th>
                <th>ITEM</th>
                <th class="sortable" data-osort="total">TOTAL ${Admin.sortArrow(OrdersState.sortKey, OrdersState.sortDir, 'total')}</th>
                <th class="sortable" data-osort="date">DATE ${Admin.sortArrow(OrdersState.sortKey, OrdersState.sortDir, 'date')}</th>
                <th class="sortable" data-osort="payment">PAYMENT ${Admin.sortArrow(OrdersState.sortKey, OrdersState.sortDir, 'payment')}</th>
                <th class="sortable" data-osort="status">STATUS ${Admin.sortArrow(OrdersState.sortKey, OrdersState.sortDir, 'status')}</th>
                <th class="text-right">ACTION</th>
              </tr>
            </thead>
            <tbody>
              ${
                OrdersState.items.length === 0
                  ? `<tr><td colspan="8">${Admin.emptyState('No matching orders', 'Try adjusting your search, order status, or payment filter.')}</td></tr>`
                  : OrdersState.items
                      .map((o) => {
                        const payStatus = o.paymentStatus === 'Paid' ? 'Paid' : 'Payment Pending';
                        const payCls = payStatus === 'Paid' ? 'pill-green' : 'pill-amber';
                        return `
                          <tr>
                            <td><strong style="color:var(--primary)">#${Admin.esc(o.id)}</strong></td>
                            <td>${Admin.esc(o.customerName || o.fullCustomer || 'Customer')}</td>
                            <td style="color:var(--ink-muted)">${Admin.esc(formatOrderItemsLabel(o))}</td>
                            <td class="price-green">${Admin.formatPeso(o.total)}</td>
                            <td style="color:var(--ink-subtle)">${Admin.esc(o.date || '')}</td>
                            <td>
                              <button type="button" class="status-pill ${payCls} payment-toggle-pill" data-toggle-pay="${Admin.esc(o.id)}" title="${payStatus === 'Paid' ? 'Click to mark as Payment Pending' : 'Click to verify payment as Paid'}">
                                ${Admin.esc(payStatus)}
                              </button>
                            </td>
                            <td>${Admin.statusPill(o.status)}</td>
                            <td class="text-right"><button type="button" class="btn-outline-sm" data-view-ord="${Admin.esc(o.id)}">View</button></td>
                          </tr>`;
                      })
                      .join('')
              }
            </tbody>
          </table>
        </div>
        ${Admin.paginationHtml({ ...OrdersState.pagination, attr: 'data-ord-page' })}
      </section>
    </div>
  `;

  const searchInput = root.querySelector('#ord-search-input');
  if (wasSearching && searchInput) {
    searchInput.focus();
    if (selStart !== null && selEnd !== null) searchInput.setSelectionRange(selStart, selEnd);
  }

  const onSearch = (e) => {
    if (e.isComposing) return;
    OrdersState.search = e.target.value;
    OrdersState.page = 1;
    clearTimeout(OrdersState.searchTimer);
    OrdersState.searchTimer = setTimeout(() => {
      const y = window.scrollY;
      renderOrdersPage(root).then(() => window.scrollTo(0, y));
    }, 220);
  };
  searchInput?.addEventListener('input', onSearch);
  searchInput?.addEventListener('compositionend', onSearch);

  root.querySelector('#ord-export-csv-btn')?.addEventListener('click', () => {
    window.location.href = Admin.buildApiUrl('/orders/export', {
      q: OrdersState.search.trim(),
      status: OrdersState.statusFilter,
      paymentStatus: OrdersState.paymentFilter,
    });
    Admin.toast('Exporting orders CSV...');
  });

  root.querySelectorAll('[data-of]').forEach((btn) =>
    btn.addEventListener('click', () => {
      OrdersState.statusFilter = btn.dataset.of;
      OrdersState.page = 1;
      renderOrdersPage(root);
    })
  );

  root.querySelectorAll('[data-opf]').forEach((btn) =>
    btn.addEventListener('click', () => {
      OrdersState.paymentFilter = btn.dataset.opf;
      OrdersState.page = 1;
      renderOrdersPage(root);
    })
  );

  root.querySelectorAll('[data-osort]').forEach((th) =>
    th.addEventListener('click', () => {
      const col = th.dataset.osort;
      if (OrdersState.sortKey === col) OrdersState.sortDir = OrdersState.sortDir === 'asc' ? 'desc' : 'asc';
      else {
        OrdersState.sortKey = col;
        OrdersState.sortDir = col === 'date' || col === 'total' ? 'desc' : 'asc';
      }
      OrdersState.page = 1;
      renderOrdersPage(root);
    })
  );

  root.querySelectorAll('[data-ord-page]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const next = Number(btn.dataset.ordPage);
      if (Number.isFinite(next) && next >= 1 && next !== OrdersState.page) {
        OrdersState.page = next;
        renderOrdersPage(root);
      }
    })
  );

  root.querySelectorAll('[data-toggle-pay]').forEach((btn) =>
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ord = OrdersState.items.find((x) => x.id === btn.dataset.togglePay);
      if (ord) window.OrderModal.togglePayment(ord, () => renderOrdersPage(root));
    })
  );

  root.querySelectorAll('[data-view-ord]').forEach((btn) =>
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      window.OrderModal.open(btn.dataset.viewOrd);
    })
  );

  Admin.refreshIcons();
}

Admin.startAdminPage(renderOrdersPage);
