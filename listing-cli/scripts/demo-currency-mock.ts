// Currency step demo against the local mock only (127.0.0.1). Uses examples/currencies.example.yaml.
import { main } from "../src/cli.js";
import { NC_COOKIE, startNcMock } from "../test/mock-network-currency.js";
const mock = await startNcMock();
mock.networks.push({ pk: 99901, symbol: "ZZNETA", name: "Example Net A", status: "Active" }, { pk: 99902, symbol: "ZZNETB", name: "Example Net B", status: "Active" });
// An already-launched-then-deactivated currency, like cashcat in the screenshot (currency_id 515, Inactive).
mock.addCurrency({ symbol: "ZZEXB", name: "Example Token B", ucid: 9999002, currency_id: 515, status: "Inactive" });
const f = new URL("../examples/currencies.example.yaml", import.meta.url).pathname;
const env = { ADMIN_BASE_URL: mock.base, ADMIN_COOKIE: NC_COOKIE, ADMIN_ALLOW_HTTP_LOCALHOST: "1" };
const io = { out: (s: string) => console.log(s), err: (s: string) => console.log(s) };
for (const args of [["currency", "-m", f], ["currency", "-m", f, "--apply"], ["currency", "-m", f, "--apply"]]) {
  console.log(`\n$ listing-cli ${args.join(" ").replace(f, "examples/currencies.example.yaml")}`);
  const code = await main(args, io, env);
  console.log(`(exit ${code})  POSTs so far: ${mock.posts().length}`);
}
mock.hooks.failPost = "500-after-insert";
mock.networks.push({ pk: 99903, symbol: "ZZNETC", name: "Example Net C", status: "Active" });
console.log(`\n$ # (5xx after insert) a manifest with one new currency`);
const { writeFileSync } = await import("node:fs");
const { stringify, parse } = await import("yaml");
const { readFileSync } = await import("node:fs");
const d = parse(readFileSync(f, "utf8"));
d.currencies = [{ symbol: "ZZEXC", name: "Example Token C", ucid: 9999003, network_links: [] }];
writeFileSync("/tmp/demo-c.yaml", stringify(d));
console.log(`(exit ${await main(["currency", "-m", "/tmp/demo-c.yaml", "--apply"], io, env)})  POSTs so far: ${mock.posts().length}`);
mock.sessions.clear();
console.log(`\n$ listing-cli currency -m examples/currencies.example.yaml   # session expired`);
console.log(`(exit ${await main(["currency", "-m", f], io, env)})`);
await mock.close();
