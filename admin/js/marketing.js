// ============================================================================
// FILE: admin/js/marketing.js
// WHAT IT DOES:
//   Powers the Admin Marketing page (admin/marketing.html):
//   - Lists Active/Upcoming promo codes and All Promotions table
//   - Create / Edit / Delete Promotion modal
//   - Live Homepage Hero Banner preview, Active/Paused toggle, impression/click
//     stats, and Edit Banner modal
//
// SEARCH TAGS:
//   [SEARCH: PAGE-MARKETING]   [SEARCH: PROMO-MODAL]   [SEARCH: BANNER-MODAL]
// ============================================================================

'use strict';

let cachedPromos = [];
let cachedBanner = null;
const PROMO_CODE_RE = /^[A-Z0-9_-]{3,24}$/;

// [SEARCH: PAGE-MARKETING] Fetches promotions + banner and renders the Marketing dashboard.
async function renderMarketingPage(root) {
  root.innerHTML = Admin.loadingCard('Loading promotions and banner...');

  try {
    const [promotions, banner] = await Promise.all([
      Admin.api('GET', '/marketing/promotions'),
      Admin.api('GET', '/marketing/banner'),
    ]);
    cachedPromos = Array.isArray(promotions) ? promotions : [];
    cachedBanner = banner;
  } catch (err) {
    root.innerHTML = Admin.errorCard(err.message);
    root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderMarketingPage(root));
    return;
  }

  const activePromos = cachedPromos.filter((p) => p.status === 'Active');
  const activeOrUpcoming = cachedPromos.filter((p) => p.status === 'Active' || p.status === 'Scheduled');
  const b = cachedBanner;

  root.innerHTML = `
    <div class="page-stack">
      <section class="hero-banner">
        <div>
          <h1>Marketing</h1>
          <p>Manage your promotions and the homepage banner.</p>
        </div>
      </section>

      <section class="grid-3">
        <div class="card kpi-card"><span class="chip">Active promos</span><p class="kpi-value">${activePromos.length}</p></div>
        <div class="card kpi-card"><span class="chip">Total promos</span><p class="kpi-value">${cachedPromos.length}</p></div>
        <div class="card kpi-card"><span class="chip">Banner status</span><p class="kpi-value">${b.active ? 'Active' : 'Paused'}</p></div>
      </section>

      <section class="grid-marketing">
        <div class="page-stack" style="gap:20px">
          <div class="card">
            <div class="card-head"><span class="chip">Active &amp; upcoming</span></div>
            <div class="page-stack" style="gap:10px">
              ${
                activeOrUpcoming.length === 0
                  ? Admin.emptyState('No active promotions', 'Create a promotion to feature here.')
                  : activeOrUpcoming
                      .map(
                        (p) => `
                        <div class="promo-row">
                          <div>
                            <div style="font-size:14px;font-weight:600;color:var(--primary)">${Admin.esc(p.name)}: ${Admin.esc(p.subtitle)}</div>
                            <div style="font-size:12px;color:var(--ink-muted);margin-top:2px">${Admin.esc(p.period)} &middot; ${Admin.esc(p.scope)}</div>
                          </div>
                          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                            <span class="promo-code-chip">${Admin.esc(p.code)}</span>
                            ${Admin.statusPill(p.status)}
                            <button type="button" class="btn-outline-sm" data-edit-promo="${Admin.esc(p.id)}">Edit</button>
                          </div>
                        </div>`
                      )
                      .join('')
              }
            </div>
          </div>

          <div class="card">
            <div class="card-head"><span class="chip">All promotions</span></div>
            <div class="table-scroll">
              <table class="figma-table">
                <thead>
                  <tr>
                    <th>PROMOTION</th>
                    <th>DISCOUNT</th>
                    <th>PERIOD</th>
                    <th>STATUS</th>
                    <th class="text-right">ACTION</th>
                  </tr>
                </thead>
                <tbody>
                  ${
                    cachedPromos.length === 0
                      ? `<tr><td colspan="5">${Admin.emptyState('No promotions yet', 'Click Create Promotion to add one.')}</td></tr>`
                      : cachedPromos
                          .map(
                            (p) => `
                            <tr>
                              <td><strong>${Admin.esc(p.name)}</strong></td>
                              <td class="price-green">${Admin.esc(p.discount)}</td>
                              <td style="color:var(--ink-muted)">${Admin.esc(p.period)}</td>
                              <td>${Admin.statusPill(p.status)}</td>
                              <td class="text-right"><button type="button" class="btn-outline-sm" data-edit-promo="${Admin.esc(p.id)}">Edit</button></td>
                            </tr>`
                          )
                          .join('')
                  }
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><span class="chip">Homepage banner</span></div>
          <div class="banner-preview-box">
            <h3>${Admin.esc(b.title)}</h3>
            <p>${Admin.esc(b.subtitle)}</p>
            <span class="btn-white" style="height:30px;padding:0 16px;font-size:12px">${Admin.esc(b.cta)}</span>
          </div>

          <div class="clean-list" style="margin-bottom:18px">
            <div class="row-between">
              <span style="font-size:13px;color:var(--ink-muted)">Banner status</span>
              <div style="display:flex;align-items:center;gap:8px">
                <button type="button" id="mkt-banner-toggle" class="toggle-switch ${b.active ? 'on' : ''}"><span class="toggle-knob"></span></button>
                <strong style="font-size:13px;color:var(--primary)">${b.active ? 'Active' : 'Paused'}</strong>
              </div>
            </div>
            <div class="row-between"><span style="font-size:13px;color:var(--ink-muted)">Schedule</span><strong style="font-size:13px">${Admin.esc(b.schedule)}</strong></div>
            <div class="row-between"><span style="font-size:13px;color:var(--ink-muted)">Impressions</span><strong style="font-size:13px;color:var(--primary)">${b.impressions.toLocaleString()}</strong></div>
            <div class="row-between"><span style="font-size:13px;color:var(--ink-muted)">Clicks</span><strong style="font-size:13px;color:var(--primary)">${b.clicks.toLocaleString()}</strong></div>
            <div class="row-between"><span style="font-size:13px;color:var(--ink-muted)">Click rate</span><strong style="font-size:13px;color:var(--primary)">${Admin.esc(b.clickRate)}</strong></div>
          </div>

          <div class="page-stack" style="gap:10px">
            <button type="button" id="mkt-create-promo-btn" class="btn-solid btn-full">Create Promotion</button>
            <button type="button" id="mkt-edit-banner-btn" class="btn-outline btn-full">Edit Banner</button>
          </div>
        </div>
      </section>
    </div>
  `;

  root.querySelector('#mkt-banner-toggle')?.addEventListener('click', async () => {
    try {
      await Admin.api('PUT', '/marketing/banner', { body: { active: !b.active } });
      Admin.toast(`Homepage banner ${!b.active ? 'activated' : 'paused'}.`);
      renderMarketingPage(root);
    } catch (err) {
      Admin.toast(err.message || 'Failed to update banner.', 'error');
    }
  });

  root.querySelector('#mkt-create-promo-btn')?.addEventListener('click', () => openPromoModal(null, root));
  root.querySelector('#mkt-edit-banner-btn')?.addEventListener('click', () => openBannerModal(root));
  root.querySelectorAll('[data-edit-promo]').forEach((btn) =>
    btn.addEventListener('click', () => openPromoModal(btn.dataset.editPromo, root))
  );

  Admin.refreshIcons();
}

// [SEARCH: PROMO-MODAL] Create or Edit a promo code campaign.
function openPromoModal(promoId, root) {
  const existing = promoId ? cachedPromos.find((p) => p.id === promoId) : null;

  Admin.openModal({
    title: existing ? `Edit Promotion - ${existing.name}` : 'New Promotion',
    bodyHTML: `
      <form id="promo-form" class="page-stack" style="gap:14px" novalidate>
        <div class="form-grid-2">
          <div><label class="field-label">Promotion Name *</label><input name="name" class="figma-input" value="${Admin.esc(existing?.name || '')}" placeholder="e.g. Holiday Sale" /></div>
          <div><label class="field-label">Coupon Code *</label><input name="code" class="figma-input" style="text-transform:uppercase" value="${Admin.esc(existing?.code || '')}" placeholder="HOLIDAY20" /></div>
        </div>
        <div class="form-grid-2">
          <div><label class="field-label">Discount *</label><input name="discount" class="figma-input" value="${Admin.esc(existing?.discount || '')}" placeholder="20% off" /></div>
          <div><label class="field-label">Period *</label><input name="period" class="figma-input" value="${Admin.esc(existing?.period || 'Nov 1 - Dec 31')}" /></div>
        </div>
        <div class="form-grid-2">
          <div><label class="field-label">Short Headline</label><input name="subtitle" class="figma-input" value="${Admin.esc(existing?.subtitle || '')}" placeholder="20% off chargers" /></div>
          <div><label class="field-label">Applies To</label><input name="scope" class="figma-input" value="${Admin.esc(existing?.scope || 'all products')}" /></div>
        </div>
        <div>
          <label class="field-label">Status</label>
          <select name="status" class="figma-select">
            ${['Active', 'Scheduled', 'Ended']
              .map((s) => `<option value="${s}" ${(existing?.status || 'Active') === s ? 'selected' : ''}>${s}</option>`)
              .join('')}
          </select>
        </div>
      </form>`,
    footerHTML: `
      ${existing ? '<button type="button" id="del-promo-btn" class="btn-danger" style="margin-right:auto">Delete</button>' : ''}
      <button type="button" class="btn-outline" data-modal-close>Cancel</button>
      <button type="submit" id="promo-submit-btn" form="promo-form" class="btn-solid">${existing ? 'Save Changes' : 'Create Promotion'}</button>`,
  });

  document.getElementById('del-promo-btn')?.addEventListener('click', () => {
    Admin.confirmDialog({
      title: `Delete "${existing.name}"?`,
      message: 'This promotion and its coupon code will be removed.',
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: async () => {
        try {
          await Admin.api('DELETE', `/marketing/promotions/${encodeURIComponent(existing.id)}`);
          Admin.closeModal();
          Admin.toast(`Deleted promotion "${existing.name}".`);
          renderMarketingPage(root);
        } catch (err) {
          Admin.toast(err.message || 'Failed to delete promotion.', 'error');
        }
      },
    });
  });

  document.getElementById('promo-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);
    const payload = {
      name: String(fd.get('name') || '').trim(),
      code: String(fd.get('code') || '').trim().toUpperCase(),
      discount: String(fd.get('discount') || '').trim(),
      period: String(fd.get('period') || '').trim(),
      subtitle: String(fd.get('subtitle') || fd.get('discount') || '').trim(),
      scope: String(fd.get('scope') || 'all products').trim(),
      status: fd.get('status'),
    };

    const errors = {};
    if (Admin.isBlank(payload.name)) errors.name = 'Promotion name is required.';
    if (!payload.code) errors.code = 'Coupon code is required.';
    else if (!PROMO_CODE_RE.test(payload.code)) errors.code = 'Use 3-24 uppercase letters, numbers, - or _.';
    if (Admin.isBlank(payload.discount)) errors.discount = 'Discount value is required.';
    if (Admin.isBlank(payload.period)) errors.period = 'Promotion period is required.';

    if (Object.keys(errors).length > 0) {
      Admin.showFormErrors(form, errors);
      return;
    }
    Admin.clearFormErrors(form);

    const btn = document.getElementById('promo-submit-btn');
    Admin.setButtonBusy(btn, true);
    try {
      if (existing) {
        await Admin.api('PUT', `/marketing/promotions/${encodeURIComponent(existing.id)}`, { body: payload });
        Admin.toast('Promotion updated.');
      } else {
        await Admin.api('POST', '/marketing/promotions', { body: payload });
        Admin.toast(`Promotion "${payload.name}" created.`);
      }
      Admin.closeModal();
      renderMarketingPage(root);
    } catch (err) {
      Admin.toast(err.message || 'Failed to save promotion.', 'error');
      Admin.setButtonBusy(btn, false);
    }
  });
}

// [SEARCH: BANNER-MODAL] Updates the homepage hero banner headline, subtitle, CTA, and schedule.
function openBannerModal(root) {
  const b = cachedBanner;

  Admin.openModal({
    title: 'Edit Banner',
    subtitle: 'Update the live storefront hero banner preview.',
    size: 'sm',
    bodyHTML: `
      <form id="banner-form" class="page-stack" style="gap:14px" novalidate>
        <div><label class="field-label">Headline *</label><input name="title" class="figma-input" value="${Admin.esc(b.title)}" /></div>
        <div><label class="field-label">Subheadline *</label><input name="subtitle" class="figma-input" value="${Admin.esc(b.subtitle)}" /></div>
        <div><label class="field-label">Button Label *</label><input name="cta" class="figma-input" value="${Admin.esc(b.cta)}" /></div>
        <div><label class="field-label">Schedule *</label><input name="schedule" class="figma-input" value="${Admin.esc(b.schedule)}" /></div>
      </form>`,
    footerHTML: `
      <button type="button" class="btn-outline" data-modal-close>Cancel</button>
      <button type="submit" id="banner-submit-btn" form="banner-form" class="btn-solid">Save Banner</button>`,
  });

  document.getElementById('banner-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);
    const payload = {
      title: String(fd.get('title') || '').trim(),
      subtitle: String(fd.get('subtitle') || '').trim(),
      cta: String(fd.get('cta') || '').trim(),
      schedule: String(fd.get('schedule') || '').trim(),
    };

    const errors = {};
    if (Admin.isBlank(payload.title)) errors.title = 'Banner headline is required.';
    if (Admin.isBlank(payload.subtitle)) errors.subtitle = 'Subheadline is required.';
    if (Admin.isBlank(payload.cta)) errors.cta = 'Button label is required.';
    if (Admin.isBlank(payload.schedule)) errors.schedule = 'Schedule is required.';
    if (Object.keys(errors).length > 0) {
      Admin.showFormErrors(form, errors);
      return;
    }
    Admin.clearFormErrors(form);

    const btn = document.getElementById('banner-submit-btn');
    Admin.setButtonBusy(btn, true);
    try {
      await Admin.api('PUT', '/marketing/banner', { body: payload });
      Admin.closeModal();
      Admin.toast('Homepage banner updated.');
      renderMarketingPage(root);
    } catch (err) {
      Admin.toast(err.message || 'Failed to update banner.', 'error');
      Admin.setButtonBusy(btn, false);
    }
  });
}

Admin.startAdminPage(renderMarketingPage);
