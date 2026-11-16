import { arr, CollectError, getJson, obj, text } from "./http";

const PATH = "/bapi/defi/v1/public/wallet-direct/buw/wallet/cex/alpha/all/token/list";

/** Both hosts publish the same Binance catalog; a blocked host must not prevent contract/logo checks. */
export async function fetchBinanceAlphaCatalog(): Promise<{ rows: Record<string, unknown>[]; sourceUrl: string }> {
  const errors: string[] = [];
  for (const host of ["https://www.binance.com", "https://www.binance.info"]) {
    const sourceUrl = host + PATH;
    try {
      const payload = obj(await getJson(sourceUrl, undefined, 6_000));
      if (!["000000", "0"].includes(text(payload.code))) throw new CollectError(`Binance Alpha code ${text(payload.code)}`);
      const rows = arr(payload.data).map(obj);
      if (!rows.length) throw new CollectError("Binance Alpha returned an empty catalog");
      return { rows, sourceUrl };
    } catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
  }
  throw new CollectError(errors.join("; "));
}
