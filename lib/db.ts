import { Pool } from "pg";

const globalForPg = globalThis as unknown as { pool?: Pool };

function createPool() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set");
  }
  return new Pool({ connectionString, max: 5 });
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
