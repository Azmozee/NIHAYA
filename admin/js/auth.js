// ============================================================================
// FILE: admin/js/auth.js
// WHAT IT DOES:
//   Powers the 5 Admin Authentication pages:
//   - admin/index.html           -> Redirects to dashboard.html (if logged in) or login.html
//   - admin/login.html           -> Username/email + password login form
//   - admin/forgot-password.html -> Requests a 15-minute password reset link email
//   - admin/forgot-username.html -> Requests a username reminder email
//   - admin/reset-password.html  -> Sets a new password using the emailed token
//
// SEARCH TAGS:
//   [SEARCH: ADMIN-LOGIN]     [SEARCH: ADMIN-FORGOT-PW]
//   [SEARCH: ADMIN-FORGOT-USER] [SEARCH: ADMIN-RESET-PW]
// ============================================================================

'use strict';

// Allows redirecting back to the admin page the user originally requested,
// while blocking unsafe external redirect URLs (open-redirect protection).
function getSafeRedirectUrl(rawNext) {
  if (!rawNext || typeof rawNext !== 'string') return './dashboard.html';
  const trimmed = rawNext.trim();
  const isSafe =
    (trimmed.startsWith('./') || trimmed.startsWith('/')) &&
    !trimmed.startsWith('//') &&
    !/login\.html|index\.html/i.test(trimmed);
  return isSafe ? trimmed : './dashboard.html';
}

document.addEventListener('DOMContentLoaded', async () => {
  const authPage = document.body?.dataset?.authPage;
  if (!authPage) return;

  // Entry page (/admin/index.html): bounce logged-in admins straight to Dashboard
  if (authPage === 'entry') {
    const check = await Admin.verifySession();
    window.location.replace(check.authenticated ? './dashboard.html' : './login.html');
    return;
  }

  Admin.bindPasswordToggles();

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-LOGIN] Login form (admin/login.html)
  // --------------------------------------------------------------------------
  if (authPage === 'login') {
    document.getElementById('login-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const identifier = document.getElementById('login-id').value.trim();
      const password = document.getElementById('login-pw').value;
      const remember = Boolean(document.getElementById('login-keep')?.checked);
      const idErr = document.getElementById('login-id-error');
      const pwErr = document.getElementById('login-pw-error');
      const submitBtn = e.target.querySelector('button[type="submit"]');

      idErr.classList.add('hidden');
      pwErr.classList.add('hidden');

      let hasError = false;
      if (Admin.isBlank(identifier)) {
        idErr.textContent = 'Please enter your username or email.';
        idErr.classList.remove('hidden');
        hasError = true;
      }
      if (Admin.isBlank(password)) {
        pwErr.textContent = 'Please enter your password.';
        pwErr.classList.remove('hidden');
        hasError = true;
      }
      if (hasError) return;

      Admin.setButtonBusy(submitBtn, true, 'Signing in...');
      try {
        await Admin.login({ identifier, password, remember });
        const next = new URLSearchParams(window.location.search).get('next');
        window.location.replace(getSafeRedirectUrl(next));
      } catch (err) {
        pwErr.textContent = err.message || 'Sign-in failed. Please check your credentials.';
        pwErr.classList.remove('hidden');
        Admin.setButtonBusy(submitBtn, false);
      }
    });
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-FORGOT-PW] Forgot Password form (admin/forgot-password.html)
  // --------------------------------------------------------------------------
  if (authPage === 'forgot-password') {
    document.getElementById('fp-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('fp-email').value.trim();
      const errEl = document.getElementById('fp-email-error');
      const submitBtn = e.target.querySelector('button[type="submit"]');

      if (!Admin.isValidEmail(email)) {
        errEl.textContent = 'Please enter a valid email address.';
        errEl.classList.remove('hidden');
        return;
      }
      errEl.classList.add('hidden');

      Admin.setButtonBusy(submitBtn, true, 'Sending...');
      try {
        await Admin.api('POST', '/auth/forgot-password', { body: { email }, skipAuth: true });
        document.getElementById('fp-form').classList.add('hidden');
        document.getElementById('fp-sent').classList.remove('hidden');
      } catch (err) {
        errEl.textContent = err.message || 'Unable to send reset link.';
        errEl.classList.remove('hidden');
      } finally {
        Admin.setButtonBusy(submitBtn, false);
      }
    });

    document.getElementById('fp-different')?.addEventListener('click', () => {
      document.getElementById('fp-sent').classList.add('hidden');
      document.getElementById('fp-form').classList.remove('hidden');
      document.getElementById('fp-email')?.focus();
    });
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-FORGOT-USER] Forgot Username form (admin/forgot-username.html)
  // --------------------------------------------------------------------------
  if (authPage === 'forgot-username') {
    document.getElementById('fu-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('fu-email').value.trim();
      const errEl = document.getElementById('fu-email-error');
      const submitBtn = e.target.querySelector('button[type="submit"]');

      if (!Admin.isValidEmail(email)) {
        errEl.textContent = 'Please enter a valid email address.';
        errEl.classList.remove('hidden');
        return;
      }
      errEl.classList.add('hidden');

      Admin.setButtonBusy(submitBtn, true, 'Sending...');
      try {
        await Admin.api('POST', '/auth/forgot-username', { body: { email }, skipAuth: true });
        document.getElementById('fu-form').classList.add('hidden');
        document.getElementById('fu-sent').classList.remove('hidden');
      } catch (err) {
        errEl.textContent = err.message || 'Unable to send username reminder.';
        errEl.classList.remove('hidden');
      } finally {
        Admin.setButtonBusy(submitBtn, false);
      }
    });

    document.getElementById('fu-different')?.addEventListener('click', () => {
      document.getElementById('fu-sent').classList.add('hidden');
      document.getElementById('fu-form').classList.remove('hidden');
    });
  }

  // --------------------------------------------------------------------------
  // [SEARCH: ADMIN-RESET-PW] Reset Password form (admin/reset-password.html?token=...)
  // --------------------------------------------------------------------------
  if (authPage === 'reset-password') {
    document.getElementById('rp-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const newPassword = document.getElementById('rp-new').value;
      const confirmPassword = document.getElementById('rp-confirm').value;
      const newErr = document.getElementById('rp-new-error');
      const confErr = document.getElementById('rp-confirm-error');
      const submitBtn = e.target.querySelector('button[type="submit"]');

      newErr.classList.add('hidden');
      confErr.classList.add('hidden');

      let hasError = false;
      if (newPassword.length < 10) {
        newErr.textContent = 'Password must be at least 10 characters.';
        newErr.classList.remove('hidden');
        hasError = true;
      }
      if (newPassword !== confirmPassword) {
        confErr.textContent = 'Passwords do not match.';
        confErr.classList.remove('hidden');
        hasError = true;
      }
      if (hasError) return;

      const token = new URLSearchParams(window.location.search).get('token') || '';
      Admin.setButtonBusy(submitBtn, true, 'Resetting...');
      try {
        await Admin.api('POST', '/auth/reset-password', { body: { token, newPassword }, skipAuth: true });
        document.getElementById('rp-form').classList.add('hidden');
        document.getElementById('rp-done').classList.remove('hidden');
      } catch (err) {
        confErr.textContent = err.message || 'Unable to reset password.';
        confErr.classList.remove('hidden');
      } finally {
        Admin.setButtonBusy(submitBtn, false);
      }
    });
  }
});
