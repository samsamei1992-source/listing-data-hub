import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseManifest } from "../src/manifest.js";

const market = {
  base_currency: 1,
  quote_currency: 2,
  base_token: 3,
  status: "available",
  side: "both",
  is_prelaunch: false,
  default_slippage_pct: 1,
};

describe("manifest: translations and optional svg", () => {
  it("accepts Persian fa_name and fa_symbol and rejects unknown keys", () => {
    const ok = parseManifest({
      tokens: [{ symbol: "TRUMP", logo: { png: "crypto/trump.png" } }],
      translations: { fa: { TRUMP: { fa_name: "ترامپ", fa_symbol: "ترامپ" } } },
    });
    assert.deepEqual(ok.errors, []);
    assert.equal(ok.manifest?.tokens[0]?.logo.svg, undefined);
    assert.equal(ok.manifest?.translations?.fa?.TRUMP?.fa_name, "ترامپ");

    const extra = parseManifest({ translations: { fa: { TRUMP: { fa_name: "ترامپ", fa_symbol: "ترامپ", name_source: "nobitex" } } }, markets: [market] });
    assert.ok(extra.errors.some((e) => /translations\.fa\.TRUMP/.test(e) && /unrecognized key/i.test(e)));

    const locale = parseManifest({ translations: { en: { TRUMP: { fa_name: "x", fa_symbol: "y" } } }, markets: [market] });
    assert.ok(locale.errors.some((e) => /translations/.test(e) && /unrecognized key/i.test(e)));

    const empty = parseManifest({ translations: {}, markets: [market] });
    assert.deepEqual(empty.errors, []);
  });

  it("treats USDT and usdt as the same market pair", () => {
    const res = parseManifest({
      markets: [
        { ...market, base_currency: "TRUMP", quote_currency: "USDT" },
        { ...market, base_currency: "trump", quote_currency: "usdt", base_token: 4 },
      ],
    });
    assert.ok(res.errors.some((e) => /duplicate pair/.test(e) && /trump\/usdt/.test(e)));
  });
});
