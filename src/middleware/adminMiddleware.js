import { AppError } from "../utils/commonFun.js";

/** Must run after authMiddleware. */
export default function adminMiddleware(req, _res, next) {
  if (req.user?.role !== "admin") {
    return next(new AppError(403, "FORBIDDEN", "Admin access required"));
  }
  return next();
}
