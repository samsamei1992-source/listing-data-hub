import type { PoolClient } from "pg";

/**
 * A full rebuild truncates `alpha_batch_item` and reloads selections as draft.
 * Frozen export columns are not in `public.selections`, so they are copied here
 * before the truncate and written back onto the reloaded rows.
 */
export type FrozenExports = {
  batches: FrozenBatch[];
  items: FrozenItem[];
};

type FrozenBatch = {
  id: string;
  name: string;
  status: string;
  exportedAt: Date | null;
  updatedAt: Date;
};

type FrozenItem = {
  batchId: string;
  assetSymbol: string;
  chainId: string | null;
  address: string | null;
  hadContract: boolean;
  decisionNote: string | null;
  xChainId: string | null;
  xContractKind: string | null;
  xAddress: string | null;
  xDecimals: number | null;
  xSymbol: string | null;
  xEnName: string | null;
  xFaName: string | null;
  xFaSymbol: string | null;
  xFaOrigin: string | null;
  pngSha: string | null;
  svgSha: string | null;
  xLogoCdnPath: string | null;
  frozenAt: Date;
};

export async function snapshotFrozenExports(client: PoolClient): Promise<FrozenExports> {
  const present = await client.query<{ name: string | null }>("SELECT to_regclass('v3.alpha_batch_item')::text AS name");
  if (!present.rows[0]?.name) return { batches: [], items: [] };

  const batches = await client.query<{
    id: string;
    name: string;
    status: string;
    exported_at: Date | null;
    updated_at: Date;
  }>(`
    SELECT b.id, b.name, b.status::text AS status, b.exported_at, b.updated_at
    FROM v3.alpha_batch b
    WHERE b.status::text <> 'draft'
       OR b.exported_at IS NOT NULL
       OR EXISTS (
         SELECT 1 FROM v3.alpha_batch_item i
         WHERE i.alpha_batch_id = b.id AND i.frozen_at IS NOT NULL
       )
  `);
  const items = await client.query<{
    batch_id: string;
    asset_symbol: string;
    chain_id: string | null;
    address: string | null;
    had_contract: boolean;
    decision_note: string | null;
    x_chain_id: string | null;
    x_contract_kind: string | null;
    x_address: string | null;
    x_decimals: number | null;
    x_symbol: string | null;
    x_en_name: string | null;
    x_fa_name: string | null;
    x_fa_symbol: string | null;
    x_fa_origin: string | null;
    png_sha: string | null;
    svg_sha: string | null;
    x_logo_cdn_path: string | null;
    frozen_at: Date;
  }>(`
    SELECT i.alpha_batch_id AS batch_id,
           a.symbol AS asset_symbol,
           c.chain_id,
           c.address,
           i.asset_contract_id IS NOT NULL AS had_contract,
           i.decision_note,
           i.x_chain_id,
           i.x_contract_kind::text AS x_contract_kind,
           i.x_address,
           i.x_decimals,
           i.x_symbol,
           i.x_en_name,
           i.x_fa_name,
           i.x_fa_symbol,
           i.x_fa_origin::text AS x_fa_origin,
           png.sha256 AS png_sha,
           svg.sha256 AS svg_sha,
           i.x_logo_cdn_path,
           i.frozen_at
    FROM v3.alpha_batch_item i
    JOIN v3.asset a ON a.id = i.asset_id
    LEFT JOIN v3.asset_contract c ON c.id = i.asset_contract_id
    LEFT JOIN v3.logo_file png ON png.id = i.x_logo_png_file_id
    LEFT JOIN v3.logo_file svg ON svg.id = i.x_logo_svg_file_id
    WHERE i.frozen_at IS NOT NULL
  `);
  return {
    batches: batches.rows.map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      exportedAt: row.exported_at,
      updatedAt: row.updated_at,
    })),
    items: items.rows.map((row) => ({
      batchId: row.batch_id,
      assetSymbol: row.asset_symbol,
      chainId: row.chain_id,
      address: row.address,
      hadContract: row.had_contract,
      decisionNote: row.decision_note,
      xChainId: row.x_chain_id,
      xContractKind: row.x_contract_kind,
      xAddress: row.x_address,
      xDecimals: row.x_decimals,
      xSymbol: row.x_symbol,
      xEnName: row.x_en_name,
      xFaName: row.x_fa_name,
      xFaSymbol: row.x_fa_symbol,
      xFaOrigin: row.x_fa_origin,
      pngSha: row.png_sha,
      svgSha: row.svg_sha,
      xLogoCdnPath: row.x_logo_cdn_path,
      frozenAt: row.frozen_at,
    })),
  };
}

export async function restoreFrozenExports(client: PoolClient, frozen: FrozenExports): Promise<void> {
  if (!frozen.batches.length && !frozen.items.length) return;

  const duplicateSymbols = frozen.items.filter((item, index) =>
    frozen.items.findIndex((other) => other.batchId === item.batchId && other.assetSymbol === item.assetSymbol) !== index,
  );
  if (duplicateSymbols.length) {
    const sample = duplicateSymbols[0];
    throw new Error(
      `Frozen alpha export for batch ${sample?.batchId} asset ${sample?.assetSymbol} matches more than one item. The rebuild was rolled back.`,
    );
  }

  if (frozen.batches.length) {
    const restoredBatches = await client.query<{ n: number }>(
      `WITH incoming AS (
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::timestamptz[])
           AS row(id, name, status, exported_at, updated_at)
       ),
       updated AS (
         UPDATE v3.alpha_batch b
         SET name = incoming.name,
             status = incoming.status::v3.batch_status,
             exported_at = incoming.exported_at,
             updated_at = incoming.updated_at
         FROM incoming
         WHERE b.id = incoming.id
         RETURNING b.id
       )
       SELECT COUNT(*)::int AS n FROM updated`,
      [
        frozen.batches.map((row) => row.id),
        frozen.batches.map((row) => row.name),
        frozen.batches.map((row) => row.status),
        frozen.batches.map((row) => row.exportedAt),
        frozen.batches.map((row) => row.updatedAt),
      ],
    );
    if ((restoredBatches.rows[0]?.n ?? 0) !== frozen.batches.length) {
      throw new Error("A frozen alpha batch was not found after the selection reload. The rebuild was rolled back.");
    }
  }

  if (!frozen.items.length) return;

  const restoredItems = await client.query<{ n: number }>(
    `WITH incoming AS (
       SELECT * FROM unnest(
         $1::text[], $2::text[], $3::text[], $4::text[], $5::boolean[], $6::text[],
         $7::text[], $8::text[], $9::text[], $10::int[], $11::text[], $12::text[],
         $13::text[], $14::text[], $15::text[], $16::text[], $17::text[], $18::text[],
         $19::timestamptz[]
       ) AS row(
         batch_id, asset_symbol, chain_id, address, had_contract, decision_note,
         x_chain_id, x_contract_kind, x_address, x_decimals, x_symbol, x_en_name,
         x_fa_name, x_fa_symbol, x_fa_origin, png_sha, svg_sha, x_logo_cdn_path,
         frozen_at
       )
     ),
     asset_one AS (
       SELECT symbol FROM v3.asset GROUP BY symbol HAVING COUNT(*) = 1
     ),
     matched AS (
       SELECT incoming.*, a.id AS asset_id
       FROM incoming
       JOIN asset_one ON asset_one.symbol = incoming.asset_symbol
       JOIN v3.asset a ON a.symbol = incoming.asset_symbol
     ),
     updated AS (
       UPDATE v3.alpha_batch_item item
       SET decision = 'include',
           decision_note = matched.decision_note,
           asset_contract_id = CASE
             WHEN matched.had_contract THEN (
               SELECT c.id FROM v3.asset_contract c
               WHERE c.asset_id = matched.asset_id
                 AND c.chain_id IS NOT DISTINCT FROM matched.chain_id
                 AND c.address IS NOT DISTINCT FROM matched.address
               LIMIT 1
             )
             ELSE NULL
           END,
           x_chain_id = matched.x_chain_id,
           x_contract_kind = matched.x_contract_kind::v3.contract_kind,
           x_address = matched.x_address,
           x_decimals = matched.x_decimals,
           x_symbol = matched.x_symbol,
           x_en_name = matched.x_en_name,
           x_fa_name = matched.x_fa_name,
           x_fa_symbol = matched.x_fa_symbol,
           x_fa_origin = matched.x_fa_origin::v3.value_origin,
           x_logo_png_file_id = (
             SELECT f.id FROM v3.logo_file f
             WHERE f.asset_id = matched.asset_id AND f.variant = 'png' AND f.sha256 = matched.png_sha
             LIMIT 1
           ),
           x_logo_svg_file_id = (
             SELECT f.id FROM v3.logo_file f
             WHERE f.asset_id = matched.asset_id AND f.variant = 'svg' AND f.sha256 = matched.svg_sha
             LIMIT 1
           ),
           x_logo_cdn_path = matched.x_logo_cdn_path,
           frozen_at = matched.frozen_at
       FROM matched
       WHERE item.alpha_batch_id = matched.batch_id
         AND item.asset_id = matched.asset_id
         AND item.frozen_at IS NULL
       RETURNING item.id
     )
     SELECT COUNT(*)::int AS n FROM updated`,
    [
      frozen.items.map((row) => row.batchId),
      frozen.items.map((row) => row.assetSymbol),
      frozen.items.map((row) => row.chainId),
      frozen.items.map((row) => row.address),
      frozen.items.map((row) => row.hadContract),
      frozen.items.map((row) => row.decisionNote),
      frozen.items.map((row) => row.xChainId),
      frozen.items.map((row) => row.xContractKind),
      frozen.items.map((row) => row.xAddress),
      frozen.items.map((row) => row.xDecimals),
      frozen.items.map((row) => row.xSymbol),
      frozen.items.map((row) => row.xEnName),
      frozen.items.map((row) => row.xFaName),
      frozen.items.map((row) => row.xFaSymbol),
      frozen.items.map((row) => row.xFaOrigin),
      frozen.items.map((row) => row.pngSha),
      frozen.items.map((row) => row.svgSha),
      frozen.items.map((row) => row.xLogoCdnPath),
      frozen.items.map((row) => row.frozenAt),
    ],
  );
  if ((restoredItems.rows[0]?.n ?? 0) !== frozen.items.length) {
    throw new Error("A frozen alpha export row was not restored onto its asset. The rebuild was rolled back.");
  }
  console.log(`[v3] frozen alpha exports restored: ${frozen.items.length}`);
}
