// ============================================================================
// FILE: admin/js/account.js
// WHAT IT DOES:
//   Powers the Admin My Account & Store Settings page (admin/my-account.html):
//   1. Admin Profile card (full name, username, email, mobile, avatar photo)
//   2. Change Password card (current password + new 10+ char password)
//   3. QRPh Payment Settings card (QR code dropzone, merchant name, instructions)
//   4. Shipping & Store Pickup card (flat shipping fee, pickup toggle, address)
//
// SEARCH TAGS:
//   [SEARCH: PAGE-ACCOUNT]   [SEARCH: ACCOUNT-PASSWORD]
//   [SEARCH: ACCOUNT-QRPH]   [SEARCH: ACCOUNT-SHIPPING]
// ============================================================================

'use strict';

// [SEARCH: PAGE-ACCOUNT] Loads profile + payment/shipping settings and wires all 4 settings forms.
async function renderAccountPage(root) {
  root.innerHTML = Admin.loadingCard('Loading account settings...');

  let profile, paymentSettings;
  try {
    [profile, paymentSettings] = await Promise.all([
      Admin.api('GET', '/account/profile'),
      Admin.api('GET', '/settings/payment'),
    ]);
    if (profile) Admin.setUser(profile);
  } catch (err) {
    root.innerHTML = Admin.errorCard(err.message);
    root.querySelector('[data-retry-page]')?.addEventListener('click', () => renderAccountPage(root));
    return;
  }

  let photo = profile?.photo || '';
  let qrImage = paymentSettings?.qrImage || '';
  let pickupEnabled = paymentSettings?.pickupEnabled !== false;
  const displayName = profile?.fullName || 'Admin';
  const initial = (displayName[0] || 'A').toUpperCase();

  root.innerHTML = `
    <div class="page-stack">
      <section class="hero-banner">
        <div>
          <h1>My account</h1>
          <p>Manage your profile and sign-in details.</p>
        </div>
      </section>

      <section class="grid-account">
        <form id="acct-profile-form" class="card page-stack" style="gap:16px" novalidate>
          <div><span class="chip">Profile</span></div>

          <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
            <div class="account-avatar-lg" id="acct-avatar-box">
              ${photo ? `<img src="${Admin.esc(Admin.mediaUrl(photo))}" alt="" />` : Admin.esc(initial)}
            </div>
            <div>
              <div id="acct-display-name" style="font-size:16px;font-weight:700;color:var(--primary)">${Admin.esc(displayName)}</div>
              <div style="font-size:12.5px;color:var(--ink-subtle)">${Admin.esc(profile?.role || 'Admin')}</div>
            </div>
            <label class="btn-outline" style="height:38px;padding:0 20px;font-size:13px;cursor:pointer">
              Change photo<input id="acct-photo-input" type="file" accept="image/*" class="hidden" />
            </label>
          </div>

          <div class="form-grid-2">
            <div><label class="field-label">Full Name *</label><input name="fullName" class="figma-input" value="${Admin.esc(profile?.fullName || '')}" /></div>
            <div><label class="field-label">Username *</label><input name="username" class="figma-input" value="${Admin.esc(profile?.username || '')}" /></div>
          </div>
          <div><label class="field-label">Email Address *</label><input name="email" type="email" class="figma-input" value="${Admin.esc(profile?.email || '')}" /></div>
          <div><label class="field-label">Mobile Number</label><input name="mobile" class="figma-input" value="${Admin.esc(profile?.mobile || '')}" /></div>

          <div style="display:flex;justify-content:flex-end;gap:10px;padding-top:6px;flex-wrap:wrap">
            <a href="./dashboard.html" class="btn-outline">Cancel</a>
            <button type="submit" id="acct-save-btn" class="btn-solid">Save changes</button>
          </div>
        </form>

        <form id="acct-password-form" class="card page-stack" style="gap:14px" novalidate>
          <div><span class="chip">Password</span></div>
          <div>
            <div class="row-between" style="margin-bottom:4px">
              <label class="field-label" for="acct-current-pw" style="margin:0">Current Password *</label>
              <button type="button" class="show-pw-btn" data-toggle-pw="acct-current-pw">Show</button>
            </div>
            <input id="acct-current-pw" name="currentPassword" type="password" class="figma-input" placeholder="Enter current password" autocomplete="current-password" />
          </div>
          <div>
            <div class="row-between" style="margin-bottom:4px">
              <label class="field-label" for="acct-new-pw" style="margin:0">New Password *</label>
              <button type="button" class="show-pw-btn" data-toggle-pw="acct-new-pw">Show</button>
            </div>
            <input id="acct-new-pw" name="newPassword" type="password" class="figma-input" placeholder="Enter a new password" autocomplete="new-password" />
            <p style="margin:6px 0 0;font-size:11.5px;color:var(--ink-subtle)">Use a long, unique password you don't use elsewhere.</p>
          </div>
          <div>
            <div class="row-between" style="margin-bottom:4px">
              <label class="field-label" for="acct-confirm-pw" style="margin:0">Confirm New Password *</label>
              <button type="button" class="show-pw-btn" data-toggle-pw="acct-confirm-pw">Show</button>
            </div>
            <input id="acct-confirm-pw" name="confirmPassword" type="password" class="figma-input" placeholder="Re-enter the new password" autocomplete="new-password" />
          </div>
          <button type="submit" id="acct-pw-btn" class="btn-solid btn-full" style="margin-top:4px">Update password</button>
        </form>
      </section>

      <form id="acct-payment-form" class="card page-stack" style="gap:16px" novalidate>
        <div>
          <span class="chip">Payment &amp; QRPh Settings</span>
          <p style="margin:8px 0 0;font-size:13px;color:var(--ink-subtle)">
            Shown on customer checkout. Works with GCash, Maya, GoTyme, and any QRPh-supported Philippine bank.
          </p>
        </div>

        <div class="grid-account" style="gap:20px;align-items:start">
          <div>
            <label class="field-label">QRPh Code Image</label>
            <div class="upload-dropzone" id="qrph-dropzone" style="min-height:220px"></div>
            <p style="margin:8px 0 0;font-size:11.5px;color:var(--ink-subtle)">Upload your official QRPh image (PNG, JPG, or WEBP, up to 5 MB).</p>
          </div>
          <div class="page-stack" style="gap:14px">
            <div><label class="field-label">Account / Merchant Name *</label><input name="accountName" class="figma-input" value="${Admin.esc(paymentSettings?.accountName || '')}" placeholder="e.g. NIHAYA Cellphone & Accessories" /></div>
            <div><label class="field-label">Account / Reference Number</label><input name="accountNumber" class="figma-input" value="${Admin.esc(paymentSettings?.accountNumber || '')}" placeholder="e.g. 0917 123 4567" /></div>
            <div><label class="field-label">Supported Apps Label</label><input name="bankOrWallet" class="figma-input" value="${Admin.esc(paymentSettings?.bankOrWallet || 'QRPh (GCash, Maya, GoTyme & PH Banks)')}" /></div>
            <div><label class="field-label">Checkout Instructions</label><textarea name="instructions" rows="2" class="figma-textarea" placeholder="Scan the QRPh code using GCash, Maya, GoTyme, or any PH banking app and upload your receipt.">${Admin.esc(paymentSettings?.instructions || '')}</textarea></div>
          </div>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:10px;padding-top:6px">
          <button type="submit" id="acct-payment-save-btn" class="btn-solid">Save QRPh settings</button>
        </div>
      </form>

      <form id="acct-fulfillment-form" class="card page-stack" style="gap:16px" novalidate>
        <div class="row-between" style="flex-wrap:wrap;gap:12px">
          <div>
            <span class="chip">Shipping &amp; Store Pickup</span>
            <p style="margin:8px 0 0;font-size:13px;color:var(--ink-subtle)">
              Configure your flat shipping fee and whether customers can choose free in-store pickup at checkout.
            </p>
          </div>
          <div style="display:flex;align-items:center;gap:10px">
            <span style="font-size:13px;font-weight:600;color:var(--primary)">Enable Store Pickup (Free)</span>
            <button type="button" id="acct-pickup-toggle" class="toggle-switch ${pickupEnabled ? 'on' : ''}" role="switch" aria-checked="${pickupEnabled}" aria-label="Enable Store Pickup">
              <span class="toggle-knob"></span>
            </button>
          </div>
        </div>

        <div class="form-grid-2">
          <div><label class="field-label" for="acct-shipping-fee">Standard Shipping Fee (PHP) *</label><input id="acct-shipping-fee" name="shippingFee" type="number" min="0" max="100000" step="1" class="figma-input" value="${Admin.esc(paymentSettings?.shippingFee ?? 250)}" placeholder="250" /></div>
          <div><label class="field-label" for="acct-delivery-label">Delivery Method Label *</label><input id="acct-delivery-label" name="deliveryLabel" class="figma-input" value="${Admin.esc(paymentSettings?.deliveryLabel || 'Delivery (LBC)')}" /></div>
        </div>

        <div class="form-grid-2">
          <div><label class="field-label" for="acct-pickup-label">Store Pickup Label *</label><input id="acct-pickup-label" name="pickupLabel" class="figma-input" value="${Admin.esc(paymentSettings?.pickupLabel || 'Store Pickup (Daet)')}" /></div>
          <div><label class="field-label" for="acct-pickup-hours">Pickup Hours</label><input id="acct-pickup-hours" name="pickupHours" class="figma-input" value="${Admin.esc(paymentSettings?.pickupHours || 'Mon – Sun, 9:00 AM – 9:00 PM')}" /></div>
        </div>

        <div><label class="field-label" for="acct-pickup-address">Pickup Store Address *</label><input id="acct-pickup-address" name="pickupAddress" class="figma-input" value="${Admin.esc(paymentSettings?.pickupAddress || 'Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte')}" /></div>

        <div style="display:flex;justify-content:flex-end;gap:10px;padding-top:6px">
          <button type="submit" id="acct-fulfillment-save-btn" class="btn-solid">Save shipping &amp; pickup</button>
        </div>
      </form>
    </div>
  `;

  // --- 1. Profile Form & Avatar ---
  root.querySelector('#acct-photo-input')?.addEventListener('change', (e) => {
    Admin.readImageFile(e.target.files?.[0], (url) => {
      photo = url;
      document.getElementById('acct-avatar-box').innerHTML = `<img src="${Admin.esc(photo)}" alt="" />`;
    }, 'Profile photo');
  });

  root.querySelector('#acct-profile-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);
    const payload = {
      fullName: String(fd.get('fullName') || '').trim(),
      username: String(fd.get('username') || '').trim(),
      email: String(fd.get('email') || '').trim(),
      mobile: String(fd.get('mobile') || '').trim(),
      photo,
    };

    const errors = {};
    if (Admin.isBlank(payload.fullName)) errors.fullName = 'Full name is required.';
    else if (payload.fullName.length < 2) errors.fullName = 'Full name must be at least 2 characters.';
    if (Admin.isBlank(payload.username)) errors.username = 'Username is required.';
    else if (payload.username.length < 3) errors.username = 'Username must be at least 3 characters.';
    if (!Admin.isValidEmail(payload.email)) errors.email = 'Please enter a valid email address.';
    if (Object.keys(errors).length > 0) { Admin.showFormErrors(form, errors); return; }
    Admin.clearFormErrors(form);

    const btn = document.getElementById('acct-save-btn');
    Admin.setButtonBusy(btn, true);
    try {
      const updated = await Admin.api('PUT', '/account/profile', { body: payload });
      Admin.setUser(updated);
      photo = updated?.photo ?? photo;
      const nextName = updated?.fullName || payload.fullName || 'Admin';
      document.getElementById('acct-display-name').textContent = nextName;
      document.getElementById('acct-avatar-box').innerHTML = photo
        ? `<img src="${Admin.esc(Admin.mediaUrl(photo))}" alt="" />`
        : Admin.esc((nextName[0] || 'A').toUpperCase());
      Admin.toast('Profile changes saved.');
      Admin.syncTopbarProfile();
    } catch (err) {
      Admin.toast(err.message || 'Failed to update profile.', 'error');
    } finally {
      Admin.setButtonBusy(btn, false);
    }
  });

  // --- 2. [SEARCH: ACCOUNT-PASSWORD] Change Password Form ---
  Admin.bindPasswordToggles(root);

  root.querySelector('#acct-password-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);
    const currentPassword = String(fd.get('currentPassword') || '');
    const newPassword = String(fd.get('newPassword') || '');
    const confirmPassword = String(fd.get('confirmPassword') || '');

    const errors = {};
    if (Admin.isBlank(currentPassword)) errors.currentPassword = 'Current password is required.';
    if (newPassword.length < 10) errors.newPassword = 'New password must be at least 10 characters.';
    if (newPassword !== confirmPassword) errors.confirmPassword = 'Passwords do not match.';
    if (Object.keys(errors).length > 0) { Admin.showFormErrors(form, errors); return; }
    Admin.clearFormErrors(form);

    const btn = document.getElementById('acct-pw-btn');
    Admin.setButtonBusy(btn, true, 'Updating...');
    try {
      const res = await Admin.api('PUT', '/account/password', { body: { currentPassword, newPassword } });
      if (res?.csrfToken) Admin.setCsrfToken(res.csrfToken);
      form.reset();
      Admin.toast('Password updated.');
    } catch (err) {
      Admin.toast(err.message || 'Failed to update password.', 'error');
    } finally {
      Admin.setButtonBusy(btn, false);
    }
  });

  // --- 3. [SEARCH: ACCOUNT-QRPH] QRPh Payment Settings Form ---
  const onQrFile = (file) => Admin.readImageFile(file, (url) => { qrImage = url; renderQrDropzone(); }, 'QRPh image');

  function renderQrDropzone() {
    const dz = document.getElementById('qrph-dropzone');
    if (!dz) return;
    dz.innerHTML = qrImage
      ? `
        <img src="${Admin.esc(Admin.mediaUrl(qrImage))}" alt="QRPh preview" style="max-width:100%;max-height:170px;border-radius:12px;object-fit:contain;background:#fff;padding:6px" />
        <div class="upload-preview-actions">
          <label class="btn-solid" style="height:32px;padding:0 16px;font-size:12.5px;cursor:pointer">Replace QR<input id="qrph-img-input" type="file" accept="image/png,image/jpeg,image/webp" class="hidden" /></label>
          <button type="button" id="qrph-img-remove" class="btn-outline" style="height:32px;padding:0 14px;font-size:12.5px">Remove</button>
        </div>`
      : `
        <i data-lucide="qr-code" style="width:32px;height:32px;color:var(--primary)"></i>
        <div style="font-weight:500;color:var(--primary)">Drag &amp; drop your QRPh image here</div>
        <div style="font-size:12px;color:var(--ink-subtle)">or</div>
        <label class="btn-solid" style="height:36px;padding:0 20px;font-size:13px;cursor:pointer">Upload QRPh Image<input id="qrph-img-input" type="file" accept="image/png,image/jpeg,image/webp" class="hidden" /></label>`;

    document.getElementById('qrph-img-input')?.addEventListener('change', (e) => onQrFile(e.target.files?.[0]));
    document.getElementById('qrph-img-remove')?.addEventListener('click', () => { qrImage = ''; renderQrDropzone(); });
    Admin.refreshIcons();
  }

  Admin.bindDropzone(document.getElementById('qrph-dropzone'), onQrFile);
  renderQrDropzone();

  root.querySelector('#acct-payment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);
    const payload = {
      methodLabel: 'QRPh',
      accountName: String(fd.get('accountName') || '').trim(),
      accountNumber: String(fd.get('accountNumber') || '').trim(),
      bankOrWallet: String(fd.get('bankOrWallet') || '').trim(),
      instructions: String(fd.get('instructions') || '').trim(),
      qrImage,
    };

    const errors = {};
    if (Admin.isBlank(payload.accountName)) errors.accountName = 'Account / merchant name is required.';
    else if (payload.accountName.length < 2) errors.accountName = 'Account name must be at least 2 characters.';
    if (Object.keys(errors).length > 0) { Admin.showFormErrors(form, errors); return; }
    Admin.clearFormErrors(form);

    const btn = document.getElementById('acct-payment-save-btn');
    Admin.setButtonBusy(btn, true, 'Saving...');
    try {
      const updated = await Admin.api('PUT', '/settings/payment', { body: payload });
      qrImage = updated?.qrImage || qrImage;
      renderQrDropzone();
      Admin.toast('QRPh payment settings saved.');
    } catch (err) {
      Admin.toast(err.message || 'Failed to save QRPh settings.', 'error');
    } finally {
      Admin.setButtonBusy(btn, false);
    }
  });

  // --- 4. [SEARCH: ACCOUNT-SHIPPING] Shipping & Store Pickup Form ---
  const pickupToggle = root.querySelector('#acct-pickup-toggle');
  pickupToggle?.addEventListener('click', () => {
    pickupEnabled = !pickupEnabled;
    pickupToggle.classList.toggle('on', pickupEnabled);
    pickupToggle.setAttribute('aria-checked', String(pickupEnabled));
  });

  root.querySelector('#acct-fulfillment-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);
    const rawFee = fd.get('shippingFee');
    const payload = {
      shippingFee: rawFee === '' ? '' : Number(rawFee),
      deliveryLabel: String(fd.get('deliveryLabel') || '').trim(),
      pickupEnabled,
      pickupLabel: String(fd.get('pickupLabel') || '').trim(),
      pickupAddress: String(fd.get('pickupAddress') || '').trim(),
      pickupHours: String(fd.get('pickupHours') || '').trim(),
    };

    const errors = {};
    const feeNum = Number(payload.shippingFee);
    if (payload.shippingFee === '' || !Number.isFinite(feeNum) || feeNum < 0 || feeNum > 100000) {
      errors.shippingFee = 'Shipping fee must be between 0 and 100,000.';
    }
    if (payload.deliveryLabel.length < 2) errors.deliveryLabel = 'Delivery label must be at least 2 characters.';
    if (payload.pickupLabel.length < 2) errors.pickupLabel = 'Store pickup label must be at least 2 characters.';
    if (payload.pickupAddress.length < 5) errors.pickupAddress = 'Pickup store address must be at least 5 characters.';
    if (Object.keys(errors).length > 0) { Admin.showFormErrors(form, errors); return; }
    Admin.clearFormErrors(form);

    const btn = document.getElementById('acct-fulfillment-save-btn');
    Admin.setButtonBusy(btn, true, 'Saving...');
    try {
      await Admin.api('PUT', '/settings/payment', { body: payload });
      Admin.toast('Shipping & store pickup settings saved.');
    } catch (err) {
      Admin.toast(err.message || 'Failed to save shipping & pickup settings.', 'error');
    } finally {
      Admin.setButtonBusy(btn, false);
    }
  });

  Admin.refreshIcons();
}

Admin.startAdminPage(renderAccountPage);
