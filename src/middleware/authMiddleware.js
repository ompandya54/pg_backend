import { verifyToken } from "../utils/encrypt.js";
import { AppError } from "../utils/commonFun.js";
import User from "../models/User.js";

/** JWT verify + ONE lean, minimal user lookup. Sets req.user and req.shopId. */
async function authMiddleware(req, _res, next) {
  try {
    const header = req.headers.authorization || "";
    if (!header.startsWith("Bearer ")) {
      throw new AppError(401, "UNAUTHORIZED", "Authentication token required");
    }

    let decoded;
    try {
      decoded = verifyToken(header.slice(7).trim());
    } catch {
      throw new AppError(401, "UNAUTHORIZED", "Invalid or expired token");
    }

    const user = await User.findById(decoded.userId).select("_id role isActive email name passwordChangedAt").lean();
    if (!user) throw new AppError(401, "UNAUTHORIZED", "User not found");
    if (user.isActive === false) throw new AppError(403, "ACCOUNT_DISABLED", "This account has been disabled");
    const issuedAtMs = Number.isFinite(decoded.iatMs) ? decoded.iatMs : (decoded.iat || 0) * 1000;
    if (user.passwordChangedAt && issuedAtMs < new Date(user.passwordChangedAt).getTime()) {
      throw new AppError(401, "TOKEN_REVOKED", "Session expired after a password change. Please sign in again.");
    }

    req.user = { _id: user._id, id: String(user._id), role: user.role, email: user.email, name: user.name };
    req.shopId = user._id;
    next();
  } catch (err) {
    next(err instanceof AppError ? err : new AppError(401, "UNAUTHORIZED", "Invalid or expired token"));
  }
}

export default authMiddleware;
