import { NextResponse } from "next/server";

import { toPng256 } from "@/lib/logos/image";
import { manualLogoRows } from "@/lib/logos/review";
import { LogoRetry } from "@/lib/logos/policy";
import { getPool } from "@/lib/db";

export const maxDuration = 60;

const MAX_BYTES = 150 * 1024;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
  const rows = manualLogoRows().filter((row) => {
    if (!query) return true;
    return row.symbol.toLowerCase().includes(query) || row.name.toLowerCase().includes(query) || row.nextAction.toLowerCase().includes(query);
  });
  return NextResponse.json({ rows: rows.slice(0, 80), total: rows.length });
}

async function assetId(symbol: string): Promise<string | null> {
  const result = await getPool().query<{ id: string }>("SELECT id::text FROM v3.asset WHERE symbol = $1 ORDER BY id LIMIT 1", [symbol]);
  return result.rows[0]?.id ?? null;
}

async function storePng(symbol: string, png: Buffer, sourceUrl: string, source: string) {
  if (png.length > MAX_BYTES) throw new Error("PNG is over 150 KB after fitting to 256×256.");
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const id = await assetId(symbol);
    if (!id) throw new Error(`No asset ${symbol}`);
    const sha = (await import("node:crypto")).createHash("sha256").update(png).digest("hex");
    const file = await client.query<{ id: string }>(
      `INSERT INTO v3.logo_file (asset_id, variant, sha256, content, source_url, source, width_px, height_px, fetched_at)
       VALUES ($1, 'png', $2, $3, $4, $5, 256, 256, NOW())
       ON CONFLICT (asset_id, variant, sha256) DO UPDATE SET source_url = EXCLUDED.source_url
       RETURNING id::text`,
      [id, sha, png, sourceUrl, source],
    );
    await client.query(
      `INSERT INTO v3.logo (asset_id, variant, status, logo_file_id, cdn_path, checked_at)
       VALUES ($1, 'png', 'found', $2, $3, NOW())
       ON CONFLICT (asset_id, variant) DO UPDATE SET
         status = 'found',
         logo_file_id = EXCLUDED.logo_file_id,
         cdn_path = COALESCE(v3.logo.cdn_path, EXCLUDED.cdn_path),
         checked_at = NOW()`,
      [id, file.rows[0]?.id, `crypto/${symbol.toLowerCase()}.png`],
    );
    await client.query(
      `UPDATE v3.review_item
       SET status = 'resolved', resolution = $2, resolved_at = NOW()
       WHERE kind = 'logo_review' AND status = 'open' AND payload->>'symbol' = $1`,
      [symbol, source],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const symbol = String(form.get("symbol") ?? "").trim().toUpperCase();
      const file = form.get("file");
      if (!symbol || !(file instanceof File)) return NextResponse.json({ error: "Upload a PNG and a symbol." }, { status: 400 });
      const bytes = Buffer.from(await file.arrayBuffer());
      if (bytes.length < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50) {
        return NextResponse.json({ error: "The file must be a PNG." }, { status: 400 });
      }
      const png = await toPng256(bytes);
      await storePng(symbol, png, "upload", "manual");
      return NextResponse.json({ ok: true, symbol });
    }
    const body = (await request.json()) as { action?: string; symbol?: string; imageUrl?: string };
    const symbol = (body.symbol ?? "").trim().toUpperCase();
    if (!symbol) return NextResponse.json({ error: "Missing symbol" }, { status: 400 });
    if (body.action === "skip") {
      await getPool().query(
        `INSERT INTO v3.review_item (kind, subject_table, payload, detail, status, resolution, resolved_at)
         VALUES ('logo_review', 'logo', $1::jsonb, $2, 'ignored', 'skip', NOW())`,
        [JSON.stringify({ symbol }), "Marked skip from the logo review page."],
      );
      const id = await assetId(symbol);
      if (id) {
        await getPool().query(
          `INSERT INTO v3.logo (asset_id, variant, status, checked_at)
           VALUES ($1, 'png', 'skipped', NOW())
           ON CONFLICT (asset_id, variant) DO UPDATE SET status = 'skipped', checked_at = NOW()
           WHERE NOT (v3.logo.status = 'found' AND v3.logo.logo_file_id IS NOT NULL)`,
          [id],
        );
      }
      return NextResponse.json({ ok: true, symbol, status: "skipped" });
    }
    if (body.action === "pick") {
      const imageUrl = (body.imageUrl ?? "").trim();
      if (!imageUrl.startsWith("http")) return NextResponse.json({ error: "Pick a candidate image URL." }, { status: 400 });
      const response = await fetch(imageUrl, { signal: AbortSignal.timeout(12_000) });
      if (!response.ok) throw new LogoRetry(`HTTP ${response.status} from candidate`);
      const png = await toPng256(Buffer.from(await response.arrayBuffer()));
      await storePng(symbol, png, imageUrl, "manual");
      return NextResponse.json({ ok: true, symbol });
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Logo review failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
