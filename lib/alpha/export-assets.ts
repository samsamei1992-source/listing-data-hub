import { createExportLogo, type ExportLogoOptions } from "../logos/export";
import { reviewedAsset } from "./reviewed-assets";
import type { BundleTokenInput } from "./bundle";

const REVIEWED_LAYOUT: Record<string, ExportLogoOptions> = {
  BILL: { rotation: 90 },
  GSTOCK: { artworkSize: 176, background: "#201017" },
  MERL: { background: "#ffffff", gradient: true },
  OLAS: { background: "#ffffff" },
  XAN: { background: "#ffffff" },
  JCT: { gradient: true }, NAORIS: { gradient: true }, ROLL: { gradient: true },
  UAI: { gradient: true }, VELVET: { gradient: true }, PAAL: { gradient: true },
};

/** Layout corrections must never leak onto an unrelated asset sharing a ticker. */
export function exportLogoOptions(token: BundleTokenInput): ExportLogoOptions {
  const reviewed = token.contracts.map(row => reviewedAsset(token.canonical, row.chainId, row.contractAddress))
    .find(row => row && row.ucid === token.ucid);
  return reviewed ? { gradient: false, ...REVIEWED_LAYOUT[reviewed.symbol] } : {};
}

/** Only called for export-ready tokens, after network/identity eligibility checks. */
export async function prepareExportAssets(tokens: BundleTokenInput[]): Promise<BundleTokenInput[]> {
  const output = [...tokens];
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, tokens.length) }, async () => {
    while (cursor < tokens.length) {
      const index = cursor++, token = tokens[index]!;
      if (!token.png) throw new Error(`${token.canonical}: missing logo PNG`);
      try {
        const logo = await createExportLogo(token.png, token.svg, exportLogoOptions(token));
        output[index] = { ...token, ...logo };
      } catch (error) {
        throw new Error(`${token.canonical}: ${error instanceof Error ? error.message : "could not normalize logo"}`);
      }
    }
  }));
  return output;
}
