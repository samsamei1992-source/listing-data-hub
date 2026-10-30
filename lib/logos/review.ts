import { readFileSync } from "node:fs";
import { join } from "node:path";

export type ManualLogo = {
  symbol: string;
  name: string;
  chain: string;
  contract: string;
  nextAction: string;
  coingeckoIds: string[];
  binanceAlphaIcon: string;
};

function cells(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else quoted = !quoted;
      continue;
    }
    if (char === "," && !quoted) {
      out.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  out.push(current);
  return out;
}

/** Rows from the audit whose next step is a person, not an automatic fetch. */
export function manualLogoRows(): ManualLogo[] {
  const raw = readFileSync(join(process.cwd(), "data/missing-logos.csv"), "utf8");
  const [header, ...lines] = raw.split(/\r?\n/);
  const columns = cells(header ?? "");
  const index = (name: string) => columns.indexOf(name);
  const rows: ManualLogo[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const cell = cells(line);
    const nextAction = cell[index("next_action")] ?? "";
    if (!nextAction.startsWith("manual:")) continue;
    const ids = (cell[index("coingecko_ids")] ?? "").split(";").map((item) => item.trim()).filter(Boolean);
    rows.push({
      symbol: (cell[index("symbol")] ?? "").trim(),
      name: cell[index("name")] ?? "",
      chain: cell[index("chain")] ?? "",
      contract: cell[index("contract")] ?? "",
      nextAction,
      coingeckoIds: ids,
      binanceAlphaIcon: cell[index("binance_alpha_icon")] ?? "",
    });
  }
  return rows.filter((row) => row.symbol);
}
