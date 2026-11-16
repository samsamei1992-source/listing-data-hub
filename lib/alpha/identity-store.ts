import { getPool } from "../db";
import type { AssetIdentity, IdentityInput } from "./asset-identity";
import { assetAddressKey, normalizedAssetChain } from "./reviewed-assets";

const SETTING = "alpha_verified_identity";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type IdentityEvidence = AssetIdentity & { verifiedAt: string };

export function identityKey(input: Pick<IdentityInput, "symbol" | "chain" | "address">): string {
  return `${input.symbol}\n${normalizedAssetChain(input.chain)}\n${assetAddressKey(input.address.trim())}`;
}

export function validIdentityEvidence(value: unknown, input: Pick<IdentityInput, "symbol" | "chain" | "address">, now = Date.now()): value is IdentityEvidence {
  if (!value || typeof value !== "object") return false;
  const row = value as IdentityEvidence;
  const at = Date.parse(row.verifiedAt);
  return typeof row.symbol === "string" && typeof row.chain === "string" && typeof row.address === "string" &&
    identityKey(row) === identityKey(input) && Number.isSafeInteger(row.ucid) && row.ucid > 0 &&
    typeof row.name === "string" && !!row.name.trim() && Number.isFinite(at) && at <= now && now - at < MAX_AGE_MS &&
    row.sourceUrl === `https://api.coinmarketcap.com/data-api/v3/cryptocurrency/detail?id=${row.ucid}`;
}

/** Source verification is cached by exact contract, never by a token's ticker alone. */
export async function loadIdentityEvidence(inputs: Array<Pick<IdentityInput, "symbol" | "chain" | "address">>): Promise<IdentityEvidence[]> {
  if (!inputs.length) return [];
  const keys = [...new Set(inputs.map(identityKey))];
  const result = await getPool().query<{ key: string; value: unknown }>(
    `SELECT wanted.key, setting.value -> wanted.key AS value
     FROM v3.app_setting setting CROSS JOIN unnest($2::text[]) AS wanted(key)
     WHERE setting.key = $1 AND jsonb_typeof(setting.value) = 'object' AND setting.value ? wanted.key`,
    [SETTING, keys],
  );
  const byKey = new Map(inputs.map(input => [identityKey(input), input]));
  return result.rows.filter(row => validIdentityEvidence(row.value, byKey.get(row.key)!)).map(row => row.value as IdentityEvidence);
}

export async function saveIdentityEvidence(identities: IdentityEvidence[]): Promise<void> {
  const patch = Object.fromEntries(identities.filter(row => validIdentityEvidence(row, row)).map(row => [identityKey(row), row]));
  if (!Object.keys(patch).length) return;
  await getPool().query(
    `INSERT INTO v3.app_setting (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET
       value = CASE WHEN jsonb_typeof(v3.app_setting.value) = 'object' THEN v3.app_setting.value || EXCLUDED.value ELSE EXCLUDED.value END,
       updated_at = NOW()`,
    [SETTING, JSON.stringify(patch)],
  );
}
