import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadEnv } from "../lib/collector/env";
import { fetchBinanceAlphaCatalog } from "../lib/collector/binance-alpha";
import { canonicalBase } from "../lib/collector/aliases";
import { ensureDecimals } from "../lib/collector/decimals";
import { closePool, getPool } from "../lib/db";
import { buildBatchContext, loadBatchRecords, type BatchContext } from "../lib/alpha/listing-store";
import { loadChecklistForTokens, loadRangoForContracts, saveDexscreenerReading, saveRangoReading } from "../lib/alpha/store";
import { loadIdentityEvidence, saveIdentityEvidence } from "../lib/alpha/identity-store";
import { assetAddressKey, normalizedAssetChain } from "../lib/alpha/reviewed-assets";
import { checkRangoContract, fetchRangoBook, pause, readLiquidity } from "../lib/alpha/markets";
import { nativeQuoteForChain } from "../lib/alpha/native-quote";
import { alphaNetworkSupported, rangoAssessmentReasons } from "../lib/alpha/policy";
import { REASON } from "../lib/alpha/batch-readiness";
import { createSelection, getSelection, saveResolvedLogo, updateSelection } from "../lib/logos/store";
import { identityLogoUrl } from "../lib/alpha/asset-identity";
import { text } from "../lib/collector/http";

loadEnv();
const args = process.argv.slice(2);
const value = (name: string) => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
const apply = args.includes("--apply");
const output = path.resolve(value("--out") ?? `data/alpha-audits/${new Date().toISOString().slice(0, 10)}`);
const cacheDir = value("--source-cache");
const key = (chain: string, address: string) => `${normalizedAssetChain(chain)}|${assetAddressKey(address)}`;

/** A local source archive makes a long audit resumable; all identities still pass normal contract validation. */
const sourceFetch: typeof fetch = cacheDir ? async (input, init) => {
  const url = new URL(String(input));
  const id = url.searchParams.get("id") ?? url.pathname.match(/\/(\d+)\.png$/)?.[1];
  const filename = url.hostname === "s3.coinmarketcap.com" && url.pathname.endsWith("/cryptos.json") ? "directory.json"
    : id && /^\d+$/.test(id) ? `${id}.${url.pathname.endsWith(".png") ? "png" : "json"}` : "";
  const file = filename ? path.join(cacheDir, filename) : "";
  if (file && existsSync(file) && Date.now() - statSync(file).mtimeMs < 86400_000) return new Response(new Uint8Array(readFileSync(file)));
  const response = await fetch(input, init);
  if (file && response.ok) { mkdirSync(cacheDir, { recursive: true }); writeFileSync(file, Buffer.from(await response.clone().arrayBuffer())); }
  return response;
} : fetch;

function primaryReasons(context: BatchContext, canonical: string): string[] {
  const token = context.inputs.find(row => row.canonical === canonical)!;
  const state = context.readiness.tokens.find(row => row.canonical === canonical)!;
  if (state.ready) return [];
  const tokenBlockers = new Set<string>([REASON.invalidSymbol, REASON.missingPersian, REASON.missingPersianSymbol,
    REASON.missingUcid, REASON.missingLogo, "Conflicting contract identities for this ticker", "Binance Alpha contract identity is not fully verified"]);
  const shared = [...new Set(state.rows.flatMap(row => row.reasons).filter(reason => tokenBlockers.has(reason)))];
  if (shared.length) return shared;
  // A confirmed, structurally eligible network only needs liquidity; errors on alternatives are not its blocker.
  const global = [...new Set(state.rows.filter(row => !row.chainId).flatMap(row => row.reasons))];
  if (global.length) return global;
  let candidates = token.contracts.filter(row => !row.identityError);
  if (candidates.length && candidates.every(row => !nativeQuoteForChain(row.chainId))) return [REASON.noNativeQuote];
  if (candidates.some(row => nativeQuoteForChain(row.chainId))) candidates = candidates.filter(row => nativeQuoteForChain(row.chainId));
  const relevant = state.rows.filter(row => !row.chainId || !candidates.length || candidates.some(candidate => candidate.chainId === row.chainId && (!row.contractAddress || candidate.contractAddress === row.contractAddress)));
  const groups = relevant.filter(row => row.chainId).sort((a, b) => a.reasons.length - b.reasons.length);
  return [...new Set([...relevant.filter(row => !row.chainId).flatMap(row => row.reasons), ...(groups[0]?.reasons ?? [])])];
}

function writeReport(context: BatchContext, filename: string, extra: Record<string, unknown>) {
  const tokens = context.readiness.tokens.map(state => {
    const input = context.inputs.find(row => row.canonical === state.canonical)!;
    return { ...state, name: input.exchangeName, ucid: input.ucid, logo: !!input.png, reasons: primaryReasons(context, state.canonical),
      contracts: input.contracts, checks: context.checklistRows.filter(row => row.canonical === state.canonical) };
  });
  const reasonCounts: Record<string, number> = {};
  for (const token of tokens) for (const reason of token.reasons) reasonCounts[reason] = (reasonCounts[reason] ?? 0) + 1;
  const report = { at: new Date().toISOString(), ...extra, total: tokens.length, ready: context.readiness.readyCount,
    notReady: context.readiness.notReadyCount, reasonCounts, tokens };
  writeFileSync(path.join(output, `${filename}.json`), JSON.stringify(report, null, 2));
  const cell = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const csv = [["symbol", "name", "ready", "network", "contract", "ucid", "logo_verified", "liquidity_usd", "blocking_reasons"],
    ...tokens.map(token => [token.canonical, token.name, token.ready, token.picked?.chainId, token.picked?.contractAddress,
      token.ucid, token.logo, token.picked?.liquidityUsd, token.reasons.join("; ")])].map(row => row.map(cell).join(",")).join("\n") + "\n";
  writeFileSync(path.join(output, `${filename}.csv`), csv);
  console.log(JSON.stringify({ report: filename, total: tokens.length, ready: report.ready, notReady: report.notReady, reasonCounts }));
  return report;
}

async function main() {
  if (args.includes("--refresh-routes") && !apply) throw new Error("--refresh-routes writes results; use --apply as well.");
  const accessErrorsOnly = args.includes("--retry-access-errors-only");
  if (accessErrorsOnly && !args.includes("--refresh-routes")) throw new Error("--retry-access-errors-only requires --refresh-routes");
  const requestedSelection = value("--selection");
  const existingSelection = requestedSelection ? await getSelection(requestedSelection) : null;
  if (requestedSelection && !existingSelection) throw new Error("The requested selection was not found");
  mkdirSync(output, { recursive: true });
  const catalogFile = value("--catalog");
  const catalog = catalogFile ? { rows: JSON.parse(readFileSync(catalogFile, "utf8")).data as Record<string, unknown>[], sourceUrl: "Binance public Alpha catalog (local source archive)" }
    : await fetchBinanceAlphaCatalog();
  if (!Array.isArray(catalog.rows) || !catalog.rows.length) throw new Error("The Binance source catalog is empty or invalid");
  const live = catalog.rows.filter(row => !row.fullyDelisted && !row.offline);
  const listed = await getPool().query<{ symbol: string }>(
    `SELECT DISTINCT a.symbol FROM v3.listing l JOIN v3.market m ON m.id=l.market_id
     JOIN v3.exchange e ON e.id=l.exchange_id JOIN v3.exchange_ticker t ON t.id=l.exchange_ticker_id
     JOIN v3.asset a ON a.id=t.asset_id WHERE e.code='binance' AND m.type='alpha' AND l.status='active' ORDER BY a.symbol`,
  );
  const records = await loadBatchRecords(listed.rows.map(row => row.symbol));
  const byContract = new Map(records.filter(row => row.binance_alpha).map(row => [key(row.chain_id, row.contract_address), row.canonical]));
  const canonicals = [...new Set(live.map(row => byContract.get(key(text(row.chainName || row.chainId), text(row.contractAddress))) ?? canonicalBase(text(row.symbol))))].sort();
  const storedOnly = listed.rows.map(row => row.symbol).filter(symbol => !canonicals.includes(symbol));
  const missingFromDesk = canonicals.filter(symbol => !listed.rows.some(row => row.symbol === symbol));
  console.log(JSON.stringify({ catalogContracts: live.length, tokens: canonicals.length, storedOnly, missingFromDesk }));
  const selectedRecords = await loadBatchRecords(canonicals);
  const checklist = await loadChecklistForTokens(canonicals);
  writeFileSync(path.join(output, "source-snapshot.json"), JSON.stringify({ at: new Date().toISOString(), sourceUrl: catalog.sourceUrl, live, checklist, records: selectedRecords }, null, 2));
  const evidence = await loadIdentityEvidence(selectedRecords.map(row => ({ symbol: row.canonical, chain: row.chain_id, address: row.contract_address })));
  let context = await buildBatchContext(value("--selection") ?? "", checklist, selectedRecords, sourceFetch, { evidence, budgetMs: 600_000 });
  const extra: Record<string, unknown> = { sourceUrl: catalog.sourceUrl, catalogObservedAt: catalogFile ? statSync(catalogFile).mtime.toISOString() : new Date().toISOString(),
    catalogContracts: live.length, storedOnly, missingFromDesk, applied: apply, selectionId: value("--selection") };
  const before = writeReport(context, apply ? "before-repairs" : "readiness", extra);
  if (!apply) return;
  await saveIdentityEvidence(context.verifiedIdentities);
  const existingLogos = await getPool().query<{ symbol: string; source_url: string }>(
    `SELECT a.symbol, f.source_url FROM v3.logo l JOIN v3.asset a ON a.id=l.asset_id
     JOIN v3.logo_file f ON f.id=l.logo_file_id WHERE a.symbol=ANY($1::text[]) AND l.variant='png' AND l.status='found'
       AND f.width_px=256 AND f.height_px=256`, [canonicals]);
  const alreadySaved = new Map(existingLogos.rows.map(row => [row.symbol, row.source_url]));
  const logos = context.inputs.filter(token => token.png && token.ucid && alreadySaved.get(token.canonical) !== identityLogoUrl({ ucid: token.ucid }));
  let logoCount = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (logos.length) {
      const token = logos.shift()!, contract = token.contracts.find(row => !row.identityError);
      if (!contract) continue;
      await saveResolvedLogo({ canonical: token.canonical, status: "found", png: token.png, svg: null,
        sourceUrl: identityLogoUrl({ ucid: token.ucid! }), chain: contract.chainName, contractAddress: contract.contractAddress });
      logoCount++;
    }
  }));
  extra.verifiedLogosSaved = logoCount;
  extra.verifiedLogosAvailable = context.inputs.filter(token => token.png && token.ucid).length;
  extra.verifiedContractIdentities = context.verifiedIdentities.length;
  console.log(JSON.stringify({ savedIdentities: context.verifiedIdentities.length, savedLogos: logoCount }));
  const missingDecimals = context.inputs.flatMap(token => token.contracts.filter(row => !row.identityError && !row.ambiguous && row.decimals === null && nativeQuoteForChain(row.chainId)));
  if (missingDecimals.length) await ensureDecimals(missingDecimals.map(row => ({ chain: row.chainName, contractAddress: row.contractAddress })), Date.now() + 45_000);
  if (args.includes("--refresh-routes")) {
    let book = await fetchRangoBook();
    if (!book.tokens.length) {
      const tokens = await loadRangoForContracts(context.inputs.flatMap(token => token.contracts.map(row => ({ chain: row.chainName, contractAddress: row.contractAddress }))));
      extra.rangoMetadataError = book.error;
      book = { tokens, error: book.error };
      console.log(JSON.stringify({ rangoMetadataError: book.error, cachedCatalogTokens: tokens.length }));
    }
    const queue = [...context.inputs];
    let processed = 0, recovered = 0;
    let nextRangoAt = 0;
    const awaitRangoSlot = async () => {
      while (Date.now() < nextRangoAt) await pause(Math.min(1000, nextRangoAt - Date.now()));
    };
    // The public client key shares its allowance. Serialize requests and respect provider cooldowns.
    await Promise.all(Array.from({ length: 1 }, async () => {
      while (queue.length) {
        const token = queue.shift()!;
        const candidates = token.contracts.filter(row => !row.identityError && !row.ambiguous && row.decimals !== null && nativeQuoteForChain(row.chainId) && alphaNetworkSupported(row.chainId))
          .filter(row => !accessErrorsOnly || /403|429|timeout|timed out|fetch failed|HTTP 5\d\d/i.test(row.rangoError ?? ""))
          .sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1));
        for (const contract of candidates) {
          const record = selectedRecords.find(row => row.canonical === token.canonical && row.chain_id === contract.chainId && row.contract_address === contract.contractAddress);
          if (!record?.contract_id) continue;
          let route = contract.rangoRoute ?? "";
          const assessment = contract.rangoQuote;
          const needsQuote = rangoAssessmentReasons(contract.chainId, contract.contractAddress, assessment)
            .some(reason => !reason.includes("exceeds 3%"));
          if (route !== "yes" || needsQuote) {
            await awaitRangoSlot();
            let reading = await checkRangoContract(contract.chainName, contract.contractAddress, token.canonical, book, undefined, contract.decimals, assessment);
            for (let retry = 0; retry < 3 && /429|timeout|timed out|fetch failed/i.test(reading.error); retry++) {
              const rateLimited = /429/.test(reading.error);
              const delay = rateLimited ? Math.max(reading.retryAfterMs ?? 0, 15_000 * 2 ** retry) : 2000 * (retry + 1);
              nextRangoAt = Date.now() + delay;
              console.log(JSON.stringify({ retrying: token.canonical, network: contract.chainId,
                reason: rateLimited ? "Rango rate limit" : "Rango connection error", retryInSeconds: Math.ceil(delay / 1000) }));
              await awaitRangoSlot();
              reading = await checkRangoContract(contract.chainName, contract.contractAddress, token.canonical, book, undefined, contract.decimals, reading.quote);
            }
            await saveRangoReading(record.contract_id, reading);
            if (reading.route === "yes" && route !== "yes") recovered++;
            route = reading.route;
            nextRangoAt = Date.now() + (/429/.test(reading.error) ? Math.max(reading.retryAfterMs ?? 0, 60_000) : 1500);
          }
          if (route === "yes") {
            if (contract.liquidityUsd == null) {
              const screen = await readLiquidity(contract.chainName, contract.contractAddress);
              await saveDexscreenerReading(record.contract_id, screen);
            }
            // Continue through every verified supported chain so the desk can compare execution quality.
          }
        }
        processed++;
        if (processed % 20 === 0) console.log(JSON.stringify({ routeTokensChecked: processed, total: canonicals.length, recoveredRoutes: recovered }));
      }
    }));
    extra.recoveredRoutes = recovered;
  }
  const selection = existingSelection
    ? await updateSelection(existingSelection.id, { canonicals })
    : await createSelection({ name: `Binance Alpha audit ${new Date().toISOString().slice(0, 10)}`, canonicals });
  if (!selection) throw new Error("The audit selection could not be saved");
  const refreshed = await loadChecklistForTokens(canonicals);
  context = await buildBatchContext(selection.id, refreshed, await loadBatchRecords(canonicals), sourceFetch,
    { evidence: context.verifiedIdentities, budgetMs: 600_000 });
  await saveIdentityEvidence(context.verifiedIdentities);
  const after = writeReport(context, "readiness", { ...extra, selectionId: selection.id, readyBeforeRepairs: before.ready });
  console.log(JSON.stringify({ selectionId: selection.id, ready: after.ready, notReady: after.notReady, output }));
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }).finally(closePool);
