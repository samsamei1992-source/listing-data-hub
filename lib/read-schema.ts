import { getPool } from "./db";

export type ReadSchema = "v3" | "public";

const CACHE_MS = 15_000;
let cached: { schema: ReadSchema; at: number } | null = null;

/** `READ_SCHEMA=v3` or `READ_SCHEMA=public`. Anything else is unset. */
export function readSchemaFromEnv(value: string | undefined): ReadSchema | null {
  const raw = (value ?? "").trim().toLowerCase();
  if (raw === "v3" || raw === "public") return raw;
  return null;
}

export function clearReadSchemaCache(): void {
  cached = null;
}

function schemaText(value: unknown): ReadSchema | null {
  if (typeof value !== "string") return null;
  const raw = value.trim().toLowerCase();
  if (raw === "v3" || raw === "public") return raw;
  return null;
}

/**
 * Which schema the pages read.
 *
 * `READ_SCHEMA` wins, so a Vercel env change is the rollback.
 * Otherwise `public.meta` key `read_schema` (copied into `v3.app_setting` on the next refresh).
 * Otherwise `v3.app_setting` key `read_schema`.
 * Otherwise v3 when `v3.listing` exists, and public when it does not.
 */
export async function readSchema(): Promise<ReadSchema> {
  const fromEnv = readSchemaFromEnv(process.env.READ_SCHEMA);
  if (fromEnv) return fromEnv;
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.schema;
  const schema = await readSchemaFromDatabase();
  cached = { schema, at: Date.now() };
  return schema;
}

async function readSchemaFromDatabase(): Promise<ReadSchema> {
  try {
    const pool = getPool();
    const meta = await pool.query<{ value: string | null }>(
      "SELECT value FROM public.meta WHERE key = 'read_schema'",
    );
    const fromMeta = schemaText(meta.rows[0]?.value);
    if (fromMeta) return fromMeta;

    const settingReg = await pool.query<{ name: string | null }>(
      "SELECT to_regclass('v3.app_setting')::text AS name",
    );
    if (settingReg.rows[0]?.name) {
      const setting = await pool.query<{ value: unknown }>(
        "SELECT value FROM v3.app_setting WHERE key = 'read_schema'",
      );
      const fromSetting = schemaText(setting.rows[0]?.value);
      if (fromSetting) return fromSetting;
    }

    const listing = await pool.query<{ name: string | null }>("SELECT to_regclass('v3.listing')::text AS name");
    return listing.rows[0]?.name ? "v3" : "public";
  } catch {
    return "public";
  }
}
