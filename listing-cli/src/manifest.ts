// Batch manifest: one file (YAML or JSON) per listing batch.
// Logo, currency and market fields are validated strictly. Token metadata and translations
// stay loosely typed until their API specs exist.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export const SYMBOL_RE = /^[a-z0-9_]+$/;

const relPath = z.string().min(1, "path must not be empty");

export const TokenSchema = z.strictObject({
  // Lowercased before the pattern check, so "ETH" becomes "eth".
  symbol: z
    .string()
    .transform((s) => s.trim().toLowerCase())
    .pipe(z.string().regex(SYMBOL_RE, "symbol must match ^[a-z0-9_]+$ after lowercasing")),
  // TODO(token step): tighten once the token-creation API spec is known.
  name: z.string().optional(),
  chain: z.string().optional(),
  contractAddress: z.string().optional(),
  decimals: z.number().int().nonnegative().optional(),
  logo: z.strictObject({
    png: relPath, // relative to the manifest file; required
    svg: relPath.optional(), // optional: a PNG-only token is a valid logo batch
  }),
});

// ---- market step -------------------------------------------------------------
// Field names and value sets come from alpha/back_office/views.py (AlphaMarketCreateView)
// and alpha/models.py (AlphaMarket.STATUS_CHOICES / TRADE_SIDE_CHOICES).
export const MARKET_STATUS = { available: 1, unavailable: 2, delisted: 3 } as const;
export const MARKET_SIDE = { both: 1, buy_only: 2, sell_only: 3, closed: 4 } as const;

const id = z.number().int().positive();
export const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export const BaseTokenRefSchema = z.union([
  id, // alpha token id
  z.strictObject({
    contract_address: z.string().trim().min(1),
    network: z.string().trim().min(1).optional(),
    native_currency: id.optional(),
  }),
]);

// AlphaMarket.default_slippage_pct: DecimalField(max_digits=6, decimal_places=4), validators 0.1..30.
// The create view does not run those validators, so they are enforced here.
export const slippageSchema = z
  .number()
  .min(0.1, "default_slippage_pct must be >= 0.1")
  .max(30, "default_slippage_pct must be <= 30")
  .refine((n) => /^\d+(\.\d{1,4})?$/.test(String(n)), "default_slippage_pct allows at most 4 decimals");

/**
 * Admin currency id, or a currency symbol resolved by the market step against the network_currency
 * list (`currencies/?search=`). A digit-only string is refused so a quoted id is never read as a symbol.
 */
export const currencySymbolSchema = z
  .string()
  .max(255, "must be at most 255 characters")
  .refine((s) => s.length > 0, "must not be empty")
  .refine((s) => !/[\r\n]/.test(s), "must be a single line")
  .refine((s) => s === s.trim(), "must not start or end with spaces")
  .refine((s) => !/^\d+$/.test(s), "write a currency id as a number, not a string");
export const CurrencyRefSchema = z.union([id, currencySymbolSchema], {
  error: "must be a currency id (number) or a currency symbol (string)",
});
export type CurrencyRef = z.infer<typeof CurrencyRefSchema>;

const marketFields = {
  base_currency: CurrencyRefSchema,
  quote_currency: CurrencyRefSchema,
  base_token: BaseTokenRefSchema,
  status: z.enum(Object.keys(MARKET_STATUS) as [keyof typeof MARKET_STATUS]),
  side: z.enum(Object.keys(MARKET_SIDE) as [keyof typeof MARKET_SIDE]),
  is_prelaunch: z.boolean(),
  default_slippage_pct: slippageSchema,
  quote_contract_address: z.string().trim().min(1).optional(),
};
export const MarketSchema = z.strictObject(marketFields);
export const MarketDefaultsSchema = z.strictObject(marketFields).partial();
export type Market = z.infer<typeof MarketSchema>;
export type BaseTokenRef = z.infer<typeof BaseTokenRefSchema>;


// ---- currency step -------------------------------------------------------------
// Fields checked against the network_currency source (/workspace/nc-src/network_currency):
// back_office/forms.py:28-54 (CurrencyForm), :72-123 (NetworkCurrencyForm), models/currency.py:6-28,
// models/network_currency.py:9-72, models/network.py:6-36.
export const SMALLINT = z.number().int("must be an integer").min(-32768).max(32767); // Django SmallIntegerField
export const INT32 = z.number().int("must be an integer").min(-2147483648).max(2147483647); // Django IntegerField

/** Single-line text, at most 255 characters, no leading/trailing spaces (we never trim silently). */
export const text255 = z
  .string()
  .max(255, "must be at most 255 characters")
  .refine((s) => !/[\r\n]/.test(s), "must be a single line")
  .refine((s) => s === s.trim(), "must not start or end with spaces");
export const requiredText = text255.refine((s) => s.length > 0, "must not be empty");

/**
 * Decimal amount as a string, checked like Django's DecimalValidator with max_digits=23 and
 * decimal_places=10, as frozen in migrations/0001_initial.py; the model uses TRANSACTION_MAX_DIGITS and
 * MONETARY_DECIMAL_PLACES (models/network_currency.py:3-4,20-22), whose live values are not in the source.
 */
export function decimalProblem(s: string): string | undefined {
  if (!/^\d+(\.\d+)?$/.test(s)) return `must be a non-negative decimal string like "0.1" (got ${JSON.stringify(s)})`;
  const [int = "", frac = ""] = s.split(".");
  const tuple = (int + frac).replace(/^0+/, "").length || 1; // Decimal(s).as_tuple().digits
  const decimals = frac.length;
  const digits = frac ? Math.max(decimals, tuple) : int.replace(/^0+/, "").length || 1;
  if (digits > 23) return "has more than 23 digits in total";
  if (decimals > 10) return "has more than 10 decimal places";
  if (digits - decimals > 13) return "has more than 13 digits before the decimal point";
  return undefined;
}
export const decimalString = z
  .string({ error: "must be a quoted decimal string, e.g. \"0.1\" (quote it in YAML)" })
  .superRefine((s, ctx) => {
    const p = decimalProblem(s);
    if (p) ctx.addIssue({ code: "custom", message: p });
  });

/** Exact decimal compare of two strings that passed decimalProblem. */
export function compareDecimal(a: string, b: string): number {
  const big = (s: string) => {
    const [i = "", f = ""] = s.split(".");
    return BigInt(i + f.padEnd(10, "0"));
  };
  const x = big(a);
  const y = big(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * A Network: its pk as a number, or its symbol (models/network.py:7) as a string, resolved before any
 * POST by an exact, unique match on the admin network list. Digit-only strings are refused so a quoted
 * pk is never mistaken for a symbol.
 */
export const networkRef = z.union([id, requiredText.refine((s) => !/^\d+$/.test(s), "write a Network pk as a number, not a string")], {
  error: "must be a Network pk (number) or a Network symbol (string)",
});
export type NetworkRef = number | string;

/** Link decimals: an integer from 0 through 36. */
export const linkDecimalsSchema = z.number().int("must be an integer").min(0, "must be 0..36").max(36, "must be 0..36");

const currencyFields = {
  symbol: requiredText, // kept as written: the server does no case normalisation
  name: requiredText,
  display_precision: SMALLINT, // base-10 exponent, e.g. -2 = two decimals; always sent (the help text's "defaults to 0" is not implemented)
  ucid: INT32, // CoinMarketCap ID, entered by a person. The server stores it as an int; this tool does not look it up.
  binance_symbol: text255.optional(), // sent blank when absent
  scale: SMALLINT, // base-10 exponent: 0 = scale 1, 3 = 1000
  default_network: networkRef.optional(), // Network pk or symbol; omitted when absent (= no default network)
};
const linkFields = {
  network: networkRef, // Network pk (number) or Network symbol (string, resolved via the network list)
  withdraw_fee: decimalString,
  withdraw_max: decimalString,
  withdraw_min: decimalString,
  // models/network_currency.py:51 is SmallIntegerField(null=True) without blank, so the form requires
  // it; the 0..36 range is this tool's own guard (from the brief), not a server rule.
  decimals: linkDecimalsSchema,
  // Required here even though the form allows blank: "" (native coin) must be a deliberate choice,
  // because it is part of the key used to detect an existing link. Case-sensitive.
  contract_address: text255,
  alias: text255.optional(),
  high_volume_withdraw_threshold: decimalString.optional(),
  confirmation_deposit_min: decimalString.optional(),
  detection_deposit_min: decimalString.optional(),
  deposit_fee: decimalString.optional(),
  deposit_max: decimalString.optional(),
  // Checkboxes: "on" when true, left out when false. Required so enabling deposits/withdrawals is never implicit.
  deposit_enabled: z.boolean(),
  withdraw_enabled: z.boolean(),
  high_volume_withdraw_enabled: z.boolean(),
  withdraw_gateway_enabled: z.boolean(),
};
export const NetworkLinkSchema = z.strictObject(linkFields);
export const NetworkLinkDefaultsSchema = z.strictObject(linkFields).partial();
const CurrencyEntrySchema = z.strictObject({
  ...currencyFields,
  network_links: z.array(z.record(z.string(), z.unknown())).optional(),
});
export const CurrencyDefaultsSchema = z.strictObject(currencyFields).partial();
export type NetworkLink = z.infer<typeof NetworkLinkSchema>;
export type Currency = Omit<z.infer<typeof CurrencyEntrySchema>, "network_links"> & { network_links: NetworkLink[] };

/** Persian fields kept with the batch. The translation step does not send them anywhere yet. */
export const FaTranslationSchema = z.strictObject({
  fa_name: z.string().min(1, "fa_name must not be empty"),
  fa_symbol: z.string().min(1, "fa_symbol must not be empty"),
});
export const TranslationsSchema = z.strictObject({
  fa: z.record(z.string().min(1, "translation key must not be empty"), FaTranslationSchema).optional(),
});
export type Translations = z.infer<typeof TranslationsSchema>;

/** Per-row desk export facts for the currency report (owner adds network links in admin by hand). */
export const ListingRowSchema = z.strictObject({
  symbol: requiredText,
  desk_network: requiredText,
  contract_address: text255,
  decimals: linkDecimalsSchema,
  native_quote: currencySymbolSchema,
});
export type ListingRow = z.infer<typeof ListingRowSchema>;

/** The key that identifies a link on one currency: (network, contract_address, alias). blank == null. */
export const linkKey = (l: { network: NetworkRef; contract_address: string; alias?: string }) =>
  JSON.stringify([l.network, l.contract_address, l.alias ?? ""]);

const RootSchema = z
  .strictObject({
    batch: z.string().optional(), // free-form batch label
    tokens: z.array(TokenSchema).min(1, "tokens[] must contain at least one token").optional(),
    // Merged into every markets[] entry (entry wins). Nothing is defaulted by the tool itself.
    market_defaults: MarketDefaultsSchema.optional(),
    markets: z.array(z.record(z.string(), z.unknown())).min(1, "markets[] must contain at least one market").optional(),
    // Merged into every currencies[] entry / every network_links[] entry (entry wins). No built-in defaults.
    currency_defaults: CurrencyDefaultsSchema.optional(),
    network_link_defaults: NetworkLinkDefaultsSchema.optional(),
    currencies: z.array(z.record(z.string(), z.unknown())).min(1, "currencies[] must contain at least one currency").optional(),
    // Persian copy for the content panel. Validated and stored only: the translation step is still a stub
    // (the content-panel write API is unknown). Unknown locales and unknown fields are rejected.
    translations: TranslationsSchema.optional(),
    listing_rows: z.array(ListingRowSchema).optional(),
  })
  .superRefine((m, ctx) => {
    if (!m.tokens && !m.markets && !m.currencies) ctx.addIssue({ code: "custom", path: [], message: "manifest needs tokens[], currencies[] or markets[]" });
    const seen = new Map<string, number>();
    (m.tokens ?? []).forEach((t, i) => {
      const prev = seen.get(t.symbol);
      if (prev !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["tokens", i, "symbol"],
          message: `duplicate symbol "${t.symbol}" (also tokens[${prev}])`,
        });
      } else seen.set(t.symbol, i);
    });
  });

export type Manifest = {
  batch?: string;
  tokens: Token[];
  currencies: Currency[];
  markets: Market[];
  translations?: Translations;
  listing_rows?: ListingRow[];
};
export type Token = z.infer<typeof TokenSchema>;

const fmtIssue = (path: PropertyKey[], msg: string) =>
  `manifest ${path.length ? path.map(String).join(".") : "(root)"}: ${msg}`;

/** Validates the whole document; returns every error found, not just the first. */
export function parseManifest(raw: unknown): { manifest?: Manifest; errors: string[] } {
  const root = RootSchema.safeParse(raw);
  if (!root.success) return { errors: root.error.issues.map((i) => fmtIssue(i.path, i.message)) };
  const errors: string[] = [];
  const markets: Market[] = [];
  const pairs = new Map<string, number>();
  (root.data.markets ?? []).forEach((entry, i) => {
    const merged: Record<string, unknown> = { ...root.data.market_defaults, ...entry };
    const res = MarketSchema.safeParse(merged);
    if (!res.success) {
      for (const iss of res.error.issues) {
        const missing = iss.path.length === 1 && merged[String(iss.path[0])] === undefined;
        errors.push(fmtIssue(["markets", i, ...iss.path], missing ? "required (set it on the market or in market_defaults)" : iss.message));
      }
      return;
    }
    const m = res.data;
    const refKey = (v: CurrencyRef) => (typeof v === "string" ? v.toLowerCase() : String(v));
    if (refKey(m.base_currency) === refKey(m.quote_currency)) errors.push(fmtIssue(["markets", i], `base_currency and quote_currency are both ${m.base_currency}`));
    const key = `${refKey(m.base_currency)}/${refKey(m.quote_currency)}`;
    const prev = pairs.get(key);
    if (prev !== undefined) errors.push(fmtIssue(["markets", i], `duplicate pair base_currency/quote_currency ${key} (also markets[${prev}])`));
    else pairs.set(key, i);
    markets.push(m);
  });
  const currencies = parseCurrencies(root.data, errors);
  if (errors.length) return { errors };
  const listingRows: ListingRow[] = [];
  (root.data.listing_rows ?? []).forEach((entry, i) => {
    const res = ListingRowSchema.safeParse(entry);
    if (!res.success) {
      for (const iss of res.error.issues) errors.push(fmtIssue(["listing_rows", i, ...iss.path], iss.message));
      return;
    }
    listingRows.push(res.data);
  });
  if (errors.length) return { errors };
  return {
    errors: [],
    manifest: {
      batch: root.data.batch,
      tokens: root.data.tokens ?? [],
      currencies,
      markets,
      translations: root.data.translations,
      listing_rows: listingRows.length ? listingRows : undefined,
    },
  };
}

/** Parses one entry merged with its defaults; reports a missing field as "required (... or in <defaults>)". */
function parseMerged<T>(
  schema: z.ZodType<T>,
  defaults: Record<string, unknown> | undefined,
  entry: Record<string, unknown>,
  path: PropertyKey[],
  defaultsName: string,
  errors: string[],
): T | undefined {
  const merged: Record<string, unknown> = { ...defaults, ...entry };
  const res = schema.safeParse(merged);
  if (res.success) return res.data;
  for (const iss of res.error.issues) {
    const missing = iss.path.length === 1 && merged[String(iss.path[0])] === undefined;
    errors.push(fmtIssue([...path, ...iss.path], missing ? `required (set it here or in ${defaultsName})` : iss.message));
  }
  return undefined;
}

function parseCurrencies(
  root: { currencies?: Record<string, unknown>[]; currency_defaults?: Record<string, unknown>; network_link_defaults?: Record<string, unknown> },
  errors: string[],
): Currency[] {
  const out: Currency[] = [];
  const symbols = new Map<string, number>();
  (root.currencies ?? []).forEach((entry, i) => {
    const c = parseMerged(CurrencyEntrySchema, root.currency_defaults, entry, ["currencies", i], "currency_defaults", errors);
    if (!c) return;
    // Symbols are compared case-insensitively against the admin too, so the batch must not hold two spellings.
    const lower = c.symbol.toLowerCase();
    const prev = symbols.get(lower);
    if (prev !== undefined) errors.push(fmtIssue(["currencies", i, "symbol"], `duplicate symbol "${c.symbol}" (case-insensitive; also currencies[${prev}])`));
    else symbols.set(lower, i);
    const links: NetworkLink[] = [];
    const keys = new Map<string, number>();
    (c.network_links ?? []).forEach((le, j) => {
      const path = ["currencies", i, "network_links", j];
      const l = parseMerged(NetworkLinkSchema, root.network_link_defaults, le, path, "network_link_defaults", errors);
      if (!l) return;
      if (compareDecimal(l.withdraw_min, l.withdraw_max) > 0) errors.push(fmtIssue(path, `withdraw_min ${l.withdraw_min} is greater than withdraw_max ${l.withdraw_max}`));
      const k = linkKey(l);
      const pj = keys.get(k);
      if (pj !== undefined) errors.push(fmtIssue(path, `duplicate link (network ${l.network}, contract_address "${l.contract_address}", alias "${l.alias ?? ""}"; also network_links[${pj}])`));
      else keys.set(k, j);
      links.push(l);
    });
    const { network_links: _drop, ...fields } = c;
    out.push({ ...fields, network_links: links });
  });
  return out;
}

export type LoadedManifest = { file: string; dir: string; manifest: Manifest };

export class ManifestError extends Error {
  constructor(public readonly errors: string[]) {
    super(errors.join("\n"));
  }
}

export function loadManifest(file: string): LoadedManifest {
  const abs = path.resolve(file);
  let text: string;
  try {
    text = readFileSync(abs, "utf8");
  } catch (e) {
    throw new ManifestError([`cannot read manifest ${abs}: ${(e as Error).message}`]);
  }
  const ext = path.extname(abs).toLowerCase();
  let raw: unknown;
  try {
    if (ext === ".json") raw = JSON.parse(text);
    else if (ext === ".yaml" || ext === ".yml") raw = parseYaml(text);
    else throw new Error(`unsupported extension "${ext}" (use .yaml, .yml or .json)`);
  } catch (e) {
    throw new ManifestError([`cannot parse manifest ${abs}: ${(e as Error).message}`]);
  }
  const res = parseManifest(raw);
  if (!res.manifest) throw new ManifestError(res.errors);
  return { file: abs, dir: path.dirname(abs), manifest: res.manifest };
}
