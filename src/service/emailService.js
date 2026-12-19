import config from "../config/index.js";
import { AppError } from "../utils/commonFun.js";
import logger from "../utils/logger.js";

const BRAND = "Printigo";

function normalizeZeptoEndpoint(rawUrl) {
  const clean = String(rawUrl || "api.zeptomail.in/").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return `https://${clean}/v1.1/email`;
}

function escapeHtml(text = "") {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const TEMPLATES = {
  verify: {
    subject: (otp) => `${otp} is your ${BRAND} verification code`,
    heading: `Verify your ${BRAND} account`,
    body: "use the 6-digit code below to verify your email address.",
  },
  reset: {
    subject: (otp) => `${otp} is your ${BRAND} password reset code`,
    heading: `Reset your ${BRAND} password`,
    body: "use the 6-digit code below to reset your password.",
  },
};

/**
 * Sends an OTP email through ZeptoMail. Without ZEPTO_API_KEY (dev), the OTP is
 * logged instead of sent (never in production logs).
 */
export async function sendOtpEmail({ toEmail, toName, otp, purpose = "verify" }) {
  const tpl = TEMPLATES[purpose] || TEMPLATES.verify;

  if (!config.zepto.apiKey) {
    if (config.isProduction) {
      logger.warn(`ZEPTO_API_KEY not set — ${purpose} OTP email to ${toEmail} was not sent`);
    } else {
      logger.warn(`ZEPTO_API_KEY not set — ${purpose} OTP for ${toEmail}: ${otp}`);
    }
    return;
  }

  const safeName = escapeHtml(toName || "there");
  const res = await fetch(normalizeZeptoEndpoint(config.zepto.url), {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: config.zepto.apiKey,
    },
    body: JSON.stringify({
      from: { address: config.zepto.fromEmail, name: config.zepto.fromName || BRAND },
      to: [{ email_address: { address: toEmail, name: toName || toEmail } }],
      subject: tpl.subject(otp),
      htmlbody: `
        <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
          <h2 style="margin: 0 0 8px; color: #0f172a;">${tpl.heading}</h2>
          <p style="margin: 0 0 20px; color: #475569; font-size: 14px;">
            Hi ${safeName}, ${tpl.body} This code expires in 10 minutes.
          </p>
          <div style="background: #f1f5f9; border-radius: 8px; padding: 16px; text-align: center; font-size: 28px; font-weight: 700; letter-spacing: 6px; color: #1976d2;">
            ${otp}
          </div>
          <p style="margin: 20px 0 0; color: #94a3b8; font-size: 12px;">
            If you didn't request this, you can safely ignore this email. — Team ${BRAND}
          </p>
        </div>
      `,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    logger.error("ZeptoMail error:", errText);
    throw new AppError(502, "EMAIL_SEND_FAILED", "Could not send the OTP email. Please try again.");
  }
}
