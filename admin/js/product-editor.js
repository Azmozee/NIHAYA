// ============================================================================
// FILE: admin/js/product-editor.js
// WHAT IT DOES:
//   Powers the Add / Edit Product page (admin/add-product.html & ?id=...):
//   - Main photo dropzone + up to 3 optional gallery upload slots
//   - "Show on Customer Website" switch synced with Visibility dropdown & stock=0
//   - "Feature on homepage" toggle
//   - Preset & custom Available Colors manager with color swatch dots
//   - Category-adaptive Technical Specifications (Cellphone, Laptop, Airbuds, etc.)
//   - Save (POST / PUT /api/products) and Delete (DELETE /api/products/:id)
//
// SEARCH TAGS:
//   [SEARCH: PRODUCT-EDITOR]   [SEARCH: EDITOR-COLORS]
//   [SEARCH: EDITOR-SPECS]     [SEARCH: EDITOR-UPLOADS]
// ============================================================================

'use strict';

const PRESET_COLORS = ['Black', 'White', 'Silver', 'Gold', 'Yellow', 'Blue', 'Green', 'Purple', 'Pink', 'Red'];

const COLOR_HEX_MAP = {
  black: '#1f2937', white: '#f9fafb', silver: '#cbd5e1', gray: '#94a3b8', grey: '#94a3b8',
  'space gray': '#4b5563', gold: '#d4af37', yellow: '#facc15', blue: '#2563eb', navy: '#1e3a8a',
  green: '#15803d', purple: '#7e22ce', lavender: '#c084fc', pink: '#ec4899', red: '#dc2626',
  orange: '#f97316', titanium: '#9ca3af', midnight: '#111827', starlight: '#f3f0e6',
};

function resolveColorHex(name) {
  const lower = String(name || '').trim().toLowerCase();
  if (COLOR_HEX_MAP[lower]) return COLOR_HEX_MAP[lower];
  for (const [key, hex] of Object.entries(COLOR_HEX_MAP)) {
    if (lower.includes(key)) return hex;
  }
  return '';
}

// [SEARCH: EDITOR-SPECS] Category-specific specification fields shown in the editor.
const SPEC_TEMPLATES = {
  cellphone: [
    { key: 'brand', label: 'Brand', placeholder: 'e.g. Samsung' },
    { key: 'model', label: 'Model', placeholder: 'e.g. Galaxy A55 5G' },
    { key: 'ram', label: 'RAM', placeholder: 'e.g. 8 GB' },
    { key: 'storage', label: 'Storage', placeholder: 'e.g. 256 GB' },
    { key: 'display', label: 'Display', placeholder: 'e.g. 6.6-inch Super AMOLED' },
    { key: 'battery', label: 'Battery', placeholder: 'e.g. 5,000 mAh' },
    { key: 'camera', label: 'Camera', placeholder: 'e.g. 50 MP Triple + 32 MP Selfie' },
    { key: 'color', label: 'Color', placeholder: 'e.g. Awesome Navy' },
  ],
  laptop: [
    { key: 'brand', label: 'Brand', placeholder: 'e.g. Lenovo' },
    { key: 'model', label: 'Model', placeholder: 'e.g. IdeaPad Slim 3' },
    { key: 'processor', label: 'Processor', placeholder: 'e.g. Intel Core i5-13420H' },
    { key: 'ram', label: 'RAM', placeholder: 'e.g. 16 GB DDR5' },
    { key: 'storage', label: 'Storage', placeholder: 'e.g. 512 GB NVMe SSD' },
    { key: 'display', label: 'Display', placeholder: 'e.g. 15.6-inch FHD IPS' },
    { key: 'graphics', label: 'Graphics', placeholder: 'e.g. Intel UHD / RTX 4050' },
    { key: 'os', label: 'Operating System', placeholder: 'e.g. Windows 11 Home' },
    { key: 'battery', label: 'Battery', placeholder: 'e.g. 47 Wh (up to 8 hrs)' },
  ],
  airbuds: [
    { key: 'brand', label: 'Brand', placeholder: 'e.g. Apple / Soundcore' },
    { key: 'model', label: 'Model', placeholder: 'e.g. AirPods Pro 2' },
    { key: 'driver', label: 'Driver Size', placeholder: 'e.g. 11 mm dynamic driver' },
    { key: 'anc', label: 'Noise Cancellation (ANC)', placeholder: 'e.g. Active Noise Cancellation' },
    { key: 'connectivity', label: 'Connectivity', placeholder: 'e.g. Bluetooth 5.3' },
    { key: 'batteryLife', label: 'Battery Life', placeholder: 'e.g. 6 hrs (30 hrs with case)' },
    { key: 'chargingPort', label: 'Charging Port', placeholder: 'e.g. USB-C / Wireless' },
    { key: 'waterResistance', label: 'Water Resistance', placeholder: 'e.g. IPX4 splash resistant' },
    { key: 'color', label: 'Color', placeholder: 'e.g. White' },
  ],
  charger: [
    { key: 'brand', label: 'Brand', placeholder: 'e.g. Anker / UGREEN' },
    { key: 'model', label: 'Model', placeholder: 'e.g. Nexode 65W GaN' },
    { key: 'wattage', label: 'Output Wattage', placeholder: 'e.g. 65W Max' },
    { key: 'ports', label: 'Ports', placeholder: 'e.g. 2x USB-C, 1x USB-A' },
    { key: 'protocol', label: 'Fast-Charge Protocol', placeholder: 'e.g. PD 3.0 / PPS / QC 4.0' },
    { key: 'cableIncluded', label: 'Cable Included', placeholder: 'e.g. 1.5m USB-C to USB-C (100W)' },
    { key: 'compatibility', label: 'Compatibility', placeholder: 'e.g. Phones, Tablets, USB-C Laptops' },
    { key: 'color', label: 'Color', placeholder: 'e.g. Space Gray' },
  ],
  powerbank: [
    { key: 'brand', label: 'Brand', placeholder: 'e.g. Romoss / Anker' },
    { key: 'model', label: 'Model', placeholder: 'e.g. PowerCore 20K' },
    { key: 'capacity', label: 'Capacity (mAh)', placeholder: 'e.g. 20,000 mAh' },
    { key: 'outputWattage', label: 'Output Wattage', placeholder: 'e.g. 22.5W / 30W PD' },
    { key: 'ports', label: 'Output Ports', placeholder: 'e.g. 2x USB-A, 1x USB-C' },
    { key: 'inputPort', label: 'Input Port', placeholder: 'e.g. USB-C 18W Fast Recharge' },
    { key: 'weight', label: 'Weight', placeholder: 'e.g. 350 g' },
    { key: 'color', label: 'Color', placeholder: 'e.g. Matte Black' },
  ],
  default: [
    { key: 'brand', label: 'Brand', placeholder: 'e.g. Brand name' },
    { key: 'model', label: 'Model', placeholder: 'e.g. Model number' },
    { key: 'compatibility', label: 'Compatibility', placeholder: 'e.g. Universal / iOS & Android' },
    { key: 'material', label: 'Material', placeholder: 'e.g. Aluminum / Silicone' },
    { key: 'dimensions', label: 'Dimensions', placeholder: 'e.g. 120 x 65 x 15 mm' },
    { key: 'weight', label: 'Weight', placeholder: 'e.g. 150 g' },
    { key: 'color', label: 'Color', placeholder: 'e.g. Black' },
  ],
};

function getSpecTemplateForCategory(categoryName) {
  const norm = String(categoryName || '').toLowerCase();
  if (norm.includes('phone') || norm.includes('mobile') || norm.includes('tablet')) return SPEC_TEMPLATES.cellphone;
  if (norm.includes('laptop') || norm.includes('notebook') || norm.includes('computer')) return SPEC_TEMPLATES.laptop;
  if (norm.includes('bud') || norm.includes('ear') || norm.includes('headphone') || norm.includes('audio')) return SPEC_TEMPLATES.airbuds;
  if (norm.includes('powerbank') || norm.includes('power bank')) return SPEC_TEMPLATES.powerbank;
  if (norm.includes('charger') || norm.includes('adapter') || norm.includes('cable')) return SPEC_TEMPLATES.charger;
  return SPEC_TEMPLATES.default;
}

// [SEARCH: PRODUCT-EDITOR] Loads categories (and product if editing) and renders the form.
async function renderProductEditor(root) {
  const editId = new URLSearchParams(window.location.search).get('id');
  root.innerHTML = Admin.loadingCard(editId ? 'Loading product details...' : 'Preparing product form...');

  let editing = null;
  let categories = [];
  try {
    categories = await Admin.api('GET', '/categories');
    if (editId) editing = await Admin.api('GET', `/products/${encodeURIComponent(editId)}`);
  } catch (err) {
    root.innerHTML = Admin.errorCard(err.message);
    root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderProductEditor(root));
    return;
  }

  let mainImage = editing?.image || '';
  const existingGallery = Array.isArray(editing?.gallery) ? editing.gallery : [];
  const galleryImages = [existingGallery[0] || '', existingGallery[1] || '', existingGallery[2] || ''];
  let featured = Boolean(editing?.featured);
  let visibilityStatus = editing?.visibilityStatus || (editing?.showOnWebsite === false ? 'Hidden' : 'Published');
  let showOnWebsite = editing ? Boolean(editing.showOnWebsite) && visibilityStatus !== 'Hidden' : true;
  const selectedCategory = editing?.category || categories[0]?.name || 'Cellphone';
  const originalSpecs = editing?.specs || {};
  const specDraft = { ...originalSpecs };
  let productColors = Array.isArray(editing?.colors)
    ? editing.colors.map((c) => String(c || '').trim()).filter(Boolean)
    : [];

  root.innerHTML = `
    <div class="page-stack">
      <section class="hero-banner">
        <div>
          <h1>${editing ? 'Edit Product' : 'Add Product'}</h1>
          <p>${editing ? `Update details for ${Admin.esc(editing.name)}.` : 'Fill in the details below to add a new product to your shop.'}</p>
        </div>
        <div class="hero-controls">
          <a href="./products.html?view=all" class="btn-white">Back to Products</a>
        </div>
      </section>

      <form id="figma-add-product-form" class="card" novalidate>
        <div class="grid-add-product">
          <div class="page-stack" style="gap:16px">
            <div>
              <label class="field-label">Product Picture *</label>
              <div class="upload-dropzone" id="ap-dropzone"></div>
            </div>
            <div>
              <label class="field-label">Gallery (Optional)</label>
              <div class="gallery-slots" id="ap-gallery-slots"></div>
              <p style="margin:8px 0 0;font-size:11.5px;color:var(--ink-subtle);line-height:1.4">
                PNG or JPG, up to 5 MB. Click or drop onto any slot to add gallery photos.
              </p>
            </div>
            <div>
              <label class="field-label">Description</label>
              <textarea name="description" rows="2" class="figma-textarea" placeholder="Key features customers should know">${Admin.esc(editing?.description || '')}</textarea>
            </div>
            <div>
              <label class="field-label">What's in the box</label>
              <input name="boxContents" class="figma-input" value="${Admin.esc(editing?.boxContents || '')}" placeholder="e.g. Phone, 65W charger, USB-C cable" />
            </div>
          </div>

          <div class="page-stack" style="gap:16px">
            <div>
              <label class="field-label">Product Name *</label>
              <input name="name" class="figma-input" value="${Admin.esc(editing?.name || '')}" placeholder="e.g. Samsung Galaxy S24" />
            </div>

            <div class="grid-3" style="gap:12px">
              <div>
                <label class="field-label">Category *</label>
                <select id="ap-category" name="category" class="figma-select">
                  ${categories.map((c) => `<option value="${Admin.esc(c.name)}" ${selectedCategory === c.name ? 'selected' : ''}>${Admin.esc(c.name)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="field-label">Price (PHP) *</label>
                <input name="price" type="number" min="0" step="any" class="figma-input" value="${Admin.esc(editing?.price ?? '')}" placeholder="\u20B1 0.00" />
              </div>
              <div>
                <label class="field-label">Stock *</label>
                <input name="stock" type="number" min="0" step="1" class="figma-input" value="${Admin.esc(editing?.stock ?? '')}" placeholder="0" />
              </div>
            </div>

            <div class="visibility-panel">
              <div class="row-between" style="gap:12px">
                <div>
                  <div style="font-size:13.5px;font-weight:600;color:var(--primary)">Show on Customer Website</div>
                  <div id="ap-visibility-hint" style="font-size:12px;color:var(--ink-subtle);margin-top:2px"></div>
                </div>
                <button type="button" id="ap-show-website-toggle" class="toggle-switch ${showOnWebsite ? 'on' : ''}" aria-label="Show on Customer Website">
                  <span class="toggle-knob"></span>
                </button>
              </div>
              <div style="margin-top:12px">
                <label class="field-label" for="ap-visibility-status">Visibility Status</label>
                <select id="ap-visibility-status" name="visibilityStatus" class="figma-select">
                  ${['Published', 'Hidden', 'Out of Stock']
                    .map((opt) => `<option value="${opt}" ${visibilityStatus === opt ? 'selected' : ''}>${opt}</option>`)
                    .join('')}
                </select>
              </div>
            </div>

            <div class="row-between" style="padding:4px 0;flex-wrap:wrap;gap:8px">
              <span style="font-size:13px;color:var(--ink-muted)">Feature on homepage</span>
              <div style="display:flex;align-items:center;gap:10px">
                <button type="button" id="ap-featured-toggle" class="toggle-switch ${featured ? 'on' : ''}"><span class="toggle-knob"></span></button>
                <span style="font-size:12.5px;color:var(--ink-dark)">Show as featured arrival</span>
              </div>
            </div>

            <div style="border-top:1px solid #e6f0ea;padding-top:14px">
              <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;flex-wrap:wrap">
                <strong style="font-size:15px;color:var(--primary)">Available Colors</strong>
                <span style="font-size:11.5px;color:var(--ink-subtle)">Buyers can choose from these colors on the product page</span>
              </div>
              <div class="color-manager-input-row">
                <input id="ap-color-input" type="text" class="figma-input" placeholder="Type a color (e.g. Yellow, Midnight Black) and click Add" />
                <button type="button" id="ap-color-add-btn" class="btn-outline" style="height:40px;padding:0 16px;white-space:nowrap">+ Add Color</button>
              </div>
              <div id="ap-colors-presets" class="color-manager-presets">
                ${PRESET_COLORS.map((c) => {
                  const hex = resolveColorHex(c);
                  return `<button type="button" class="color-preset-btn" data-preset-color="${Admin.esc(c)}">${hex ? `<span class="color-swatch-dot" style="background:${hex}"></span>` : ''}${Admin.esc(c)}</button>`;
                }).join('')}
              </div>
              <div id="ap-colors-list" class="color-manager-list"></div>
            </div>

            <div style="border-top:1px solid #e6f0ea;padding-top:14px">
              <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;flex-wrap:wrap">
                <strong style="font-size:15px;color:var(--primary)">Specifications</strong>
                <span id="ap-spec-chip" class="chip" style="font-size:11.5px;padding:3px 10px">${Admin.esc(selectedCategory)}</span>
                <span style="font-size:11.5px;color:var(--ink-subtle)">Fields adapt to category</span>
              </div>
              <div id="ap-spec-fields" class="form-grid-2"></div>
            </div>
          </div>
        </div>

        <div class="row-between" style="margin-top:22px;padding-top:16px;border-top:1px solid #e6f0ea;flex-wrap:wrap">
          <span style="font-size:12px;color:var(--ink-subtle)">* Required fields</span>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            ${editing ? '<button type="button" id="ap-delete-btn" class="btn-danger">Delete</button>' : ''}
            <a href="./products.html?view=all" class="btn-outline">Cancel</a>
            <button type="submit" id="ap-save-btn" class="btn-solid">${editing ? 'Save Changes' : 'Save Product'}</button>
          </div>
        </div>
      </form>
    </div>
  `;

  // --- 1. Category-adaptive Specs ---
  function renderSpecFields(categoryName) {
    const container = document.getElementById('ap-spec-fields');
    const chip = document.getElementById('ap-spec-chip');
    if (chip) chip.textContent = categoryName;
    if (!container) return;

    const template = getSpecTemplateForCategory(categoryName);
    const knownKeys = new Set(template.map((f) => f.key));
    const extras = Object.entries(originalSpecs)
      .filter(([k, v]) => k !== 'warranty' && !knownKeys.has(k) && String(v || '').trim() !== '')
      .map(([k]) => ({
        key: k,
        label: k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\b\w/g, (c) => c.toUpperCase()),
        placeholder: '',
      }));

    container.innerHTML = template
      .concat(extras)
      .map(
        (f) => `
        <div>
          <label class="field-label" for="ap-spec-${Admin.esc(f.key)}">${Admin.esc(f.label)}</label>
          <input id="ap-spec-${Admin.esc(f.key)}" name="spec_${Admin.esc(f.key)}" data-spec-key="${Admin.esc(f.key)}" class="figma-input" value="${Admin.esc(specDraft[f.key] || '')}" placeholder="${Admin.esc(f.placeholder || '')}" />
        </div>`
      )
      .join('');

    container.querySelectorAll('[data-spec-key]').forEach((input) => {
      input.addEventListener('input', (ev) => { specDraft[input.dataset.specKey] = ev.target.value; });
    });
  }
  renderSpecFields(selectedCategory);
  root.querySelector('#ap-category')?.addEventListener('change', (e) => renderSpecFields(e.target.value));

  // --- 2. [SEARCH: EDITOR-COLORS] Available Colors Tag Manager ---
  function renderColorTags() {
    const listEl = document.getElementById('ap-colors-list');
    const lowerSet = new Set(productColors.map((c) => c.toLowerCase()));
    document.querySelectorAll('[data-preset-color]').forEach((btn) => {
      btn.classList.toggle('active', lowerSet.has(btn.dataset.presetColor.toLowerCase()));
    });
    if (!listEl) return;

    if (productColors.length === 0) {
      listEl.innerHTML = '<span style="font-size:12px;color:var(--ink-subtle)">No color choices added yet (optional).</span>';
      return;
    }

    listEl.innerHTML = productColors
      .map((color, idx) => {
        const hex = resolveColorHex(color);
        return `
          <span class="color-tag-pill">
            ${hex ? `<span class="color-swatch-dot" style="background:${hex}"></span>` : ''}
            <span>${Admin.esc(color)}</span>
            <button type="button" class="color-tag-remove" data-remove-color="${idx}" aria-label="Remove ${Admin.esc(color)}">&times;</button>
          </span>`;
      })
      .join('');

    listEl.querySelectorAll('[data-remove-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        productColors.splice(Number(btn.dataset.removeColor), 1);
        renderColorTags();
      });
    });
  }

  function addColors(rawText) {
    const parts = String(rawText || '').split(',').map((s) => s.trim().slice(0, 40)).filter(Boolean);
    const seen = new Set(productColors.map((c) => c.toLowerCase()));
    for (const p of parts) {
      if (productColors.length >= 20) break;
      if (!seen.has(p.toLowerCase())) {
        seen.add(p.toLowerCase());
        productColors.push(p);
      }
    }
    renderColorTags();
  }

  const colorInput = root.querySelector('#ap-color-input');
  root.querySelector('#ap-color-add-btn')?.addEventListener('click', () => {
    addColors(colorInput?.value);
    if (colorInput) { colorInput.value = ''; colorInput.focus(); }
  });
  colorInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addColors(colorInput.value);
      colorInput.value = '';
    }
  });
  root.querySelectorAll('[data-preset-color]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.presetColor;
      const idx = productColors.findIndex((c) => c.toLowerCase() === val.toLowerCase());
      if (idx > -1) { productColors.splice(idx, 1); renderColorTags(); }
      else addColors(val);
    });
  });
  renderColorTags();

  // --- 3. Featured & Visibility Sync ---
  root.querySelector('#ap-featured-toggle')?.addEventListener('click', (e) => {
    featured = !featured;
    e.currentTarget.classList.toggle('on', featured);
  });

  const showToggle = root.querySelector('#ap-show-website-toggle');
  const visSelect = root.querySelector('#ap-visibility-status');
  const visHint = root.querySelector('#ap-visibility-hint');
  const stockInput = root.querySelector('input[name="stock"]');

  const syncVisibilityUi = () => {
    showToggle?.classList.toggle('on', showOnWebsite);
    if (visSelect) visSelect.value = visibilityStatus;
    if (visHint) {
      if (visibilityStatus === 'Hidden') visHint.textContent = 'Hidden — saved in admin inventory only, not visible on customer website.';
      else if (visibilityStatus === 'Out of Stock') visHint.textContent = 'Out of Stock — visible on customer website as unavailable for purchase.';
      else visHint.textContent = 'Published — visible and available to customers on the storefront.';
    }
  };

  showToggle?.addEventListener('click', () => {
    showOnWebsite = !showOnWebsite;
    const raw = String(stockInput?.value ?? '').trim();
    const qty = raw === '' ? 1 : Number(raw);
    visibilityStatus = !showOnWebsite ? 'Hidden' : Number.isFinite(qty) && qty <= 0 ? 'Out of Stock' : 'Published';
    syncVisibilityUi();
  });

  stockInput?.addEventListener('input', () => {
    const raw = String(stockInput.value ?? '').trim();
    if (raw === '') return;
    const qty = Number(raw);
    if (!Number.isFinite(qty)) return;
    if (qty > 0 && showOnWebsite && visibilityStatus === 'Out of Stock') {
      visibilityStatus = 'Published';
      syncVisibilityUi();
    } else if (qty <= 0 && visibilityStatus === 'Published') {
      visibilityStatus = 'Out of Stock';
      syncVisibilityUi();
    }
  });

  visSelect?.addEventListener('change', (e) => {
    visibilityStatus = e.target.value;
    showOnWebsite = visibilityStatus !== 'Hidden';
    syncVisibilityUi();
  });
  syncVisibilityUi();

  // --- 4. [SEARCH: EDITOR-UPLOADS] Main Photo & 3 Gallery Slots ---
  const setMainFile = (file) => Admin.readImageFile(file, (url) => { mainImage = url; renderMainDropzone(); });

  function renderMainDropzone() {
    const dz = document.getElementById('ap-dropzone');
    if (!dz) return;
    dz.innerHTML = mainImage
      ? `
        <img src="${Admin.esc(Admin.mediaUrl(mainImage))}" alt="Product preview" style="max-width:100%;max-height:130px;border-radius:12px;object-fit:contain" />
        <div class="upload-preview-actions">
          <label class="btn-solid" style="height:32px;padding:0 16px;font-size:12.5px;cursor:pointer">Replace<input id="ap-img-input" type="file" accept="image/*" class="hidden" /></label>
          <button type="button" id="ap-img-remove" class="btn-outline" style="height:32px;padding:0 14px;font-size:12.5px">Remove</button>
        </div>`
      : `
        <i data-lucide="upload" style="width:28px;height:28px;color:var(--primary)"></i>
        <div style="font-weight:500;color:var(--primary)">Drag &amp; drop an image here</div>
        <div style="font-size:12px;color:var(--ink-subtle)">or</div>
        <label class="btn-solid" style="height:36px;padding:0 20px;font-size:13px;cursor:pointer">Browse Files<input id="ap-img-input" type="file" accept="image/*" class="hidden" /></label>`;

    document.getElementById('ap-img-input')?.addEventListener('change', (e) => setMainFile(e.target.files?.[0]));
    document.getElementById('ap-img-remove')?.addEventListener('click', () => { mainImage = ''; renderMainDropzone(); });
    Admin.refreshIcons();
  }

  function renderGallerySlots() {
    const box = document.getElementById('ap-gallery-slots');
    if (!box) return;
    box.innerHTML = galleryImages
      .map((src, idx) =>
        src
          ? `<div class="gallery-slot has-image" data-gallery-idx="${idx}" title="Click to replace gallery image ${idx + 1}">
               <img src="${Admin.esc(Admin.mediaUrl(src))}" alt="Gallery image ${idx + 1}" />
               <button type="button" class="gallery-remove-btn" data-gallery-remove="${idx}" aria-label="Remove gallery image ${idx + 1}"><i data-lucide="x"></i></button>
               <input type="file" accept="image/*" class="hidden" data-gallery-input="${idx}" />
             </div>`
          : `<div class="gallery-slot" data-gallery-idx="${idx}" title="Click or drop image to add to gallery">
               <i data-lucide="plus"></i>
               <input type="file" accept="image/*" class="hidden" data-gallery-input="${idx}" />
             </div>`
      )
      .join('');

    box.querySelectorAll('.gallery-slot').forEach((slot) => {
      const idx = Number(slot.dataset.galleryIdx);
      const input = slot.querySelector(`[data-gallery-input="${idx}"]`);
      const onSlotFile = (file) => Admin.readImageFile(file, (url) => { galleryImages[idx] = url; renderGallerySlots(); });

      slot.addEventListener('click', (e) => { if (!e.target.closest('[data-gallery-remove]')) input?.click(); });
      input?.addEventListener('change', (e) => onSlotFile(e.target.files?.[0]));
      Admin.bindDropzone(slot, onSlotFile);
    });

    box.querySelectorAll('[data-gallery-remove]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        galleryImages[Number(btn.dataset.galleryRemove)] = '';
        renderGallerySlots();
      });
    });
    Admin.refreshIcons();
  }

  Admin.bindDropzone(document.getElementById('ap-dropzone'), setMainFile);
  renderMainDropzone();
  renderGallerySlots();

  // --- 5. Delete & Save Product ---
  root.querySelector('#ap-delete-btn')?.addEventListener('click', () => {
    Admin.confirmDialog({
      title: `Delete "${editing.name}"?`,
      message: 'This product will be permanently removed from your store catalog.',
      confirmLabel: 'Delete Product',
      danger: true,
      onConfirm: async () => {
        try {
          await Admin.api('DELETE', `/products/${encodeURIComponent(editing.id)}`);
          Admin.flashToast(`Deleted "${editing.name}".`);
          window.location.href = './products.html?view=all';
        } catch (err) {
          Admin.toast(err.message || 'Failed to delete product.', 'error');
        }
      },
    });
  });

  root.querySelector('#figma-add-product-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);

    const collectedSpecs = {};
    form.querySelectorAll('[data-spec-key]').forEach((input) => {
      const val = String(input.value || '').trim();
      if (input.dataset.specKey && val) collectedSpecs[input.dataset.specKey] = val;
    });

    // Include any color typed in the box even if the admin forgot to click "+ Add Color"
    if (colorInput && colorInput.value.trim()) {
      addColors(colorInput.value);
      colorInput.value = '';
    }

    const payload = {
      name: String(fd.get('name') || '').trim(),
      category: fd.get('category'),
      price: fd.get('price'),
      stock: fd.get('stock'),
      featured,
      showOnWebsite,
      visibilityStatus,
      image: mainImage,
      gallery: galleryImages.filter(Boolean),
      colors: productColors,
      description: fd.get('description'),
      boxContents: fd.get('boxContents'),
      specs: collectedSpecs,
    };

    const errors = {};
    if (Admin.isBlank(payload.name)) errors.name = 'Product name is required.';
    else if (payload.name.length < 2) errors.name = 'Product name must be at least 2 characters.';
    if (Admin.isBlank(payload.category)) errors.category = 'Please select a category.';
    const priceNum = Number(payload.price);
    if (payload.price === '' || Number.isNaN(priceNum)) errors.price = 'Price is required.';
    else if (priceNum <= 0) errors.price = 'Price must be greater than 0.';
    const stockNum = Number(payload.stock);
    if (payload.stock === '' || Number.isNaN(stockNum)) errors.stock = 'Stock quantity is required.';
    else if (!Number.isInteger(stockNum) || stockNum < 0) errors.stock = 'Stock must be a whole number (0 or more).';

    if (Object.keys(errors).length > 0) {
      Admin.showFormErrors(form, errors);
      return;
    }
    Admin.clearFormErrors(form);

    const saveBtn = document.getElementById('ap-save-btn');
    Admin.setButtonBusy(saveBtn, true, editing ? 'Saving...' : 'Creating...');
    try {
      if (editing) {
        await Admin.api('PUT', `/products/${encodeURIComponent(editing.id)}`, { body: payload });
        Admin.flashToast(`Updated "${payload.name}".`);
      } else {
        await Admin.api('POST', '/products', { body: payload });
        Admin.flashToast(`Added "${payload.name}" to your shop.`);
      }
      window.location.href = './products.html?view=all';
    } catch (err) {
      Admin.toast(err.message || 'Failed to save product.', 'error');
      Admin.setButtonBusy(saveBtn, false);
    }
  });

  Admin.refreshIcons();
}

Admin.startAdminPage(renderProductEditor);
