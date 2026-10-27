import { Pool } from "pg";

import { connectionConfig } from "../db";
import { backfillV3 } from "../../scripts/migrate-v3/backfill";
import { createV3 } from "../../scripts/migrate-v3/create";

export type V3Refresh = {
  ok: boolean;
  host?: string;
  skipped?: boolean;
  error?: string;
};

/** Host only. A `-pooler` hostname cannot hold the migration's temporary tables. */
export function directHost(connectionString: string): string {
  const url = new URL(connectionString);
  if (url.hostname.toLowerCase().includes("-pooler")) {
    throw new Error(
      `Refusing host ${url.host}. The v3 migration keeps temporary tables for one transaction, and a -pooler endpoint drops them. Use the direct database host.`,
    );
  }
  return url.host;
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "v3 refresh failed";
  return message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]").slice(0, 400);
}

/**
 * Rebuild schema v3 from the public tables. Public is still the write source.
 * Uses `V3_MIGRATION_DATABASE_URL` when set, otherwise `DATABASE_URL`.
 * A pooler host is refused and does not change v3.
 */
export async function withV3Refresh<T extends { okSources: number }>(summary: T): Promise<T & { v3Refresh: V3Refresh }> {
  if (summary.okSources <= 0) {
    return { ...summary, v3Refresh: { ok: false, skipped: true, error: "collect wrote nothing" } };
  }
  return { ...summary, v3Refresh: await refreshV3AfterWrite() };
}

export async function refreshV3AfterWrite(): Promise<V3Refresh> {
  const connectionString = process.env.V3_MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
  if (!connectionString) return { ok: false, error: "DATABASE_URL is not set" };

  let host: string;
  try {
    host = directHost(connectionString);
  } catch (error) {
    const message = safeError(error);
    console.error(`[v3] refresh skipped: ${message}`);
    return { ok: false, skipped: true, error: message };
  }

  console.log(`[v3] refreshing from ${host}`);
  const pool = new Pool({ ...connectionConfig(connectionString), max: 2 });
  try {
    await createV3(pool, false);
    await backfillV3(pool);
    console.log(`[v3] refresh finished on ${host}`);
    return { ok: true, host };
  } catch (error) {
    const message = safeError(error);
    console.error(`[v3] refresh failed on ${host}: ${message}`);
    return { ok: false, host, error: message };
  } finally {
    await pool.end();
  }
}
