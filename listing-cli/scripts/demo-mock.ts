import { writeFileSync } from "node:fs";
import { stringify } from "yaml";
import { main } from "../src/cli.js";
import { addMarket, COOKIE, startMock } from "../test/mock-admin.js";
const mock = await startMock();
addMarket(mock, { status: 3, side: 4, base_token: 11, base_currency: 503, quote_currency: 10, quote_contract_address: "", is_prelaunch: false, default_slippage_pct: "1" });
const f = "/tmp/demo-markets.yaml";
writeFileSync(f, stringify({ batch: "demo", market_defaults: { quote_currency: 10, status: "available", side: "both", is_prelaunch: false, default_slippage_pct: 1 },
  markets: [{ base_currency: 500, base_token: 11 }, { base_currency: 501, quote_currency: 13, base_token: { contract_address: "0x2222222222222222222222222222222222222222", network: "BSC" }, quote_contract_address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", side: "buy_only", is_prelaunch: true }, { base_currency: 503, base_token: 11 }] }));
const env = { ADMIN_BASE_URL: mock.base, ADMIN_COOKIE: COOKIE, ADMIN_ALLOW_HTTP_LOCALHOST: "1" };
for (const args of [["market", "-m", f], ["market", "-m", f, "--apply"], ["market", "-m", f, "--apply"]]) {
  console.log(`\n$ listing-cli ${args.join(" ")}`);
  const code = await main(args, { out: (s) => console.log(s), err: (s) => console.error(s) }, env);
  console.log(`(exit ${code})  POSTs so far: ${mock.posts().length}`);
}
mock.sessions.clear();
console.log(`\n$ listing-cli market -m ${f}   # session expired`);
console.log(`(exit ${await main(["market", "-m", f], { out: (s) => console.log(s), err: (s) => console.log(s) }, env)})`);
await mock.close();
