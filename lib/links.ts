/**
 * Trading-page URL map. Verification notes live in docs/features/deep-links.md.
 * marketUrl returns null when no pattern was confirmed.
 */

export type LinkInput = {
  base: string;
  quote?: string | null;
  chain?: string | null;
  contract?: string | null;
};

const ALPHA_SLUG: Record<string, string> = {
  Ethereum: "eth",
  BSC: "bsc",
  Base: "base",
  Solana: "sol",
  Arbitrum: "arb",
  Tron: "trx",
  Sui: "sui",
};

function clean(value: string | null | undefined): string {
  return (value ?? "").trim();
}

function quoteOr(input: LinkInput, fallback: string): string {
  return (clean(input.quote) || fallback).toUpperCase();
}

function baseOf(input: LinkInput): string {
  return clean(input.base).toUpperCase();
}

/** Pick the base that matches a live symbol, so 1000PEPEUSDT does not link as PEPEUSDT. */
export function tradeBase(
  input: { bases?: string[]; symbols?: string[]; quote?: string | null },
  fallback: string,
): string {
  const quote = (input.quote ?? "").toUpperCase();
  const symbols = (input.symbols ?? []).map((symbol) => symbol.toUpperCase().replace(/[-_]/g, ""));
  const bases = (input.bases ?? []).map((base) => base.toUpperCase()).filter(Boolean);
  const matched = quote ? bases.find((base) => symbols.includes(`${base}${quote}`)) : undefined;
  return matched || bases[0] || fallback;
}

export function alphaSlug(chain: string | null | undefined): string | null {
  if (!chain) return null;
  return ALPHA_SLUG[chain] ?? null;
}

/** Prefer the Binance Alpha contract, then any confirmed contract on a linkable chain. */
export function pickAlphaContract(
  networks: Array<{ chain: string; contractAddress: string; ambiguous?: boolean; source?: string }> | undefined,
): { chain: string; contract: string } | null {
  const rows = (networks ?? []).filter((row) => row.contractAddress && alphaSlug(row.chain));
  const chosen =
    rows.find((row) => row.source === "binance-alpha" && !row.ambiguous) ??
    rows.find((row) => !row.ambiguous) ??
    rows.find((row) => row.source === "binance-alpha") ??
    rows[0];
  if (!chosen) return null;
  return { chain: chosen.chain, contract: chosen.contractAddress };
}

export function marketUrl(exchange: string, market: string, input: LinkInput): string | null {
  const base = baseOf(input);
  if (!base && !(exchange === "Binance" && market === "alpha")) return null;

  if (exchange === "Binance" && market === "spot") {
    return `https://www.binance.com/en/trade/${base}_${quoteOr(input, "USDT")}`;
  }
  if (exchange === "Binance" && market === "futures") {
    return `https://www.binance.com/en/futures/${base}${quoteOr(input, "USDT")}`;
  }
  if (exchange === "Binance" && market === "alpha") {
    const slug = alphaSlug(input.chain);
    const contract = clean(input.contract);
    if (!slug || !contract) return null;
    return `https://www.binance.com/en/alpha/${slug}/${contract}`;
  }
  if (exchange === "OKX" && market === "spot") {
    return `https://www.okx.com/trade-spot/${base.toLowerCase()}-${quoteOr(input, "USDT").toLowerCase()}`;
  }
  if (exchange === "OKX" && market === "futures") {
    return `https://www.okx.com/trade-swap/${base.toLowerCase()}-${quoteOr(input, "USDT").toLowerCase()}-swap`;
  }
  if (exchange === "Bybit" && market === "spot") {
    return `https://www.bybit.com/trade/spot/${base}/${quoteOr(input, "USDT")}`;
  }
  if (exchange === "Bybit" && market === "futures") {
    return `https://www.bybit.com/trade/usdt/${base}${quoteOr(input, "USDT")}`;
  }
  if (exchange === "CoinEx" && market === "spot") {
    return `https://www.coinex.com/en/exchange/${base.toLowerCase()}-${quoteOr(input, "USDT").toLowerCase()}`;
  }
  if (exchange === "CoinEx" && market === "futures") {
    return `https://www.coinex.com/en/futures/${base.toLowerCase()}-${quoteOr(input, "USDT").toLowerCase()}`;
  }
  if (exchange === "LBank" && market === "spot") {
    return `https://www.lbank.com/trade/${base.toLowerCase()}_${quoteOr(input, "USDT").toLowerCase()}`;
  }
  if (exchange === "LBank" && market === "futures") {
    return `https://www.lbank.com/futures/${base.toLowerCase()}${quoteOr(input, "USDT").toLowerCase()}`;
  }
  if (exchange === "Ourbit" && market === "spot") {
    return `https://www.ourbit.com/exchange/${base}${quoteOr(input, "USDT")}`;
  }
  if (exchange === "Ourbit" && market === "futures") {
    return `https://futures.ourbit.com/exchange/${base}${quoteOr(input, "USDT")}`;
  }
  if (exchange === "Bitunix" && market === "spot") {
    return `https://www.bitunix.com/spot-trade/${base}${quoteOr(input, "USDT")}`;
  }
  if (exchange === "Bitunix" && market === "futures") {
    return `https://www.bitunix.com/contract-trade/${base}${quoteOr(input, "USDT")}`;
  }
  if (exchange === "Nobitex" && market === "spot") {
    return `https://nobitex.ir/panel/trade/${base}${quoteOr(input, "RLS")}`;
  }
  if (exchange === "Nobitex" && market === "margin") {
    return "https://nobitex.ir/margin";
  }
  if (exchange === "Wallex" && market === "spot") {
    return `https://wallex.ir/app/trade/${base}${quoteOr(input, "TMN")}`;
  }
  if (exchange === "Bitpin" && market === "spot") {
    return `https://bitpin.ir/trade/${base}_${quoteOr(input, "IRT")}/?side=buy`;
  }
  if (exchange === "Bitpin" && market === "margin") {
    return `https://bitpin.ir/trade/${base}_${quoteOr(input, "USDT")}/margin/`;
  }
  if (exchange === "Bitpin" && market === "convert") {
    return `https://bitpin.ir/otc/buy/${base}_${quoteOr(input, "IRT")}/`;
  }
  if (exchange === "Tabdeal" && market === "spot") {
    return `https://tabdeal.org/panel/trade/${base}_${quoteOr(input, "IRT")}`;
  }
  if (exchange === "Tabdeal" && market === "futures") {
    return `https://tabdeal.org/panel/futures/${base}${quoteOr(input, "USDT")}`;
  }
  if (exchange === "Tabdeal" && market === "alpha") {
    return "https://tabdeal.org/tdex";
  }
  if (exchange === "Tabdeal" && market === "margin") {
    return "https://tabdeal.org/margin";
  }
  if (exchange === "Tabdeal" && market === "convert") {
    return "https://tabdeal.org/swap";
  }
  return null;
}
