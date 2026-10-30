import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { __testOnlyResetMissingKeyLog, fillMissingUcids } from "./cmc-ucid";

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
        if (sql.includes("WHERE a.ucid IS NULL")) {
          return {
            rows: [
              { asset_id: 10, symbol: "UNIQ", chain_id: "ethereum", address: "0xabc" },
              { asset_id: 11, symbol: "PEPE", chain_id: "ethereum", address: "0xpepe" },
              { asset_id: 12, symbol: "AMBIG", chain_id: null, address: null },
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
        return Response.json({ data: {} });
      },
    });
    assert.equal(filled, 2);
    const update = updates.find((row) => row.sql.includes("UPDATE v3.asset"));
    assert.ok(update);
    assert.deepEqual(update.params[0], [10, 12]);
    assert.deepEqual(update.params[1], [100, 300]);
    if (key) process.env.CMC_API_KEY = key;
    else delete process.env.CMC_API_KEY;
  });

  it("never overwrites an existing ucid in SQL", async () => {
    process.env.CMC_API_KEY = "test-key";
    let updateSql = "";
    await fillMissingUcids({
      pool: {
        query: async (sql: string) => {
          if (sql.includes("WHERE a.ucid IS NULL")) return { rows: [{ asset_id: 1, symbol: "X", chain_id: null, address: null }] };
          updateSql = sql;
          return { rowCount: 1 };
        },
      } as never,
      fetchImpl: async () => Response.json({ data: [{ id: 42, symbol: "X" }] }),
    });
    assert.match(updateSql, /AND a\.ucid IS NULL/);
    delete process.env.CMC_API_KEY;
  });
});
