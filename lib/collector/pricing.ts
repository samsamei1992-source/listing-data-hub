/** Convert 24h quote volume into USD.

Stable quotes are treated as one dollar. IRT and TMN are toman; RLS and IRR
are rial (10 rial = 1 toman). The Nobitex USDT-RLS rate and the Wallex
USDT-TMN rate are the sources for those quotes. Every other quote uses the
last USDT price of that asset.
*/

const STABLES = [
  "USDT",
  "USDC",
  "USD",
  "FDUSD",
  "BUSD",
  "TUSD",
  "DAI",
  "USDE",
  "USD1",
  "RLUSD",
  "USDS",
  "USDG",
  "HUSD",
  "CUSD",
  "VUSD",
  "USDP",
  "U",
];

export class PriceBook {
  usd = new Map<string, number>(STABLES.map((asset) => [asset, 1]));
  rialPerUsdt: number | null = null;
  tomanPerUsdt: number | null = null;
  notes: string[] = [];

  setUsd(asset: string | null | undefined, price: number | null): void {
    if (!asset || price == null || price <= 0) return;
    this.usd.set(asset.toUpperCase(), price);
  }

  setRialRate(rialPerUsdt: number | null, source: string): void {
    if (!rialPerUsdt || rialPerUsdt <= 0) return;
    this.rialPerUsdt = rialPerUsdt;
    this.setUsd("RLS", 1 / this.rialPerUsdt);
    this.setUsd("IRR", 1 / this.rialPerUsdt);
    this.notes.push(`RLS via ${source}: ${this.rialPerUsdt.toFixed(0)} rial/USDT`);
    if (this.tomanPerUsdt == null) {
      this.setTomanRate(this.rialPerUsdt / 10, `${source} / 10`);
    }
  }

  setTomanRate(tomanPerUsdt: number | null, source: string): void {
    if (!tomanPerUsdt || tomanPerUsdt <= 0) return;
    this.tomanPerUsdt = tomanPerUsdt;
    const tomanUsd = 1 / this.tomanPerUsdt;
    this.setUsd("TMN", tomanUsd);
    this.setUsd("IRT", tomanUsd);
    this.notes.push(`IRT/TMN via ${source}: ${this.tomanPerUsdt.toFixed(0)} toman/USDT`);
  }

  /** Ingest a BASEUSDT last price, or a USDTFIAT price. */
  absorbUsdtPair(symbol: string | null | undefined, price: number | null): void {
    if (!symbol || price == null || price <= 0) return;
    const pair = symbol.toUpperCase();
    if (pair.endsWith("USDT") && pair !== "USDT") {
      this.setUsd(pair.slice(0, -4), price);
      return;
    }
    if (pair.startsWith("USDT") && pair.length > 4 && !this.usd.has(pair.slice(4))) {
      this.setUsd(pair.slice(4), 1 / price);
    }
  }

  toUsd(quote: string | null | undefined, volumeQuote: number | null): number | null {
    if (volumeQuote == null) return null;
    const price = this.usd.get((quote ?? "").toUpperCase());
    if (price == null) return null;
    return volumeQuote * price;
  }
}
