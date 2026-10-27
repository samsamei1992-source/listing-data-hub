import { Pool } from "pg";

import { connectionConfig } from "../db";
import { orderedScopes, refreshV3Incremental, type IncrementalCounts, type RefreshScope } from "../../scripts/migrate-v3/incremental";

export type { RefreshScope };

export type V3Refresh = {
  ok: boolean;
  host?: string;
  skipped?: boolean;
  error?: string;
  scopes?: RefreshScope[];
  ms?: number;
  counts?: IncrementalCounts;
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
 * Apply the day's public writes to schema v3. Public stays the write source.
 * Uses `V3_MIGRATION_DATABASE_URL` when set, otherwise `DATABASE_URL`.
 * A pooler host is refused and does not change v3. This does not run the full rebuild.
 */
export async function withV3Refresh<T extends { okSources: number }>(
  summary: T,
  scopes: RefreshScope[],
): Promise<T & { v3Refresh: V3Refresh }> {
  if (summary.okSources <= 0) {
    return { ...summary, v3Refresh: { ok: false, skipped: true, error: "collect wrote nothing", scopes: orderedScopes(scopes) } };
  }
  return { ...summary, v3Refresh: await refreshV3AfterWrite(scopes) };
}

export async function refreshV3AfterWrite(scopes: RefreshScope[]): Promise<V3Refresh> {
  const ordered = orderedScopes(scopes);
  const connectionString = process.env.V3_MIGRATION_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
  if (!connectionString) return { ok: false, error: "DATABASE_URL is not set", scopes: ordered };

  let host: string;
  try {
    host = directHost(connectionString);
  } catch (error) {
    const message = safeError(error);
    console.error(`[v3] refresh skipped: ${message}`);
    return { ok: false, skipped: true, error: message, scopes: ordered };
  }

  console.log(`[v3] incremental refresh (${ordered.join(", ")}) from ${host}`);
  const pool = new Pool({ ...connectionConfig(connectionString), max: 2 });
  try {
    const result = await refreshV3Incremental(pool, ordered);
    console.log(`[v3] incremental refresh finished on ${host} in ${result.ms}ms ${JSON.stringify(result.counts)}`);
    return { ok: true, host, scopes: ordered, ms: result.ms, counts: result.counts };
  } catch (error) {
    const message = safeError(error);
    console.error(`[v3] refresh failed on ${host}: ${message}`);
    return { ok: false, host, error: message, scopes: ordered };
  } finally {
    await pool.end();
  }
}
