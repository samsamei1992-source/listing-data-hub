# Token networks and contracts

## User story

As the PM deciding which tokens to list on Alpha, I want each canonical token to show the chains it actually lives on and the contract address on each chain, so I can tell two projects that share a ticker apart before I list one.

## Acceptance criteria

- A `token_contracts` table stores `canonical`, `chain`, `contract_address`, `source`, `ambiguous`, `updated_at`, plus `decimals` and `decimals_note` once a reader has tried that contract. The primary key is `(canonical, chain, contract_address, source)` so two sources can confirm the same contract. Decimals are specified in `docs/features/logo-export.md`.
- The daily listing cron does not call CoinGecko or bulk currency endpoints. A separate `GET /api/cron/networks` job (04:40 UTC, 60s cap, same `CRON_SECRET`) writes contracts.
- Sources, in order of confidence: Binance Alpha (`chainId`, `chainName`, `contractAddress`), Gate public spot currencies, Bitget public coins. CoinGecko `coins/list?include_platform=true` runs only if time remains in the networks budget.
- Rows are kept only for canonicals that already exist in `instruments`. Symbol to canonical uses the same alias map as listings (`1000PEPE` → `PEPE`).
- Contract addresses are matched in preference to ticker text. `0x` addresses are lowercased. Empty addresses are stored only for native assets (BTC on Bitcoin, ETH on Ethereum, and the same idea for BNB, SOL, TRX, TON, AVAX, POL).
- If exchange sources disagree on the contract for one canonical and chain, every row on that chain is `ambiguous = true`. A CoinGecko ticker that maps to several coins is stored as ambiguous unless that address matches the exchange contract. Extra CoinGecko addresses do not flip an exchange contract the venues already agree on.
- The desk table shows the chains on each token. A token page lists chain, address, source, and an ambiguous badge.
- The filter “On chain X” keeps tokens that have any row on that chain, including ambiguous ones, so a collision is visible instead of hidden.
- A source that fails leaves its previous rows in place. A successful source replaces only its own rows.

## Design

### Data model

```sql
CREATE TABLE token_contracts (
  canonical TEXT NOT NULL,
  chain TEXT NOT NULL,
  contract_address TEXT NOT NULL,
  source TEXT NOT NULL,
  ambiguous BOOLEAN NOT NULL DEFAULT FALSE,
  decimals INT,
  decimals_note TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (canonical, chain, contract_address, source)
);
```

`source` is `binance-alpha`, `gate`, `bitget`, or `coingecko`. Chain names are normalized (`ERC20` and chain id `1` → Ethereum, `BEP20` and `56` → BSC, `CT_501` → Solana, `BASEEVM` → Base, `ARBEVM` → Arbitrum, `TRC20` → Tron). Unknown ids are kept as `chain:{id}` rather than dropped.

### UI

- Desk: a Chains column after Newest. Ambiguous chains are marked.
- Token page `/token/[token]`: a networks table with the decimals value or the blank reason, then the per-market listing block from the launch-date feature.
- Filter builder: condition type “On chain”, with a chain select and no exchange.

### Data sources

| Source | Endpoint | Auth | Used |
| --- | --- | --- | --- |
| Binance Alpha | `www.binance.com/bapi/.../alpha/all/token/list` | no | yes |
| Gate | `api.gateio.ws/api/v4/spot/currencies` | no | yes |
| Bitget | `api.bitget.com/api/v2/spot/public/coins` | no | yes |
| CoinGecko | `api.coingecko.com/api/v3/coins/list?include_platform=true` | no | fallback, time-boxed |
| OKX currencies | `/api/v5/asset/currencies` | yes | no |
| MEXC / Ourbit capital config | `/api/v3/capital/config/getall` | yes | no |
| CoinEx asset config | public asset routes | no | no, 503 from the collector host |
| LBank asset configs | `/v2/assetConfigs.do` | per asset | no, too slow for one pass |

### Not in this pass

CoinEx, MEXC, Ourbit, OKX, and LBank do not expose a public bulk contract list that this job can finish inside 60 seconds. Those gaps stay empty until a public bulk endpoint exists.
