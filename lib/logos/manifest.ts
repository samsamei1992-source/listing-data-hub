export type ManifestRow = {
  symbol: string;
  name: string;
  pngPath: string;
  svgPath: string;
  sourceUrl: string;
  status: "on_cdn" | "found" | "missing" | "ambiguous" | "skipped";
  /** Same value as status, written so a spreadsheet can filter gaps. */
  logoStatus?: string;
  contractAddress: string;
  chain: string;
  decimals: string;
};

function cell(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

export const MANIFEST_HEADER = [
  "symbol",
  "name",
  "png_path",
  "svg_path",
  "source_url",
  "status",
  "logo_status",
  "contract_address",
  "chain",
  "decimals",
];

export function toManifestCsv(rows: ManifestRow[]): string {
  const lines = [MANIFEST_HEADER.join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.symbol,
        row.name,
        row.pngPath,
        row.svgPath,
        row.sourceUrl,
        row.status,
        row.logoStatus || row.status,
        row.contractAddress,
        row.chain,
        row.decimals,
      ]
        .map((value) => cell(value))
        .join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}
