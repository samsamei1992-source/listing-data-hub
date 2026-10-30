# listing-cli

Token-listing helper for the company CEX. One subcommand per step:
`token`, `currency`, `market`, `logo`, `translation`, `all`.

**`currency`, `market` and `logo` are implemented.** `token` and `translation` are stubs that exit with code 2
("API spec pending"). `all` refuses to run while any step is a stub. No endpoints or fields have been
invented for them.

Exit codes: 0 ok, 1 a row failed or the env/manifest/session is invalid, 2 usage error or stub.

The logo step makes no network calls. It reads a batch manifest and a local checkout of the CDN
repo, then builds an output folder that mirrors the repo (`crypto/<symbol>.png` and
`crypto/<symbol>.svg`). Copy that folder into the repo and open a merge request.

## Requirements

Node 20 or later.

```sh
npm install
npm test            # node:test via tsx
npm run build       # optional: compiles to dist/ (bin: dist/src/cli.js)
```

## Usage

```sh
# Dry run (the default). Prints source -> destination, size and dimensions. Writes nothing.
npx tsx src/cli.ts logo -m examples/batch.example.yaml --cdn-repo ~/src/cdn --out ./out/cdn-mr

# Write the files (only if the whole batch validates)
npx tsx src/cli.ts logo -m examples/batch.example.yaml --cdn-repo ~/src/cdn --out ./out/cdn-mr --apply

# Then, in the CDN repo checkout:
cp -n ./out/cdn-mr/crypto/* ~/src/cdn/crypto/ && cd ~/src/cdn && git checkout -b add-logos && git add crypto && git commit
```

Options: exactly one of `-m/--manifest <file>` (.yaml, .yml or .json) or `--batch <folder>`,
`--cdn-repo <path>` (required for logo), `--out <dir>` (default `./out/cdn-mr`), `--apply`.

## Batch folder

This is the recommended input from the listing desk export (`GET /api/alpha/batch?sel=<id>`) or an equivalent folder. `currency`, `market`, `logo`, and `all` accept `--batch <folder>`. Dry-run is still the default.

```text
my-batch/
  tokens.csv
  settings.yaml
  logos/<lowercase symbol>.png    # optional <lowercase symbol>.svg
```

Before the first **`market --batch`**, copy `config/alpha.yaml.example` to `config/alpha.yaml` (or set `LISTING_CLI_ALPHA_CONFIG`). **`currency --batch`** and **`logo --batch`** do not read this file.

`tokens.csv` is UTF-8, with or without a BOM. The header is required. One row is one token on one network (the desk picks a single best network per token). Quoted fields are supported.

| column | required | meaning |
| --- | --- | --- |
| `symbol` | yes | Currency symbol, kept as written. Logo file uses the lowercased form (`^[a-z0-9_]+$`). |
| `name` | yes | Currency name. |
| `network` | yes | Desk chain id (`ethereum`, `bsc`, `solana`, `tron`, `base`, `arbitrum`, `optimism`, `polygon`, `avalanche`, …). Mapped through `config/alpha.yaml` for the market step only. |
| `contract_address` | yes | Required. Blank is rejected (native coins are out of scope). |
| `decimals` | yes | Integer 0..36. |
| `ucid` | yes | CoinMarketCap id (int32). |
| `fa_name`, `fa_symbol` | yes | Persian copy (stored on `translations.fa`; translation step is still a stub). |
| `quote` | yes | Native quote symbol for this row’s alpha market (e.g. `ETH`, `BNB`, `SOL`). |

Optional columns: `display_precision`, `scale`, `binance_symbol` (must agree across rows of the same symbol). Unknown columns fail the batch.

`settings.yaml` from the desk contains currency defaults and optional market slippage/prelaunch only (no global `quote`, no `network_link` / withdraw fields):

```yaml
currency: { display_precision: -2, scale: 0 }
market: { is_prelaunch: false, default_slippage_pct: 2.5 }
```

The desk may also echo `status` and `side` in `settings.yaml`; the CLI reads **status** and **side** from `config/alpha.yaml` `market_defaults` when building markets. Slippage comes from `settings.yaml` when present (desk export uses `2.5`).

### `config/alpha.yaml`

| key | meaning |
| --- | --- |
| `networks` | Map each desk chain name you export to the exact `AlphaToken.network` string in the alpha back office (case-sensitive values; desk keys matched case-insensitively). Must not be empty. |
| `market_defaults.status` | `available` \| `unavailable` \| `delisted` (required). |
| `market_defaults.side` | `both` \| `buy_only` \| `sell_only` \| `closed` (required). |
| `market_defaults.is_prelaunch` | optional bool; defaults to `false`. |
| `market_defaults.default_slippage_pct` | optional; overridden by `settings.yaml` `market.default_slippage_pct` when set. |

Validation before any network call fails the whole batch on bad ucid/decimals/address, duplicate symbols/network pairs, or logo CDN rule violations. **`market --batch`** additionally requires a valid `config/alpha.yaml` (every exported desk chain mapped, non-empty `networks`, and `market_defaults.status` / `side` set).

**Currency step** (`currency --batch`): creates draft **Currency** rows only (symbol, name, ucid, display_precision, scale, binance_symbol). It does **not** create network links or send `hide_deposit_withdraw`. Existing currencies are reported as skipped (ucid conflict still fails). The report lists each row’s desk chain, contract, decimals, and native quote so you can add network links in admin by hand.

**Market step** (`market --batch`): one alpha market per CSV row. `quote_currency` is the row’s `quote` symbol (resolved on the launched currency list). `base_currency` is the batch symbol. `base_token` is resolved via autocomplete using contract, mapped alpha network, and the quote currency id as `native_currency`. If no token matches, the row is reported **`token not synced`** and skipped (batch continues). If more than one token matches, that row **fails**. Slippage defaults to `2.5` from the desk export unless overridden.

```sh
npx tsx src/cli.ts logo --batch examples/batch-folder --cdn-repo ~/src/cdn --out ./out/cdn-mr
npx tsx src/cli.ts currency --batch my-batch
npx tsx src/cli.ts market --batch my-batch --apply
```

The `all` subcommand is not usable yet (`token` and `translation` are stubs); run **`currency`**, **`market`**, and **`logo`** separately as above.

See `examples/batch-folder/` and `config/alpha.yaml.example`.

## Manifest

See `examples/batch.example.yaml`. Logo paths are relative to the manifest file.

```yaml
batch: 2026-10-xyz           # optional label
tokens:
  - symbol: ABC              # lowercased; must match ^[a-z0-9_]+$; unique within the batch
    name: ABC Token          # optional for now (token step)
    chain: ethereum          # optional for now
    contractAddress: "0x…"   # optional for now
    decimals: 18             # optional, non-negative int
    logo: { png: logos/abc.png, svg: logos/abc.svg }   # png required; svg optional
market_defaults: {}          # see "Market step"
markets: []                  # see "Market step"
translations:                # validated, not sent (translation step is still a stub)
  fa:
    ABC: { fa_name: "…", fa_symbol: "…" }
```

`tokens` and `markets` are each optional, but a manifest needs at least one of them. The `logo` step
fails if there are no `tokens`, and the `market` step fails if there are no `markets`.
Unknown keys are rejected everywhere, including inside `translations`. `translations.fa.<symbol>` accepts only `fa_name` and `fa_symbol`. The translation step is still a stub and does not send them. `ucid` on a currency is the CoinMarketCap ID, typed by a person.

## Logo rules

- PNG: required. A valid PNG, exactly 256x256, and smaller than 150 KB (150*1024 bytes).
- SVG: optional. When `logo.svg` is set, it must be well-formed XML with an `<svg>` root and a `viewBox`.
  These are not allowed: `<script>`, `<foreignObject>`, `on*` attributes, DOCTYPE or ENTITY declarations,
  `@import`, and any `href`, `xlink:href` or `url()` other than `#fragment` or `data:image/(png|jpeg|gif|webp)`.
  A token with only a PNG is valid. A repo file the manifest does not list is left alone.
- Skip and conflict look at filenames in `crypto/`, case-insensitively (`PAXGold.png` counts for `paxgold`),
  and only at the files this token provides. They do not compare bytes. Nothing in the repo is overwritten.
  - Every provided file already has a same-named file in the repo: the token is **skipped**.
  - Some but not all of the provided files are there: **conflict**. The missing one would be added next
    to a file the repo already has for this symbol. Fix the repo by hand.
  - None of the provided files are there: the step validates and adds those files, even if the repo has
    the other extension (a PNG-only batch may add `btc.png` while `btc.svg` is already in the repo).
- If `--out` already has an identical file, that file is skipped. If it has a different file, the
  token fails. Files are written with the `wx` flag, so nothing is ever overwritten.
- The step never writes `crypto/black/` variants and never writes into the repo checkout.
- The whole batch is validated first. Any failure means nothing is written.

## Market step

Creates alpha markets with the back office's own create form. The field names, the routes and the
messages come from `alpha/back_office/{urls,views,filters,tables}.py` and the
`alpha_market_create_above_table.html` and `alpha_market_management_table_actions.html` templates.

### Environment

| var | value |
| --- | --- |
| `ADMIN_BASE_URL` | Scheme and host only, https, for example `https://testnetadminv2.ntx.ir`. A path, query or credentials are rejected. |
| `ADMIN_COOKIE` | The full `Cookie` request header of a logged-in staff session. It must contain `sessionid` and `csrftoken`. |

These are checked before the manifest is read. The CSRF token is taken from the `csrftoken` cookie and
sent as both `csrfmiddlewaretoken` and `X-CSRFToken`. Any `messages` cookie the browser had is not
forwarded. The cookie values are never printed. The request dumps show `[REDACTED]`, and all output
is also scrubbed of every cookie value.

**Copy the Cookie header from devtools:**

1. Log in to the admin in Chrome or Firefox and open the alpha market list (`/alpha/alpha-market/`).
2. Open devtools (F12), go to the **Network** tab and reload the page.
3. Click the first request (`alpha-market/`, type document). Under **Headers → Request Headers**,
   find `Cookie:`.
4. Right-click it and copy the value, or select the whole value after `Cookie: ` and copy it.
5. Put it in the env without echoing it. For example, run `read -rs ADMIN_COOKIE; export ADMIN_COOKIE`
   and paste. Don't put it in a file in the repo or in your shell history.

When the session expires, the list request redirects to login, and the run stops with
`session expired or not staff: refresh ADMIN_COOKIE`. Copy a fresh header when that happens.

### Commands

```sh
export ADMIN_BASE_URL=https://testnetadminv2.ntx.ir
read -rs ADMIN_COOKIE; export ADMIN_COOKIE

# Dry run (default): read-only GETs, then prints each POST it would send (secrets redacted)
npx tsx src/cli.ts market -m examples/markets.example.yaml

# Create the missing markets
npx tsx src/cli.ts market -m examples/markets.example.yaml --apply

# See the whole flow against the local mock server (no real server involved)
npm run demo-mock
```

### Manifest

See `examples/markets.example.yaml` (every id in it is a placeholder). Each market is `market_defaults`
merged with the entry, and the entry wins. **Nothing has a built-in default.** Every field below must
be set in the market or in `market_defaults`, except `quote_contract_address`.

| field | type | sent as |
| --- | --- | --- |
| `base_currency` | positive int (currency id) or a currency symbol | `base_currency` (the id) |
| `quote_currency` | positive int (currency id) or a currency symbol | `quote_currency` (the id) |
| `base_token` | alpha token id (int), or `{contract_address, network?, native_currency?}` | `base_token` (id) |
| `status` | `available` \| `unavailable` \| `delisted` | `status` 1/2/3 |
| `side` | `both` \| `buy_only` \| `sell_only` \| `closed` | `side` 1/2/3/4 |
| `is_prelaunch` | bool | `is_prelaunch=on` when true, left out when false (checkbox) |
| `default_slippage_pct` | number, 0.1 to 30, at most 4 decimals | `default_slippage_pct` |
| `quote_contract_address` | string, optional (see below) | `quote_contract_address` |

A currency symbol is any single-line string except a digit-only string (write the id as a number).
Before any alpha request, each symbol is resolved on the network_currency currency list
(`GET /network-currency/currencies/?search=`, every page). The match is the symbol cell, compared
without case, and exactly one row must match. A search hit on the name or a longer symbol does not
count. The row must already have a `currency_id` (the currency has been launched). Otherwise the
batch fails before any POST: `currency X not launched yet: launch it in the panel first`. A symbol
that is not on the list, or that matches more than one row, also fails the batch before any POST.
Dry-run prints `resolved currency "X" -> <id>` and the POST body uses that id. The same symbol is
looked up once per run.

These checks run locally, before any request: the types, the enums, the slippage range and decimals,
`base_currency != quote_currency` (symbols compared without case), and that each
`(base_currency, quote_currency)` pair is unique in the batch. That pair is the server's unique key.
Two writings that resolve to the same ids (`500` and `DemoCoin`) fail after resolution, still before any POST.

### What happens

1. **Read-only checks for every market** (dry-run and apply):
   - `GET /alpha/alpha-market/?base_currency=B&quote_currency=Q`. With no filter, the list shows only
     `status=available`. Setting any filter turns that off, so unavailable and delisted markets are
     found too. The row id comes from `<td class="copy-onclick highlighted">`. The pair and the base
     token come from the selected options in the row's edit modal.
   - Both currency ids must appear in the page's currency dropdowns.
   - If the pair is listed, the market is **skipped** and its id is shown.
   - The token is resolved as follows:
     - An int id: `GET /alpha/alpha/token-detail/?id=` gives its `native_currency`.
     - An object: `GET /alpha/alpha-token/autocomplete/?q=<contract>`. The contract must match
       exactly. EVM `0x…` addresses are compared without case, and other addresses with case.
       `network` (from the result's `text`, without case) and `native_currency` narrow the match.
       It must match exactly one token. Zero or several matches fail.
   - `quote_contract_address` follows the view's rule:
     - When the token's `native_currency != quote_currency`, it is required.
     - When they are equal, it must be left out. The server would silently drop it.
   - If any market fails here, **no POST is sent** for any market.
2. **Dry run** prints each POST: URL, headers and form body, with secrets redacted.
3. **`--apply`** posts the missing markets one at a time, with `Referer: {base}/alpha/alpha-market/`
   and `Origin: {base}`, without following redirects. For each one:
   - The server always answers 302. The result is only in the `messages` Set-Cookie (Django
     CookieStorage: an optional `.` for zlib, then base64url JSON, then `:timestamp:signature`). The
     tool decodes it and shows the text. The signature is not verified.
   - The list is fetched again. The row counts as **created** only if a success message came back
     and the pair is now listed.
   - If any POST fails, the remaining markets are not sent.
4. Running an applied batch again shows every market as skipped.

## Currency step

`currency` creates **draft** `Currency` rows in the network_currency back office (HTML forms). For **`--batch`**, it creates the currency only: symbol, name, ucid, display_precision, scale, and optional binance_symbol. It never creates network links, never sends `hide_deposit_withdraw`, and prints each row’s desk chain, contract, decimals, and native quote for manual network setup in admin.

For **`--manifest`** YAML with `network_links[]`, the step still creates draft network links when listed (see manifest format below). Launching remains manual.

Everything below is taken from the app source (`network_currency/back_office`, cited as file:line).
When that source differed from the integration guide, the tool follows the source.

### Environment

Same variables as the market step: `ADMIN_BASE_URL` (https, no path) and `ADMIN_COOKIE` (one line,
copied from a logged-in browser). They are checked before the manifest is read. **Cookie names are
not assumed.** The step does not look for `csrftoken` or `sessionid`. It sends the whole cookie
string, keeps it updated from `Set-Cookie` in memory, and takes the CSRF token from the
`csrfmiddlewaretoken` input of the form page. Every cookie value and token is redacted from all
output. The `messages` flash cookie is decoded for the report and is not treated as a secret.

The account needs these permissions:

- `view_network`: the network list, used to resolve network symbols.
- `view_currency`: the currency list.
- `view_currency_detail`: the currency page.
- `add_currency`: to create currencies.
- `add_networkcurrency`: to create links. This permission also controls whether the link form is
  shown at all (views/currency.py:132).
- `change_networkcurrency`: to read existing links.

The last one is needed because the link table does not show contract_address or alias. Those values
appear only on each link's edit page, so the duplicate check has to open it. The tool never submits
that page.

### Manifest

```yaml
currency_defaults: {}          # merged into every currencies[] entry (entry wins)
network_link_defaults: {}      # merged into every network_links[] entry (entry wins)
currencies:
  - symbol: ZZEXA              # sent as written; matched case-insensitively against the admin
    name: Example Token A
    display_precision: -2      # smallint, base-10 exponent (models/currency.py:11)
    ucid: 9999001              # CoinMarketCap ID (int32, models/currency.py:13); must match an existing row's ucid
    scale: 0                   # smallint, base-10 exponent (models/currency.py:16)
    binance_symbol: ""         # optional; sent blank when absent
    default_network: ZZNETA    # optional; a Network symbol or a pk (number)
    network_links:
      - network: ZZNETA        # a Network symbol (string) or a Network pk (number)
        contract_address: "0x…"   # required; "" = native coin; case-sensitive (forms.py:113)
        alias: ""              # optional
        withdraw_fee: "0.1"    # decimal strings, up to 13 integer and 10 fraction digits (migrations/0001_initial.py:94-96)
        withdraw_min: "1"
        withdraw_max: "1000"   # min must be <= max
        decimals: 18           # required by the form (models/network_currency.py:51); this tool limits it to 0..36
        deposit_enabled: true  # 4 checkboxes, all required in the manifest: true is sent as "on", false is left out
        withdraw_enabled: false
        high_volume_withdraw_enabled: false
        withdraw_gateway_enabled: false
        # optional decimals: high_volume_withdraw_threshold, confirmation_deposit_min,
        # detection_deposit_min, deposit_fee, deposit_max
```

See `examples/currencies.example.yaml`. Its values are fake placeholders.

- **No business defaults are built in.** Every value comes from the entry or from a `*_defaults` block.
- The manifest rejects `currency_id`, `status`, `hide_deposit_withdraw` and `std_name`, and the tool
  never sends them. The create view sets the status to draft itself (views/currency.py:61-62).
- The whole batch is validated first, and every error is reported at once. Checks include required
  fields, types and ranges, decimal format, min ≤ max, duplicate symbols (case-insensitive) and
  duplicate links within a currency. If anything fails, no request is made.

**Network names.** A string is resolved on `/network-currency/networks/`. This is a read-only list
that excludes deleted networks (views/network.py:21-30). The string must equal exactly one network's
symbol, and the comparison is case-sensitive:

- If several networks have that symbol, the run fails with "use the pk".
- If the symbol is not found, the error suggests matches that differ only by case.

The network list has no filter or search (NetworkListView sets no `filterset_class`,
views/network.py:21-36), so the tool reads every page of it (see **Pagination** below). Symbol
uniqueness and the "use the pk" check apply to the merged rows of all pages.

A number must be the pk of a network on that list. Write a pk as a number, not a quoted string. The
link form's network field is a Select2 AJAX widget with no options in the HTML (forms.py:95-103), so
the network list is the only read-only way to check a network.

### What happens

Phase 1 is read-only and runs in both dry-run and `--apply`. If anything fails here, nothing is sent.

1. Read the network list (all pages), if the manifest names any network.
2. For each currency:
   1. Search the list with `?search=<symbol>` (filters.py:65-72; this is an icontains match), all pages.
   2. Keep only rows whose symbol cell equals the symbol, ignoring case, across all pages.
      - More than one such row: fail.
      - Exactly one: open its page and compare the ucid. A different ucid is a conflict, and
        nothing is created.
3. For an existing currency, find each link by the key (currency pk, network pk, contract_address,
   alias). Blank and NULL count as the same.
   1. The currency page lists each link only as `str(network)` = `SYM - (Name)` (tables.py:83-114,
      models/network.py:35-36). All pages of that link table are read; the fields and the link form
      come from page 1.
   2. The tool opens the edit page of every link on the same network to read the rest of the key.
   3. If a link on that network has no edit button, the run fails instead of risking a duplicate.
   4. Results:
      - One match: skipped.
      - Several matches: fail.
      - No match: planned.
4. The link form comes from the modal on the currency page (currency_detail.html:146-154). It is
   picked by its action, because that page also has launch, delete and trade-info forms. Its hidden
   `currency` input must equal the pk.
5. For a new currency, the create form is read, and `default_network` must be one of its options.

### Pagination

All three tables are django-tables2 tables, and none of them sets a page size in the app source
(no `per_page`, `paginate_by` or `table_pagination` in network_currency), so django-tables2's
defaults apply: `?page=N`.

- networks/ and currencies/ are `AdminListView`s with a `table_class` (views/network.py:21-27,
  views/currency.py:29-37). How `AdminListView` configures the table is in the shared exchange code,
  which was not supplied.
- The currency page builds its link table and its trade-info table with
  `RequestConfig(self.request).configure(...)` (views/currency.py:129-130, :142-143). Both use
  `?page=` with no prefix, so `?page=2` pages both. The tool only reads the link table.

How the tool pages (read-only, in dry-run and `--apply`):

1. GET the page with the tool's own query (`?search=<symbol>` for currencies), then the same query
   plus `page=N+1` while the table's pager has a link to `page=N+1`. The pager is looked for in the
   largest element around the table that holds no other table. Sort and other parameters from the
   pager links are not copied.
2. Rows from all pages are merged before any duplicate or ambiguity check.
3. Fails, before any POST, when:
   - there are more than 50 pages (`MAX_PAGES` in src/steps/currency.ts);
   - a page has exactly the rows of an earlier page. Django's paginator in django-tables2's
     `RequestConfig` serves the last page for an out-of-range number, so a pager that keeps
     linking past the end would otherwise loop;
   - a row pk (network, currency or link) shows up on two pages: a loop, or the list changed while
     it was being read. Re-run;
   - a pager link has a non-numeric `page=`, or skips page N+1.

Every GET goes into the log, so dry-run shows each page it read. A list that spans several pages
also adds one line, for example `[read-only] network list: 4 pages, 11 rows`.

Dry-run prints each POST, with headers and body redacted. For links of a currency that does not
exist yet, the pk is shown as `<new-pk>`.

Phase 2 (`--apply`) writes in manifest order and stops at the first failure. Each form is read again
right before its POST to get a fresh token.

- **Requests:**
  - Each POST is form-urlencoded with `Origin` = base and `Referer` = the page the form came from.
    For links, that is the currency page.
  - Redirects are never followed.
  - A POST is never retried.
- **302 or 303 to the expected page** is treated as a candidate success, then checked by reading the
  admin again:
  - A currency create should redirect to the currency list (views/currency.py:55). The tool then
    looks the currency up again.
  - A link create should redirect to the currency page (views/network_currency.py:49-51). The tool
    then checks the links again and expects exactly one match.
- **A redirect anywhere else is a failure.** A redirect to login, or a login form, means the session
  is invalid.
- **200** means the form was rejected. The errors are read from django-bootstrap4 `.invalid-feedback`
  and `.alert-danger`, or from Django's `ul.errorlist`.
- **403, 404 or 405** come with a hint about CSRF, the session, the permission, the ids or the route.
- **5xx, a dropped connection or a timeout** is `failed-unknown`. The row may exist. It is not
  retried, and a re-run checks before writing.

A re-run of an applied batch shows every row as skipped.

**About `currency_id`.** It is assigned only at launch:

- models/currency.py:8 defines it as `null=True`, and enums.py:4 notes "In this status (draft) the
  currency has no currency_id".
- `launch_currency` requires a draft and sets `currency_id = Max(currency_id)+1`
  (repositories/network_currency.py:484-503).
- Deactivating a currency keeps its id (:514-527). A row such as `cashcat` (id 515, Inactive) was
  launched and later deactivated. Drafts show `—`.

A currency created by this step has no `currency_id` until someone launches it by hand. The market
step takes integer currency ids, so `all` cannot chain a new currency into a market in one run.

### HTML the parser expects (src/nc-html.ts)

Taken from tables.py and the app templates. The shared base templates (`dashboard/base.html`, the
generic create and update template) and the django-tables2 `SmallResponsiveTableMeta` were not in the
source, so their wrapper markup is unverified. The parser relies only on the following:

- **Tables.** Each table is found by its Persian header texts:
  - currencies: `شناسه ارز`, `نماد`, `عملیات`
  - networks: `نماد`, `نام`, `عملیات`
  - links: `شبکه`, `واریز فعال`

  Each row's pk comes from its single `مشاهده` detail link (`…/currencies/<pk>/`,
  `…/networks/<pk>/`). `<a href="…?page=N">` links around the table are read as the pager (see
  **Pagination**). The rest of the pager markup is not used.
- **Currency page.** Fields are read from `<strong>label:</strong> <span>value</span>` pairs
  (currency_detail.html:13-18). The labels `symbol`, `ucid` and `currency id` must each appear exactly
  once. For `currency id`, `None`, `—` or empty means not launched.
- **Forms.** The tool uses the one POST form that has a `csrfmiddlewaretoken` and all the expected
  field names, with no prefixes. The link edit form's `network` is a disabled select with one
  selected option (forms.py:126-130).

### Open questions (please confirm on the real admin)

1. **The mount point.** Is the app mounted at `/network-currency/`? The root `urls.py` was not
   supplied.
2. **Rendered HTML.** Please send saved HTML of these pages:
   - `networks/`
   - `currencies/?search=…`, for one match and for no match
   - one currency page that has a link
   - one `networkcurrencies/<pk>/update/` page
   - the create form after a rejected POST

   They would confirm:
   - the django-tables2 table markup, where the pager sits, and the page size (`AdminListView` is
     not in the source)
   - what `get_field_value` prints for None
   - the verbose names `currency id`, `symbol` and `ucid`
   - how errors are marked up
3. **Redirect code.** Is the success redirect a 302 or a 303? Both are accepted.
4. **Deployment settings.** What are the values of `TRANSACTION_MAX_DIGITS` and
   `MONETARY_DECIMAL_PLACES`? They are imported from exchange (models/network_currency.py:3-4), and
   the migration says 23 and 10.
5. **Side effects of a link create.** The create view calls `update_settings_from_network_currency`
   when `NETWORK_CURRENCY_SYNC_SETTINGS` is set (views/network_currency.py:39-47). Is that acceptable
   for draft links?

## Secrets

The logo step needs no secrets. The market and currency steps read `ADMIN_COOKIE` only from the environment. Steps
declare their secret values in `preflight()`, and `src/cli.ts` runs all output through `redact()`,
which replaces each value with `[REDACTED]`.

## Layout

- `src/cli.ts`: command wiring and the report.
- `src/batch-folder.ts`: desk zip folder -> manifest (`tokens.csv`, `settings.yaml`, logos/).
- `src/alpha-config.ts`: owner `config/alpha.yaml` (network map + market_defaults).
- `src/steps/logo.ts`: the logo step.
- `src/steps/market.ts`: the market step (plan, dry-run, apply).
- `src/steps/currency.ts`: the currency + network-link step; `src/nc-client.ts` (session/CSRF client) and `src/nc-html.ts` (parsers for the network_currency pages).
- `test/mock-network-currency.ts`: local stand-in for the network_currency back office built from its templates; `npm run demo-currency-mock` prints a dry-run/apply/re-run session against it.
- `src/admin.ts`: back office client: env checks, requests, list-page parser, messages cookie decoder.
- `src/steps/pending.ts`: stubs for the other steps.
- `src/png.ts`, `src/svg.ts`: the file checks.
- `src/report.ts`: the table.
- `src/redact.ts`: secret helpers.
- `test/`: the tests. The logo tests build a fixture from a copy of `$CDN_SAMPLE`, which defaults to
  `test/fixtures/cdn-sample` (eth and btc have both files; tethergold has only a png). The market tests run against `test/mock-admin.ts`, a local `node:http`
  stand-in for the Django back office on 127.0.0.1. It covers the session check, CSRF, the filters,
  the list HTML, the unique pair and the messages cookie.
  - Plain http is accepted only with `ADMIN_ALLOW_HTTP_LOCALHOST=1`, and only for loopback hosts.
    The tests use it to reach the mock. Never set it for real runs.

To add a step, implement the `Step` interface in `src/steps/<name>.ts` and replace its
`pendingStep(...)` entry in `STEPS` in `src/cli.ts`.
