import { signRs256Jwt } from './crypto.mjs';

const JENGABIZ_EMAIL_LOGO_URL = 'https://jengabiz.mftechnologies.org/assets/jengabiz_mark.png';

let cachedToken = null;
let cachedTokenExpiresAt = 0;

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function buildOtpEmail({ otp, purpose = 'account_verification', logoUrl = JENGABIZ_EMAIL_LOGO_URL }) {
  const isPasswordReset = purpose === 'password_reset';
  const safeCode = escapeHtml(otp);
  const safeLogoUrl = escapeHtml(logoUrl);
  const subject = isPasswordReset ? 'Reset your JengaBiz password' : 'Your JengaBiz verification code';
  const heading = isPasswordReset ? 'Reset your password' : 'Verify your email';
  const intro = isPasswordReset
    ? 'Use this one-time verification code to reset your JengaBiz password:'
    : 'Use this code to continue setting up your JengaBiz account:';
  const text = isPasswordReset
    ? `Your JengaBiz password reset code is ${otp}. It expires in 10 minutes. If you did not request a password reset, you can ignore this email.`
    : `Your JengaBiz verification code is ${otp}. It expires in 10 minutes. If you did not request this code, you can ignore this email.`;
  const html = `<div style="margin:0;padding:24px 12px;background-color:#f6f7fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#17162a;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:520px;margin:0 auto;background-color:#ffffff;border:1px solid #e4e6f0;border-radius:16px;overflow:hidden;">
    <tr>
      <td style="padding:24px 28px 16px;border-bottom:1px solid #f1f3f9;">
        <table role="presentation" cellpadding="0" cellspacing="0">
          <tr>
            <td style="vertical-align:middle;padding-right:10px;"><img src="${safeLogoUrl}" alt="JengaBiz" width="36" height="36" style="display:block;width:36px;height:36px;border:0;border-radius:8px;" /></td>
            <td style="vertical-align:middle;font-size:18px;font-weight:800;color:#17162a;letter-spacing:-0.2px;">JengaBiz</td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:24px 28px 28px;">
        <h1 style="margin:0 0 10px;font-size:22px;line-height:1.3;font-weight:800;color:#17162a;">${escapeHtml(heading)}</h1>
        <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#4d4b60;">${escapeHtml(intro)}</p>
        <div style="margin:0 0 20px;padding:16px 20px;background-color:#f5f7ff;border:1px solid #d6e2ff;border-radius:12px;text-align:center;">
          <span style="font-size:32px;font-weight:800;letter-spacing:8px;color:#1e6bff;font-family:'Courier New',Courier,monospace;">${safeCode}</span>
        </div>
        <p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#777487;">This code expires in <strong>10 minutes</strong>.</p>
        <p style="margin:0;font-size:12px;line-height:1.5;color:#777487;">If you did not request this code, you can safely ignore this email.</p>
      </td>
    </tr>
    <tr><td style="padding:14px 28px;background-color:#fafbfe;border-top:1px solid #f1f3f9;font-size:11px;color:#777487;">JengaBiz · MF Technologies</td></tr>
  </table>
</div>`;
  return { subject, text, html };
}

export function buildCampaignEmail({
  subject,
  message,
  recipientName = '',
  shopName = '',
  logoUrl = JENGABIZ_EMAIL_LOGO_URL,
}) {
  const safeSubject = escapeHtml(subject);
  const safeName = escapeHtml(recipientName || shopName || 'JengaBiz Merchant');
  const safeShop = shopName ? ` (${escapeHtml(shopName)})` : '';
  const paragraphs = message
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#27243a;">${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`)
    .join('');
  const text = `Hello ${recipientName || shopName || 'Merchant'},\n\n${message}\n\n— JengaBiz · MF Technologies`;
  const html = `<div style="margin:0;padding:24px 12px;background-color:#f4f7fc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#17162a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background-color:#ffffff;border:1px solid #e6ebf5;border-radius:16px;overflow:hidden;">
    <tr>
      <td style="padding:20px 28px;border-bottom:1px solid #f1f3f9;background-color:#ffffff;">
        <table role="presentation" cellspacing="0" cellpadding="0">
          <tr>
            <td style="vertical-align:middle;padding-right:10px;"><img src="${escapeHtml(logoUrl)}" width="28" height="28" alt="JengaBiz" style="display:block;border-radius:6px;" /></td>
            <td style="vertical-align:middle;font-size:16px;font-weight:700;color:#17162a;letter-spacing:-0.2px;">JengaBiz</td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:26px 28px;">
        <h1 style="margin:0 0 14px;font-size:19px;line-height:1.3;font-weight:700;color:#17162a;">${safeSubject}</h1>
        <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#4a475f;">Hi <strong>${safeName}</strong>${safeShop},</p>
        ${paragraphs}
        <p style="margin:18px 0 0;font-size:12px;line-height:1.5;color:#777487;">You are receiving this because marketing updates are enabled in your JengaBiz profile.</p>
      </td>
    </tr>
    <tr><td style="padding:14px 28px;background-color:#fafbfe;border-top:1px solid #f1f3f9;font-size:11px;color:#777487;">JengaBiz · MF Technologies · https://jengabiz.mftechnologies.org</td></tr>
  </table>
</div>`;
  return { subject, text, html };
}

export async function sendResendMessage({ apiKey, fromEmail, to, subject, text, html }) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ from: fromEmail, to: [to], subject, text, html }),
    signal: AbortSignal.timeout(10000),
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Email delivery failed (${res.status}).`);
  }
}

export function parseFirebaseServiceAccount(env) {
  const raw = env?.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed?.client_email || !parsed?.private_key || !parsed?.project_id) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isFcmUnregisteredError(error) {
  const details = error?.response?.error?.details;
  if (Array.isArray(details)) {
    return details.some((detail) => detail?.errorCode === 'UNREGISTERED');
  }
  const msg = String(error?.response?.error?.message || error?.message || '').toUpperCase();
  return msg.includes('UNREGISTERED') || msg.includes('NOT FOUND');
}

async function getFirebaseAccessToken(serviceAccount) {
  if (cachedToken && cachedTokenExpiresAt > Date.now() + 60_000) {
    return cachedToken;
  }
  const assertion = signRs256Jwt(
    serviceAccount,
    'https://www.googleapis.com/auth/firebase.messaging',
  );
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || typeof data?.access_token !== 'string') {
    const err = new Error('Firebase OAuth failed.');
    err.statusCode = res.status;
    err.response = data;
    throw err;
  }
  cachedToken = data.access_token;
  cachedTokenExpiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
  return cachedToken;
}

export async function sendFirebasePush(env, deviceToken, notification) {
  const sa = parseFirebaseServiceAccount(env);
  if (!sa) return false;
  const token = await getFirebaseAccessToken(sa);
  const res = await fetch(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          token: deviceToken,
          notification: { title: notification.title, body: notification.body },
          data: notification.data,
          android: { priority: 'HIGH' },
        },
      }),
      signal: AbortSignal.timeout(10000),
    },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error('Firebase push request failed.');
    err.statusCode = res.status;
    err.response = data;
    throw err;
  }
  return true;
}

export async function probeFirebaseDevice(env, deviceToken) {
  const sa = parseFirebaseServiceAccount(env);
  if (!sa) return 'error';
  try {
    const token = await getFirebaseAccessToken(sa);
    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token: deviceToken,
            data: { type: 'install_probe' },
            android: { priority: 'NORMAL' },
          },
        }),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (res.ok) return 'installed';
    const data = await res.json().catch(() => ({}));
    if (isFcmUnregisteredError({ response: data })) return 'uninstalled';
    return 'error';
  } catch (error) {
    if (isFcmUnregisteredError(error)) return 'uninstalled';
    return 'error';
  }
}
