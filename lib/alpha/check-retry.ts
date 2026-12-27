import type { ChecklistRow } from "./types";
import { STALE_MS } from "./chains";
import { alphaNetworkSupported, ALPHA_QUOTE_MAX_AGE_MS, readRangoAssessment } from "./policy";
import { readTaxAssessment } from "./trade-tax";

export function retryableRangoError(error: string): boolean {
  return /HTTP (?:403|429|5\d\d)\b|timeout|timed out|fetch failed|network error|skipped rango/i.test(error);
}

export function retryableTaxError(error: string): boolean {
  return /HTTP (?:403|429|5\d\d)\b|timeout|timed out|fetch failed|network error|skipped trade tax|skipped GoPlus/i.test(error);
}

export function needsChecklistCheck(row: ChecklistRow, now = Date.now(), cycleStartedAt?: number): boolean {
  if (!alphaNetworkSupported(row.network)) return false;
  if (!row.checkedAt || !Number.isFinite(Date.parse(row.checkedAt)) || Date.parse(row.checkedAt) < now - STALE_MS) return true;
  const error = row.flags.split(";").find(flag => flag.startsWith("rango:"))?.slice(6) ?? "";
  if (retryableRangoError(error)) return true;
  const quote = readRangoAssessment(row.rangoQuote);
  const tax = readTaxAssessment(row.taxCheck);
  // A long selection gets one complete pass. Freshness still gates export, but must not
  // repeatedly send the browser back to the first rows while later rows wait their turn.
  if (cycleStartedAt && quote && [quote.prices?.checkedAt, quote.buy?.checkedAt, quote.sell?.checkedAt]
    .some(at => at && Date.parse(at) >= cycleStartedAt) && tax && Date.parse(tax.checkedAt) >= cycleStartedAt) return false;
  // Upgrade old one-token checks once, without retrying definitive missing-price results forever.
  if (row.rangoRoute === "yes" && !quote) return true;
  const at = quote?.prices?.checkedAt ?? quote?.buy?.checkedAt ?? quote?.sell?.checkedAt;
  if (at && Date.parse(at) < now - ALPHA_QUOTE_MAX_AGE_MS) return true;
  if (!tax) return true;
  if (!tax.verified && retryableTaxError(tax.error)) return true;
  const taxAt = Date.parse(tax.checkedAt);
  return !Number.isFinite(taxAt) || taxAt < now - ALPHA_QUOTE_MAX_AGE_MS;
}

export function rangoCooldownMs(error: string, failures: number, retryAfterMs = 0): number {
  if (!retryableRangoError(error)) return 0;
  const base = /HTTP (?:403|429)\b/.test(error) ? 15_000 : 2_000;
  return Math.max(retryAfterMs, Math.min(60_000, base * 2 ** Math.min(5, Math.max(0, failures))));
}
