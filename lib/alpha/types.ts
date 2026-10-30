export type Tri = "pass" | "warn" | "fail" | "unchecked";

export type ChecklistRow = {
  canonical: string;
  network: string;
  contractAddress: string;
  ambiguous: boolean;
  decimals: string;
  name: string;
  onchainSymbol: string;
  exchangeName: string;
  faName: string;
  faSymbol: string;
  faSource: string;
  faSymbolSource: string;
  logoPath: string;
  logoStatus: string;
  rangoSupported: string;
  rangoRoute: string;
  kyberRoute: string;
  kyberImpact1k: string;
  kyberDexes: string;
  dexscreenerPairs: string;
  dexscreenerTopPairUrl: string;
  dexscreenerLiquidityUsd: string;
  dexscreenerVolume24hUsd: string;
  dexscreenerPairCreated: string;
  dexscreenerTopDex: string;
  flags: string;
  checkedAt: string;
  info: Tri;
  dex: Tri;
  screen: Tri;
  explorerUrl: string;
  dexscreenerUrl: string;
  rangoUrl: string;
  kyberUrl: string;
};

export type Checklist = {
  selectionId: string;
  name: string;
  rows: ChecklistRow[];
  pending: number;
  total: number;
  catalogLoaded: boolean;
  catalogError: string;
  batchReadiness?: import("./batch-readiness").BatchReadiness;
};
