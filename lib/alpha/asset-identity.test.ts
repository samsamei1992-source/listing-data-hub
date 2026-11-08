import assert from "node:assert/strict";
import test from "node:test";
import { cmcMatchesContract, resolveAssetIdentity, verifiedIdentityLogo } from "./asset-identity";
import { REVIEWED_ASSETS, reviewedAsset } from "./reviewed-assets";
import { buildBatchContext, type ContractSql } from "./listing-store";
import { inputsForExport } from "./batch-readiness";
import { buildBatchFolder } from "./bundle";
import type { Checklist, ChecklistRow } from "./types";
import { makePng } from "../../listing-cli/scripts/pnggen";

function checklist(rows: ContractSql[]): Checklist {
  return { selectionId: "test", name: "Test", pending: 0, total: rows.length, catalogLoaded: true, catalogError: "",
    rows: rows.map(r => ({ canonical: r.canonical, network: r.chain_name, contractAddress: r.contract_address,
      checkedAt: new Date().toISOString(), rangoRoute: "yes", exchangeName: r.canonical,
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
