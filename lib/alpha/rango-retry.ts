import { randomUUID } from "node:crypto";
import { getPool } from "../db";
import { rangoCooldownMs } from "./check-retry";

const KEY = "alpha_rango_web_retry";
export type RangoLease = { owner: string; failures: number };

/** A database lease shares the provider allowance across Vercel instances/tabs. */
export async function acquireRangoLease(): Promise<{ lease?: RangoLease; retryAfterMs: number }> {
  const now = Date.now(), owner = randomUUID();
  const result = await getPool().query<{ value: { owner: string; failures?: number } }>(
    `INSERT INTO v3.app_setting (key, value, updated_at)
     VALUES ($1, jsonb_build_object('owner', $2::text, 'leaseUntil', $3::bigint + 90000, 'nextAt', 0, 'failures', 0), NOW())
     ON CONFLICT (key) DO UPDATE SET
       value = v3.app_setting.value || jsonb_build_object('owner', $2::text, 'leaseUntil', $3::bigint + 90000), updated_at = NOW()
     WHERE COALESCE((v3.app_setting.value->>'leaseUntil')::bigint, 0) <= $3::bigint
       AND COALESCE((v3.app_setting.value->>'nextAt')::bigint, 0) <= $3::bigint
     RETURNING value`, [KEY, owner, now],
  );
  if (result.rows[0]) return { lease: { owner, failures: result.rows[0].value.failures ?? 0 }, retryAfterMs: 0 };
  const state = await getPool().query<{ retry_at: string }>(
    `SELECT GREATEST(COALESCE((value->>'leaseUntil')::bigint, 0), COALESCE((value->>'nextAt')::bigint, 0))::text AS retry_at
     FROM v3.app_setting WHERE key = $1`, [KEY],
  );
  // Poll an active lease briefly; a provider cooldown is checked again before any request.
  return { retryAfterMs: Math.max(1500, Math.min(60_000, Number(state.rows[0]?.retry_at ?? 0) - Date.now())) };
}

export async function releaseRangoLease(lease: RangoLease, error = "", retryAfterMs?: number): Promise<number> {
  const delay = rangoCooldownMs(error, lease.failures, retryAfterMs);
  await getPool().query(
    `UPDATE v3.app_setting SET value = value || jsonb_build_object(
       'owner', '', 'leaseUntil', 0, 'nextAt', $3::bigint, 'failures', $4::int), updated_at = NOW()
     WHERE key = $1 AND value->>'owner' = $2`,
    [KEY, lease.owner, Date.now() + Math.max(1500, delay), delay ? lease.failures + 1 : 0],
  );
  return delay;
}
