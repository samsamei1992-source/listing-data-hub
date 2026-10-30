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
