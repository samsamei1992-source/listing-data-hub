import { cellKey, type Column } from "@/lib/columns";
import type { TokenRow } from "@/lib/types";

function cell(value: string | number | null | undefined): string {
  const text = value == null ? "" : String(value);
  if (/[",\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

export function toCsv(rows: TokenRow[], columns: Column[]): string {
  const headers = ["token", "aliases", "newest_listing", "total_volume_usd"];
  for (const column of columns) {
    const prefix = `${column.exchange}_${column.market}`;
    headers.push(`${prefix}_listed`, `${prefix}_volume_usd`, `${prefix}_listing_date`, `${prefix}_date_source`);
  }
  headers.push("chains");
  const lines = [headers.join(",")];
  for (const row of rows) {
    const aliases = row.bases.filter((base) => base !== row.token).join(" ");
    const values: Array<string | number | null> = [
      row.token,
      aliases,
      row.newest,
      Math.round(row.totalVolumeUsd),
    ];
    for (const column of columns) {
      const entry = row.cells[cellKey(column.exchange, column.market)];
      values.push(entry ? "yes" : "no");
      values.push(entry?.volumeUsd == null ? "" : Math.round(entry.volumeUsd));
      values.push(entry?.listingDate ?? "");
      values.push(entry?.listingSource === "exchange" ? "exchange" : entry?.listingSource === "first_seen" ? "first seen" : "");
    }
    const chains = [...new Set((row.networks ?? []).map((network) => (network.ambiguous ? `${network.chain}*` : network.chain)))];
    values.push(chains.join(" "));
    lines.push(values.map((value) => cell(value)).join(","));
  }
  return `${lines.join("\n")}\n`;
}

export function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
