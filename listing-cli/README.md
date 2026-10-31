# listing-cli

Apply a desk **batch folder** (unzipped export: `tokens.csv`, `settings.yaml`, `logos/`) to admin: create draft currencies when missing, write CDN-ready logos under `out/crypto/`, create alpha markets when missing.

Dry-run is the default. Pass `--apply` to send writes.

## Requirements

Node 20+. From this directory:

```sh
npm install
```

## Environment

| Variable | Required | Purpose |
|----------|----------|---------|
| `ADMIN_BASE_URL` | yes | Admin origin only, e.g. `https://admin.example.com` |
| `ADMIN_COOKIE` | yes | Full `Cookie` header from browser devtools (`sessionid`, `csrftoken`, …) |
| `ADMIN_ALLOW_HTTP_LOCALHOST` | tests only | Set to `1` for `http://127.0.0.1` mocks |
| `CDN_REPO` | optional | Local CDN git checkout; when set, skips logo names already under `crypto/` |

Secrets are never printed; dry-run logs redact cookie and CSRF values.

## Command

From `listing-cli/`:

```sh
# Dry-run (prints validation, would-send HTTP bodies, logo paths)
npx tsx listing.ts /path/to/batch-folder

# Apply currency / market POSTs and write out/crypto/*
npx tsx listing.ts /path/to/batch-folder --apply
```

Example desk-shaped folder: `examples/batch-folder/`.

## Tests

```sh
npm test
```

Runs `test/listing.test.ts` against `test/mock-admin.ts` (local HTTP).
