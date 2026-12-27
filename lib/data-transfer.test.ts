import assert from "node:assert/strict";
import test from "node:test";

import { loadBoard } from "./desk";
import { loadOverview } from "./overview";
import { boardNetworksSql } from "./board-networks";
import { loadBoardSeries, weeklyMomentum, MAX_SERIES_TOKENS } from "./board-series";
import { momentumRatio } from "./listing-score";
import { loadBatchContext } from "./alpha/listing-store";
import { loadChecklist, loadRangoForContracts, saveDexscreenerReading, saveRangoReading } from "./alpha/store";
import { loadSideFromV3 } from "./alpha/v3-read";
import { quotedMarket, zeroTax } from "./alpha/test-helpers";
import { ALPHA_QUOTE_MAX_AGE_MS, rangoAssessmentReasons } from "./alpha/policy";

type Query = (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;

test("Rango quote evidence survives persistence with its provider timestamps; a newer pool read cannot freshen it", async () => {
  const at = new Date(), old = new Date(at.getTime() - ALPHA_QUOTE_MAX_AGE_MS - 1000);
  const quote = quotedMarket("ethereum", "0xabc", 1, 1, old.toISOString());
  let saved: unknown;
  await withDatabase(async (sql, params) => {
    if (sql.includes("INSERT INTO v3.run")) return { rows: [{ id: "1" }] };
    if (sql.includes("INSERT INTO v3.dex_check")) saved = JSON.parse(String(params?.[15]));
    if (sql.includes("FROM v3.dex_check_latest")) return { rows: [
      { canonical: "TEST", chain: "Ethereum", address: "0xabc", source: "rango", checked_at: old,
        has_market: true, route_found: true, quote_details: saved, error: null },
      { canonical: "TEST", chain: "Ethereum", address: "0xabc", source: "dexscreener", checked_at: at, liquidity_usd: "10000", error: null },
    ] };
    return { rows: [] };
  }, async () => {
    await saveRangoReading("42", { supported: "yes", route: "yes", error: "", quote });
    assert.deepEqual(saved, quote);
    const result = await loadSideFromV3([{ canonical: "TEST", chain: "Ethereum", contractAddress: "0xabc", ambiguous: false }]);
    const row = result.checks.rows[0]!;
    assert.deepEqual(row.rango_quote, quote);
    assert.match(rangoAssessmentReasons("ethereum", "0xabc", row.rango_quote).join(";"), /expired/);
  });
});

test("saving fallback liquidity records both provider attempts, including missing results", async () => {
  const writes: Array<{ source: unknown; liquidity: unknown }> = [];
  await withDatabase(async (sql, params) => {
    if (sql.includes("INSERT INTO v3.run")) return { rows: [{ id: "1" }] };
    if (sql.includes("INSERT INTO v3.dex_check")) writes.push({ source: params?.[14], liquidity: params?.[6] });
    return { rows: [] };
  }, async () => {
    const primary = { pairs: "0", topUrl: "", topDex: "", liquidity: "", volume: "", created: "", capped: false, error: "", pageUrl: "" };
    await saveDexscreenerReading("42", { ...primary, source: "geckoterminal", primary, liquidity: "123" });
    await saveDexscreenerReading("42", { ...primary, source: "geckoterminal", primary, error: "No verified pools" });
    assert.deepEqual(writes, [
      { source: "dexscreener", liquidity: null }, { source: "geckoterminal", liquidity: 123 },
      { source: "dexscreener", liquidity: null }, { source: "geckoterminal", liquidity: null },
    ]);
  });
});

test("trade tax evidence survives persistence on the honeypot check row", async () => {
  const tax = zeroTax("ethereum", "0xabc");
  await withDatabase(async sql => ({ rows: sql.includes("FROM v3.dex_check_latest") ? [
    { canonical: "TEST", chain: "Ethereum", address: "0xabc", source: "honeypot", checked_at: new Date(),
      quote_details: tax, error: null },
    { canonical: "TEST", chain: "Ethereum", address: "0xabc", source: "dexscreener", checked_at: new Date(),
      liquidity_usd: "10000", pair_count: 2, error: null },
  ] : [] }), async () => {
    const row = (await loadSideFromV3([{ canonical: "TEST", chain: "Ethereum", contractAddress: "0xabc", ambiguous: false }])).checks.rows[0]!;
    assert.deepEqual(row.tax_check, tax);
    assert.equal(row.dex_source, "dexscreener");
  });
});

test("checklist keeps fallback attribution and gives valid primary liquidity priority", async () => {
  const at = new Date();
  const base = { canonical: "TEST", chain: "Ethereum", address: "0xabc", checked_at: at, error: null };
  let primaryLiquidity: string | null = null;
  await withDatabase(async sql => ({ rows: sql.includes("FROM v3.dex_check_latest") ? [
    { ...base, source: "geckoterminal", liquidity_usd: "100", pair_count: 2, top_pair_url: "https://www.geckoterminal.com/eth/pools/example" },
    { ...base, source: "dexscreener", liquidity_usd: primaryLiquidity, pair_count: 0, top_pair_url: null },
  ] : [] }), async () => {
    const contracts = [{ canonical: "TEST", chain: "Ethereum", contractAddress: "0xabc", ambiguous: false }];
    const fallback = (await loadSideFromV3(contracts)).checks.rows[0]!;
    assert.equal(fallback.dex_source, "geckoterminal");
    assert.equal(fallback.dex_liquidity, "100");
    assert.match(fallback.dex_top_url, /geckoterminal/);
    primaryLiquidity = "0";
    const primary = (await loadSideFromV3(contracts)).checks.rows[0]!;
    assert.equal(primary.dex_source, "dexscreener");
    assert.equal(primary.dex_liquidity, "0", "a reported zero is distinct from missing liquidity");
  });
});

async function withDatabase(query: Query, run: () => Promise<void>) {
  const state = globalThis as unknown as { pool?: unknown };
  const previous = state.pool;
  const client = { query, release() {} };
  state.pool = { query, connect: async () => client };
  try {
    await run();
  } finally {
    state.pool = previous;
  }
}

test("board keeps token fields while excluding unrelated settings and metadata", async () => {
  const scoped: string[] = [];
  await withDatabase(async (sql, params) => {
    if (sql.includes("AS token,")) return { rows: [{ token: "BTC", exchange: "Binance", market: "spot", volume_usd: "25", bases: ["BTC"], symbols: ["BTCUSDT"], quote: "USDT" }] };
    if (sql.includes("FROM v3.app_setting")) {
      assert.match(sql, /WHERE key = ANY/);
      assert.deepEqual(params, [["rial_per_usdt", "toman_per_usdt", "price_notes"]]);
      return { rows: [{ key: "toman_per_usdt", value: 100_000 }] };
    }
    if (sql.includes("AS instruments")) return { rows: [{ as_of: "2026-11-14", instruments: "3" }] };
    if (sql.includes("SELECT canonical FROM")) {
      assert.deepEqual(params, [["BTC"]]);
      return { rows: [{ canonical: null }] }; // Catalog exists, BTC is not listed.
    }
    if (sql === boardNetworksSql) {
      assert.deepEqual(params, [["BTC"], []]);
      return { rows: [{ canonical: "BTC", chain: "Bitcoin", contract_address: "", source: "", ambiguous: false }] };
    }
    if (sql.includes("ANY($1::text[])")) {
      assert.deepEqual(params, [["BTC"]], "only visible symbols should cross the database boundary");
      scoped.push(sql);
      if (sql.includes("fa ON true")) return { rows: [{ symbol: "BTC", name: "Bitcoin", catalog_fa: null, fa_name: null }] };
      if (sql.includes("AS contract_address")) return { rows: [{ canonical: "BTC", chain: "Bitcoin", contract_address: "", source: "binance", ambiguous: false, decimals: 8, decimals_note: "" }] };
      if (sql.includes("bool_or(l.variant")) return { rows: [{ symbol: "BTC", png: true, svg: false }] };
      if (sql.includes("AS liquidity")) return { rows: [{ symbol: "BTC", liquidity: "1000" }] };
      return { rows: [] };
    }
    if (sql.includes("FROM v3.run")) return { rows: [] };
    throw new Error(`Unexpected query: ${sql}`);
  }, async () => {
    const board = await loadBoard();
    assert.equal(scoped.length, 7);
    assert.equal(board.rates.tomanPerUsdt, 100_000);
    assert.equal(board.instrumentCount, 3);
    assert.equal(board.tokens.length, 1);
    const token = board.tokens[0]!;
    assert.equal(token.name, "Bitcoin");
    assert.equal(token.totalVolumeUsd, 25);
    assert.equal(token.nobitexListed, false);
    assert.equal(token.logoPart, "png");
    assert.equal(token.networks[0]?.decimals, undefined, "board summaries omit detail-only decimal data");
    assert.equal(token.momentum, null);
    assert.equal(token.dexLiquidityUsd, 1000);
  });
});

test("overview receives compact latest-success rows instead of run-history details", async () => {
  await withDatabase(async (sql) => {
    if (sql.includes("regexp_split_to_table")) {
      assert.match(sql, /DISTINCT ON \(parts\[1\]\)/);
      assert.match(sql, /status=ok/);
      assert.match(sql, /ORDER BY parts\[1\], r.finished_at DESC NULLS LAST, r.id DESC/);
      return { rows: [
        { source: "Binance spot", finished_at: new Date("2026-11-14T04:20:00Z"), row_count: 100 },
        { source: "Bybit spot", finished_at: null, row_count: null },
      ] };
    }
    return { rows: [] };
  }, async () => {
    const overview = await loadOverview();
    assert.deepEqual(overview.sources, [
      { source: "Binance spot", collectedAt: "2026-11-14T04:20:00.000Z", rowCount: 100 },
      { source: "Bybit spot", collectedAt: null, rowCount: null },
    ]);
  });
});

test("Rango reads only batch chains, matching contracts and quote destinations", async () => {
  let calls = 0;
  await withDatabase(async (sql, params) => {
    calls++;
    assert.match(sql, /WHERE blockchain = ANY/);
    assert.match(sql, /upper\(symbol\) = 'USDT'/);
    assert.match(sql, /address = ''/);
    const quote = "0xdac17f958d2ee523a2206206994597c13d831ec7";
    assert.deepEqual(params, [["ETH", "SOLANA"], ["0xAbCd", "CaseSensitiveSolana", quote], ["0xabcd", quote]]);
    return { rows: [{ blockchain: "ETH", address: "0xAbCd", symbol: "TEST" }] };
  }, async () => {
    const rows = await loadRangoForContracts([
      { chain: "Ethereum", contractAddress: "0xAbCd" },
      { chain: "Solana", contractAddress: "CaseSensitiveSolana" },
    ]);
    assert.equal(rows.length, 1);
    assert.deepEqual(await loadRangoForContracts([{ chain: "unknown", contractAddress: "" }]), []);
    assert.equal(calls, 1, "unsupported chains should not read the catalog");
  });
});


test("weekly totals preserve momentum for missing days, unknown windows and zeros", () => {
  const examples: Array<Array<number | null>> = [
    Array(14).fill(null), Array(14).fill(0), Array(14).fill(10),
    [null, 10, null, 0, 0, 20, null, 5, null, 10, 15, null, 0, 20],
    [...Array(7).fill(null), ...Array(7).fill(10)],
    [...Array(7).fill(0), ...Array(7).fill(10)],
    [...Array(7).fill(10), ...Array(7).fill(0)],
  ];
  const total = (values: Array<number | null>) => {
    const known = values.filter((value): value is number => value !== null);
    return known.length ? String(known.reduce((sum, value) => sum + value, 0)) : null;
  };
  for (const days of examples) assert.equal(weeklyMomentum(total(days.slice(0, 7)), total(days.slice(7))), momentumRatio(days));
});

test("charts read only requested tokens and preserve missing days in packed arrays", async () => {
  let calls = 0;
  await withDatabase(async (sql, params) => {
    calls++;
    assert.deepEqual(params, [["BTC"]]);
    assert.match(sql, /array_agg/);
    return { rows: [{ symbol: "BTC", last_day: "2026-11-15", volumes: ["1", ...Array(12).fill(null), "0"] }] };
  }, async () => {
    assert.deepEqual(await loadBoardSeries([]), { days: [], volumes: {} });
    const result = await loadBoardSeries(["BTC", "BTC"]);
    assert.equal(result.days[0], "2026-11-02");
    assert.equal(result.days[13], "2026-11-15");
    assert.deepEqual(result.volumes.BTC, [1, ...Array(12).fill(null), 0]);
    await assert.rejects(loadBoardSeries(Array.from({ length: MAX_SERIES_TOKENS + 1 }, (_, i) => String(i))));
    assert.equal(calls, 1);
  });
});

test("token detail reads are restricted to that token and skip board settings and run logs", async () => {
  await withDatabase(async (sql, params) => {
    assert.doesNotMatch(sql, /FROM v3.app_setting|FROM v3.run/);
    if (sql.includes("AS token,")) {
      assert.deepEqual(params, ["BTC"]);
      assert.match(sql, /AND a.symbol = \$1/);
      return { rows: [{ token: "BTC", exchange: "Binance", market: "spot", volume_usd: 1 }] };
    }
    if (sql.includes("AS instruments")) return { rows: [] };
    assert.deepEqual(params, [["BTC"]]);
    if (sql.includes("AS contract_address")) return { rows: [{ canonical: "BTC", chain: "Bitcoin", contract_address: "", source: "binance", ambiguous: false, decimals: 8, decimals_note: "verified" }] };
    return { rows: [] };
  }, async () => {
    const detail = await loadBoard("BTC");
    assert.equal(detail.tokens.length, 1);
    assert.equal(detail.tokens[0]?.networks?.[0]?.decimals, 8);
    assert.equal(detail.tokens[0]?.networks?.[0]?.decimalsNote, "verified");
  });
});

test("batch response assembly reuses the supplied checklist without loading it again", async () => {
  let calls = 0;
  await withDatabase(async (sql, params) => {
    calls++;
    assert.match(sql, /FROM v3.asset a/);
    assert.deepEqual(params, [[]]);
    return { rows: [] };
  }, async () => {
    const result = await loadBatchContext("test-batch", { selectionId: "test-batch", name: "Empty", rows: [], pending: 0, total: 0, catalogLoaded: false, catalogError: "" });
    assert.equal(result?.name, "Empty");
    assert.equal(calls, 1, "should fetch only batch contract details, not repeat selection/checklist queries");
  });
});


test("checklist setting maps contain only the current selection's keys", async () => {
  const maps: unknown[][] = [];
  await withDatabase(async (sql, params) => {
    if (sql.includes("SELECT id, name FROM v3.alpha_batch")) return { rows: [{ id: "batch", name: "Test" }] };
    if (sql.includes("FROM v3.alpha_batch_item")) return { rows: [{ canonical: "TEST" }] };
    if (sql.includes("bool_or(ac.status = 'ambiguous')")) return { rows: [{ canonical: "TEST", chain: "Ethereum", contract_address: "0xabc", ambiguous: false }] };
    if (sql.includes("jsonb_object_agg")) {
      maps.push(params!);
      return { rows: [{ value: {} }] };
    }
    return { rows: [] };
  }, async () => {
    const checklist = await loadChecklist("batch");
    assert.equal(checklist?.rows.length, 1);
    assert.deepEqual(maps, [
      ["alpha_recheck_after", ["TEST"]],
      ["alpha_orphan_check", ["TEST|Ethereum|0xabc"]],
    ]);
  });
});

test("Recheck invalidates earlier Rango evidence even when a later liquidity reading exists", async () => {
  const floor = new Date(), old = new Date(floor.getTime() - 1000), newer = new Date(floor.getTime() + 1000);
  const quote = quotedMarket("ethereum", "0xabc", 1, 1, old.toISOString());
  await withDatabase(async (sql, params) => {
    if (sql.includes("SELECT id, name FROM v3.alpha_batch")) return { rows: [{ id: "batch", name: "Test" }] };
    if (sql.includes("FROM v3.alpha_batch_item")) return { rows: [{ canonical: "TEST" }] };
    if (sql.includes("bool_or(ac.status = 'ambiguous')")) return { rows: [{ canonical: "TEST", chain: "Ethereum", contract_address: "0xabc", ambiguous: false }] };
    if (sql.includes("FROM v3.dex_check_latest")) return { rows: [
      { canonical: "TEST", chain: "Ethereum", address: "0xabc", source: "rango", checked_at: old,
        has_market: true, route_found: true, quote_details: quote, error: null },
      { canonical: "TEST", chain: "Ethereum", address: "0xabc", source: "dexscreener", checked_at: newer, liquidity_usd: "10000", error: null },
    ] };
    if (sql.includes("jsonb_object_agg")) return { rows: [{ value: params?.[0] === "alpha_recheck_after" ? { TEST: floor.toISOString() } : {} }] };
    return { rows: [] };
  }, async () => {
    const checklist = await loadChecklist("batch");
    assert.equal(checklist?.pending, 1);
    assert.equal(checklist?.rows[0]?.rangoQuote, null);
    assert.equal(checklist?.rows[0]?.checkedAt, "");
  });
});
