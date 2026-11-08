import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { __testOnlyResetMissingKeyLog, fillMissingUcids, runUcidFillStep } from "./cmc-ucid";

describe("CoinMarketCap ucid fill", () => {
  it("skips without CMC_API_KEY and logs once", async () => {
    __testOnlyResetMissingKeyLog();
    const key = process.env.CMC_API_KEY;
    delete process.env.CMC_API_KEY;
    const calls: string[] = [];
    const filled = await fillMissingUcids({
      pool: { query: async () => ({ rows: [{ asset_id: 1, symbol: "ZZZ", chain_id: "ethereum", address: "0x1" }] }) } as never,
      fetchImpl: async (url) => {
        calls.push(url);
        return new Response("{}");
      },
    });
    assert.equal(filled, 0);
    assert.equal(calls.length, 0);
    if (key) process.env.CMC_API_KEY = key;
  });

  it("fills only missing ucids from map and symbol fallback", async () => {
    const key = process.env.CMC_API_KEY;
    process.env.CMC_API_KEY = "test-key";
    const updates: Array<{ sql: string; params: unknown[] }> = [];
    const pool = {
      query: async (sql: string, params?: unknown[]) => {
        updates.push({ sql, params: params ?? [] });
        if (sql.includes("WHERE a.ucid IS NULL") && sql.includes("OFFSET")) {
          return {
            rows: [
              { asset_id: 10, symbol: "UNIQ" },
              { asset_id: 11, symbol: "PEPE" },
              { asset_id: 12, symbol: "AMBIG" },
            ],
          };
        }
        if (sql.includes("asset_id = ANY")) {
          return {
            rows: [
              { asset_id: 10, chain_id: "ethereum", address: "0xabc" },
              { asset_id: 11, chain_id: "ethereum", address: "0xfirst" },
              { asset_id: 11, chain_id: "bsc", address: "0xsecond" },
            ],
          };
        }
        return { rowCount: 2 };
      },
    };
    const filled = await fillMissingUcids({
      pool: pool as never,
      fetchImpl: async (url) => {
        if (url.includes("/v1/cryptocurrency/map")) {
          return Response.json({
            data: [
              { id: 100, symbol: "UNIQ", platform: { slug: "ethereum", token_address: "0xabc" } },
              { id: 200, symbol: "PEPE" },
              { id: 201, symbol: "PEPE" },
              { id: 300, symbol: "AMBIG" },
            ],
          });
        }
        if (url.includes("0xsecond")) {
          return Response.json({ data: { "1": { id: 999, contract_address: [{ contract_address: "0xsecond", platform: { coin: { slug: "binance-smart-chain" } } }] } } });
        }
        return Response.json({ data: {} });
      },
    });
    assert.equal(filled, 2);
    const update = updates.find((row) => row.sql.includes("UPDATE v3.asset"));
    assert.ok(update);
    assert.deepEqual(update.params[0], [10, 11, 12]);
    assert.deepEqual(update.params[1], [100, 999, 300]);
    if (key) process.env.CMC_API_KEY = key;
    else delete process.env.CMC_API_KEY;
  });

  it("never overwrites an existing ucid in SQL", async () => {
    process.env.CMC_API_KEY = "test-key";
    let updateSql = "";
    await fillMissingUcids({
      pool: {
        query: async (sql: string) => {
          if (sql.includes("WHERE a.ucid IS NULL") && sql.includes("OFFSET")) {
            return { rows: [{ asset_id: 1, symbol: "X" }] };
          }
          if (sql.includes("asset_id = ANY")) return { rows: [] };
          updateSql = sql;
          return { rowCount: 1 };
        },
      } as never,
      fetchImpl: async () => Response.json({ data: [{ id: 42, symbol: "X" }] }),
    });
    assert.match(updateSql, /AND a\.ucid IS NULL/);
    delete process.env.CMC_API_KEY;
  });

  it("pages past 5000 map entries and resumes from saved cursor", async () => {
    process.env.CMC_API_KEY = "test-key";
    let savedState: unknown = null;
    const mapCalls: number[] = [];
    const pool = {
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes("FROM v3.app_setting")) {
          return { rows: savedState ? [{ value: savedState }] : [] };
        }
        if (sql.includes("INSERT INTO v3.app_setting")) {
          savedState = JSON.parse(String(params?.[1]));
          return { rowCount: 1 };
        }
        if (sql.includes("COUNT(*)")) return { rows: [{ n: "1" }] };
        if (sql.includes("WHERE a.ucid IS NULL") && sql.includes("OFFSET")) return { rows: [] };
        return { rowCount: 0 };
      },
    };
    const fetchImpl = async (url: string) => {
      const start = Number(new URL(url).searchParams.get("start") ?? "1");
      mapCalls.push(start);
      if (start === 1) {
        return Response.json({ data: Array.from({ length: 5000 }, (_, index) => ({ id: index + 1, symbol: "X" })) });
      }
      if (start === 5001) {
        return Response.json({
          data: [{ id: 6000, symbol: "LATE", platform: { slug: "ethereum", token_address: "0xlate" } }],
        });
      }
      return Response.json({ data: [] });
    };

    const first = await runUcidFillStep({
      pool: pool as never,
      fetchImpl,
      deadlineMs: Date.now() + 60_000,
    });
    assert.equal(first.mapComplete, true);
    assert.deepEqual(mapCalls, [1, 5001]);

    savedState = { mapStart: 5001, assetOffset: 0, mapComplete: false };
    mapCalls.length = 0;
    const resumed = await runUcidFillStep({
      pool: pool as never,
      fetchImpl,
      deadlineMs: Date.now() + 60_000,
    });
    assert.equal(resumed.mapComplete, true);
    assert.ok(mapCalls.includes(5001));
    delete process.env.CMC_API_KEY;
  });
});

describe("contract identity safeguards", () => {
  it("does not fill a contract token from a unique ticker, an unrelated info result, or conflicting contracts", async () => {
    const original = process.env.CMC_API_KEY;
    process.env.CMC_API_KEY = "test-key";
    try {
      for (const mode of ["ticker-only", "conflict", "solana-case", "map-collision"]) {
        let updates = 0;
        const contracts = mode === "conflict"
          ? [{ asset_id: 1, chain_id: "ethereum", address: "0xaaa" }, { asset_id: 1, chain_id: "bsc", address: "0xbbb" }]
          : [{ asset_id: 1, chain_id: mode === "solana-case" ? "solana" : "ethereum", address: mode === "solana-case" ? "abcd" : "0xaaa" }];
        const pool = { query: async (sql: string) => {
          if (sql.includes("WHERE a.ucid IS NULL") && sql.includes("OFFSET")) return { rows: [{ asset_id: 1, symbol: "SAME" }] };
          if (sql.includes("asset_id = ANY")) return { rows: contracts };
          if (sql.includes("UPDATE v3.asset")) updates++;
          return { rowCount: 0 };
        } };
        await fillMissingUcids({ pool: pool as never, fetchImpl: async url => {
          if (url.includes("/map?")) return Response.json({ data: mode === "conflict" ? [
            { id: 10, symbol: "SAME", platform: { slug: "ethereum", token_address: "0xaaa" } },
            { id: 11, symbol: "SAME", platform: { slug: "binance-smart-chain", token_address: "0xbbb" } },
          ] : mode === "map-collision" ? [
            { id: 10, symbol: "SAME", platform: { slug: "ethereum", token_address: "0xaaa" } },
            { id: 11, symbol: "SAME", platform: { slug: "ethereum", token_address: "0xaaa" } },
          ] : [{ id: 10, symbol: "SAME", platform: { slug: mode === "solana-case" ? "solana" : "ethereum", token_address: mode === "solana-case" ? "AbCd" : "0xunrelated" } }] });
          return Response.json({ data: { "10": { id: 10 } } });
        } });
        assert.equal(updates, 0, mode);
      }
    } finally {
      if (original === undefined) delete process.env.CMC_API_KEY;
      else process.env.CMC_API_KEY = original;
    }
  });
});
