import config from "../config/index.js";
import { AppError } from "../utils/commonFun.js";
import { getLicenseState, isLicenseExpired } from "../service/licenseService.js";

const CLOCK_TOLERANCE_MS = 24 * 60 * 60 * 1000;

/**
 * Active + non-expired license gate for POS routes (uses a 30s in-memory cache,
 * so most requests cost zero extra DB round-trips). Optional `x-device-time`
 * header is checked against server time / `server_seen_at` (±24h) to catch
 * rolled-back device clocks.
 */
export default async function licenseMiddleware(req, _res, next) {
  try {
    if (!config.licenseEnforcement || req.user?.role === "admin") return next();

    const lic = await getLicenseState(req.user);
    if (!lic.is_active) {
      throw new AppError(403, "ACCOUNT_SUSPENDED", "This account is suspended. Please contact support.");
    }
    if (isLicenseExpired(lic)) {
      throw new AppError(402, "LICENSE_EXPIRED", "Your plan has expired. Please renew to continue.", {
        plan_type: lic.plan_type,
        subscription_expires_at: lic.subscription_expires_at,
      });
    }

    const deviceTimeRaw = req.headers["x-device-time"];
    if (deviceTimeRaw) {
      const deviceTime = new Date(String(deviceTimeRaw)).getTime();
      if (Number.isFinite(deviceTime)) {
        const seen = lic.server_seen_at ? new Date(lic.server_seen_at).getTime() : 0;
        const now = Date.now();
        if (deviceTime < seen - CLOCK_TOLERANCE_MS || deviceTime > now + CLOCK_TOLERANCE_MS) {
          throw new AppError(409, "CLOCK_TAMPERED", "Device date/time looks incorrect. Please enable automatic time.", {
            serverTime: new Date(now).toISOString(),
          });
        }
      }
    }
    return next();
  } catch (err) {
    return next(err);
  }
}
