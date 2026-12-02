// ============================================================================
// FILE: admin/js/customers.js
// WHAT IT DOES:
//   Powers the Admin Customers & Inquiries page (admin/customers.html):
//   - Customer directory KPIs, search, status filter, sorting, pagination
//   - Customer detail modal with contact info, total spend, and order history link
//   - Customer inquiries table (messages sent from customer/contact.html)
//   - Inquiry detail modal with auto-mark-read, status selector, email reply form,
//     and delete confirmation
//
// SEARCH TAGS:
//   [SEARCH: PAGE-CUSTOMERS]   [SEARCH: CUSTOMER-MODAL]   [SEARCH: INQUIRY-MODAL]
// ============================================================================

'use strict';

const CustState = {
  search: '',
  custFilter: 'All',
  inqFilter: 'All',
  custSortKey: 'joined',
  custSortDir: 'desc',
  inqSortKey: 'date',
  inqSortDir: 'desc',
  custPage: 1,
  inqPage: 1,
  limit: 10,
  searchTimer: null,
  customers: [],
  custSummary: { totalCustomers: 0, newThisMonth: 0, repeatCustomers: 0 },
  custPagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
  inquiries: [],
  inqSummary: { totalInquiries: 0, unreadCount: 0, resolvedCount: 0 },
  inqPagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
};

// [SEARCH: PAGE-CUSTOMERS] Loads both Customers and Customer Inquiries tables in parallel.
async function renderCustomersPage(root, skipFetch = false) {
  if (!skipFetch) {
    if (!root.querySelector('#cust-search-input')) {
      root.innerHTML = Admin.loadingCard('Loading customers & inquiries...');
    }
    try {
      const [custRes, inqRes] = await Promise.all([
        Admin.api('GET', '/customers', {
          query: {
            page: CustState.custPage,
            limit: CustState.limit,
            q: CustState.search.trim(),
            status: CustState.custFilter,
            sort: CustState.custSortKey,
            dir: CustState.custSortDir,
          },
        }),
        Admin.api('GET', '/inquiries', {
          query: {
            page: CustState.inqPage,
            limit: CustState.limit,
            q: CustState.search.trim(),
            status: CustState.inqFilter,
            sort: CustState.inqSortKey,
            dir: CustState.inqSortDir,
          },
        }),
      ]);

      CustState.customers = custRes.items || [];
      CustState.custSummary = custRes.summary || CustState.custSummary;
      CustState.custPagination = custRes.pagination || { page: 1, limit: CustState.limit, total: CustState.customers.length, totalPages: 1 };
      CustState.custPage = CustState.custPagination.page;

      CustState.inquiries = inqRes.items || [];
      CustState.inqSummary = inqRes.summary || CustState.inqSummary;
      CustState.inqPagination = inqRes.pagination || { page: 1, limit: CustState.limit, total: CustState.inquiries.length, totalPages: 1 };
      CustState.inqPage = CustState.inqPagination.page;
    } catch (err) {
      root.innerHTML = Admin.errorCard(err.message);
      root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderCustomersPage(root));
      return;
    }
  }

  const { totalCustomers, newThisMonth, repeatCustomers } = CustState.custSummary;
  const { unreadCount } = CustState.inqSummary;
  const activeEl = document.activeElement;
  const wasSearching = activeEl && activeEl.id === 'cust-search-input';
  const selStart = wasSearching ? activeEl.selectionStart : null;
  const selEnd = wasSearching ? activeEl.selectionEnd : null;

  root.innerHTML = `
    <div class="page-stack">
      <section class="hero-banner">
        <div>
          <h1>Customers</h1>
          <p>${totalCustomers.toLocaleString()} customers &middot; ${newThisMonth} joined this month</p>
        </div>
        <div class="hero-controls">
          <div class="hero-search">
            <i data-lucide="search"></i>
            <input id="cust-search-input" type="text" value="${Admin.esc(CustState.search)}" placeholder="Search customers or inquiries" />
          </div>
        </div>
      </section>

      <section class="grid-3">
        <div class="card kpi-card"><span class="chip">Total Customers</span><p class="kpi-value">${totalCustomers.toLocaleString()}</p></div>
        <div class="card kpi-card"><span class="chip">New This Month</span><p class="kpi-value">${newThisMonth}</p></div>
        <div class="card kpi-card"><span class="chip">Repeat customers</span><p class="kpi-value">${repeatCustomers}</p></div>
      </section>

      <section class="card">
        <div class="card-head">
          <span class="chip">All customers</span>
          <div class="filter-pills">
            ${['All', 'Active', 'New', 'Inactive']
              .map((tab) => `<button type="button" class="filter-pill ${CustState.custFilter === tab ? 'active' : ''}" data-cf="${tab}">${tab}</button>`)
              .join('')}
          </div>
        </div>
        <div class="table-scroll">
          <table class="figma-table">
            <thead>
              <tr>
                <th class="sortable" data-csort="name">CUSTOMER ${Admin.sortArrow(CustState.custSortKey, CustState.custSortDir, 'name')}</th>
                <th class="sortable" data-csort="email">EMAIL ${Admin.sortArrow(CustState.custSortKey, CustState.custSortDir, 'email')}</th>
                <th class="sortable" data-csort="orders">ORDERS ${Admin.sortArrow(CustState.custSortKey, CustState.custSortDir, 'orders')}</th>
                <th class="sortable" data-csort="spent">TOTAL SPENT ${Admin.sortArrow(CustState.custSortKey, CustState.custSortDir, 'spent')}</th>
                <th>STATUS</th>
                <th class="text-right">ACTION</th>
              </tr>
            </thead>
            <tbody>
              ${
                CustState.customers.length === 0
                  ? `<tr><td colspan="6">${Admin.emptyState('No customers match your search', 'Try a different search or status filter.')}</td></tr>`
                  : CustState.customers
                      .map(
                        (c) => `
                        <tr>
                          <td>
                            <div class="name-cell">
                              <span class="initial-badge">${Admin.esc((c.name[0] || 'C').toUpperCase())}</span>
                              <span>${Admin.esc(c.name)}</span>
                            </div>
                          </td>
                          <td style="color:var(--ink-muted)">${Admin.esc(c.email)}</td>
                          <td>${c.orders}</td>
                          <td class="price-green">${Admin.formatPeso(c.totalSpent)}</td>
                          <td>${Admin.statusPill(c.status)}</td>
                          <td class="text-right"><button type="button" class="btn-outline-sm" data-view-cust="${Admin.esc(c.id)}">View</button></td>
                        </tr>`
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
        ${Admin.paginationHtml({ ...CustState.custPagination, attr: 'data-cust-page' })}
      </section>

      <section class="card">
        <div class="card-head">
          <span class="chip">Customer inquiries${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}</span>
          <div class="filter-pills">
            ${['All', 'Unread', 'Read', 'Resolved']
              .map((tab) => `<button type="button" class="filter-pill ${CustState.inqFilter === tab ? 'active' : ''}" data-iqf="${tab}">${tab}</button>`)
              .join('')}
          </div>
        </div>
        <div class="table-scroll">
          <table class="figma-table">
            <thead>
              <tr>
                <th class="sortable" data-iqsort="name">SENDER ${Admin.sortArrow(CustState.inqSortKey, CustState.inqSortDir, 'name')}</th>
                <th>EMAIL</th>
                <th>MESSAGE</th>
                <th class="sortable" data-iqsort="date">DATE ${Admin.sortArrow(CustState.inqSortKey, CustState.inqSortDir, 'date')}</th>
                <th class="sortable" data-iqsort="status">STATUS ${Admin.sortArrow(CustState.inqSortKey, CustState.inqSortDir, 'status')}</th>
                <th class="text-right">ACTION</th>
              </tr>
            </thead>
            <tbody>
              ${
                CustState.inquiries.length === 0
                  ? `<tr><td colspan="6">${Admin.emptyState('No customer inquiries yet', 'Messages sent from the Contact Us page will appear here.')}</td></tr>`
                  : CustState.inquiries
                      .map((inq) => {
                        const preview = inq.message.length > 68 ? inq.message.slice(0, 68) + '…' : inq.message;
                        return `
                          <tr>
                            <td>
                              <div class="name-cell">
                                <span class="initial-badge">${Admin.esc((inq.name[0] || 'M').toUpperCase())}</span>
                                <span>${Admin.esc(inq.name)}</span>
                              </div>
                            </td>
                            <td style="color:var(--ink-muted)">${Admin.esc(inq.email)}</td>
                            <td style="color:var(--ink-muted);max-width:280px">${Admin.esc(preview)}</td>
                            <td style="color:var(--ink-subtle)">${Admin.esc(inq.date)}</td>
                            <td>${Admin.statusPill(inq.status)}</td>
                            <td class="text-right"><button type="button" class="btn-outline-sm" data-view-inq="${Admin.esc(inq.id)}">View</button></td>
                          </tr>`;
                      })
                      .join('')
              }
            </tbody>
          </table>
        </div>
        ${Admin.paginationHtml({ ...CustState.inqPagination, attr: 'data-inq-page' })}
      </section>
    </div>
  `;

  const searchInput = root.querySelector('#cust-search-input');
  if (wasSearching && searchInput) {
    searchInput.focus();
    if (selStart !== null && selEnd !== null) searchInput.setSelectionRange(selStart, selEnd);
  }

  const onSearch = (e) => {
    if (e.isComposing) return;
    CustState.search = e.target.value;
    CustState.custPage = 1;
    CustState.inqPage = 1;
    clearTimeout(CustState.searchTimer);
    CustState.searchTimer = setTimeout(() => {
      const y = window.scrollY;
      renderCustomersPage(root).then(() => window.scrollTo(0, y));
    }, 220);
  };
  searchInput?.addEventListener('input', onSearch);
  searchInput?.addEventListener('compositionend', onSearch);

  root.querySelectorAll('[data-cf]').forEach((b) => b.addEventListener('click', () => { CustState.custFilter = b.dataset.cf; CustState.custPage = 1; renderCustomersPage(root); }));
  root.querySelectorAll('[data-iqf]').forEach((b) => b.addEventListener('click', () => { CustState.inqFilter = b.dataset.iqf; CustState.inqPage = 1; renderCustomersPage(root); }));

  root.querySelectorAll('[data-csort]').forEach((th) =>
    th.addEventListener('click', () => {
      const k = th.dataset.csort;
      if (CustState.custSortKey === k) CustState.custSortDir = CustState.custSortDir === 'asc' ? 'desc' : 'asc';
      else { CustState.custSortKey = k; CustState.custSortDir = k === 'orders' || k === 'spent' ? 'desc' : 'asc'; }
      CustState.custPage = 1;
      renderCustomersPage(root);
    })
  );

  root.querySelectorAll('[data-iqsort]').forEach((th) =>
    th.addEventListener('click', () => {
      const k = th.dataset.iqsort;
      if (CustState.inqSortKey === k) CustState.inqSortDir = CustState.inqSortDir === 'asc' ? 'desc' : 'asc';
      else { CustState.inqSortKey = k; CustState.inqSortDir = k === 'date' ? 'desc' : 'asc'; }
      CustState.inqPage = 1;
      renderCustomersPage(root);
    })
  );

  root.querySelectorAll('[data-cust-page]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const next = Number(btn.dataset.custPage);
      if (Number.isFinite(next) && next >= 1 && next !== CustState.custPage) { CustState.custPage = next; renderCustomersPage(root); }
    })
  );

  root.querySelectorAll('[data-inq-page]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const next = Number(btn.dataset.inqPage);
      if (Number.isFinite(next) && next >= 1 && next !== CustState.inqPage) { CustState.inqPage = next; renderCustomersPage(root); }
    })
  );

  root.querySelectorAll('[data-view-cust]').forEach((b) => b.addEventListener('click', () => openCustomerModal(b.dataset.viewCust)));
  root.querySelectorAll('[data-view-inq]').forEach((b) =>
    b.addEventListener('click', () => {
      const inq = CustState.inquiries.find((x) => x.id === b.dataset.viewInq);
      if (inq) openInquiryModal(inq, root);
    })
  );

  Admin.refreshIcons();
}

// [SEARCH: CUSTOMER-MODAL] Displays one customer's full profile and link to their orders.
async function openCustomerModal(custId) {
  Admin.openModal({ title: 'Customer', size: 'figma-customer', bodyHTML: Admin.loadingCard('Loading customer details...') });

  try {
    const { customer: c, orders } = await Admin.api('GET', `/customers/${encodeURIComponent(custId)}`);
    const latestOrder = orders[0] ? `#${orders[0].id} &middot; ${Admin.esc(orders[0].date)}` : 'No orders yet';
    const firstName = c.name.split(' ')[0] || c.name;

    Admin.openModal({
      title: c.name,
      size: 'figma-customer',
      bodyHTML: `
        <div class="figma-cust-modal">
          <div class="figma-modal-head">
            <div>
              <h2 class="figma-cust-name">${Admin.esc(c.name)}</h2>
              <p class="figma-cust-email">${Admin.esc(c.email)}</p>
            </div>
            <button type="button" class="modal-close" data-modal-close aria-label="Close customer details"><i data-lucide="x"></i></button>
          </div>
          <div class="figma-cust-details">
            <div class="figma-cust-row"><span class="figma-cust-label">Status</span>${Admin.statusPill(c.status)}</div>
            <div class="figma-cust-row"><span class="figma-cust-label">Mobile</span><span class="figma-cust-val">${Admin.esc(c.phone)}</span></div>
            <div class="figma-cust-row"><span class="figma-cust-label">Delivery address</span><span class="figma-cust-val">${Admin.esc(c.address || 'Not provided')}</span></div>
            <div class="figma-cust-row"><span class="figma-cust-label">Total orders</span><span class="figma-cust-val">${c.orders}</span></div>
            <div class="figma-cust-row"><span class="figma-cust-label">Total spent</span><span class="figma-cust-val">${Admin.formatPeso(c.totalSpent)}</span></div>
            <div class="figma-cust-row"><span class="figma-cust-label">Last order</span><span class="figma-cust-val">${latestOrder}</span></div>
            <div class="figma-cust-row"><span class="figma-cust-label">Member since</span><span class="figma-cust-val">${Admin.esc(c.joined)}</span></div>
          </div>
          <div class="figma-cust-actions">
            <button type="button" class="btn-outline" data-modal-close>Close</button>
            <a href="./orders.html?search=${encodeURIComponent(firstName)}" class="btn-solid">View Orders</a>
          </div>
        </div>`,
    });
  } catch (err) {
    Admin.closeModal();
    Admin.toast(err.message || 'Failed to load customer details.', 'error');
  }
}

// [SEARCH: INQUIRY-MODAL] Shows an inquiry, auto-marks Unread -> Read, and lets admin reply by email or delete.
async function openInquiryModal(inq, root, { autoMarkRead = true } = {}) {
  let current = { ...inq };

  if (autoMarkRead && current.status === 'Unread') {
    try {
      current = await Admin.api('PATCH', `/inquiries/${encodeURIComponent(current.id)}/status`, { body: { status: 'Read' } });
      Admin.syncSidebarBadges();
      const idx = CustState.inquiries.findIndex((x) => x.id === current.id);
      if (idx !== -1) CustState.inquiries[idx] = current;
      CustState.inqSummary.unreadCount = Math.max(0, (CustState.inqSummary.unreadCount || 1) - 1);
      renderCustomersPage(root, true);
    } catch {}
  }

  const defaultSubject = `Re: Your inquiry to NIHAYA (#${current.id})`;

  Admin.openModal({
    title: `Inquiry from ${current.name}`,
    size: 'figma-customer',
    bodyHTML: `
      <div class="figma-cust-modal">
        <div class="figma-modal-head">
          <div>
            <h2 class="figma-cust-name">${Admin.esc(current.name)}</h2>
            <p class="figma-cust-email">${Admin.esc(current.email)} &middot; ${Admin.esc(current.date)}</p>
          </div>
          <button type="button" class="modal-close" data-modal-close aria-label="Close inquiry details"><i data-lucide="x"></i></button>
        </div>

        <div class="figma-cust-details">
          <div class="figma-cust-row"><span class="figma-cust-label">Inquiry ID</span><span class="figma-cust-val">#${Admin.esc(current.id)}</span></div>
          <div class="figma-cust-row"><span class="figma-cust-label">Status</span>${Admin.statusPill(current.status)}</div>
          <div style="margin-top:12px;padding:12px 14px;background:var(--surface,#f4f8f5);border-radius:10px;font-size:13.5px;line-height:1.55;color:var(--ink-dark);white-space:pre-wrap">${Admin.esc(current.message)}</div>
        </div>

        <div class="figma-order-status-field" style="margin-top:14px">
          <label class="figma-order-status-label" for="inq-status-select">UPDATE STATUS</label>
          <select id="inq-status-select" class="figma-order-select">
            ${['Unread', 'Read', 'Resolved']
              .map((st) => `<option value="${st}" ${current.status === st ? 'selected' : ''}>${st}</option>`)
              .join('')}
          </select>
        </div>

        <form id="inq-reply-form" novalidate style="display:none;margin-top:14px;padding:14px;border:1px solid var(--border,#dce7e0);border-radius:12px;background:var(--surface,#f8fbf9)">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px">
            <span class="figma-order-status-label" style="margin:0">REPLY TO ${Admin.esc(current.email)}</span>
            <a href="mailto:${encodeURIComponent(String(current.email || '').trim())}?subject=${encodeURIComponent(defaultSubject)}" style="font-size:12px;color:var(--primary,#0f6b36);text-decoration:underline">Open Mail App</a>
          </div>
          <div style="margin-bottom:10px">
            <label for="inq-reply-subject" style="display:block;font-size:12px;font-weight:600;color:var(--ink-muted);margin-bottom:4px">Subject</label>
            <input id="inq-reply-subject" type="text" maxlength="180" value="${Admin.esc(defaultSubject)}" required style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid var(--border,#d5e2da);border-radius:8px;font-size:13.5px;background:#fff;color:var(--ink-dark)" />
          </div>
          <div style="margin-bottom:10px">
            <label for="inq-reply-message" style="display:block;font-size:12px;font-weight:600;color:var(--ink-muted);margin-bottom:4px">Message</label>
            <textarea id="inq-reply-message" rows="4" maxlength="4000" required placeholder="Type your reply to ${Admin.esc(current.name)}..." style="width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid var(--border,#d5e2da);border-radius:8px;font-size:13.5px;line-height:1.5;resize:vertical;background:#fff;color:var(--ink-dark);font-family:inherit"></textarea>
          </div>
          <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--ink-muted);margin-bottom:10px;cursor:pointer">
            <input id="inq-reply-resolve" type="checkbox" checked />
            <span>Mark inquiry as Resolved after sending</span>
          </label>
          <div id="inq-reply-error" style="display:none;margin-bottom:10px;padding:8px 10px;border-radius:8px;background:#fef2f2;color:#b91c1c;font-size:12.5px;border:1px solid #fecaca"></div>
          <div style="display:flex;justify-content:flex-end;gap:8px">
            <button type="button" id="inq-reply-cancel" class="btn-outline">Cancel</button>
            <button type="submit" id="inq-reply-send" class="btn-solid">Send Email Reply</button>
          </div>
        </form>

        <div class="figma-cust-actions" style="flex-wrap:wrap">
          <button type="button" id="inq-delete-btn" class="btn-danger-outline" style="margin-right:auto">Delete</button>
          <button type="button" id="inq-reply-toggle" class="btn-outline">Reply via Email</button>
          <button type="button" class="btn-solid" data-modal-close>Close</button>
        </div>
      </div>`,
  });

  const replyForm = document.getElementById('inq-reply-form');
  const replyError = document.getElementById('inq-reply-error');
  const showReplyError = (msg) => {
    if (!replyError) return;
    replyError.textContent = msg || '';
    replyError.style.display = msg ? 'block' : 'none';
  };

  document.getElementById('inq-reply-toggle')?.addEventListener('click', () => {
    const opening = replyForm.style.display === 'none';
    replyForm.style.display = opening ? 'block' : 'none';
    showReplyError('');
    if (opening) document.getElementById('inq-reply-message')?.focus();
  });

  document.getElementById('inq-reply-cancel')?.addEventListener('click', () => {
    replyForm.style.display = 'none';
    showReplyError('');
  });

  replyForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    showReplyError('');
    const subjectEl = document.getElementById('inq-reply-subject');
    const msgEl = document.getElementById('inq-reply-message');
    const sendBtn = document.getElementById('inq-reply-send');
    const subject = String(subjectEl?.value || '').trim();
    const message = String(msgEl?.value || '').trim();
    const markResolved = Boolean(document.getElementById('inq-reply-resolve')?.checked);

    if (subject.length < 2) { showReplyError('Please enter an email subject.'); subjectEl?.focus(); return; }
    if (message.length < 2) { showReplyError('Please enter your reply message.'); msgEl?.focus(); return; }

    Admin.setButtonBusy(sendBtn, true, 'Sending...');
    try {
      const result = await Admin.api('POST', `/inquiries/${encodeURIComponent(current.id)}/reply`, {
        body: { subject, message, markResolved },
      });
      Admin.syncSidebarBadges();
      Admin.toast(
        result?.delivered
          ? `Reply sent to ${result.to || current.email}.`
          : 'Reply logged in server console preview (SMTP not configured).'
      );
      await renderCustomersPage(root, false);
      openInquiryModal(result?.inquiry || current, root, { autoMarkRead: false });
    } catch (err) {
      const msg = err?.message || 'Failed to send email reply.';
      showReplyError(msg);
      Admin.toast(msg, 'error');
      Admin.setButtonBusy(sendBtn, false);
    }
  });

  const statusSelect = document.getElementById('inq-status-select');
  statusSelect?.addEventListener('change', async (e) => {
    statusSelect.disabled = true;
    try {
      const updated = await Admin.api('PATCH', `/inquiries/${encodeURIComponent(current.id)}/status`, {
        body: { status: e.target.value },
      });
      Admin.syncSidebarBadges();
      Admin.toast(`Inquiry #${current.id} marked as ${updated.status}.`);
      await renderCustomersPage(root, false);
      openInquiryModal(updated, root, { autoMarkRead: false });
    } catch (err) {
      statusSelect.value = current.status;
      statusSelect.disabled = false;
      Admin.toast(err.message || 'Failed to update inquiry status.', 'error');
    }
  });

  document.getElementById('inq-delete-btn')?.addEventListener('click', () => {
    Admin.confirmDialog({
      title: `Delete inquiry from ${current.name}?`,
      message: 'This customer message will be permanently removed.',
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: async () => {
        try {
          await Admin.api('DELETE', `/inquiries/${encodeURIComponent(current.id)}`);
          Admin.syncSidebarBadges();
          Admin.closeModal();
          Admin.toast('Inquiry deleted.');
          renderCustomersPage(root, false);
        } catch (err) {
          Admin.toast(err.message || 'Failed to delete inquiry.', 'error');
        }
      },
    });
  });
}

Admin.startAdminPage(renderCustomersPage);
