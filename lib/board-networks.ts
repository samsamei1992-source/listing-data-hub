/** Present the same chain flags and Alpha link as full networks, without
 * transferring every contract address, source, decimals or review note. */
export const boardNetworksSql = `
  WITH raw AS (
    SELECT a.symbol AS canonical, c.name AS chain, COALESCE(ac.address, '') AS address,
           COALESCE(ds.code, '') AS source, (ac.status = 'ambiguous') AS ambiguous,
           row_number() OVER (ORDER BY a.symbol, c.name, ds.code) AS position
    FROM v3.asset_contract ac
    JOIN v3.asset a ON a.id = ac.asset_id
    JOIN v3.chain c ON c.id = ac.chain_id
    LEFT JOIN v3.asset_contract_source acs ON acs.asset_contract_id = ac.id
    LEFT JOIN v3.data_source ds ON ds.id = acs.data_source_id
    WHERE a.symbol = ANY($1::text[])
  ), exchange_addresses AS (
    SELECT canonical, chain, COUNT(DISTINCT lower(address)) AS n, array_agg(DISTINCT lower(address)) AS addresses
    FROM raw WHERE source <> 'coingecko' AND address <> ''
    GROUP BY canonical, chain
  ), presented AS (
    SELECT r.*, CASE
      WHEN r.source <> 'coingecko' THEN r.address <> '' AND COALESCE(e.n, 0) > 1
      WHEN COALESCE(e.n, 0) > 1 THEN true
      WHEN r.address <> '' AND lower(r.address) = ANY(e.addresses) THEN false
      ELSE r.ambiguous END AS shown_ambiguous
    FROM raw r LEFT JOIN exchange_addresses e USING (canonical, chain)
  ), badges AS (
    SELECT canonical, chain, shown_ambiguous AS ambiguous, MIN(position) AS position
    FROM presented GROUP BY canonical, chain, shown_ambiguous
  ), alpha AS (
    SELECT DISTINCT ON (canonical) canonical, chain, address, source, shown_ambiguous AS ambiguous, position
    FROM presented
    WHERE canonical = ANY($2::text[]) AND address <> ''
      AND chain IN ('Ethereum', 'BSC', 'Base', 'Solana', 'Arbitrum', 'Tron', 'Sui')
    ORDER BY canonical, CASE
      WHEN source = 'binance-alpha' AND NOT shown_ambiguous THEN 0
      WHEN NOT shown_ambiguous THEN 1
      WHEN source = 'binance-alpha' THEN 2 ELSE 3 END, position
  )
  SELECT canonical, chain, contract_address, source, ambiguous
  FROM (
    SELECT canonical, chain, '' AS contract_address, '' AS source, ambiguous, position FROM badges
    UNION ALL
    SELECT canonical, chain, address, source, ambiguous, position FROM alpha
  ) compact
  ORDER BY canonical, position
`;
