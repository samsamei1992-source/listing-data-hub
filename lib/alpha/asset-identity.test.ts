import assert from "node:assert/strict";
import test from "node:test";
import { cmcMatchesContract, createAssetIdentityResolver, resolveAssetIdentity, verifiedIdentityLogo } from "./asset-identity";
import { REVIEWED_ASSETS, reviewedAsset } from "./reviewed-assets";
import { buildBatchContext, type ContractSql } from "./listing-store";
import { inputsForExport } from "./batch-readiness";
import { buildBatchFolder } from "./bundle";
import type { Checklist, ChecklistRow } from "./types";
import { makePng } from "../../listing-cli/scripts/pnggen";
import { quotedMarket, zeroTax } from "./test-helpers";

function checklist(rows: ContractSql[]): Checklist {
  return { selectionId: "test", name: "Test", pending: 0, total: rows.length, catalogLoaded: true, catalogError: "",
    rows: rows.map(r => ({ canonical: r.canonical, network: r.chain_name, contractAddress: r.contract_address,
      checkedAt: new Date().toISOString(), rangoRoute: "yes", exchangeName: r.canonical,
      rangoQuote: quotedMarket(r.chain_id, r.contract_address),
      liquiditySource: "dexscreener",
      taxCheck: zeroTax(r.chain_id, r.contract_address),
      faName: "برچسب اشتباه", faSymbol: "نماد اشتباه", ambiguous: false,
      flags: "logo_missing;logo_unchecked;fa_missing",
    } as ChecklistRow)),
  };
}
function records(): ContractSql[] {
  return REVIEWED_ASSETS.map(r => ({ canonical: r.symbol, chain_id: r.chain,
    chain_name: ({ ethereum: "Ethereum", bsc: "BSC", base: "Base" } as Record<string, string>)[r.chain]!,
    kind: "token", contract_address: r.address, ambiguous: false, decimals: 18,
    ucid: ({ DNA: 38174, FIGHT: 32270, MIA: 35443 } as Record<string, number>)[r.symbol] ?? r.ucid,
    liquidity_usd: "1000" }));
}

test("reviewed metadata is scoped to the contract/network, not just the ticker", () => {
  assert.equal(reviewedAsset("DNA", "BSC", "0xa991f61940095aea0724ef54077223b048c5cf7b")?.ucid, 42524);
  assert.equal(reviewedAsset("DNA", "Ethereum", "0xa991f61940095aea0724ef54077223b048c5cf7b"), null);
  assert.equal(reviewedAsset("DNA", "BSC", "0xdifferent"), null);
});

test("generic metadata must match both network and contract, preserving non-EVM case", () => {
  const data = { platforms: [{ contractChainId: 1, contractAddress: "0xAbCd" }] };
  assert.equal(cmcMatchesContract(data, "Ethereum", "0xabcd"), true);
  assert.equal(cmcMatchesContract(data, "Base", "0xabcd"), false);
  assert.equal(cmcMatchesContract(data, "Ethereum", "0xother"), false);
  const sol = { platforms: [{ contractPlatform: "Solana", contractAddress: "AbCd" }] };
  assert.equal(cmcMatchesContract(sol, "Solana", "AbCd"), true);
  assert.equal(cmcMatchesContract(sol, "Solana", "abcd"), false);
});

test("new cases use verified CMC names instead of ticker fallbacks", async () => {
  const transport: typeof fetch = async () => Response.json({ data: { id: 987654, name: "Correct Project", symbol: "NEW", platforms: [{ contractChainId: 8453, contractAddress: "0xabc" }] } });
  const identity = await resolveAssetIdentity({ symbol: "NEW", chain: "Base", address: "0xabc", ucid: 987654 }, transport);
  assert.equal(identity?.name, "Correct Project");
  assert.equal(await resolveAssetIdentity({ symbol: "NEW", chain: "Ethereum", address: "0xabc", ucid: 987654 }, transport), null);
});

test("all 45 reviewed labels and corrected IDs reach CSV with verified logo sources", async () => {
  const rows = records();
  const urls: string[] = [];
  const transport: typeof fetch = async input => {
    urls.push(String(input));
    assert.match(String(input), /^https:\/\/s2\.coinmarketcap\.com\/static\/img\/coins\/200x200\/\d+\.png$/);
    return new Response(new Uint8Array(makePng(256, 256)), { headers: { "Content-Type": "image/png" } });
  };
  const context = await buildBatchContext("test", checklist(rows), rows, transport);
  assert.equal(context.readiness.readyCount, 45);
  for (const r of REVIEWED_ASSETS) {
    const token = context.inputs.find(t => t.canonical === r.symbol)!;
    assert.deepEqual([token.ucid, token.exchangeName, token.faName, token.faSymbol], [r.ucid, r.name, r.faName, r.faSymbol]);
    assert.equal(token.svg, null);
    assert.ok(token.png);
    assert.equal(context.checklistRows.find(t => t.canonical === r.symbol)?.exchangeName, r.name);
    assert.equal(context.checklistRows.find(t => t.canonical === r.symbol)?.faSource, "reviewed");
    assert.equal(context.checklistRows.find(t => t.canonical === r.symbol)?.info, "pass");
  }
  const built = buildBatchFolder({ tokens: inputsForExport(context.inputs, context.readiness) });
  assert.ok("folder" in built);
  const csv = Buffer.from(built.folder.files["tokens.csv"]!).toString();
  assert.match(csv, /DNA,NeoSoul,bsc,.*?,18,42524,نئو سول,دی ان ای,BNB/);
  assert.match(csv, /FIGHT,FIGHT,bsc,.*?,18,38963,/);
  assert.match(csv, /MIA,MIA,bsc,.*?,18,36535,/);
  assert.match(csv, /ROLL,RollX,base,/);
  for (const id of [42524,24087,36535,35114,28458,9674,38481]) assert.ok(urls.some(url => url.endsWith(`/${id}.png`)));
});

test("unverified identity and unavailable corrected artwork block exports", async () => {
  const unknown = { ...records()[0]!, canonical: "UNKNOWN", ucid: 987654 };
  const transport: typeof fetch = async () => Response.json({ data: { id: 987654, name: "Wrong Token", platforms: [] } });
  const context = await buildBatchContext("test", checklist([unknown]), [unknown], transport);
  assert.equal(context.readiness.readyCount, 0);
  assert.match(context.inputs[0]!.contracts[0]!.identityError!, /not verified/);
  const missingLogo: typeof fetch = async () => new Response("unavailable", { status: 503 });
  const dna = records().find(r => r.canonical === "DNA")!;
  const blocked = await buildBatchContext("test", checklist([dna]), [dna], missingLogo);
  assert.equal(blocked.readiness.readyCount, 0);
  assert.equal(blocked.inputs[0]!.png, null);
  assert.equal(blocked.inputs[0]!.svg, null);
});

test("verified artwork cannot be an HTML response disguised as a successful download", async () => {
  const r = REVIEWED_ASSETS[0]!;
  await assert.rejects(() => verifiedIdentityLogo({ ...r, sourceUrl: "test" }, async () => new Response("<html>error</html>")), /not a supported PNG/);
});

test("CMC platform names recognize Sui, Tron and Robinhood without crossing networks or Move types", () => {
  const sui = { platforms: [{ contractPlatform: "Sui Network", contractChainId: -1, contractAddress: "0x123::blue::BLUE" }] };
  assert.equal(cmcMatchesContract(sui, "Sui", "0x123::blue::BLUE"), true);
  assert.equal(cmcMatchesContract(sui, "Sui", "0x123::blue::blue"), false);
  assert.equal(cmcMatchesContract(sui, "Ethereum", "0x123::blue::BLUE"), false);
  assert.equal(cmcMatchesContract({ platforms: [{ contractPlatform: "Tron20", contractAddress: "TAbCd" }] }, "Tron", "TAbCd"), true);
  assert.equal(cmcMatchesContract({ platforms: [{ contractPlatform: "Robinhood Chain", contractChainId: 4663, contractAddress: "0xabc" }] }, "Robinhood", "0xABC"), true);
});

test("a public directory candidate repairs a missing or stale UCID only after exact network validation", async () => {
  const transport: typeof fetch = async input => {
    const url = String(input);
    if (url.includes("cryptos.json")) return Response.json({ fields: ["id", "address"], values: [[456, ["0xAbC"]], [789, ["0xAbC"]]] });
    const id = Number(new URL(url).searchParams.get("id"));
    return Response.json({ data: { id, name: `Project ${id}`, platforms: [{ contractChainId: id === 456 ? 8453 : 1, contractAddress: id === 123 ? "0xother" : "0xabc" }] } });
  };
  for (const ucid of [null, 123]) {
    const identity = await resolveAssetIdentity({ symbol: "SAME", chain: "Base", address: "0xabc", ucid }, transport);
    assert.equal(identity?.ucid, 456);
  }
  const missing = await resolveAssetIdentity({ symbol: "SAME", chain: "Solana", address: "0xabc", ucid: 123 }, transport);
  assert.equal(missing, null);
});

test("identity resolution shares one metadata request for every network of a token", async () => {
  let calls = 0;
  const resolve = createAssetIdentityResolver(async () => {
    calls++;
    return Response.json({ data: { id: 12345, name: "One Project", platforms: [
      { contractChainId: 1, contractAddress: "0xa" }, { contractChainId: 8453, contractAddress: "0xb" },
    ] } });
  });
  const identities = await Promise.all([
    resolve({ symbol: "ONE", chain: "Ethereum", address: "0xa", ucid: 12345 }),
    resolve({ symbol: "ONE", chain: "Base", address: "0xb", ucid: 12345 }),
  ]);
  assert.equal(calls, 1);
  assert.ok(identities.every(Boolean));
});

test("an unrelated ticker contract does not block a unique contract-verified network", async () => {
  const base: ContractSql = { canonical: "SAME", chain_id: "bsc", chain_name: "BSC", kind: "token",
    contract_address: "0xa", ambiguous: true, decimals: 18, ucid: 12345, liquidity_usd: "1000", binance_alpha: true };
  const rows = [base, { ...base, contract_address: "0xb", binance_alpha: false }];
  const transport: typeof fetch = async input => String(input).endsWith(".png")
    ? new Response(new Uint8Array(makePng(256, 256)))
    : Response.json({ data: { id: 12345, name: "Verified Project", platforms: [{ contractChainId: 56, contractAddress: "0xa" }] } });
  const checks = checklist(rows);
  checks.rows.forEach(row => { row.ambiguous = true; row.flags += ";ambiguous_contract"; });
  const context = await buildBatchContext("test", checks, rows, transport);
  assert.equal(context.readiness.readyCount, 1);
  assert.equal(context.readiness.tokens[0]?.picked?.contractAddress, "0xa");
  assert.equal(context.checklistRows[0]?.ambiguous, false);
  assert.ok(!context.checklistRows[0]?.flags.includes("ambiguous_contract"));
  assert.equal(context.checklistRows[1]?.ambiguous, true);
});

test("two official same-ticker projects stay blocked after both contracts are verified", async () => {
  const base: ContractSql = { canonical: "COLLISION", chain_id: "bsc", chain_name: "BSC", kind: "token",
    contract_address: "0xa", ambiguous: true, decimals: 18, ucid: 12345, liquidity_usd: "1000", binance_alpha: true };
  const rows = [base, { ...base, contract_address: "0xb", ucid: 67890 }];
  const transport: typeof fetch = async input => {
    const url = String(input);
    if (url.endsWith(".png")) return new Response(new Uint8Array(makePng(256, 256)));
    const id = Number(new URL(url).searchParams.get("id"));
    return Response.json({ data: { id, name: `Project ${id}`, platforms: [{ contractChainId: 56, contractAddress: id === 12345 ? "0xa" : "0xb" }] } });
  };
  const context = await buildBatchContext("test", checklist(rows), rows, transport);
  assert.equal(context.readiness.readyCount, 0);
  assert.ok(context.readiness.notReady[0]?.rows.some(row => row.reasons.includes("Conflicting contract identities for this ticker")));
});

test("an unresolved official contract cannot be replaced by a verified unrelated project on another network", async () => {
  const base: ContractSql = { canonical: "COLLISION", chain_id: "bsc", chain_name: "BSC", kind: "token",
    contract_address: "0xa", ambiguous: false, decimals: 18, ucid: 12345, liquidity_usd: "1000", binance_alpha: true };
  const rows = [base, { ...base, chain_id: "base", chain_name: "Base", contract_address: "0xb", binance_alpha: false }];
  const transport: typeof fetch = async input => String(input).endsWith(".png")
    ? new Response(new Uint8Array(makePng(256, 256)))
    : Response.json({ data: { id: 12345, name: "Unrelated Project", platforms: [{ contractChainId: 8453, contractAddress: "0xb" }] } });
  const context = await buildBatchContext("test", checklist(rows), rows, transport);
  assert.equal(context.readiness.readyCount, 0);
  assert.ok(context.readiness.notReady[0]?.rows.some(row => row.reasons.includes("Binance Alpha contract identity is not fully verified")));
});
