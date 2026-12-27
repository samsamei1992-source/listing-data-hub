import { getJson, messageOf } from "../collector/http";
import { canonicalNetwork } from "../../listing-cli/networks";
import { alphaNetworkSupported, ALPHA_QUOTE_MAX_AGE_MS } from "./policy";
import { tidySourceError } from "./markets";

export const TAX_CHAIN_IDS = { ethereum: 1, bsc: 56, base: 8453 } as const;

export type TaxSource = "honeypot" | "goplus";

export type TaxAssessment = {
  version: 1;
  chainId: string;
  contractAddress: string;
  source: TaxSource | "";
  verified: boolean;
  isHoneypot: boolean | null;
  buyTax: number | null;
  sellTax: number | null;
  error: string;
  checkedAt: string;
};

type ParsedTax = Pick<TaxAssessment, "source" | "verified" | "isHoneypot" | "buyTax" | "sellTax" | "error">;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function finiteTax(value: unknown): number | null {
  if (value == null || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function taxText(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "?";
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(4)));
}

function sameAddress(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

export function taxChainId(chain: string): number | null {
  const chainId = canonicalNetwork(chain);
  return chainId in TAX_CHAIN_IDS ? TAX_CHAIN_IDS[chainId as keyof typeof TAX_CHAIN_IDS] : null;
}

/** Honeypot.is reports buy/sell tax as percentages. A honeypot flag is usable even without a simulation. */
export function parseHoneypot(payload: unknown, chainId?: number): ParsedTax | null {
  const row = record(payload);
  if (chainId != null) {
    const reported = record(row.chain).id;
    if (reported != null && reported !== "" && Number(reported) !== chainId) return null;
  }
  const honeypot = record(row.honeypotResult);
  const isHoneypot = typeof honeypot.isHoneypot === "boolean" ? honeypot.isHoneypot : null;
  const simulation = record(row.simulationResult);
  const buyTax = finiteTax(simulation.buyTax);
  const sellTax = finiteTax(simulation.sellTax);
  if (isHoneypot === true) {
    return { source: "honeypot", verified: true, isHoneypot: true, buyTax, sellTax, error: "" };
  }
  if (row.simulationSuccess !== true || isHoneypot !== false || buyTax == null || sellTax == null) return null;
  return { source: "honeypot", verified: true, isHoneypot: false, buyTax, sellTax, error: "" };
}

/** GoPlus buy_tax/sell_tax are fractions of 1; convert to percentages to match Honeypot.is. */
export function parseGoPlus(payload: unknown, address: string): ParsedTax | null {
  const row = record(payload);
  if (row.code != null && Number(row.code) !== 1) return null;
  const result = record(row.result);
  const token = Object.entries(result).find(([key]) => sameAddress(key, address))?.[1];
  const data = record(token);
  if (!Object.keys(data).length) return null;
  const honeypot = data.is_honeypot;
  if (honeypot !== "0" && honeypot !== "1" && honeypot !== 0 && honeypot !== 1) return null;
  const buy = finiteTax(data.buy_tax);
  const sell = finiteTax(data.sell_tax);
  if (buy == null || sell == null) return null;
  return {
    source: "goplus",
    verified: true,
    isHoneypot: honeypot === "1" || honeypot === 1,
    buyTax: buy * 100,
    sellTax: sell * 100,
    error: "",
  };
}

export function readTaxAssessment(value: unknown): TaxAssessment | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const tax = value as TaxAssessment;
  if (tax.version !== 1 || typeof tax.chainId !== "string" || typeof tax.contractAddress !== "string" ||
      typeof tax.checkedAt !== "string" || typeof tax.verified !== "boolean" || typeof tax.error !== "string") return null;
  if (tax.source !== "" && tax.source !== "honeypot" && tax.source !== "goplus") return null;
  if (!(tax.isHoneypot === null || typeof tax.isHoneypot === "boolean")) return null;
  if (!(tax.buyTax === null || (typeof tax.buyTax === "number" && Number.isFinite(tax.buyTax)))) return null;
  if (!(tax.sellTax === null || (typeof tax.sellTax === "number" && Number.isFinite(tax.sellTax)))) return null;
  return tax;
}

export function taxAssessmentReasons(chain: string, address: string, raw: unknown, now = Date.now()): string[] {
  const tax = readTaxAssessment(raw);
  if (!tax) return ["trade tax check required"];
  if (!tax.verified) return [tax.error.trim() || "trade tax check required"];
  const chainId = canonicalNetwork(chain);
  if (tax.chainId !== chainId || !sameAddress(tax.contractAddress, address)) return ["trade tax check required"];
  const at = Date.parse(tax.checkedAt);
  if (!Number.isFinite(at) || at > now + 60_000 || at < now - ALPHA_QUOTE_MAX_AGE_MS) return ["trade tax check expired; recheck"];
  const reasons: string[] = [];
  if (tax.isHoneypot) reasons.push("honeypot detected");
  if ((tax.buyTax ?? 0) > 0 || (tax.sellTax ?? 0) > 0) {
    reasons.push(`token has trade tax (buy ${taxText(tax.buyTax)}% / sell ${taxText(tax.sellTax)}%)`);
  }
  if (!tax.isHoneypot && (tax.buyTax == null || tax.sellTax == null || tax.isHoneypot == null)) {
    reasons.push("trade tax check required");
  }
  return reasons;
}

function blank(chain: string, address: string, error: string): TaxAssessment {
  return {
    version: 1,
    chainId: canonicalNetwork(chain),
    contractAddress: address,
    source: "",
    verified: false,
    isHoneypot: null,
    buyTax: null,
    sellTax: null,
    error,
    checkedAt: new Date().toISOString(),
  };
}

function sourceError(error: unknown): string {
  return tidySourceError(messageOf(error));
}

async function readHoneypot(address: string, chainId: number): Promise<{ parsed: ParsedTax | null; error: string }> {
  try {
    const payload = await getJson("https://api.honeypot.is/v2/IsHoneypot", { address, chainID: chainId }, 6_000);
    const parsed = parseHoneypot(payload, chainId);
    if (parsed) return { parsed, error: "" };
    const simulationError = typeof record(payload).simulationError === "string" ? String(record(payload).simulationError) : "";
    return { parsed: null, error: simulationError || "Honeypot.is did not return a valid simulation" };
  } catch (error) {
    return { parsed: null, error: `Honeypot.is: ${sourceError(error)}` };
  }
}

async function readGoPlus(address: string, chainId: number): Promise<{ parsed: ParsedTax | null; error: string }> {
  try {
    const payload = await getJson(`https://api.gopluslabs.io/api/v1/token_security/${chainId}`, { contract_addresses: address }, 6_000);
    const parsed = parseGoPlus(payload, address);
    return parsed ? { parsed, error: "" } : { parsed: null, error: "GoPlus did not return a verified tax reading" };
  } catch (error) {
    return { parsed: null, error: `GoPlus: ${sourceError(error)}` };
  }
}

export async function checkTradeTax(
  chain: string,
  address: string,
  previous?: TaxAssessment | null,
  deadline = Date.now() + 12_000,
): Promise<TaxAssessment> {
  if (!alphaNetworkSupported(chain)) return blank(chain, address, "network is not supported by Nobitex Alpha");
  if (!address.trim()) return blank(chain, address, "native asset, no contract to look up");
  const chainId = taxChainId(chain);
  if (chainId == null) return blank(chain, address, "no trade tax chain id for this chain");
  const previousAt = previous ? Date.parse(previous.checkedAt) : NaN;
  const previousFresh = previous && previous.chainId === canonicalNetwork(chain) && sameAddress(previous.contractAddress, address) &&
    Number.isFinite(previousAt) && previousAt >= Date.now() - ALPHA_QUOTE_MAX_AGE_MS && previousAt <= Date.now() + 60_000;
  const retryable = previous && !previous.verified && /HTTP (?:403|429|5\d\d)\b|timeout|timed out|fetch failed|network error|skipped trade tax|skipped GoPlus/i.test(previous.error);
  if (previousFresh && !retryable) return previous;
  if (Date.now() >= deadline) return blank(chain, address, "skipped trade tax check to stay inside the batch");
  const honeypot = await readHoneypot(address, chainId);
  if (honeypot.parsed) {
    return { ...blank(chain, address, ""), ...honeypot.parsed, checkedAt: new Date().toISOString() };
  }
  if (Date.now() >= deadline) {
    return blank(chain, address, [honeypot.error, "skipped GoPlus fallback to stay inside the batch"].filter(Boolean).join("; "));
  }
  const goplus = await readGoPlus(address, chainId);
  if (goplus.parsed) {
    return { ...blank(chain, address, ""), ...goplus.parsed, checkedAt: new Date().toISOString() };
  }
  return blank(chain, address, [honeypot.error, goplus.error].filter(Boolean).join("; ") || "trade tax check required");
}
