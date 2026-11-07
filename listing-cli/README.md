# Listing CLI 3

Validate a desk batch, create missing draft currencies, launch drafts, stage logos, and create alpha markets. Default mode is a read-only preview. `--apply` performs a full preflight first, then rechecks and applies changes sequentially.

## Install and check

Requires Node **20.19.0 or later**. Keep the lockfile and use:

```sh
npm ci
npm run check
```

`check` runs strict TypeScript validation and all local mock-admin tests. Tests never contact your real admin. Test inputs and images are generated in temporary directories. No sample batches or logos are included.

## Credentials

Set these variables in your shell; do not save browser cookies in source files:

| Variable | Purpose |
| --- | --- |
| `ADMIN_BASE_URL` | HTTPS admin origin, with no path, query or credentials |
| `ADMIN_COOKIE` | Browser Cookie header including `sessionid` and `csrftoken` |
| `CDN_REPO` | Optional local repository whose **existing** `crypto/` directory is checked |
| `ADMIN_ALLOW_HTTP_LOCALHOST` | `1` enables plain HTTP for loopback mock servers only |

One in-memory cookie jar is shared across all steps, including refreshed session and CSRF cookies. Redirects are not followed automatically. Logs and JSON reports redact known cookie and form-token values. Dry runs still send authenticated GET requests.

## Commands

Start with a preview of your exported batch:

```sh
npx tsx listing.ts /path/to/exported-batch
```

If BLESS and SKR are intentionally inactive, explicitly exclude them:

```sh
npx tsx listing.ts /path/to/exported-batch --exclude BLESS,SKR
```

After resolving the remaining token/network errors, apply with a report:

```sh
npx tsx listing.ts /path/to/exported-batch --exclude BLESS,SKR --apply --report run-001.json
```

Use a new report filename for each attempt. Existing report files are never overwritten. `--output-dir /path/to/crypto` changes the logo destination; its default is `out/crypto` relative to your current directory. Run `npx tsx listing.ts --help` for usage. Exclusion symbols are case-insensitive and must exist in the batch; all input files are still locally validated before exclusions are applied.

## What preflight guarantees

Before the first POST or logo write, the CLI checks all locally validated rows against the admin: currency identity/UCID, draft/active/inactive status, available launch forms for existing drafts, token address/network/native quote/precision, competing market pairs, existing market token identity, and logo conflicts. Any discovered error blocks the whole batch. An inactive BLESS or SKR will therefore block **before** unrelated drafts are created or currencies launched.

The apply phase repeats checks using the same session. After a failure, subsequent writes stop. Reads may continue to produce diagnostics. An existing market is never edited; a different token on the same pair is a conflict, not a successful skip. A pair may have only one network/token row in a batch. Quote currencies must already be active.

This is **not a database transaction**. Concurrent admin changes, expired permissions, connection loss, and filesystem errors can still occur after successful preflight. Launch permissions for a newly created draft cannot be fully verified until its detail page exists. Successful earlier writes remain in place. Use the final table/report to reconcile them; do not blindly retry an uncertain outcome.

A lost POST response or HTTP 5xx produces `failed-unknown`. The request is never automatically retried. The table and summary retain earlier results and count unknown outcomes separately. Check the admin before rerunning. A failed preflight report has `phase: "preflight"`; an attempted apply has `phase: "apply"`. The report is redacted and uses owner-only permissions on systems that support them. It is written at completion, so process termination can prevent its creation.

## Enable پیش‌عرضه on already-created batch markets

The regular listing command skips existing markets. Changing `market.is_prelaunch`
only affects newly created markets. To enable it on existing markets in this batch:

```sh
# Preview; uses the same credentials as listing.ts.
npx tsx set-prelaunch.ts /path/to/exported-batch --exclude BLESS,SKR,LAVA,OBT,PEAQ,POKT

# Apply the batch-scoped edits.
npx tsx set-prelaunch.ts /path/to/exported-batch --exclude BLESS,SKR,LAVA,OBT,PEAQ,POKT --apply
```

This command only edits existing markets matching the batch's currency pair and
exact alpha token (contract, network, native quote, and precision). It never creates
currencies, markets, or logos. Every target must pass preflight before any POST.
The current edit form supplies all other values, preserving status, side, slippage,
and quote contract address. Missing or ambiguous forms block writes. Markets already
in prelaunch are skipped. A later failure stops further edits; earlier successful
edits remain applied. A lost POST response is never retried automatically.

## Batch format

Each folder contains `settings.yaml`, `tokens.csv`, and `logos/<lowercase-symbol>.png`. An optional static SVG uses the same stem. Check contract/UCID correctness against your own authoritative asset records.

```yaml
currency:
  display_precision: -2
  scale: 0
market:
  status: available
  side: both
  is_prelaunch: true
  default_slippage_pct: 2.5
```

Precision and scale must be signed 32-bit integers (negative display precision is preserved). More specific backend limits remain enforced by the admin. Status is `available`, `unavailable`, or `delisted`; side is `both`, `buy_only`, `sell_only`, or `closed`. Slippage must be finite and between 0 and 100. `is_prelaunch` must be a YAML boolean, never a quoted string; it defaults to `true` when omitted. Unknown settings are rejected.

Required CSV columns:

```text
symbol,name,network,contract_address,decimals,ucid,fa_name,fa_symbol,quote
```

| Field | Behavior |
| --- | --- |
| `symbol`, `name`, `ucid` | Used for currency creation; existing UCID conflicts block writes |
| `network`, `contract_address`, `quote` | Resolve the exact alpha token and market pair |
| `decimals` | Checked against the resolved alpha token's precision; this tool does not create alpha tokens |
| `fa_name`, `fa_symbol` | Validated reference metadata, included in an optional JSON report; **not written to admin fields** because no corresponding endpoint is established in the supplied project |
| Optional `display_precision`, `scale` | Per-currency CSV overrides; rows sharing a symbol must agree |
| Optional `binance_symbol` | Sent in new currency creation; rows sharing a symbol must agree |

Quote values must match the admin currency symbol (e.g. `ETH` rather than its display name). Existing currency attributes are not updated. Network aliases are defined explicitly in `networks.ts`, including `ETH`/`ethereum`, `BSC`/`bep20`, and `SOL`/`solana`. Base and Arbitrum remain different networks. Unknown networks are rejected until a validator is deliberately added.

## Logos

PNGs must be exactly 256 × 256 and smaller than 150 KiB. Pixel decoding and CRC checks reject malformed image shells. Validated image bytes are retained in memory so the apply phase writes the bytes that were inspected.

SVGs are limited to 512 KiB and an explicit static element/attribute subset. Scripts, animation, foreign objects, stylesheet processing instructions, external references, CSS escapes/comments/at-rules, and `<style>` blocks are rejected. Basic shapes, gradients, internal fragment references, and supported inline styles are accepted. Rasterize unsupported artwork rather than bypassing validation. This is a restrictive validator, not an SVG sanitizer.

If `CDN_REPO` is set, the directory must exist, matching filenames must be files, and their bytes must match the batch. Partial or different existing CDN assets are conflicts. Local destinations are never overwritten. This command stages files locally; it does not commit a CDN repository, upload files, or publish them.

## Exit codes

- `0`: preview or apply completed successfully.
- `1`: validation, preflight, request, write, or report failure; inspect the report/table.
- `2`: command-line usage or report-path error.

## Market form parsing diagnostics

Version 3.0.3 preserves form wrappers during creation-form discovery. The HTML parser otherwise discards wrappers when server closing tags are mismatched, leaving named inputs outside any form. The observed live diagnostic had two raw form openings/closings but only one parsed form on the filtered page, plus orphaned creation inputs. A regression fixture reproduces that exact pattern. The change still requires an explicit POST action to the market-create endpoint and the required fields owned by that form; it does not accept an absent form or borrow fields from edit forms.

To inspect a server page without changing listings, run:

```sh
npx tsx diagnose-market.ts --base 527 --quote 16 > market-diagnostic.json
```

The diagnostic reports default versus preserved form counts and omits cookies, field values, and raw source. Share that JSON when preflight reports an unexpected page structure.
