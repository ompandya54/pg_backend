import env from "../config/index.js";

export function getApiPrefix() {
  return `/api/${env.apiVersion}`;
}
