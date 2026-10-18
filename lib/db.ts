import { Pool, type PoolConfig } from "pg";

const globalForPg = globalThis as unknown as { pool?: Pool };

/** Turn a Postgres URL into pool settings that work with Neon’s pooled host.

Neon’s pooled string uses `sslmode=require` (encrypt, do not verify the CA) and
sometimes `channel_binding=require`. Recent `pg` builds treat `sslmode=require`
as verify-full and reject `channel_binding=require` unless verification is on,
so both parameters are applied here and then removed from the URL.
*/
export function connectionConfig(connectionString: string): PoolConfig {
  const url = new URL(connectionString);
  const sslmode = url.searchParams.get("sslmode");
  url.searchParams.delete("sslmode");
  url.searchParams.delete("channel_binding");

  const config: PoolConfig = {
    connectionString: url.toString(),
    max: 5,
  };

  if (sslmode === "disable") {
    config.ssl = false;
  } else if (sslmode === "verify-ca" || sslmode === "verify-full") {
    config.ssl = { rejectUnauthorized: true };
  } else if (sslmode) {
    config.ssl = { rejectUnauthorized: false };
  }

  return config;
}

function createPool() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set");
  }
  return new Pool(connectionConfig(connectionString));
}

export function getPool(): Pool {
  if (!globalForPg.pool) {
    globalForPg.pool = createPool();
  }
  return globalForPg.pool;
}

export async function closePool(): Promise<void> {
  if (!globalForPg.pool) return;
  const pool = globalForPg.pool;
  globalForPg.pool = undefined;
  await pool.end();
}
