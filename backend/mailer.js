// ============================================================================
// FILE: backend/mailer.js
// WHAT IT DOES:
//   Sends all NIHAYA emails using either:
//     1. Resend HTTPS API (if RESEND_API_KEY is in backend/.env), OR
//     2. Direct SMTP server (if SMTP_HOST is in backend/.env), OR
//     3. Console Preview (prints the email to the terminal when neither is set).
//   Also builds the branded HTML + plain-text templates for password resets,
//   username reminders, order receipts, admin alerts, status updates, and replies.
//
// SEARCH TAGS:
//   [SEARCH: MAIL-CONFIG]     [SEARCH: MAIL-SMTP]        [SEARCH: MAIL-RESEND]
//   [SEARCH: EMAIL-ORDER]     [SEARCH: EMAIL-AUTH]       [SEARCH: EMAIL-INQUIRY]
// ============================================================================

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const tls = require('node:tls');

const UPLOADS_DIR = process.env.NIHAYA_UPLOADS_DIR || path.join(__dirname, 'uploads');
const MAX_INLINE_IMAGE_BYTES = 3 * 1024 * 1024;
const INLINE_IMAGE_MIMES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

// ----------------------------------------------------------------------------
// 1. SMALL FORMATTING & HEADER HELPERS
// ----------------------------------------------------------------------------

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

function isPickupOrder(order) {
  return String(order?.deliveryMethod || '').toLowerCase().includes('pickup');
}

function extractEmailAddress(headerValue) {
  const str = String(headerValue || '').trim();
  const angleMatch = str.match(/<([^<>\s]+@[^<>\s]+)>/);
  if (angleMatch) return angleMatch[1].trim();
  const bareMatch = str.match(/[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+/);
  return (bareMatch ? bareMatch[0] : str).trim();
}

// Strips line breaks from email headers to prevent SMTP header injection.
function sanitizeHeader(value) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim();
}

function formatAddressHeader(headerValue) {
  const clean = sanitizeHeader(headerValue);
  const email = extractEmailAddress(clean);
  if (!email) return clean;
  if (clean.includes(`<${email}>`)) return clean;
  const displayName = clean.replace(email, '').replace(/[<>"]/g, '').trim();
  return displayName ? `${displayName} <${email}>` : email;
}

// ----------------------------------------------------------------------------
// 2. MAIL TRANSPORT CONFIG (RESEND / SMTP / CONSOLE)
// ----------------------------------------------------------------------------

// [SEARCH: MAIL-CONFIG] Picks the mail delivery mode from environment variables.
function getMailConfig() {
  const from = (process.env.MAIL_FROM || 'NIHAYA Store <no-reply@nihaya.local>').trim();
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  const smtpHost = (process.env.SMTP_HOST || '').trim();
  const smtpPort = Number(process.env.SMTP_PORT) || 587;
  const smtpSecure = String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || smtpPort === 465;
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').trim();

  if (resendApiKey) return { mode: 'resend', from, resendApiKey };
  if (smtpHost) return { mode: 'smtp', from, smtpHost, smtpPort, smtpSecure, smtpUser, smtpPass };
  return { mode: 'console', from };
}

function getMailStatusSummary() {
  const cfg = getMailConfig();
  if (cfg.mode === 'resend') return `Resend API (${extractEmailAddress(cfg.from)})`;
  if (cfg.mode === 'smtp') return `SMTP (${cfg.smtpHost}:${cfg.smtpPort}, tls=${cfg.smtpSecure ? 'implicit' : 'starttls'})`;
  return 'Console preview (no SMTP/Resend configured)';
}

// [SEARCH: MAIL-RESEND] Sends an email via the Resend HTTPS API using Node's built-in fetch().
async function sendViaResend(cfg, { to, subject, text, html, attachments = [], replyTo = '', inReplyTo = '', references = '' }) {
  const payload = {
    from: cfg.from,
    to: Array.isArray(to) ? to : [to],
    subject,
    text,
    html,
  };
  if (replyTo) payload.reply_to = formatAddressHeader(replyTo);

  const extraHeaders = {};
  if (inReplyTo) extraHeaders['In-Reply-To'] = sanitizeHeader(inReplyTo);
  if (references) extraHeaders.References = sanitizeHeader(references);
  if (Object.keys(extraHeaders).length > 0) payload.headers = extraHeaders;

  if (attachments.length > 0) {
    payload.attachments = attachments.map((att) => ({
      filename: att.filename,
      content: att.base64,
      content_id: att.cid,
    }));
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Resend API error (${res.status}): ${errText.slice(0, 300)}`);
  }
  return { delivered: true, mode: 'resend' };
}

// Wraps base64 into 76-character lines as required by email MIME standards.
function wrapBase64(b64) {
  return String(b64 || '').replace(/.{1,76}/g, '$&\r\n').trim();
}

// Builds a standard MIME email message containing plain text, HTML, and optional inline product thumbnails.
function buildMimeMessage({ from, to, subject, text, html, attachments = [], replyTo = '', inReplyTo = '', references = '' }) {
  const token = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const altBoundary = `nihaya_alt_${token}`;
  const relBoundary = `nihaya_rel_${token}`;
  const domain = (extractEmailAddress(from).split('@')[1] || 'nihaya.local').replace(/[^a-z0-9.-]/gi, '');
  const messageId = `<${Date.now()}.${Math.random().toString(36).slice(2, 10)}@${domain}>`;
  const encodedSubject = `=?UTF-8?B?${Buffer.from(sanitizeHeader(subject), 'utf8').toString('base64')}?=`;
  const hasInline = attachments.length > 0;

  const headerLines = [
    `From: ${formatAddressHeader(from)}`,
    `To: ${formatAddressHeader(to)}`,
  ];
  if (replyTo) headerLines.push(`Reply-To: ${formatAddressHeader(replyTo)}`);
  if (inReplyTo) headerLines.push(`In-Reply-To: ${sanitizeHeader(inReplyTo)}`);
  if (references) headerLines.push(`References: ${sanitizeHeader(references)}`);
  headerLines.push(
    `Subject: ${encodedSubject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    hasInline
      ? `Content-Type: multipart/related; type="multipart/alternative"; boundary="${relBoundary}"`
      : `Content-Type: multipart/alternative; boundary="${altBoundary}"`
  );

  const altPart = [
    `--${altBoundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(String(text || ''), 'utf8').toString('base64')),
    `--${altBoundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(String(html || ''), 'utf8').toString('base64')),
    `--${altBoundary}--`,
  ].join('\r\n');

  let body = `${altPart}\r\n`;
  if (hasInline) {
    const inlineParts = attachments.map((att) =>
      [
        `--${relBoundary}`,
        `Content-Type: ${att.contentType}; name="${sanitizeHeader(att.filename)}"`,
        'Content-Transfer-Encoding: base64',
        `Content-ID: <${sanitizeHeader(att.cid)}>`,
        `Content-Disposition: inline; filename="${sanitizeHeader(att.filename)}"`,
        '',
        wrapBase64(att.base64),
      ].join('\r\n')
    );

    body = [
      `--${relBoundary}`,
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      '',
      altPart,
      ...inlineParts,
      `--${relBoundary}--`,
      '',
    ].join('\r\n');
  }

  // Dot-stuff lines starting with "." so SMTP does not end DATA early
  return `${headerLines.join('\r\n')}\r\n\r\n${body}`.replace(/\r\n\./g, '\r\n..');
}

// [SEARCH: MAIL-SMTP] Zero-dependency SMTP client using Node's built-in net/tls sockets.
// Conversation order: Server Greeting -> EHLO -> (optional STARTTLS + EHLO) -> AUTH PLAIN -> MAIL FROM -> RCPT TO -> DATA -> QUIT.
function sendViaSmtp(cfg, messageOptions) {
  return new Promise((resolve, reject) => {
    let socket = cfg.smtpSecure
      ? tls.connect({ host: cfg.smtpHost, port: cfg.smtpPort, servername: cfg.smtpHost })
      : net.connect({ host: cfg.smtpHost, port: cfg.smtpPort });

    let settled = false;
    let buffer = '';
    let lineWaiter = null;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      if (err) reject(err);
      else resolve(result);
    };

    const attachListeners = (sock) => {
      sock.setTimeout(15000, () => finish(new Error('SMTP connection timed out.')));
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
          if (/^\d{3}-/.test(line)) continue; // Multi-line SMTP reply; keep waiting for final line
          const wake = lineWaiter;
          lineWaiter = null;
          wake(line);
        }
      });
    };

    const readResponse = () =>
      new Promise((res) => {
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

    const sendCommand = async (cmd, expectedCode) => {
      socket.write(`${cmd}\r\n`);
      const resp = await readResponse();
      if (!resp.startsWith(String(expectedCode))) {
        throw new Error(`SMTP error after "${cmd.split(' ')[0]}": ${resp}`);
      }
      return resp;
    };

    attachListeners(socket);

    (async () => {
      const greeting = await readResponse();
      if (!greeting.startsWith('220')) throw new Error(`Unexpected SMTP greeting: ${greeting}`);

      await sendCommand('EHLO nihaya.local', '250');

      // Upgrade plain port 587 connections to encrypted TLS using STARTTLS
      if (!cfg.smtpSecure && cfg.smtpPort !== 25) {
        await sendCommand('STARTTLS', '220');
        socket = await new Promise((res, rej) => {
          const upgraded = tls.connect({ socket, servername: cfg.smtpHost }, () => res(upgraded));
          upgraded.on('error', rej);
        });
        buffer = '';
        attachListeners(socket);
        await sendCommand('EHLO nihaya.local', '250');
      }

      if (cfg.smtpUser && cfg.smtpPass) {
        const authToken = Buffer.from(`\0${cfg.smtpUser}\0${cfg.smtpPass}`, 'utf8').toString('base64');
        await sendCommand(`AUTH PLAIN ${authToken}`, '235');
      }

      await sendCommand(`MAIL FROM:<${extractEmailAddress(cfg.from)}>`, '250');
      await sendCommand(`RCPT TO:<${extractEmailAddress(messageOptions.to)}>`, '250');
      await sendCommand('DATA', '354');

      const mime = buildMimeMessage({ from: cfg.from, ...messageOptions });
      socket.write(`${mime}\r\n.\r\n`);

      const dataResp = await readResponse();
      if (!dataResp.startsWith('250')) throw new Error(`SMTP DATA rejected: ${dataResp}`);

      try { await sendCommand('QUIT', '221'); } catch {}
      finish(null, { delivered: true, mode: 'smtp' });
    })().catch((err) => finish(err));
  });
}

// [SEARCH: SEND-MAIL] Main entry point that routes an email to Resend, SMTP, or terminal preview.
async function sendMail(options) {
  const cfg = getMailConfig();
  if (cfg.mode === 'resend') return sendViaResend(cfg, options);
  if (cfg.mode === 'smtp') return sendViaSmtp(cfg, options);

  // Console fallback when running locally without SMTP/Resend credentials
  const attachments = options.attachments || [];
  console.log('\n================ [NIHAYA MAIL - CONSOLE PREVIEW] ================');
  console.log(`From    : ${cfg.from}`);
  console.log(`To      : ${options.to}`);
  if (options.replyTo) console.log(`Reply-To: ${options.replyTo}`);
  console.log(`Subject : ${options.subject}`);
  if (attachments.length > 0) {
    console.log(`Images  : ${attachments.map((a) => `${a.filename} (cid:${a.cid})`).join(', ')}`);
  }
  console.log('-----------------------------------------------------------------');
  console.log(options.text);
  console.log('=================================================================\n');
  return { delivered: false, mode: 'console' };
}

// ----------------------------------------------------------------------------
// 3. SHARED EMAIL LAYOUT & ORDER ITEM HELPERS
// ----------------------------------------------------------------------------

// Loads local /uploads/* product thumbnails as inline attachments so Gmail/Outlook display them.
function prepareOrderItemImages(items = []) {
  const attachments = [];
  const srcByImagePath = new Map();
  let counter = 0;

  for (const item of items || []) {
    const rawImg = String(item?.image || '').trim();
    if (!rawImg || srcByImagePath.has(rawImg)) continue;

    const match = rawImg.match(/^(?:https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)?\/?uploads\/([^/?#]+)$/i);
    if (match) {
      const safeFile = path.basename(match[1]);
      const contentType = INLINE_IMAGE_MIMES[path.extname(safeFile).toLowerCase()];
      if (!contentType) continue;

      const uploadsRoot = path.resolve(UPLOADS_DIR);
      const fullPath = path.resolve(uploadsRoot, safeFile);
      if (!fullPath.startsWith(uploadsRoot + path.sep)) continue;

      try {
        const stat = fs.statSync(fullPath);
        if (!stat.isFile() || stat.size === 0 || stat.size > MAX_INLINE_IMAGE_BYTES) continue;
        const cid = `nihaya-item-${counter++}@nihaya`;
        attachments.push({
          cid,
          filename: safeFile,
          contentType,
          base64: fs.readFileSync(fullPath).toString('base64'),
        });
        srcByImagePath.set(rawImg, `cid:${cid}`);
      } catch {
        // Missing image file is fine; fallback monogram box will render instead
      }
      continue;
    }

    if (/^https:\/\//i.test(rawImg)) {
      srcByImagePath.set(rawImg, rawImg);
    }
  }

  return { attachments, srcByImagePath };
}

function renderOrderItemsHtmlRows(items = [], srcByImagePath = new Map()) {
  return (items || [])
    .map((item) => {
      const name = String(item?.name || 'Product');
      const color = String(item?.color || '').trim();
      const displayName = color ? `${name} (${color})` : name;
      const qty = Math.max(1, Number(item?.qty ?? item?.quantity) || 1);
      const price = Number(item?.price) || 0;
      const imgSrc = srcByImagePath.get(String(item?.image || '').trim()) || '';
      const initial = (name[0] || 'P').toUpperCase();

      const thumbHtml = imgSrc
        ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(name)}" width="56" height="56" style="display:block;width:56px;height:56px;object-fit:cover;border-radius:8px;border:1px solid #e2ebe5;background:#f4f7f5;" />`
        : `<div style="width:56px;height:56px;line-height:56px;text-align:center;border-radius:8px;background:#edf7f1;color:#0f6b36;font-weight:700;font-size:18px;border:1px solid #d5e8dc;">${escapeHtml(initial)}</div>`;

      return `
        <tr>
          <td style="padding:10px 12px 10px 0;border-bottom:1px solid #eef3f0;width:56px;vertical-align:middle;">${thumbHtml}</td>
          <td style="padding:10px 8px 10px 0;border-bottom:1px solid #eef3f0;vertical-align:middle;">
            <div style="font-weight:600;color:#12301f;font-size:14px;">${escapeHtml(displayName)}</div>
            <div style="font-size:12px;color:#5c7366;margin-top:2px;">Qty: ${qty} &times; ${escapeHtml(formatPeso(price))}</div>
          </td>
          <td style="padding:10px 0;border-bottom:1px solid #eef3f0;text-align:right;font-weight:600;color:#0f6b36;white-space:nowrap;vertical-align:middle;">
            ${escapeHtml(formatPeso(price * qty))}
          </td>
        </tr>`;
    })
    .join('');
}

// Shared HTML totals rows (Subtotal, optional Discount, Shipping, Grand Total) for order emails.
function renderOrderTotalsHtml(order, shippingRowLabel, shippingDisplay) {
  const discountRow =
    Number(order.discount) > 0
      ? `<tr>
           <td colspan="2" style="padding:4px 0;color:#0f6b36;">Discount${order.promoCode ? ` (${escapeHtml(order.promoCode)})` : ''}</td>
           <td style="padding:4px 0;text-align:right;color:#0f6b36;font-weight:600;">-${escapeHtml(formatPeso(order.discount))}</td>
         </tr>`
      : '';

  return `
    <tr>
      <td colspan="2" style="padding:8px 0 4px;color:#5c7366;">Subtotal</td>
      <td style="padding:8px 0 4px;text-align:right;">${escapeHtml(formatPeso(order.subtotal))}</td>
    </tr>
    ${discountRow}
    <tr>
      <td colspan="2" style="padding:4px 0;color:#5c7366;">${escapeHtml(shippingRowLabel)}</td>
      <td style="padding:4px 0;text-align:right;">${escapeHtml(shippingDisplay)}</td>
    </tr>
    <tr>
      <td colspan="2" style="padding:8px 0;font-weight:700;font-size:15px;">Total</td>
      <td style="padding:8px 0;text-align:right;font-weight:700;font-size:15px;color:#0f6b36;">${escapeHtml(formatPeso(order.total))}</td>
    </tr>`;
}

// Wraps every email inside NIHAYA's green header + white card + store footer.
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

function renderActionButton(url, label, showCopyLink = true) {
  if (!url) return '';
  return `
    <p style="margin:20px 0;">
      <a href="${escapeHtml(url)}" style="display:inline-block;background:#0f6b36;color:#ffffff;text-decoration:none;font-weight:600;padding:11px 22px;border-radius:8px;">${escapeHtml(label)}</a>
    </p>
    ${showCopyLink ? `<p style="font-size:12px;color:#5c7366;word-break:break-all;">Or copy this link: ${escapeHtml(url)}</p>` : ''}`;
}

// ----------------------------------------------------------------------------
// 4. EMAIL TEMPLATES (AUTH, ORDERS, INQUIRIES)
// ----------------------------------------------------------------------------

// [SEARCH: EMAIL-AUTH] Sends a 15-minute password reset link to an admin.
async function sendPasswordResetEmail({ to, fullName, resetUrl, expiresMinutes = 15 }) {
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
      ${renderActionButton(resetUrl, 'Reset Password')}
      <p style="font-size:12px;color:#5c7366;">If you did not request a password reset, you can safely ignore this email.</p>
    `
  );

  return sendMail({ to, subject: 'Reset your NIHAYA Admin password', text, html });
}

// [SEARCH: EMAIL-AUTH] Sends an admin their registered login username.
async function sendUsernameReminderEmail({ to, fullName, username, loginUrl }) {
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
      ${renderActionButton(loginUrl, 'Go to Admin Login', false)}
      <p style="font-size:12px;color:#5c7366;">You can also log in using your registered email address.</p>
    `
  );

  return sendMail({ to, subject: 'Your NIHAYA Admin username', text, html });
}

// [SEARCH: EMAIL-ORDER] Sends the customer their order receipt and private live tracking link.
async function sendOrderConfirmationEmail({ order, trackingUrl, statusApiUrl }) {
  const orderTrackUrl = trackingUrl || statusApiUrl || '';
  const pickup = isPickupOrder(order);
  const deliveryLabel = order.deliveryMethod || 'Delivery (LBC)';
  const shippingRowLabel = pickup ? deliveryLabel : `Shipping (${deliveryLabel})`;
  const shippingDisplay = Number(order.shipping) === 0 ? 'Free' : formatPeso(order.shipping);
  const addressLabel = pickup ? 'Pickup Location' : 'Delivery Address';

  const itemsText = (order.items || [])
    .map((i) => `- ${i.name}${i.color ? ` (${i.color})` : ''} x ${i.qty} (${formatPeso(i.price * i.qty)})`)
    .join('\n');

  const text = [
    `Hi ${order.customerName},`,
    '',
    `Thank you for shopping with NIHAYA! We have received your order #${order.id}.`,
    '',
    'Order Summary:',
    itemsText,
    `Subtotal: ${formatPeso(order.subtotal)}`,
    Number(order.discount) > 0 ? `Discount${order.promoCode ? ` (${order.promoCode})` : ''}: -${formatPeso(order.discount)}` : null,
    `${shippingRowLabel}: ${shippingDisplay}`,
    `Total: ${formatPeso(order.total)}`,
    '',
    `Fulfillment: ${deliveryLabel}`,
    `${addressLabel}: ${order.address}`,
    `Payment Method: ${order.paymentMethod}`,
    `Payment Status: ${order.paymentStatus}`,
    `Order Status: ${order.status}`,
    orderTrackUrl ? `\nTrack your order: ${orderTrackUrl}` : null,
    '',
    pickup
      ? 'We will email you again once your payment is verified and your order is ready for pickup at our Daet store.'
      : 'We will email you again once your payment is verified and your order is on its way.',
  ]
    .filter((line) => line !== null)
    .join('\n');

  const { attachments, srcByImagePath } = prepareOrderItemImages(order.items);
  const itemsHtml = renderOrderItemsHtmlRows(order.items, srcByImagePath);

  const html = wrapEmailLayout(
    `Order #${order.id} received`,
    `
      <p>Hi ${escapeHtml(order.customerName)},</p>
      <p>Thank you for shopping with NIHAYA! We have received your order and will verify your QRPh payment shortly.</p>
      <table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:13.5px;">
        ${itemsHtml}
        ${renderOrderTotalsHtml(order, shippingRowLabel, shippingDisplay)}
      </table>
      <p style="font-size:13px;color:#5c7366;">
        <strong>Order Number:</strong> #${escapeHtml(order.id)}<br />
        <strong>Order Date:</strong> ${escapeHtml(order.date || new Date().toISOString().slice(0, 10))}<br />
        <strong>Order Status:</strong> ${escapeHtml(order.status)}<br />
        <strong>Fulfillment:</strong> ${escapeHtml(deliveryLabel)}<br />
        <strong>Payment:</strong> ${escapeHtml(order.paymentMethod)} (${escapeHtml(order.paymentStatus)})<br />
        <strong>${escapeHtml(addressLabel)}:</strong> ${escapeHtml(order.address)}
      </p>
      ${renderActionButton(orderTrackUrl, 'Track Your Order')}
      <p>${
        pickup
          ? 'We will send another update as soon as your payment is verified and your order is ready for pickup.'
          : 'We will send another update as soon as your payment is verified and your order ships.'
      }</p>
    `
  );

  return sendMail({ to: order.email, subject: `Order #${order.id} received — NIHAYA`, text, html, attachments });
}

// [SEARCH: EMAIL-ORDER] Alerts the store admin whenever a new order is submitted.
async function sendAdminNewOrderEmail({ to, order, adminOrdersUrl }) {
  const pickup = isPickupOrder(order);
  const deliveryLabel = order.deliveryMethod || 'Delivery (LBC)';
  const shippingRowLabel = pickup ? deliveryLabel : `Shipping (${deliveryLabel})`;
  const shippingDisplay = Number(order.shipping) === 0 ? 'Free' : formatPeso(order.shipping);
  const addressLabel = pickup ? 'Pickup Location' : 'Delivery Address';

  const itemsText = (order.items || [])
    .map((i) => `- ${i.name}${i.color ? ` (${i.color})` : ''} x ${i.qty} (${formatPeso(i.price * i.qty)})`)
    .join('\n');

  const text = [
    'A new customer order has been placed on NIHAYA!',
    '',
    `Order Number: #${order.id}`,
    `Customer: ${order.customerName}`,
    `Email: ${order.email}`,
    `Phone: ${order.phone || 'Not provided'}`,
    `Fulfillment: ${deliveryLabel}`,
    `${addressLabel}: ${order.address || 'Not provided'}`,
    order.notes ? `Notes: ${order.notes}` : null,
    '',
    'Items:',
    itemsText,
    `Subtotal: ${formatPeso(order.subtotal)}`,
    Number(order.discount) > 0 ? `Discount${order.promoCode ? ` (${order.promoCode})` : ''}: -${formatPeso(order.discount)}` : null,
    `${shippingRowLabel}: ${shippingDisplay}`,
    `Total: ${formatPeso(order.total)}`,
    '',
    `Payment Method: ${order.paymentMethod}`,
    `Payment Status: ${order.paymentStatus}`,
    adminOrdersUrl ? `\nReview in Admin Portal: ${adminOrdersUrl}` : null,
  ]
    .filter((line) => line !== null)
    .join('\n');

  const { attachments, srcByImagePath } = prepareOrderItemImages(order.items);
  const itemsHtml = renderOrderItemsHtmlRows(order.items, srcByImagePath);

  const html = wrapEmailLayout(
    `New Order #${order.id} received`,
    `
      <p>A new customer order was just placed in your NIHAYA store.</p>
      <table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:13.5px;">
        ${itemsHtml}
        ${renderOrderTotalsHtml(order, shippingRowLabel, shippingDisplay)}
      </table>
      <p style="font-size:13px;color:#5c7366;">
        <strong>Customer:</strong> ${escapeHtml(order.customerName)}<br />
        <strong>Email:</strong> ${escapeHtml(order.email)}<br />
        <strong>Mobile:</strong> ${escapeHtml(order.phone || 'Not provided')}<br />
        <strong>Fulfillment:</strong> ${escapeHtml(deliveryLabel)}<br />
        <strong>${escapeHtml(addressLabel)}:</strong> ${escapeHtml(order.address || 'Not provided')}<br />
        <strong>Payment:</strong> ${escapeHtml(order.paymentMethod)} (${escapeHtml(order.paymentStatus)})
        ${order.notes ? `<br /><strong>Notes:</strong> ${escapeHtml(order.notes)}` : ''}
      </p>
      ${renderActionButton(adminOrdersUrl, 'Open Order in Admin Panel', false)}
    `
  );

  return sendMail({
    to,
    subject: `New Order #${order.id} (${formatPeso(order.total)}) — NIHAYA Admin`,
    text,
    html,
    attachments,
  });
}

// [SEARCH: EMAIL-ORDER] Notifies the customer when admin marks their QRPh payment as Paid.
async function sendPaymentVerifiedEmail({ order, trackingUrl = '' }) {
  const pickup = isPickupOrder(order);
  const text = [
    `Hi ${order.customerName},`,
    '',
    `Good news! Your ${order.paymentMethod} payment of ${formatPeso(order.total)} for Order #${order.id} has been verified.`,
    `Current Order Status: ${order.status}`,
    trackingUrl ? `\nTrack your order: ${trackingUrl}` : '',
    '',
    pickup
      ? 'We are now preparing your items for pickup at our Daet store and will notify you once ready.'
      : 'We are now preparing your items and will notify you once your order ships.',
  ].join('\n');

  const { attachments, srcByImagePath } = prepareOrderItemImages(order.items);
  const itemsHtml = renderOrderItemsHtmlRows(order.items, srcByImagePath);

  const html = wrapEmailLayout(
    `Payment verified — Order #${order.id}`,
    `
      <p>Hi ${escapeHtml(order.customerName)},</p>
      <p>Good news! Your <strong>${escapeHtml(order.paymentMethod)}</strong> payment of <strong>${escapeHtml(formatPeso(order.total))}</strong> for Order <strong>#${escapeHtml(order.id)}</strong> has been verified.</p>
      <p style="padding:10px 14px;background:#edf7f1;border-radius:8px;color:#0f6b36;font-weight:600;">Payment Status: Paid</p>
      ${itemsHtml ? `<table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:13.5px;">${itemsHtml}</table>` : ''}
      ${renderActionButton(trackingUrl, 'Track Your Order')}
      <p>${
        pickup
          ? 'We are preparing your order for store pickup and will notify you as soon as it is ready.'
          : 'We are preparing your order and will notify you once it is on its way.'
      }</p>
    `
  );

  return sendMail({
    to: order.email,
    subject: `Payment verified for Order #${order.id} — NIHAYA`,
    text,
    html,
    attachments,
  });
}

// [SEARCH: EMAIL-ORDER] Notifies the customer when their order status changes (includes LBC tracking number if set).
async function sendOrderStatusUpdateEmail({ order, trackingUrl = '' }) {
  const pickup = isPickupOrder(order);
  const statusMessages = {
    Processing: pickup
      ? 'Your order is now being prepared for pickup at our Daet store.'
      : 'Your order is now being packed and prepared at our Daet store.',
    Shipped: pickup
      ? 'Your order is ready for pickup at our Daet store (Dolor Hotel Bldg., Vinzons Ave, Daet).'
      : 'Your order has been handed over for delivery and is on its way to you.',
    'Ready to Pickup':
      'Your order is ready for pickup at our Daet store (Dolor Hotel Bldg., Vinzons Ave, Daet). Please bring your order number when claiming your items.',
    Completed:
      'Your order has been picked up and completed. Please keep your receipt and original box for our 3-day replacement and 1-month service warranty.',
    Delivered: pickup
      ? 'Your order has been picked up. Please keep your receipt and original box for our 3-day replacement and 1-month service warranty.'
      : 'Your order has been marked as delivered. Please keep your receipt and original box for our 3-day replacement and 1-month service warranty.',
    Cancelled: 'Your order has been cancelled. If you have any questions or need assistance, please contact our store.',
  };

  const detail = statusMessages[order.status] || `Your order status is now ${order.status}.`;
  const trackingNo = String(order.trackingNumber || '').trim();

  const text = [
    `Hi ${order.customerName},`,
    '',
    `Your NIHAYA Order #${order.id} status has been updated to: ${order.status}`,
    detail,
    trackingNo && !pickup ? `\nLBC Tracking Number: ${trackingNo}` : '',
    '',
    `Order Total: ${formatPeso(order.total)}`,
    trackingUrl ? `\nTrack your order: ${trackingUrl}` : '',
  ].join('\n');

  const { attachments, srcByImagePath } = prepareOrderItemImages(order.items);
  const itemsHtml = renderOrderItemsHtmlRows(order.items, srcByImagePath);

  const trackingBoxHtml =
    trackingNo && !pickup
      ? `<div style="margin:14px 0;padding:12px 14px;background:#edf7f1;border:1px solid #cce7d6;border-radius:8px;font-size:13.5px;color:#12301f;">
           <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#0f6b36;">LBC Delivery Tracking</div>
           <div style="margin-top:4px;"><strong>LBC Tracking #:</strong> ${escapeHtml(trackingNo)}</div>
         </div>`
      : '';

  const html = wrapEmailLayout(
    `Order #${order.id} — ${order.status}`,
    `
      <p>Hi ${escapeHtml(order.customerName)},</p>
      <p>Your NIHAYA Order <strong>#${escapeHtml(order.id)}</strong> status has been updated:</p>
      <p style="padding:10px 14px;background:#f4f7f5;border-radius:8px;color:#12301f;font-weight:700;">Status: ${escapeHtml(order.status)}</p>
      <p>${escapeHtml(detail)}</p>
      ${trackingBoxHtml}
      ${itemsHtml ? `<table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:13.5px;">${itemsHtml}</table>` : ''}
      ${renderActionButton(trackingUrl, 'View Live Order Status')}
    `
  );

  return sendMail({
    to: order.email,
    subject: `Order #${order.id} is now ${order.status} — NIHAYA`,
    text,
    html,
    attachments,
  });
}

// [SEARCH: EMAIL-INQUIRY] Sends an admin's reply to a customer's Contact Us message.
async function sendInquiryReplyEmail({ inquiry, subject, replyMessage, adminName = '', replyTo = '' }) {
  const cfg = getMailConfig();
  const safeSubject = sanitizeHeader(subject) || `Re: Your inquiry to NIHAYA (#${inquiry.id})`;
  const finalSubject = /^re:/i.test(safeSubject) ? safeSubject : `Re: ${safeSubject}`;
  const cleanReply = String(replyMessage || '').trim();
  const originalMsg = String(inquiry.message || '').trim();
  const senderLabel = adminName ? `${adminName} — NIHAYA Support` : 'NIHAYA Support Team';

  const text = [
    `Hi ${inquiry.name || 'there'},`,
    '',
    cleanReply,
    '',
    'Best regards,',
    senderLabel,
    '',
    '---',
    `Original Inquiry (#${inquiry.id}${inquiry.date ? `, ${inquiry.date}` : ''}):`,
    originalMsg,
  ].join('\n');

  const htmlReply = escapeHtml(cleanReply).replace(/\r?\n/g, '<br />');
  const htmlOriginal = escapeHtml(originalMsg).replace(/\r?\n/g, '<br />');

  const quotedHtml = originalMsg
    ? `<div style="margin-top:22px;padding:12px 14px;background:#f4f7f5;border-left:3px solid #0f6b36;border-radius:6px;font-size:12.5px;color:#5c7366;">
         <div style="font-weight:600;color:#12301f;margin-bottom:6px;">Your original inquiry (#${escapeHtml(inquiry.id)}${inquiry.date ? ` &middot; ${escapeHtml(inquiry.date)}` : ''})</div>
         <div>${htmlOriginal}</div>
       </div>`
    : '';

  const html = wrapEmailLayout(
    finalSubject,
    `
      <p>Hi ${escapeHtml(inquiry.name || 'there')},</p>
      <div style="margin:14px 0;color:#12301f;font-size:14px;line-height:1.65;">${htmlReply}</div>
      <p style="margin-top:20px;color:#12301f;">Best regards,<br /><strong>${escapeHtml(senderLabel)}</strong></p>
      ${quotedHtml}
    `
  );

  return sendMail({
    to: inquiry.email,
    subject: finalSubject,
    text,
    html,
    replyTo: replyTo || extractEmailAddress(cfg.from),
  });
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
  sendInquiryReplyEmail,
};
