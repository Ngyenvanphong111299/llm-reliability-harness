import type { ProviderError } from "../providers/types.js";

export function isRetryableProviderError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const pe = err as ProviderError;
  if (pe.code === "MISSING_ENV") return false;
  if (pe.status === 401 || pe.status === 403) return false;
  if (pe.status !== undefined && pe.status >= 400 && pe.status < 500 && pe.status !== 429) {
    return false;
  }
  if (pe.retryable === true) return true;
  if (pe.status === 429) return true;
  if (pe.status !== undefined && pe.status >= 500) return true;
  if (pe.code === "TIMEOUT" || pe.code === "ABORT_ERR") return true;
  const msg = pe.message ?? "";
  if (/pipeline timeout|aborted|abort/i.test(msg)) return true;
  return false;
}