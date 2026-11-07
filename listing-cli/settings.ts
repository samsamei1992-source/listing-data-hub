export type BatchSettings = {
  currency: { display_precision: number; scale: number };
  market: {
    status: "available" | "unavailable" | "delisted";
    side: "both" | "buy_only" | "sell_only" | "closed";
    is_prelaunch: boolean;
    default_slippage_pct: number;
  };
};

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function validateSettings(raw: unknown): {
  settings?: BatchSettings;
  errors: string[];
} {
  const root = object(raw),
    cur = object(root.currency),
    mkt = object(root.market);
  const errors: string[] = [];
  const checkKeys = (
    obj: Record<string, unknown>,
    allowed: string[],
    prefix: string,
  ) => {
    for (const key of Object.keys(obj))
      if (!allowed.includes(key))
        errors.push(`settings.yaml: unknown ${prefix}${key}`);
  };
  checkKeys(root, ["currency", "market"], "");
  checkKeys(cur, ["display_precision", "scale"], "currency.");
  checkKeys(
    mkt,
    ["status", "side", "is_prelaunch", "default_slippage_pct"],
    "market.",
  );
  for (const key of ["display_precision", "scale"]) {
    const value = cur[key];
    // Preserve negative display precision used by the supplied backend. Domain-specific
    // constraints remain the server's responsibility; do not invent a nonnegative rule.
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < -2147483648 ||
      value > 2147483647
    )
      errors.push(
        `settings.yaml: currency.${key} must be a signed 32-bit integer`,
      );
  }
  if (!["available", "unavailable", "delisted"].includes(String(mkt.status)))
    errors.push("settings.yaml: invalid market.status");
  if (!["both", "buy_only", "sell_only", "closed"].includes(String(mkt.side)))
    errors.push("settings.yaml: invalid market.side");
  if (mkt.is_prelaunch !== undefined && typeof mkt.is_prelaunch !== "boolean")
    errors.push("settings.yaml: market.is_prelaunch must be a boolean");
  const slippage = mkt.default_slippage_pct;
  if (
    typeof slippage !== "number" ||
    !Number.isFinite(slippage) ||
    slippage < 0 ||
    slippage > 100
  )
    errors.push(
      "settings.yaml: market.default_slippage_pct must be a finite number from 0 to 100",
    );
  if (errors.length) return { errors };
  return {
    errors,
    settings: {
      currency: {
        display_precision: cur.display_precision as number,
        scale: cur.scale as number,
      },
      market: {
        status: mkt.status as BatchSettings["market"]["status"],
        side: mkt.side as BatchSettings["market"]["side"],
        is_prelaunch:
          mkt.is_prelaunch === undefined ? true : (mkt.is_prelaunch as boolean),
        default_slippage_pct: slippage as number,
      },
    },
  };
}
