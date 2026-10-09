/** Map multiplier symbols such as 1000PEPE onto the underlying token.

Explicit entries win. Prefix patterns cover the same convention when a new
contract shows up with a 1000 / 1M / 1K_ multiplier and the remainder is a
plain ticker. Names that merely start with a digit (1INCH, 0G) stay as-is.
*/

const EXPLICIT: Record<string, string> = {
  "1000PEPE": "PEPE",
  "1000SHIB": "SHIB",
  "1000BONK": "BONK",
  "1000FLOKI": "FLOKI",
  "1000LUNC": "LUNC",
  "1000XEC": "XEC",
  "1000RATS": "RATS",
  "1000CAT": "CAT",
  "1000CHEEMS": "CHEEMS",
  "1000BTTC": "BTT",
  "1000BTT": "BTT",
  "1000SATS": "SATS",
  "1000WOJAK": "WOJAK",
  "1000000MOG": "MOG",
  "1000000BABYDOGE": "BABYDOGE",
  "10001000SATS": "SATS",
  "1MBABYDOGE": "BABYDOGE",
  "1BBABYDOGE": "BABYDOGE",
  "1M_PEPE": "PEPE",
  "1M_BTT": "BTT",
  "1M_NFT": "NFT",
  "1K_BONK": "BONK",
  "1K_CAT": "CAT",
  "1K_CHEEMS": "CHEEMS",
  "1K_SHIB": "SHIB",
  "1B_BABYDOGE": "BABYDOGE",
  "100K_FLOKI": "FLOKI",
};

const DENY = new Set([
  "1INCH",
  "0G",
  "2Z",
  "4",
  "42",
  "9",
  "1",
  "10TA",
  "10Y",
  "4STOCK",
  "67COIN",
  "1COIN",
  "1DOLLAR",
]);

const PATTERNS = [
  /^1000000([A-Z][A-Z0-9]{1,})$/,
  /^1000([A-Z][A-Z0-9]{1,})$/,
  /^1M_([A-Z][A-Z0-9]{1,})$/,
  /^1K_([A-Z][A-Z0-9]{1,})$/,
  /^1B_([A-Z][A-Z0-9]{1,})$/,
  /^100K_([A-Z][A-Z0-9]{1,})$/,
  /^1M([A-Z][A-Z0-9]{2,})$/,
  /^1B([A-Z][A-Z0-9]{2,})$/,
];

export function canonicalBase(base: string | null | undefined): string {
  const raw = (base ?? "").toUpperCase().trim();
  if (!raw || DENY.has(raw)) return raw;
  const explicit = EXPLICIT[raw];
  if (explicit) return explicit;
  for (const pattern of PATTERNS) {
    const match = pattern.exec(raw);
    if (match?.[1]) return match[1];
  }
  return raw;
}
