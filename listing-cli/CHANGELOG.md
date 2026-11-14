# Unreleased

- Add `set-prelaunch.ts --public` to preview or apply عمومی mode to existing batch markets, preserving their other settings.
- Add `content.ts` to preview/create content-panel translations from the same exported folder, with optional content overrides, duplicate checks and explicit updates.
- Normalize content-panel symbols to lowercase and include redacted field validation details in HTTP errors.
- Add a read-only authentication diagnostic with a safe token fingerprint and JWT expiry claim.
- Keep exported batches and PNG files out of version control; generate test fixtures at runtime.
- Promote version 3 to the main `listing-cli/` package.
- Add `set-prelaunch.ts` to enable پیش‌عرضه on existing batch markets while preserving their other edit-form values.
- Default Listing Desk exports to prelaunch for new markets.

# Version 3.0.3

- Preserve form wrappers during creation-form discovery when mismatched server closing tags cause node-html-parser to discard them. Keep strict POST action, CSRF and owned-field checks, and leave market-row parsing unchanged.
- Add regression coverage for the observed raw/parsed form-count discrepancy and orphaned controls. Diagnostics now compare default and preserved parsing.

# Version 3.0.2

- Detect market creation forms by POST action and required controls instead of a modal ID. Continue blocking writes when the form is absent.

# Version 3.0.1

- Fix the lowercase-logo filename assertion on case-insensitive filesystems by inspecting actual directory entries. Runtime listing behavior is unchanged.

# Version 3.0.0

- Full read-only preflight before mutations, followed by apply-time checks.
- Explicit exclusions, selectable logo destination, optional redacted JSON reports, strict CLI arguments.
- Canonical network aliases, TRON checksum validation, exact Solana byte-length validation, corrected Base58 zero handling.
- Runtime settings validation, per-row currency overrides and Binance symbol support, alpha token precision verification.
- Shared session/CSRF cookies across all HTTP clients and steps.
- Duplicate pair detection and conflicts for existing markets using a different token.
- Unknown POST outcomes reported without retries; earlier step results retained after errors.
- PNG pixel/CRC validation and restrictive static SVG validation.
- CDN directory/content checks and preflight output conflict checks.
- Completed example fixtures, strict TypeScript configuration, reproducible install lockfile, regression tests.

The CLI does not activate inactive currencies or infer missing asset data. There is no rollback across separate server operations.
