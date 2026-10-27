# v3 is the only data model

The column map and the identity rules stay in [`README.md`](README.md). This file is how the app uses that model after the public tables stop being part of the product, and how to park those tables.

Schema `v3` keeps its name. Every query is schema-qualified (`v3.listing`, not `listing`). The app does not set `search_path`.

Renaming `v3` to `public` is a later change, and only after `archive_public` has been dropped. Doing it in this cutover would put the new tables in the same schema as the old ones, so an unqualified name could hit either. A transaction-mode pooler can also reset `search_path`, which is why the SQL names the schema itself. After the drop, a follow-up can `ALTER SCHEMA v3 RENAME TO public` and remove the qualifiers. That follow-up is not part of this branch.

## What writes v3

Collectors and crons write schema `v3` directly. There is no public write and no incremental refresh.

| Job | Writes |
| --- | --- |
| Listings (`GET /api/cron`, `npm run collect`) | `listing`, `listing_daily`, `exchange_ticker`, `asset` when a ticker is new, `app_setting` for the FX rates, `run` / `run_source` |
| Networks (`GET /api/cron/networks`, `npm run networks`) | new `asset_contract` rows and their sources. An address already stored is left in place. |
| Decimals (inside networks, and `npm run decimals`) | `asset_contract.decimals`, `verified_at`, `tried_at` |
| Announcements | `announcement`, `announcement_asset`, `source_cursor` |
| Nobitex content | `nobitex_content`, and Nobitex rows in `exchange_asset_name` |
| Logos and selections | `logo_file`, `logo`, `alpha_batch`, `alpha_batch_item`. A row with `frozen_at` set is not deleted. |
| Alpha checks | `dex_check` (Rango, KyberSwap, Dexscreener) on the stored contract, plus `onchain_name` / `onchain_symbol`. `rango_token` is the Rango list cache. Wallex, Bitpin, and Tabdeal names go to `exchange_asset_name`. |

A listing run updates `last_seen_on` with the later date and `first_seen_on` with the earlier date, so replaying an older snapshot does not move a listing backward. Status is recomputed only for markets present in that payload. A source that failed is absent, and its markets stay as they were. The same run is safe to repeat.

`listing_daily` points at the `run` that wrote it, so a second collect on the same day updates that pointer even when the volume did not change.

These writes do not use temporary tables. A Neon host whose name contains `-pooler` is allowed. `V3_MIGRATION_DATABASE_URL` is unused.

`npm run db:migrate` and the Vercel build call `ensureV3`. That creates schema `v3` when `v3.asset` is missing, adds `nobitex_content` and `rango_token` when they are missing, and inserts reference rows (exchanges, markets, chains, data sources) with `ON CONFLICT DO NOTHING`. The first boot copies `public.nobitex_content` and `public.rango_tokens` into those v3 tables only when the v3 copy is empty and the public table still exists. It does not copy listings, contracts, or checks.

There is no `db:migrate-v3`. That command rebuilt v3 from public. Public is not the source anymore, so a rebuild from it would be the wrong repair. If schema `v3` is missing, `ensureV3` creates an empty schema and the next crons fill it forward. They cannot reconstruct historical `first_seen_on`. Do not drop the production schema.

## Old public tables

These 18 tables are the whole old schema. The app created no views in `public`.

1. `runs`
2. `source_results`
3. `instruments`
4. `presence`
5. `snapshots`
6. `meta`
7. `token_contracts`
8. `contract_decimals`
9. `announcements`
10. `announcement_tokens`
11. `announcement_cursors`
12. `selections`
13. `selection_tokens`
14. `logo_assets`
15. `nobitex_content`
16. `fa_catalog`
17. `rango_tokens`
18. `alpha_checks`

`ALTER TABLE ... SET SCHEMA` moves each table and the sequences it owns.

```bash
npm run db:archive-public                         # dry-run, the default
npm run db:archive-public -- --apply              # move public -> archive_public
npm run db:archive-public -- --restore            # dry-run of the move back
npm run db:archive-public -- --restore --apply    # move archive_public -> public
npm run db:drop-archive-public                    # dry-run of the final drop
npm run db:drop-archive-public -- --confirm-drop  # DROP SCHEMA archive_public CASCADE
```

The script prints the database host and never prints the connection string. `--apply` is refused when a known table is missing, when `public` has a base table that is not in the list above, when `public` has a view, or when `archive_public` has a table that is not in the list. A table already in the destination is skipped, so a second `--apply` is a no-op. The drop command refuses to run unless all 18 tables are in `archive_public` and none of them are back in `public`. Neither command is run by the app, the build, or a cron.

## Production cutover

Do this in order. Nothing in the repo runs these scripts against production.

1. **Merge** this branch. Meisam merges. Do not archive yet.
2. **Deploy.** Wait until the Vercel production deployment of that commit is the one serving. The build runs `ensureV3`, which is the moment `nobitex_content` and `rango_tokens` are copied if the v3 tables are still empty. Confirm the site still reads v3 (a folded ticker such as `RNDR` is not its own asset; a Nobitex cell whose date came from the content catalog is `exchange`).
3. **Archive.** On a machine with `DATABASE_URL` set to the direct or pooled production URL, run the dry-run, read the host, then run `--apply`. Take a database snapshot first if the host provides one.
4. **Verify.** Open `/`, `/overview`, `/token/BTC`, and `/announcements`. The APIs those pages call should answer as they did before the move. Schema `v3` is untouched by the archive. `public` no longer has the 18 tables. `archive_public` has them.
5. **Drop, later.** After a few successful listing crons on this code, run `db:drop-archive-public` as a dry-run, then `--confirm-drop`. That delete is the point of no return for the old rows.

## Rollback

| Step just finished | How to undo it |
| --- | --- |
| Merge not deployed | Redeploy the previous production release. It still writes `public` and refreshes v3. |
| Deployed, archive not run | Redeploy the previous release. v3 already contains what this code wrote, and that release reads v3. Its next successful collect writes `public` and refreshes v3 from that collect. Do not archive after rolling back. |
| Archive applied | Move the tables back with `--restore --apply`, then redeploy the previous release if the new code should not stay. Do not redeploy the old release while the tables are still in `archive_public`. |
| `archive_public` dropped | There is no scripted undo. Restore the database snapshot taken before the drop. |

## Risks

- **Merge until the new deployment is live.** The previous release is still serving. It writes `public` and then refreshes v3. That is the path production is on today. Leave it alone until the new deployment is the one serving.
- **After the new code is live, `public` gets no new writes** from this app. Archive only then. A row written to `public` by an old process after that (an old preview, a laptop still on the previous commit, a cron that hit the old deployment) is not read and is not copied, except the one-time nobitex and rango copy during the first boot.
- **Do not roll the deploy back after the archive** without restoring the tables first. The old `ensureSchema` runs `CREATE TABLE IF NOT EXISTS` and would recreate empty public tables. The next collect would fill those and the old refresh would treat them as the source.
- **`alpha_checks` is not copied** by `ensureV3`. Checks already in `v3.dex_check` stay. A check that landed only in `public.alpha_checks` after the last v3 load shows up again when that contract is checked.
- **A wiped v3 is not rebuilt from the archive.** The archive is a reversible place to keep the old tables. It is not a migration source.
- **Homepage HTML can be cached.** The API routes are the check that the deployment is serving this code.

## Environment variables

After this deployment is the one serving production, these Vercel variables can be removed:

| Variable | Why it can go |
| --- | --- |
| `READ_SCHEMA` | There is no public read path. |
| `V3_MIGRATION_DATABASE_URL` | Nothing uses a direct host. The pooler is fine. |

Keep `DATABASE_URL` and `CRON_SECRET`. `BYBIT_API_KEY` and `BYBIT_API_SECRET` stay optional.

`public.meta` key `read_schema` and `v3.app_setting` key `read_schema` are ignored.
