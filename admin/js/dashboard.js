// ============================================================================
// FILE: admin/js/dashboard.js
// WHAT IT DOES:
//   Powers the Admin Dashboard Overview page (admin/dashboard.html):
//   - Fetches GET /api/dashboard/overview
//   - Shows 30-day revenue, orders, average order, conversion rate
//   - Renders the 7-day weekly orders bar chart and unique visitors card
//   - Lists recent orders (click any row to open Order Modal), alerts,
//     best-selling products, and low-stock watch
//
// SEARCH TAGS:
//   [SEARCH: PAGE-DASHBOARD]
// ============================================================================

'use strict';

// [SEARCH: PAGE-DASHBOARD] Renders the main dashboard KPIs, charts, and lists.
async function renderDashboard(root) {
  root.innerHTML = Admin.loadingCard('Loading dashboard overview...');

  try {
    const data = await Admin.api('GET', '/dashboard/overview');
    const maxBar = Math.max(...data.weeklyOrders.map((w) => w.count), 1);
    const adminName = data.account?.fullName || Admin.getUser()?.fullName || 'Admin';

    root.innerHTML = `
      <div class="page-stack">
        <section class="hero-banner">
          <div>
            <h1>Overview</h1>
            <p>Welcome back, ${Admin.esc(adminName)}. Here is how Nihaya is doing over the last 30 days.</p>
          </div>
        </section>

        <section class="grid-dash-row1">
          <div class="card">
            <div class="card-head">
              <span class="chip">Revenue</span>
              <a href="./orders.html" class="view-all">View all <i data-lucide="arrow-right"></i></a>
            </div>
            <p class="rev-big">${Admin.formatPeso(data.totalRevenue)}</p>
            <p class="rev-sub">${Admin.esc(data.revenueGrowthLabel)}</p>
            <div class="mini-stats-3">
              <div><div class="mini-stat-val">${data.totalOrders.toLocaleString()}</div><div class="mini-stat-lbl">Orders</div></div>
              <div><div class="mini-stat-val">${Admin.formatPeso(data.avgOrder)}</div><div class="mini-stat-lbl">Avg. order</div></div>
              <div><div class="mini-stat-val">${Admin.esc(data.conversionRate)}</div><div class="mini-stat-lbl">Conversion</div></div>
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <span class="chip">Weekly Orders</span>
              <a href="./orders.html" class="view-all">View all <i data-lucide="arrow-right"></i></a>
            </div>
            <div class="weekly-bars">
              ${data.weeklyOrders
                .map((w) => {
                  const pct = w.count === 0 ? 0 : Math.max(18, Math.round((w.count / maxBar) * 100));
                  return `
                    <div class="bar-col">
                      <span class="bar-num">${w.count}</span>
                      <div class="bar-fill" style="height:${pct}%;${w.count === 0 ? 'min-height:3px;opacity:0.25' : ''}"></div>
                      <span class="bar-day">${Admin.esc(w.day)}</span>
                    </div>`;
                })
                .join('')}
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <span class="chip">Unique visitors</span>
              <a href="./customers.html" class="view-all">View all <i data-lucide="arrow-right"></i></a>
            </div>
            <div class="visitors-grid">
              <div><div class="visitors-val">${data.visitors.perDay.toLocaleString()}</div><div class="visitors-lbl">Today</div></div>
              <div><div class="visitors-val">${data.visitors.perWeek.toLocaleString()}</div><div class="visitors-lbl">Last 7 days</div></div>
              <div><div class="visitors-val">${data.visitors.perMonth.toLocaleString()}</div><div class="visitors-lbl">Last 30 days</div></div>
            </div>
          </div>
        </section>

        <section class="grid-dash-row2">
          <div class="card">
            <div class="card-head">
              <span class="chip">Recent orders</span>
              <a href="./orders.html" class="view-all">View all <i data-lucide="arrow-right"></i></a>
            </div>
            <div class="clean-list">
              ${
                data.recentOrders.length === 0
                  ? Admin.emptyState('No recent orders', 'Orders will appear here once placed.')
                  : data.recentOrders
                      .map(
                        (o) => `
                        <div class="row-between clickable-row dash-order-row" data-dash-order="${Admin.esc(o.id)}">
                          <span class="dash-order-label" style="font-size:13.5px;font-weight:500">#${Admin.esc(o.id)} &middot; ${Admin.esc(o.customerName)}</span>
                          <div class="dash-order-meta">
                            <span class="price-green" style="font-size:13.5px">${Admin.formatPeso(o.total)}</span>
                            ${Admin.statusPill(o.status)}
                          </div>
                        </div>`
                      )
                      .join('')
              }
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <span class="chip">Alerts</span>
              <a href="./products.html?view=all" class="view-all">View all <i data-lucide="arrow-right"></i></a>
            </div>
            <div class="clean-list">
              <a href="./products.html?view=all" class="row-between clickable-row">
                <span style="font-size:13.5px;color:var(--ink-dark)">Low stock</span>
                <span style="display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--primary)">
                  <span class="dot" style="background:var(--primary)"></span>${data.alerts.lowStockCount} items
                </span>
              </a>
              <a href="./orders.html" class="row-between clickable-row">
                <span style="font-size:13.5px;color:var(--ink-dark)">Pending payments</span>
                <span style="display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--danger)">
                  <span class="dot" style="background:var(--danger)"></span>${data.alerts.pendingPaymentsCount ?? 0}
                </span>
              </a>
              <a href="./orders.html" class="row-between clickable-row">
                <span style="font-size:13.5px;color:var(--ink-dark)">Pending orders</span>
                <span style="display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;color:var(--primary)">
                  <span class="dot" style="background:var(--primary)"></span>${data.alerts.pendingOrdersCount}
                </span>
              </a>
            </div>
          </div>
        </section>

        <section class="grid-dash-row2">
          <div class="card">
            <div class="card-head">
              <span class="chip">Best sellers</span>
              <a href="./products.html?view=all" class="view-all">View all <i data-lucide="arrow-right"></i></a>
            </div>
            <div class="clean-list">
              ${
                data.bestSellers.length === 0
                  ? Admin.emptyState('No products yet', 'Add products to track best sellers.')
                  : data.bestSellers
                      .map(
                        (p) => `
                        <div class="row-between">
                          <span style="font-size:13.5px">${Admin.esc(p.name)}</span>
                          <span style="font-size:13px;font-weight:600;color:var(--primary)">${p.sales} sold</span>
                        </div>`
                      )
                      .join('')
              }
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <span class="chip">Stock watch</span>
              <a href="./products.html?view=all" class="view-all">View all <i data-lucide="arrow-right"></i></a>
            </div>
            <div class="clean-list">
              ${
                data.stockWatch.length === 0
                  ? Admin.emptyState('No inventory yet', 'Published products will appear here.')
                  : data.stockWatch
                      .map((p) => {
                        const isLow = p.stock <= 9;
                        return `
                          <div class="row-between" style="padding:7px 0">
                            <span style="font-size:13px">${Admin.esc(p.name)}</span>
                            <span class="status-pill ${isLow ? 'pill-red' : 'pill-green'}">${p.stock === 0 ? 'Out of stock' : `${p.stock} left`}</span>
                          </div>`;
                      })
                      .join('')
              }
            </div>
          </div>
        </section>
      </div>
    `;

    root.querySelectorAll('[data-dash-order]').forEach((el) => {
      el.addEventListener('click', () => window.OrderModal.open(el.dataset.dashOrder));
    });
    Admin.refreshIcons();
  } catch (err) {
    root.innerHTML = Admin.errorCard(err.message);
    root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderDashboard(root));
  }
}

Admin.startAdminPage(renderDashboard);
