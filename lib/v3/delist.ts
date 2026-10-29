import type { PoolClient } from "pg";

/** Attach a delisting announcement to the listing it names, without marking a still-trading pair delisted. */
export async function preferDelistings(client: PoolClient): Promise<void> {
  await client.query(`
    WITH asset_markets AS (
      SELECT t.asset_id, l.exchange_id, COUNT(DISTINCT m.type) AS market_types
      FROM v3.listing l
      JOIN v3.market m ON m.id = l.market_id
      JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
      GROUP BY t.asset_id, l.exchange_id
    ),
    scoped AS (
      SELECT l.id AS listing_id, l.status, a.id AS announcement_id,
        ROW_NUMBER() OVER (PARTITION BY l.id ORDER BY a.published_at, a.id) AS rn
      FROM v3.listing l
      JOIN v3.market m ON m.id = l.market_id
      JOIN v3.exchange_ticker t ON t.id = l.exchange_ticker_id
      JOIN v3.announcement a ON a.exchange_id = l.exchange_id AND a.category = 'delisting'
      JOIN v3.announcement_asset aa ON aa.announcement_id = a.id AND aa.asset_id = t.asset_id AND aa.confidence IN ('high', 'medium')
      JOIN asset_markets am ON am.asset_id = t.asset_id AND am.exchange_id = l.exchange_id
      WHERE a.published_at IS NOT NULL
        AND (
          COALESCE(
            aa.market_type,
            CASE a.subcategory
              WHEN 'futures_delisting' THEN 'futures'::v3.market_type
              WHEN 'spot_delisting' THEN 'spot'::v3.market_type
              ELSE NULL
            END
          ) = m.type
          OR (
            aa.market_type IS NULL
            AND a.subcategory IS DISTINCT FROM 'futures_delisting'
            AND a.subcategory IS DISTINCT FROM 'spot_delisting'
            AND am.market_types = 1
          )
        )
    )
    UPDATE v3.listing l
    SET delist_announcement_id = s.announcement_id,
        delisted_origin = CASE WHEN l.status = 'delisted' THEN 'announcement' ELSE l.delisted_origin END,
        updated_at = now()
    FROM scoped s
    WHERE l.id = s.listing_id AND s.rn = 1
      AND (
        l.delist_announcement_id IS DISTINCT FROM s.announcement_id
        OR (l.status = 'delisted' AND l.delisted_origin IS DISTINCT FROM 'announcement')
      )
  `);
  await client.query(`
    INSERT INTO v3.review_item (kind, subject_table, subject_id, payload, detail)
    SELECT 'delist_still_trading', 'listing', l.id,
      jsonb_build_object(
        'listing_id', l.id,
        'announcement_id', a.id,
        'exchange', e.name,
        'market', m.type,
        'symbol', l.symbol,
        'published_at', a.published_at,
        'last_seen_on', l.last_seen_on
      ),
      'pair was still trading more than 14 days after the delisting announcement'
    FROM v3.listing l
    JOIN v3.announcement a ON a.id = l.delist_announcement_id
    JOIN v3.exchange e ON e.id = l.exchange_id
    JOIN v3.market m ON m.id = l.market_id
    WHERE l.status = 'active'
      AND l.last_seen_on > (a.published_at AT TIME ZONE 'UTC')::date + 14
      AND NOT EXISTS (
        SELECT 1 FROM v3.review_item r
        WHERE r.kind = 'delist_still_trading' AND r.subject_id = l.id AND r.status = 'open'
      )
  `);
}
