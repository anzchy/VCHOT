// Diagnostic projection only: classify explicit saved evidence, never infer from elapsed time.
import type { CollectionOutcomes } from "@aihot/contracts/collection-outcomes";

/** Ambiguous aborts, HTTP responses and timeout configuration are ordinary failures. */
export function isRequestTimeout(error: string | null): boolean {
  if (!error) return false;
  const message = error.replace(/https?:\/\/\S+/gi, "");
  if (
    /\bHTTP\s+[1-5]\d\d\b/i.test(message) ||
    /\b(?:no|not|without)\s+(?:a\s+)?timeout\b|未超时|没有超时/i.test(message) ||
    /\b(?:invalid|unsupported)\s+timeout\b|\btimeout\s+(?:setting|config|value)|超时(?:设置|配置|参数)/i.test(message)
  ) return false;
  return /\b(?:ETIMEDOUT|TimeoutError|timed\s+out|timeout)\b|超时/i.test(message);
}

type ProcessingReason = CollectionOutcomes["articles"][number]["processingReason"];
/** Only forms emitted by existing writers get a specific reason; raw text never leaves this layer. */
export function processingFailureReason(
  error: string | null,
  failed: boolean,
  retryScheduled: boolean,
): ProcessingReason {
  if ((!failed && !retryScheduled) || !error) return null;
  if (/^extract:/i.test(error)) return isRequestTimeout(error.slice("extract:".length)) ? "extract-timeout" : "extract-failed";
  if (retryScheduled && /^Budget for .+ exhausted \((?:minute|hour|day|stopped|provider)\)$/i.test(error)) return "budget-wait";
  if (failed && /^receipt \d+ outcome unknown$/i.test(error)) return "receipt-unknown";
  if (failed && (
    /^[\w.-]+ HTTP (?:400|401|402|403|404|422):/.test(error) ||
    /^[\w.-]+ finish_reason=(?:content_filter|sensitive): content_filter$/.test(error)
  )) return "provider-refused";
  return null;
}
