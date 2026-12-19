import crypto from "crypto";
import { OAuth2Client } from "google-auth-library";
import config from "../config/index.js";
import { User, ShopProfile } from "../models/index.js";
import { AppError } from "../utils/commonFun.js";
import { hashPassword, comparePassword } from "../utils/passwordCheck.js";
import { signToken } from "../utils/encrypt.js";
import { pick, t } from "../utils/validate.js";
import { sendOtpEmail } from "./emailService.js";
import { ensureLicense } from "./licenseService.js";
import { wipeAccountData } from "./accountService.js";

const googleClient = new OAuth2Client();
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_GAP_MS = 60 * 1000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const emailRule = () => t.str(254, { required: true, lower: true, pattern: EMAIL });
const passwordRule = () => t.str(128, { required: true, min: 6, trim: false });
const otpRule = () => t.str(6, { required: true, pattern: /^\d{6}$/ });

function sanitizeUser(user) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    avatar: user.avatar || "",
    role: user.role,
    isVerified: user.isVerified !== false,
  };
}

function issueToken(user) {
  return signToken({ userId: String(user._id), email: user.email, iatMs: Date.now() });
}

function generateOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

function sameOtp(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function assertActive(user) {
  if (user.isActive === false) throw new AppError(403, "ACCOUNT_DISABLED", "This account has been disabled");
}

async function issueAndSendOtp(user, purpose = "verify") {
  const otp = generateOtp();
  const expires = new Date(Date.now() + OTP_TTL_MS);
  const set = purpose === "reset" ? { resetOtpCode: otp, resetOtpExpiresAt: expires } : { otpCode: otp, otpExpiresAt: expires };
  await User.updateOne({ _id: user._id }, { $set: set });
  await sendOtpEmail({ toEmail: user.email, toName: user.name, otp, purpose });
}

/** Rejects resend if the current OTP was issued < 60s ago. */
function assertResendGap(expiresAt) {
  if (expiresAt && new Date(expiresAt).getTime() - Date.now() > OTP_TTL_MS - OTP_RESEND_GAP_MS) {
    throw new AppError(429, "OTP_RECENTLY_SENT", "Please wait a minute before requesting another code");
  }
}

async function createShopFor(user, shopName) {
  await ShopProfile.updateOne(
    { shopId: user._id },
    { $setOnInsert: { shopId: user._id, name: shopName, email: user.email } },
    { upsert: true, setDefaultsOnInsert: true }
  );
}

export async function register(body) {
  const { name, email, password, shopName } = pick(body, {
    name: t.str(100, { required: true }),
    email: emailRule(),
    password: passwordRule(),
    shopName: t.str(100, { alias: ["shop_name"] }),
  });

  const existing = await User.findOne({ email }).select("_id").lean();
  if (existing) throw new AppError(409, "DUPLICATE_ENTRY", "An account with this email already exists");

  const user = await User.create({
    name,
    email,
    passwordHash: await hashPassword(password),
    authProvider: "local",
    isVerified: false,
  });
  await createShopFor(user, shopName || name);
  await issueAndSendOtp(user, "verify");
  return { requiresVerification: true, email: user.email };
}

export async function login(body) {
  const { email, password } = pick(body, { email: emailRule(), password: t.str(128, { required: true, trim: false }) });

  const user = await User.findOne({ email }).select("+passwordHash +otpExpiresAt").lean();
  if (!user) throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  if (!user.passwordHash) {
    throw new AppError(400, "USE_GOOGLE_AUTH", "This account uses Google Sign-In. Please click Continue with Google.");
  }
  if (!(await comparePassword(password, user.passwordHash))) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }
  assertActive(user);

  if (user.isVerified === false) {
    // Don't spam: only re-send if no fresh OTP is outstanding.
    const fresh = user.otpExpiresAt && new Date(user.otpExpiresAt).getTime() - Date.now() > OTP_TTL_MS - OTP_RESEND_GAP_MS;
    if (!fresh) await issueAndSendOtp(user, "verify");
    return { requiresVerification: true, email: user.email };
  }

  return { token: issueToken(user), user: sanitizeUser(user) };
}

export async function verifyOtp(body) {
  const { email, otp } = pick(body, { email: emailRule(), otp: otpRule() });

  const user = await User.findOne({ email }).select("+otpCode +otpExpiresAt").lean();
  if (!user) throw new AppError(404, "NOT_FOUND", "Account not found");
  if (!user.otpCode || !sameOtp(user.otpCode, otp)) {
    throw new AppError(400, "INVALID_OTP", "Invalid OTP code. Please check and try again.");
  }
  if (!user.otpExpiresAt || new Date(user.otpExpiresAt).getTime() < Date.now()) {
    throw new AppError(400, "OTP_EXPIRED", "OTP has expired. Please click Resend OTP.");
  }

  await User.updateOne({ _id: user._id }, { $set: { isVerified: true, otpCode: null, otpExpiresAt: null } });
  user.isVerified = true;
  assertActive(user);
  await ensureLicense(user);
  return { token: issueToken(user), user: sanitizeUser(user) };
}

export async function resendOtp(body) {
  const { email } = pick(body, { email: emailRule() });
  const user = await User.findOne({ email }).select("+otpExpiresAt").lean();
  if (!user) throw new AppError(404, "NOT_FOUND", "Account not found");
  if (user.isVerified !== false) {
    throw new AppError(400, "ALREADY_VERIFIED", "Account is already verified. Please sign in.");
  }
  assertResendGap(user.otpExpiresAt);
  await issueAndSendOtp(user, "verify");
  return { email: user.email };
}

/** Always responds the same way (no account enumeration). */
export async function forgotPassword(body) {
  const { email } = pick(body, { email: emailRule() });
  const user = await User.findOne({ email }).select("_id email name isActive +resetOtpExpiresAt").lean();
  if (user && user.isActive !== false) {
    assertResendGap(user.resetOtpExpiresAt);
    await issueAndSendOtp(user, "reset");
  }
  return { email };
}

export async function resetPassword(body) {
  const { email, otp, newPassword } = pick(body, {
    email: emailRule(),
    otp: otpRule(),
    newPassword: { ...passwordRule(), alias: ["password"] },
  });

  const user = await User.findOne({ email }).select("+resetOtpCode +resetOtpExpiresAt").lean();
  if (!user || !user.resetOtpCode || !sameOtp(user.resetOtpCode, otp)) {
    throw new AppError(400, "INVALID_OTP", "Invalid reset code. Please check and try again.");
  }
  if (!user.resetOtpExpiresAt || new Date(user.resetOtpExpiresAt).getTime() < Date.now()) {
    throw new AppError(400, "OTP_EXPIRED", "Reset code has expired. Please request a new one.");
  }
  assertActive(user);

  await User.updateOne(
    { _id: user._id },
    {
      $set: {
        passwordHash: await hashPassword(newPassword),
        passwordChangedAt: new Date(),
        resetOtpCode: null,
        resetOtpExpiresAt: null,
        isVerified: true, // proving inbox ownership also verifies the email
      },
    }
  );
  return { reset: true };
}

export async function changePassword(authUser, body) {
  const { currentPassword, newPassword } = pick(body, {
    currentPassword: t.str(128, { trim: false, alias: ["oldPassword"] }),
    newPassword: passwordRule(),
  });

  const user = await User.findById(authUser._id).select("+passwordHash").lean();
  if (!user) throw new AppError(404, "NOT_FOUND", "User not found");
  if (user.passwordHash) {
    if (!currentPassword || !(await comparePassword(currentPassword, user.passwordHash))) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Current password is incorrect");
    }
  }

  await User.updateOne(
    { _id: user._id },
    { $set: { passwordHash: await hashPassword(newPassword), passwordChangedAt: new Date() } }
  );
  // Old tokens are revoked by passwordChangedAt; hand back a fresh one.
  return { token: issueToken(user) };
}

/** Verifies a Google ID token against every configured client id and returns its payload. */
async function verifyGoogleCredential(credential) {
  if (!config.googleClientId) {
    throw new AppError(500, "GOOGLE_NOT_CONFIGURED", "GOOGLE_CLIENT_ID is not configured on the server");
  }
  let payload;
  try {
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: config.googleClientId.split(",").map((s) => s.trim()).filter(Boolean),
    });
    payload = ticket.getPayload();
  } catch {
    throw new AppError(401, "INVALID_GOOGLE_TOKEN", "Google sign-in token is invalid or expired");
  }
  if (!payload?.email || payload.email_verified === false) {
    throw new AppError(401, "INVALID_GOOGLE_TOKEN", "Could not verify Google account email");
  }
  return payload;
}

export async function googleAuth(body) {
  const { credential } = pick(body, { credential: t.str(4096, { required: true, alias: ["idToken"] }) });
  const payload = await verifyGoogleCredential(credential);

  const email = payload.email.toLowerCase().trim();
  const googleId = payload.sub;
  const name = (payload.name || email.split("@")[0]).slice(0, 100);
  const avatar = payload.picture || "";

  let user = await User.findOne({ $or: [{ googleId }, { email }] }).lean();
  if (!user) {
    const created = await User.create({ name, email, googleId, avatar, authProvider: "google", isVerified: true });
    user = created.toObject();
    await createShopFor(user, `${name}'s Store`);
  } else {
    assertActive(user);
    const set = {};
    if (!user.googleId) set.googleId = googleId;
    if (!user.avatar && avatar) set.avatar = avatar;
    if (user.isVerified === false) set.isVerified = true;
    if (Object.keys(set).length) {
      await User.updateOne({ _id: user._id }, { $set: set });
      Object.assign(user, set);
    }
  }

  await ensureLicense(user);
  return { token: issueToken(user), user: sanitizeUser(user) };
}

/**
 * The signed-in user permanently deletes their own account and all shop data
 * (Play Store "in-app account deletion"). Requires re-authentication:
 * - password accounts: { password }
 * - Google accounts: { credential } — a fresh Google ID token for the same account
 * Admin accounts cannot delete themselves. The TrialClaim is kept, so the same
 * email never gets a second free trial.
 */
export async function deleteAccount(authUser, body = {}) {
  const input = pick(
    body,
    {
      password: t.str(128, { trim: false }),
      credential: t.str(4096, { alias: ["idToken"] }),
    },
    { partial: true }
  );
  const user = await User.findById(authUser._id).select("+passwordHash email googleId role").lean();
  if (!user) throw new AppError(404, "NOT_FOUND", "User not found");
  if (user.role === "admin") throw new AppError(403, "FORBIDDEN", "Admin accounts cannot be deleted from the app");

  if (input.password) {
    if (!user.passwordHash || !(await comparePassword(input.password, user.passwordHash))) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Password is incorrect");
    }
  } else if (input.credential) {
    const payload = await verifyGoogleCredential(input.credential);
    const sameAccount = (user.googleId && payload.sub === user.googleId) || payload.email.toLowerCase().trim() === user.email;
    if (!sameAccount) throw new AppError(401, "INVALID_GOOGLE_TOKEN", "This Google account does not match the signed-in user");
  } else {
    throw new AppError(
      400,
      "REAUTH_REQUIRED",
      user.passwordHash ? "Enter your password to delete your account" : "Sign in with Google again to delete your account",
      { method: user.passwordHash ? "password" : "google" }
    );
  }

  return { deleted: true, ...(await wipeAccountData(user._id)) };
}

export async function getMe(authUser) {
  const user = await User.findById(authUser._id).select("name email avatar role isVerified").lean();
  if (!user) throw new AppError(404, "NOT_FOUND", "User not found");
  return sanitizeUser(user);
}
