/* =========================================================
   NIHAYA Backend - Zero-Dependency Transactional Mailer
   =========================================================
   Supports three delivery modes via backend/.env:
   1. Resend HTTPS API (set RESEND_API_KEY + MAIL_FROM)
   2. Direct SMTP with TLS/STARTTLS (set SMTP_HOST, SMTP_PORT,
      SMTP_USER, SMTP_PASS, MAIL_FROM)
   3. Console fallback in development when neither is configured
   ========================================================= */

'use strict';

const net = require('node:net');
const tls = require('node:tls');

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatPeso(amount) {
  return '₱' + (Number(amount) || 0).toLocaleString('en-PH', { maximumFractionDigits: 0 });
}

function getMailConfig() {
  const from = (process.env.MAIL_FROM || 'NIHAYA Store <no-reply@nihaya.local>').trim();
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  const smtpHost = (process.env.SMTP_HOST || '').trim();
  const smtpPort = Number(process.env.SMTP_PORT) || 587;
  const smtpSecure =
    String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || smtpPort === 465;
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').trim();

  if (resendApiKey) {
    return { mode: 'resend', from, resendApiKey };
  }
  if (smtpHost) {
    return { mode: 'smtp', from, smtpHost, smtpPort, smtpSecure, smtpUser, smtpPass };
  }
  return { mode: 'console', from };
}

function extractEmailAddress(headerValue) {
  const str = String(headerValue || '').trim();
  const angleMatch = str.match(/<([^<>\s]+@[^<>\s]+)>/);
  if (angleMatch) return angleMatch[1].trim();
  const bareMatch = str.match(/[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+/);
  return (bareMatch ? bareMatch[0] : str).trim();
}

function sanitizeHeaderValue(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

/** Ensures From/To header follows RFC 5322 format (`Display Name <user@domain>` or `user@domain`). */
function formatAddressHeader(headerValue) {
  const clean = sanitizeHeaderValue(headerValue);
  const email = extractEmailAddress(clean);
  if (!email) return clean;
  if (clean.includes(`<${email}>`)) return clean;
  const displayName = clean.replace(email, '').replace(/[<>"]/g, '').trim();
  return displayName ? `${displayName} <${email}>` : email;
}

/** Returns a safe, non-sensitive description of the active mail transport for server startup logs. */
function getMailStatusSummary() {
  const cfg = getMailConfig();
  if (cfg.mode === 'resend') return `Resend API (${extractEmailAddress(cfg.from)})`;
  if (cfg.mode === 'smtp') return `SMTP (${cfg.smtpHost}:${cfg.smtpPort}, tls=${cfg.smtpSecure ? 'implicit' : 'starttls'})`;
  return 'Console preview (no SMTP/Resend configured)';
}

/** Sends email via Resend's REST API using Node's built-in fetch. */
async function sendViaResend(cfg, { to, subject, text, html }) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: cfg.from,
      to: Array.isArray(to) ? to : [to],
      subject,
      text,
      html,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Resend API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  return { delivered: true, mode: 'resend' };
}

/** Builds a multipart/alternative MIME message safe for SMTP DATA transmission. */
function buildMimeMessage({ from, to, subject, text, html }) {
  const boundary = `nihaya_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const date = new Date().toUTCString();
  const fromEmail = extractEmailAddress(from);
  const domain = (fromEmail.split('@')[1] || 'nihaya.local').replace(/[^a-z0-9.-]/gi, '');
  const messageId = `<${Date.now()}.${Math.random().toString(36).slice(2, 10)}@${domain}>`;
  const encodedSubject = `=?UTF-8?B?${Buffer.from(sanitizeHeaderValue(subject), 'utf8').toString('base64')}?=`;

  const headers = [
    `From: ${formatAddressHeader(from)}`,
    `To: ${formatAddressHeader(to)}`,
    `Subject: ${encodedSubject}`,
    `Date: ${date}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ].join('\r\n');

  const body = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(String(text || ''), 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n').trim(),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(String(html || ''), 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n').trim(),
    `--${boundary}--`,
    '',
  ].join('\r\n');

  // Dot-stuff lines beginning with '.' per RFC 5321
  return `${headers}\r\n\r\n${body}`.replace(/\r\n\./g, '\r\n..');
}

/** Minimal RFC 5321 SMTP client supporting implicit TLS (465) and STARTTLS (587). */
function sendViaSmtp(cfg, { to, subject, text, html }) {
  return new Promise((resolve, reject) => {
    const timeoutMs = 15000;
    let socket = cfg.smtpSecure
      ? tls.connect({ host: cfg.smtpHost, port: cfg.smtpPort, servername: cfg.smtpHost })
      : net.connect({ host: cfg.smtpHost, port: cfg.smtpPort });

    let settled = false;
    let buffer = '';
    let lineWaiter = null;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore close errors
      }
      if (err) reject(err);
      else resolve(result);
    };

    const attachSocketListeners = (sock) => {
      sock.setTimeout(timeoutMs, () => finish(new Error('SMTP connection timed out.')));
      sock.on('error', (err) => finish(err));
      sock.on('close', () => {
        if (!settled) finish(new Error('SMTP connection closed before completing delivery.'));
      });
      sock.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        while (lineWaiter) {
          const idx = buffer.indexOf('\r\n');
          if (idx === -1) break;
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          // Multi-line SMTP responses have a hyphen after the 3-digit code (e.g. "250-...")
          if (/^\d{3}-/.test(line)) continue;
          const waiter = lineWaiter;
          lineWaiter = null;
          waiter(line);
        }
      });
    };

    const readResponse = () =>
      new Promise((res) => {
        // Check if a complete non-continuation line is already buffered
        while (true) {
          const idx = buffer.indexOf('\r\n');
          if (idx === -1) break;
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (/^\d{3}-/.test(line)) continue;
          return res(line);
        }
        lineWaiter = res;
      });

    const sendCommand = async (cmd, expectedPrefix) => {
      socket.write(`${cmd}\r\n`);
      const resp = await readResponse();
      if (!resp.startsWith(String(expectedPrefix))) {
        throw new Error(`SMTP error after "${cmd.split(' ')[0]}": ${resp}`);
      }
      return resp;
    };

    attachSocketListeners(socket);

    (async () => {
      const greeting = await readResponse();
      if (!greeting.startsWith('220')) {
        throw new Error(`Unexpected SMTP greeting: ${greeting}`);
      }

      await sendCommand('EHLO nihaya.local', '250');

      if (!cfg.smtpSecure && cfg.smtpPort !== 25) {
        await sendCommand('STARTTLS', '220');
        socket = await new Promise((res, rej) => {
          const upgraded = tls.connect(
            { socket, servername: cfg.smtpHost },
            () => res(upgraded)
          );
          upgraded.on('error', rej);
        });
        buffer = '';
        attachSocketListeners(socket);
        await sendCommand('EHLO nihaya.local', '250');
      }

      if (cfg.smtpUser && cfg.smtpPass) {
        const authToken = Buffer.from(`\0${cfg.smtpUser}\0${cfg.smtpPass}`, 'utf8').toString('base64');
        await sendCommand(`AUTH PLAIN ${authToken}`, '235');
      }

      const envelopeFrom = extractEmailAddress(cfg.from);
      const envelopeTo = extractEmailAddress(to);
      await sendCommand(`MAIL FROM:<${envelopeFrom}>`, '250');
      await sendCommand(`RCPT TO:<${envelopeTo}>`, '250');
      await sendCommand('DATA', '354');

      const mime = buildMimeMessage({ from: cfg.from, to, subject, text, html });
      socket.write(`${mime}\r\n.\r\n`);
      const dataResp = await readResponse();
      if (!dataResp.startsWith('250')) {
        throw new Error(`SMTP DATA rejected: ${dataResp}`);
      }

      try {
        await sendCommand('QUIT', '221');
      } catch {
        // ignore QUIT errors after message acceptance
      }

      finish(null, { delivered: true, mode: 'smtp' });
    })().catch((err) => finish(err));
  });
}

/** Sends a transactional email via Resend, SMTP, or development console fallback. */
async function sendMail({ to, subject, text, html }) {
  const cfg = getMailConfig();
  if (cfg.mode === 'resend') {
    return sendViaResend(cfg, { to, subject, text, html });
  }
  if (cfg.mode === 'smtp') {
    return sendViaSmtp(cfg, { to, subject, text, html });
  }

  console.log('\n================ [NIHAYA MAIL - CONSOLE PREVIEW] ================');
  console.log(`From   : ${cfg.from}`);
  console.log(`To     : ${to}`);
  console.log(`Subject: ${subject}`);
  console.log('-----------------------------------------------------------------');
  console.log(text);
  console.log('=================================================================\n');
  return { delivered: false, mode: 'console' };
}

function wrapEmailLayout(title, bodyHtml) {
  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f4f7f5;font-family:Inter,Arial,sans-serif;color:#12301f;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;border:1px solid #e2ebe5;overflow:hidden;">
      <div style="background:#0f6b36;padding:20px 24px;color:#ffffff;">
        <strong style="font-size:18px;letter-spacing:0.5px;">NIHAYA</strong>
        <div style="font-size:12px;opacity:0.9;margin-top:2px;">Cellphones, Laptops &amp; Accessories · Daet</div>
      </div>
      <div style="padding:24px;font-size:14px;line-height:1.6;">
        <h2 style="margin:0 0 12px;font-size:18px;color:#12301f;">${escapeHtml(title)}</h2>
        ${bodyHtml}
      </div>
      <div style="padding:14px 24px;background:#f8faf9;border-top:1px solid #e2ebe5;font-size:12px;color:#5c7366;">
        Dolor Hotel Bldg., Vinzons Ave, Daet, Camarines Norte · Open Daily 9:00 AM – 9:00 PM
      </div>
    </div>
  </body>
</html>`;
}

async function sendPasswordResetEmail({ to, fullName, resetUrl, expiresMinutes = 15 }) {
  const subject = 'Reset your NIHAYA Admin password';
  const greeting = fullName ? `Hi ${fullName},` : 'Hi,';
  const text = [
    greeting,
    '',
    'We received a request to reset your NIHAYA Admin password.',
    `Open the link below within ${expiresMinutes} minutes to set a new password:`,
    resetUrl,
    '',
    'If you did not request this, you can safely ignore this email.',
  ].join('\n');

  const html = wrapEmailLayout(
    'Reset your password',
    `
      <p>${escapeHtml(greeting)}</p>
      <p>We received a request to reset your NIHAYA Admin password. Click the button below within <strong>${expiresMinutes} minutes</strong> to choose a new password.</p>
      <p style="margin:22px 0;">
        <a href="${escapeHtml(resetUrl)}" style="display:inline-block;background:#0f6b36;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:8px;">Reset Password</a>
      </p>
      <p style="font-size:12px;color:#5c7366;word-break:break-all;">Or copy this link: ${escapeHtml(resetUrl)}</p>
      <p style="font-size:12px;color:#5c7366;">If you did not request a password reset, you can safely ignore this email.</p>
    `
  );

  return sendMail({ to, subject, text, html });
}

async function sendUsernameReminderEmail({ to, fullName, username, loginUrl }) {
  const subject = 'Your NIHAYA Admin username';
  const greeting = fullName ? `Hi ${fullName},` : 'Hi,';
  const text = [
    greeting,
    '',
    `Your NIHAYA Admin username is: ${username}`,
    `Log in here: ${loginUrl}`,
    '',
    'You can also log in using your registered email address.',
  ].join('\n');

  const html = wrapEmailLayout(
    'Your admin username',
    `
      <p>${escapeHtml(greeting)}</p>
      <p>Your NIHAYA Admin username is:</p>
      <p style="padding:12px 16px;background:#f4f7f5;border-radius:8px;font-size:16px;font-weight:700;color:#0f6b36;">${escapeHtml(username)}</p>
      <p style="margin:20px 0;">
        <a href="${escapeHtml(loginUrl)}" style="display:inline-block;background:#0f6b36;color:#ffffff;text-decoration:none;font-weight:600;padding:10px 20px;border-radius:8px;">Go to Admin Login</a>
      </p>
      <p style="font-size:12px;color:#5c7366;">You can also log in using your registered email address.</p>
    `
  );

  return sendMail({ to, subject, text, html });
}

async function sendOrderConfirmationEmail({ order, trackingUrl, statusApiUrl }) {
  const orderTrackUrl = trackingUrl || statusApiUrl || '';
  const subject = `Order #${order.id} received — NIHAYA`;
  const itemsText = (order.items || [])
    .map((i) => `- ${i.name} x ${i.qty} (${formatPeso(i.price * i.qty)})`)
    .join('\n');

  const text = [
    `Hi ${order.customerName},`,
    '',
    `Thank you for shopping with NIHAYA! We have received your order #${order.id}.`,
    '',
    'Order Summary:',
    itemsText,
    `Subtotal: ${formatPeso(order.subtotal)}`,
    `Shipping (LBC): ${formatPeso(order.shipping)}`,
    `Total: ${formatPeso(order.total)}`,
    '',
    `Payment Method: ${order.paymentMethod}`,
    `Payment Status: ${order.paymentStatus}`,
    `Order Status: ${order.status}`,
    orderTrackUrl ? `\nTrack your order: ${orderTrackUrl}` : '',
    '',
    'We will email you again once your payment is verified and your order is on its way.',
  ].join('\n');

  const itemsHtml = (order.items || [])
    .map(
      (i) =>
        `<tr>
          <td style="padding:6px 0;border-bottom:1px solid #eef3f0;">${escapeHtml(i.name)} &times; ${Number(i.qty) || 1}</td>
          <td style="padding:6px 0;border-bottom:1px solid #eef3f0;text-align:right;font-weight:600;">${escapeHtml(formatPeso(i.price * i.qty))}</td>
        </tr>`
    )
    .join('');

  const html = wrapEmailLayout(
    `Order #${order.id} received`,
    `
      <p>Hi ${escapeHtml(order.customerName)},</p>
      <p>Thank you for shopping with NIHAYA! We have received your order and will verify your QRPh payment shortly.</p>
      <table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:13.5px;">
        ${itemsHtml}
        <tr>
          <td style="padding:6px 0;color:#5c7366;">Subtotal</td>
          <td style="padding:6px 0;text-align:right;">${escapeHtml(formatPeso(order.subtotal))}</td>
        </tr>
        <tr>
          <td style="padding:6px 0;color:#5c7366;">Shipping (LBC)</td>
          <td style="padding:6px 0;text-align:right;">${escapeHtml(formatPeso(order.shipping))}</td>
        </tr>
        <tr>
          <td style="padding:8px 0;font-weight:700;font-size:15px;">Total</td>
          <td style="padding:8px 0;text-align:right;font-weight:700;font-size:15px;color:#0f6b36;">${escapeHtml(formatPeso(order.total))}</td>
        </tr>
      </table>
      <p style="font-size:13px;color:#5c7366;">
        <strong>Order Number:</strong> #${escapeHtml(order.id)}<br />
        <strong>Order Date:</strong> ${escapeHtml(order.date || new Date().toISOString().slice(0, 10))}<br />
        <strong>Order Status:</strong> ${escapeHtml(order.status)}<br />
        <strong>Payment:</strong> ${escapeHtml(order.paymentMethod)} (${escapeHtml(order.paymentStatus)})<br />
        <strong>Delivery Address:</strong> ${escapeHtml(order.address)}
      </p>
      ${
        orderTrackUrl
          ? `<p style="margin:20px 0;">
               <a href="${escapeHtml(orderTrackUrl)}" style="display:inline-block;background:#0f6b36;color:#ffffff;text-decoration:none;font-weight:600;padding:11px 22px;border-radius:8px;">Track Your Order</a>
             </p>
             <p style="font-size:12px;color:#5c7366;word-break:break-all;">Or copy this link: ${escapeHtml(orderTrackUrl)}</p>`
          : ''
      }
      <p>We will send another update as soon as your payment is verified and your order ships.</p>
    `
  );

  return sendMail({ to: order.email, subject, text, html });
}

async function sendAdminNewOrderEmail({ to, order, adminOrdersUrl }) {
  const subject = `New Order #${order.id} (${formatPeso(order.total)}) — NIHAYA Admin`;
  const itemsText = (order.items || [])
    .map((i) => `- ${i.name} x ${i.qty} (${formatPeso(i.price * i.qty)})`)
    .join('\n');

  const text = [
    `A new customer order has been placed on NIHAYA!`,
    '',
    `Order Number: #${order.id}`,
    `Customer: ${order.customerName}`,
    `Email: ${order.email}`,
    `Phone: ${order.phone || 'Not provided'}`,
    `Delivery Address: ${order.address || 'Not provided'}`,
    order.notes ? `Notes: ${order.notes}` : '',
    '',
    'Items:',
    itemsText,
    `Subtotal: ${formatPeso(order.subtotal)}`,
    `Shipping (LBC): ${formatPeso(order.shipping)}`,
    `Total: ${formatPeso(order.total)}`,
    '',
    `Payment Method: ${order.paymentMethod}`,
    `Payment Status: ${order.paymentStatus}`,
    adminOrdersUrl ? `\nReview in Admin Portal: ${adminOrdersUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const itemsHtml = (order.items || [])
    .map(
      (i) =>
        `<tr>
          <td style="padding:6px 0;border-bottom:1px solid #eef3f0;">${escapeHtml(i.name)} &times; ${Number(i.qty) || 1}</td>
          <td style="padding:6px 0;border-bottom:1px solid #eef3f0;text-align:right;font-weight:600;">${escapeHtml(formatPeso(i.price * i.qty))}</td>
        </tr>`
    )
    .join('');

  const html = wrapEmailLayout(
    `New Order #${order.id} received`,
    `
      <p>A new customer order was just placed in your NIHAYA store.</p>
      <table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:13.5px;">
        ${itemsHtml}
        <tr>
          <td style="padding:6px 0;color:#5c7366;">Subtotal</td>
          <td style="padding:6px 0;text-align:right;">${escapeHtml(formatPeso(order.subtotal))}</td>
        </tr>
        <tr>
          <td style="padding:6px 0;color:#5c7366;">Shipping (LBC)</td>
          <td style="padding:6px 0;text-align:right;">${escapeHtml(formatPeso(order.shipping))}</td>
        </tr>
        <tr>
          <td style="padding:8px 0;font-weight:700;font-size:15px;">Total</td>
          <td style="padding:8px 0;text-align:right;font-weight:700;font-size:15px;color:#0f6b36;">${escapeHtml(formatPeso(order.total))}</td>
        </tr>
      </table>
      <p style="font-size:13px;color:#5c7366;">
        <strong>Customer:</strong> ${escapeHtml(order.customerName)}<br />
        <strong>Email:</strong> ${escapeHtml(order.email)}<br />
        <strong>Mobile:</strong> ${escapeHtml(order.phone || 'Not provided')}<br />
        <strong>Delivery Address:</strong> ${escapeHtml(order.address || 'Not provided')}<br />
        <strong>Payment:</strong> ${escapeHtml(order.paymentMethod)} (${escapeHtml(order.paymentStatus)})
        ${order.notes ? `<br /><strong>Notes:</strong> ${escapeHtml(order.notes)}` : ''}
      </p>
      ${
        adminOrdersUrl
          ? `<p style="margin:20px 0;">
               <a href="${escapeHtml(adminOrdersUrl)}" style="display:inline-block;background:#0f6b36;color:#ffffff;text-decoration:none;font-weight:600;padding:10px 20px;border-radius:8px;">Open Order in Admin Panel</a>
             </p>`
          : ''
      }
    `
  );

  return sendMail({ to, subject, text, html });
}

async function sendPaymentVerifiedEmail({ order, trackingUrl = '' }) {
  const subject = `Payment verified for Order #${order.id} — NIHAYA`;
  const text = [
    `Hi ${order.customerName},`,
    '',
    `Good news! Your ${order.paymentMethod} payment of ${formatPeso(order.total)} for Order #${order.id} has been verified.`,
    `Current Order Status: ${order.status}`,
    trackingUrl ? `\nTrack your order: ${trackingUrl}` : '',
    '',
    'We are now preparing your items and will notify you once your order ships.',
  ].join('\n');

  const html = wrapEmailLayout(
    `Payment verified — Order #${order.id}`,
    `
      <p>Hi ${escapeHtml(order.customerName)},</p>
      <p>Good news! Your <strong>${escapeHtml(order.paymentMethod)}</strong> payment of <strong>${escapeHtml(formatPeso(order.total))}</strong> for Order <strong>#${escapeHtml(order.id)}</strong> has been verified.</p>
      <p style="padding:10px 14px;background:#edf7f1;border-radius:8px;color:#0f6b36;font-weight:600;">Payment Status: Paid</p>
      ${
        trackingUrl
          ? `<p style="margin:20px 0;">
               <a href="${escapeHtml(trackingUrl)}" style="display:inline-block;background:#0f6b36;color:#ffffff;text-decoration:none;font-weight:600;padding:10px 20px;border-radius:8px;">Track Your Order</a>
             </p>`
          : ''
      }
      <p>We are preparing your order and will notify you once it is on its way.</p>
    `
  );

  return sendMail({ to: order.email, subject, text, html });
}

async function sendOrderStatusUpdateEmail({ order, trackingUrl = '' }) {
  const statusMessages = {
    Processing: 'Your order is now being packed and prepared at our Daet store.',
    Shipped: 'Your order has been handed over for delivery and is on its way to you.',
    Delivered: 'Your order has been marked as delivered. Please keep your receipt and original box for our 3-day replacement and 1-month service warranty.',
    Cancelled: 'Your order has been cancelled. If you have any questions or need assistance, please contact our store.',
  };
  const detail = statusMessages[order.status] || `Your order status is now ${order.status}.`;
  const subject = `Order #${order.id} is now ${order.status} — NIHAYA`;

  const text = [
    `Hi ${order.customerName},`,
    '',
    `Your NIHAYA Order #${order.id} status has been updated to: ${order.status}`,
    detail,
    '',
    `Order Total: ${formatPeso(order.total)}`,
    trackingUrl ? `\nTrack your order: ${trackingUrl}` : '',
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  const html = wrapEmailLayout(
    `Order #${order.id} — ${order.status}`,
    `
      <p>Hi ${escapeHtml(order.customerName)},</p>
      <p>Your NIHAYA Order <strong>#${escapeHtml(order.id)}</strong> status has been updated:</p>
      <p style="padding:10px 14px;background:#f4f7f5;border-radius:8px;color:#12301f;font-weight:700;">Status: ${escapeHtml(order.status)}</p>
      <p>${escapeHtml(detail)}</p>
      ${
        trackingUrl
          ? `<p style="margin:20px 0;">
               <a href="${escapeHtml(trackingUrl)}" style="display:inline-block;background:#0f6b36;color:#ffffff;text-decoration:none;font-weight:600;padding:10px 20px;border-radius:8px;">View Live Order Status</a>
             </p>`
          : ''
      }
    `
  );

  return sendMail({ to: order.email, subject, text, html });
}

module.exports = {
  getMailConfig,
  getMailStatusSummary,
  sendMail,
  sendPasswordResetEmail,
  sendUsernameReminderEmail,
  sendOrderConfirmationEmail,
  sendAdminNewOrderEmail,
  sendPaymentVerifiedEmail,
  sendOrderStatusUpdateEmail,
};
