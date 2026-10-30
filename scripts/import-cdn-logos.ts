import { createHash } from "node:crypto";

import { loadEnv } from "../lib/collector/env";
import { closePool, getPool } from "../lib/db";
import { cdnInventory } from "../lib/logos/inventory";
import { toPng256 } from "../lib/logos/image";

loadEnv();

const MAX_BYTES = 150 * 1024;

function baseUrl(): string {
  return (process.env.CDN_LOGO_BASE_URL ?? "").trim().replace(/\/$/, "");
}

async function main() {
  const apply = process.argv.includes("--apply");
  const inventory = [...cdnInventory().values()].filter((row) => row.pngPath);
  console.log(`[cdn-logos] ${apply ? "apply" : "dry-run"} files=${inventory.length}`);
  if (!apply) {
    console.log("[cdn-logos] dry-run only. Set CDN_LOGO_BASE_URL and re-run with --apply to store bytes.");
    for (const row of inventory.slice(0, 8)) console.log(`- ${row.symbol} ${row.pngPath}`);
    return;
  }
  const root = baseUrl();
  if (!root) throw new Error("CDN_LOGO_BASE_URL is not set");
  if (!process.env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL is not set");
  let stored = 0;
  for (const row of inventory) {
    const url = `${root}/${row.pngPath}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) {
      console.log(`- miss ${row.symbol} HTTP ${response.status}`);
      continue;
    }
    const png = await toPng256(Buffer.from(await response.arrayBuffer()));
    if (png.length > MAX_BYTES) {
      console.log(`- skip ${row.symbol} over 150 KB`);
      continue;
    }
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const asset = await client.query<{ id: string }>("SELECT id::text FROM v3.asset WHERE upper(symbol) = upper($1) ORDER BY id LIMIT 1", [
        row.symbol,
      ]);
      const assetId = asset.rows[0]?.id;
      if (!assetId) {
        await client.query("ROLLBACK");
        console.log(`- no asset ${row.symbol}`);
        continue;
      }
      const sha = createHash("sha256").update(png).digest("hex");
      const file = await client.query<{ id: string }>(
        `INSERT INTO v3.logo_file (asset_id, variant, sha256, content, source_url, source, width_px, height_px, fetched_at)
         VALUES ($1, 'png', $2, $3, $4, 'cdn-import', 256, 256, NOW())
         ON CONFLICT (asset_id, variant, sha256) DO UPDATE SET source_url = EXCLUDED.source_url
         RETURNING id::text`,
        [assetId, sha, png, url],
      );
      await client.query(
        `INSERT INTO v3.logo (asset_id, variant, status, logo_file_id, cdn_path, on_cdn, checked_at)
         VALUES ($1, 'png', 'found', $2, $3, true, NOW())
         ON CONFLICT (asset_id, variant) DO UPDATE SET
           status = 'found',
           logo_file_id = COALESCE(EXCLUDED.logo_file_id, v3.logo.logo_file_id),
           cdn_path = EXCLUDED.cdn_path,
           on_cdn = true,
           checked_at = NOW()`,
        [assetId, file.rows[0]?.id, row.pngPath],
      );
      await client.query("COMMIT");
      stored += 1;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  console.log(`[cdn-logos] stored ${stored}`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
