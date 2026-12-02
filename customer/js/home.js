// ============================================================================
// FILE: customer/js/home.js
// WHAT IT DOES:
//   Powers the Storefront Homepage (customer/index.html):
//   1. Loads the live announcement banner from Admin Marketing (tracks CTA clicks).
//   2. Loads the Featured Arrival spotlight card.
//   3. Loads the top 4 Popular Products grid.
//
// SEARCH TAGS:
//   [SEARCH: HOME-BANNER]   [SEARCH: HOME-FEATURED]   [SEARCH: HOME-POPULAR]
// ============================================================================

'use strict';

document.addEventListener('DOMContentLoaded', () => {
  loadHomePromoBanner();
  loadFeaturedSpotlight();
  loadPopularProducts();
});

// [SEARCH: HOME-BANNER] Shows the top announcement banner if active in Admin > Marketing.
async function loadHomePromoBanner() {
  const bannerBox = document.getElementById('home-promo-banner');
  if (!bannerBox) return;

  try {
    const banner = await Store.apiFetch('/public/banner');
    if (!banner || !banner.active || !banner.title) {
      bannerBox.hidden = true;
      return;
    }

    const titleEl = document.getElementById('home-promo-title');
    const subEl = document.getElementById('home-promo-subtitle');
    const ctaEl = document.getElementById('home-promo-cta');

    if (titleEl) titleEl.textContent = banner.title;
    if (subEl) {
      subEl.textContent = banner.subtitle || '';
      subEl.style.display = banner.subtitle ? '' : 'none';
    }
    if (ctaEl) {
      ctaEl.textContent = banner.cta || 'Shop now';
      ctaEl.addEventListener('click', () => {
        fetch(`${Store.API_BASE_URL}/public/banner/click`, { method: 'POST', keepalive: true }).catch(() => {});
      });
    }

    bannerBox.hidden = false;
  } catch {
    bannerBox.hidden = true;
  }
}

// [SEARCH: HOME-FEATURED] Fills the "Featured arrival" showcase card in the hero section.
async function loadFeaturedSpotlight() {
  const spotlight = document.getElementById('home-featured');
  if (!spotlight) return;

  const titleEl = spotlight.querySelector('.spotlight__title');
  const descEl = spotlight.querySelector('.spotlight__desc');
  const priceEl = spotlight.querySelector('.spotlight__price');

  try {
    const featured = await Store.ProductStore.getFeatured();
    spotlight.querySelector('.spotlight__thumb')?.remove();
    titleEl?.classList.remove('skeleton-text');

    if (!featured) {
      spotlight.href = 'shop.html';
      if (titleEl) titleEl.textContent = 'New arrivals coming soon';
      if (descEl) {
        descEl.hidden = false;
        descEl.textContent = 'Check back soon or browse our store catalog.';
      }
      if (priceEl) priceEl.textContent = '';
      return;
    }

    spotlight.href = `product-detail.html?id=${encodeURIComponent(featured.id)}`;
    if (featured.image && titleEl) {
      const img = document.createElement('img');
      img.className = 'spotlight__thumb';
      img.src = featured.image;
      img.alt = featured.name;
      spotlight.insertBefore(img, titleEl);
    }
    if (titleEl) titleEl.textContent = featured.name;
    if (descEl) {
      descEl.textContent = '';
      descEl.hidden = true;
    }
    if (priceEl) priceEl.textContent = Store.formatPeso(featured.price);
  } catch {
    titleEl?.classList.remove('skeleton-text');
    if (titleEl) titleEl.textContent = 'Storefront offline';
    if (descEl) {
      descEl.hidden = false;
      descEl.textContent = 'Start the NIHAYA backend server to view live featured products.';
    }
  }
}

// [SEARCH: HOME-POPULAR] Loads the 4 best-selling products into the "Popular in shop" grid.
async function loadPopularProducts() {
  const grid = document.getElementById('home-popular');
  if (!grid) return;

  try {
    const popular = await Store.ProductStore.getPopular(4);
    if (popular.length === 0) {
      grid.innerHTML = `
        <div class="store-state-box">
          <p class="store-state-box__title">No published products yet</p>
          <p class="store-state-box__desc">Products published from the Admin Dashboard will appear here automatically.</p>
        </div>`;
      return;
    }
    Store.renderProductGrid(popular, grid);
  } catch (err) {
    grid.innerHTML = `
      <div class="store-state-box">
        <p class="store-state-box__title">Unable to load products</p>
        <p class="store-state-box__desc">${Store.escapeHtml(err.message || 'Please ensure the NIHAYA backend server is running and refresh.')}</p>
      </div>`;
  }
}
