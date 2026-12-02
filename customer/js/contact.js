// ============================================================================
// FILE: customer/js/contact.js
// WHAT IT DOES:
//   Powers the Contact Us Inquiry Form (customer/contact.html):
//   - Validates name, email, and message
//   - Submits the inquiry to POST /api/public/inquiries (saved in SQLite for Admin)
//
// SEARCH TAGS:
//   [SEARCH: CONTACT-INQUIRY]
// ============================================================================

'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('contact-inquiry-form') || document.querySelector('.inquiry-form');
  if (!form) return;

  const submitBtn = form.querySelector('button[type="submit"]');

  // [SEARCH: CONTACT-INQUIRY] Validates and sends the customer's inquiry message.
  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    const name = document.getElementById('contact-name')?.value.trim() || '';
    const email = document.getElementById('contact-email')?.value.trim() || '';
    const message = document.getElementById('contact-msg')?.value.trim() || '';

    if (name.length < 2) {
      Store.showToast('Invalid name', 'Please enter at least 2 characters for your name.');
      return;
    }
    if (!Store.isValidEmail(email)) {
      Store.showToast('Invalid email', 'Please enter a valid email address.');
      return;
    }
    if (message.length < 5) {
      Store.showToast('Message too short', 'Please enter at least 5 characters.');
      return;
    }

    const origLabel = submitBtn?.textContent || 'Send Message';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Sending...';
    }

    try {
      await Store.apiFetch('/public/inquiries', {
        method: 'POST',
        body: JSON.stringify({ name, email, message }),
      });
      Store.showToast(
        'Message sent!',
        'Thank you for reaching out. Our Daet store team will get back to you shortly.'
      );
      form.reset();
    } catch (err) {
      Store.showToast('Unable to send message', err.message || 'Please try again in a moment.');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = origLabel;
      }
    }
  });
});
