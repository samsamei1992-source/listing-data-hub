/** Decimal arithmetic for quote sizing and the unrounded 3% boundary. No floating-point amounts. */
export type Fraction = { n: bigint; d: bigint };

export function decimal(value: unknown): Fraction | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match || text.length > 200) return null;
  const exponent = Number(match[4] ?? 0) - (match[3]?.length ?? 0);
  if (!Number.isInteger(exponent) || Math.abs(exponent) > 200) return null;
  const n = BigInt(`${match[1] === "-" ? "-" : ""}${match[2]}${match[3] ?? ""}`);
  return exponent >= 0 ? { n: n * BigInt(10) ** BigInt(exponent), d: BigInt(1) } : { n, d: BigInt(10) ** BigInt(-exponent) };
}

export function add(a: Fraction, b: Fraction): Fraction { return { n: a.n * b.d + b.n * a.d, d: a.d * b.d }; }
export function subtract(a: Fraction, b: Fraction): Fraction { return { n: a.n * b.d - b.n * a.d, d: a.d * b.d }; }
export function multiply(a: Fraction, b: Fraction): Fraction { return { n: a.n * b.n, d: a.d * b.d }; }
export function compare(a: Fraction, b: Fraction): number {
  const diff = a.n * b.d - b.n * a.d;
  return diff < BigInt(0) ? -1 : diff > BigInt(0) ? 1 : 0;
}

export function decimalText(value: Fraction, places = 36): string {
  const negative = value.n < BigInt(0);
  const scale = BigInt(10) ** BigInt(places);
  const units = (negative ? -value.n : value.n) * scale / value.d;
  const digits = units.toString().padStart(places + 1, "0");
  const text = places ? `${digits.slice(0, -places)}.${digits.slice(-places)}`.replace(/\.?0+$/, "") : digits;
  return `${negative && units !== BigInt(0) ? "-" : ""}${text}`;
}

export function usdValue(amount: unknown, price: unknown): string | null {
  const a = decimal(amount), p = decimal(price);
  return a && p && a.n > BigInt(0) && p.n > BigInt(0) ? decimalText(multiply(a, p), 80) : null;
}

/** Floors to the asset's actual precision; the returned quote must separately prove its USD size. */
export function amountForUsd(price: unknown, decimals: number, targetUsd: number): string | null {
  const p = decimal(price);
  if (!p || p.n <= BigInt(0) || !Number.isInteger(decimals) || decimals < 0 || decimals > 36) return null;
  const scale = BigInt(10) ** BigInt(decimals);
  const units = BigInt(targetUsd) * p.d * scale / p.n;
  return units > BigInt(0) ? decimalText({ n: units, d: scale }, decimals) : null;
}
