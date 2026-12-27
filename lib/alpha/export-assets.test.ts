import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { exportLogoOptions, prepareExportAssets } from "./export-assets";
import { buildBatchFolder, type BundleTokenInput } from "./bundle";
import { REVIEWED_ASSETS } from "./reviewed-assets";
import { quotedMarket, zeroTax } from "./test-helpers";

function bill(png: Buffer): BundleTokenInput {
  const identity = REVIEWED_ASSETS.find(row => row.symbol === "BILL")!;
  return { canonical: identity.symbol, ucid: identity.ucid, exchangeName: identity.name,
    faName: identity.faName, faSymbol: identity.faSymbol, png, svg: null,
    contracts: [{ chainId: identity.chain, chainName: "BSC", kind: "token", contractAddress: identity.address,
      decimals: 18, ambiguous: false, rangoRoute: "yes", liquidityUsd: 1000, liquiditySource: "dexscreener",
      rangoQuote: quotedMarket(identity.chain, identity.address), taxCheck: zeroTax(identity.chain, identity.address) }] };
}

test("BILL rotation is scoped to the reviewed contract, network and UCID", () => {
  const token = bill(Buffer.alloc(0));
  assert.equal(exportLogoOptions(token).rotation, 90);
  assert.equal(exportLogoOptions({ ...token, ucid: 999 }).rotation, undefined);
  assert.equal(exportLogoOptions({ ...token, contracts: [{ ...token.contracts[0]!, chainId: "ethereum" }] }).rotation, undefined);
  assert.equal(exportLogoOptions({ ...token, contracts: [{ ...token.contracts[0]!, contractAddress: "0xdifferent" }] }).rotation, undefined);
});

test("ready export produces rotated PNG/SVG, unchanged labels and CDN translation additions", async () => {
  const source = Buffer.from('<svg width="256" height="256"><rect width="256" height="256" fill="white"/><rect x="60" y="60" width="30" height="30" fill="red"/></svg>');
  const token = bill(await sharp(source).png().toBuffer());
  const prepared = await prepareExportAssets([token]);
  assert.equal(token.svg, null, "normalization does not mutate the checklist input");
  assert.ok(prepared[0]!.svg);
  const built = buildBatchFolder({ tokens: prepared });
  assert.ok("folder" in built);
  const files = built.folder.files;
  assert.ok(files["logos/bill.png"] && files["logos/bill.svg"]);
  const additions = JSON.parse(Buffer.from(files["DynamicTranslation.additions.json"]!).toString());
  assert.deepEqual(additions.coinTranslations, [{ key: "bill", en: token.exchangeName, fa: token.faName }]);
  const data = await sharp(Buffer.from(files["logos/bill.png"]!)).ensureAlpha().raw().toBuffer();
  const i = (75 * 256 + 180) * 4;
  assert.ok(data[i]! > 200 && data[i + 2]! < 20);
});
