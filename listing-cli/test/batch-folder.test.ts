import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { stringify } from "yaml";
import { loadBatchFolder } from "../src/batch-folder.js";
import { ManifestError } from "../src/manifest.js";
import { makePng } from "../scripts/pnggen.js";
import { run } from "./helpers.js";
import { COOKIE, startMock, type Mock } from "./mock-admin.js";

const example = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "examples", "batch-folder");
const cdn = path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures", "cdn-sample");

const settings = {
  quote: "USDT",
  currency: { display_precision: -2, scale: 0 },
  network_link: {
    withdraw_fee: "0.1",
    withdraw_min: "1",
    withdraw_max: "1000000",
    deposit_enabled: true,
    withdraw_enabled: true,
    high_volume_withdraw_enabled: false,
    withdraw_gateway_enabled: false,
  },
  market: { status: "available", side: "both", is_prelaunch: false, default_slippage_pct: 1 },
};

function writeBatch(dir: string, csv: string, extra: Record<string, unknown> = {}, png = true) {
  writeFileSync(path.join(dir, "settings.yaml"), stringify({ ...settings, ...extra }));
  writeFileSync(path.join(dir, "tokens.csv"), csv);
  const logos = path.join(dir, "logos");
  mkdirSync(logos, { recursive: true });
  if (png) writeFileSync(path.join(logos, "example.png"), makePng(256, 256));
}

const header = "symbol,name,network,contract_address,decimals,ucid,fa_name,fa_symbol";
const row = (over: Partial<Record<string, string>> = {}) => {
  const cell = {
    symbol: "EXAMPLE",
    name: "Example Token",
    network: "EXAMPLE_NET",
    contract_address: "0x0000000000000000000000000000000000000001",
    decimals: "18",
    ucid: "9999001",
    fa_name: "نمونه",
    fa_symbol: "نم",
    ...over,
  };
  return [cell.symbol, cell.name, cell.network, cell.contract_address, cell.decimals, cell.ucid, cell.fa_name, cell.fa_symbol].join(",");
};

function load(dir: string) {
  try {
    return { manifest: loadBatchFolder(dir).manifest, errors: [] as string[] };
  } catch (e) {
    if (e instanceof ManifestError) return { manifest: undefined, errors: e.errors };
    throw e;
  }
}

describe("batch folder", () => {
  it("parses two networks of one token into one currency, one market, and Persian translations", () => {
    const loaded = loadBatchFolder(example);
    assert.equal(loaded.manifest.currencies.length, 1);
    assert.equal(loaded.manifest.currencies[0]?.symbol, "EXAMPLE");
    assert.equal(loaded.manifest.currencies[0]?.ucid, 9999001);
    assert.deepEqual(
      loaded.manifest.currencies[0]?.network_links.map((link) => [link.network, link.decimals, link.withdraw_fee]),
      [
        ["EXAMPLE_NET", 18, "0.1"],
        ["EXAMPLE_NET_B", 8, "0.1"],
      ],
    );
    assert.equal(loaded.manifest.markets.length, 1);
    assert.equal(loaded.manifest.markets[0]?.base_currency, "EXAMPLE");
    assert.equal(loaded.manifest.markets[0]?.quote_currency, "USDT");
    const token = loaded.manifest.markets[0]?.base_token;
    assert.equal(typeof token === "object" && token ? token.contract_address : "", "0x0000000000000000000000000000000000000001");
    assert.equal(typeof token === "object" && token ? token.network : "", "EXAMPLE_NET");
    assert.equal(loaded.manifest.translations?.fa?.EXAMPLE?.fa_name, "نمونه");
    assert.equal(loaded.manifest.tokens[0]?.logo.png, "logos/example.png");
    assert.equal(loaded.manifest.tokens[0]?.logo.svg, undefined);
  });

  it("accepts a quoted comma, a BOM, and a per-row fee override", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "batch-folder-"));
    const csv = `\uFEFF${header},withdraw_fee\nEXAMPLE,"Name, with comma",EXAMPLE_NET,0x0000000000000000000000000000000000000001,18,9999001,نمونه,نم,\nEXAMPLE,"Name, with comma",EXAMPLE_NET_B,0x0000000000000000000000000000000000000002,8,9999001,نمونه,نم,9.5\n`;
    writeBatch(dir, csv);
    const loaded = loadBatchFolder(dir);
    assert.equal(loaded.manifest.currencies[0]?.name, "Name, with comma");
    assert.equal(loaded.manifest.currencies[0]?.network_links[0]?.withdraw_fee, "0.1");
    assert.equal(loaded.manifest.currencies[0]?.network_links[1]?.withdraw_fee, "9.5");
  });

  it("reports every CSV problem with row and column", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "batch-folder-"));
    const cases: Array<[string, string, RegExp]> = [
      ["missing column", "symbol,name\nEXAMPLE,Example Token\n", /tokens\.csv: missing column contract_address/],
      ["unknown column", `${header},not_a_field\n${row()},x\n`, /tokens\.csv: unknown column not_a_field/],
      ["bad decimals", `${header}\n${row({ decimals: "99" })}\n`, /row \d+ column decimals: must be 0\.\.36/],
      ["blank contract", `${header}\n${row({ contract_address: "" })}\n`, /row \d+ column contract_address: blank contract_address is not allowed \(native coins are out of scope\)/],
      [
        "conflicting name",
        `${header}\n${row()}\n${row({ network: "EXAMPLE_NET_B", contract_address: "0x0000000000000000000000000000000000000002", name: "Other" })}\n`,
        /row \d+ column name: conflicts with row \d+ for symbol EXAMPLE/,
      ],
      ["duplicate network", `${header}\n${row()}\n${row()}\n`, /row \d+ column network: duplicate symbol EXAMPLE and network EXAMPLE_NET \(also row \d+\)/],
    ];
    for (const [name, csv, re] of cases) {
      writeBatch(dir, csv);
      const result = load(dir);
      assert.equal(result.manifest, undefined, name);
      assert.ok(result.errors.some((error) => re.test(error)), `${name}: ${result.errors.join(" | ")}`);
    }
  });

  it("fails a missing logo before a market command touches the network", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "batch-folder-"));
    writeBatch(dir, `${header}\n${row()}\n`, {}, false);
    const mock = await startMock();
    try {
      const result = await run(["market", "--batch", dir, "--apply"], {
        ADMIN_BASE_URL: mock.base,
        ADMIN_COOKIE: COOKIE,
        ADMIN_ALLOW_HTTP_LOCALHOST: "1",
      });
      assert.equal(result.code, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /logos\/example\.png: missing/);
      assert.match(result.stderr, /batch validation failed; nothing written or sent/);
      assert.equal(mock.requests.length, 0);
    } finally {
      await mock.close();
    }
  });

  it("rejects an unknown settings.yaml key", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "batch-folder-"));
    writeBatch(dir, `${header}\n${row()}\n`, { nope: true });
    const result = load(dir);
    assert.equal(result.manifest, undefined);
    assert.ok(result.errors.some((error) => /settings\.yaml:/.test(error) && /unrecognized key/i.test(error)), result.errors.join(" | "));
  });

  it("refuses --manifest and --batch together, and refuses neither", async () => {
    const both = await run(["logo", "-m", "x", "--batch", "y"]);
    assert.equal(both.code, 2);
    assert.match(both.stderr, /exactly one of --manifest <file> or --batch <folder>/);
    const neither = await run(["logo", "--out", "/tmp/unused"]);
    assert.equal(neither.code, 2);
    assert.match(neither.stderr, /exactly one of --manifest/);
  });
});

describe("batch folder against the mock", () => {
  let mock: Mock;
  let dir: string;
  beforeEach(async () => {
    mock = await startMock();
    dir = mkdtempSync(path.join(tmpdir(), "batch-mock-"));
    mkdirSync(path.join(dir, "logos"));
    writeFileSync(path.join(dir, "logos", "democoin.png"), makePng(256, 256));
    writeFileSync(
      path.join(dir, "settings.yaml"),
      stringify({
        ...settings,
        quote: "Ether",
      }),
    );
    writeFileSync(
      path.join(dir, "tokens.csv"),
      [
        header,
        "DemoCoin,Demo Coin,Ethereum,0xAbCdEf0000000000000000000000000000000001,18,1,نمونه,نم",
        "",
      ].join("\n"),
    );
  });
  afterEach(() => mock.close());

  const env = () => ({ ADMIN_BASE_URL: mock.base, ADMIN_COOKIE: COOKIE, ADMIN_ALLOW_HTTP_LOCALHOST: "1" });

  it("dry-run prints the resolved quote id and sends no POST", async () => {
    const result = await run(["market", "--batch", dir], env());
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /resolved currency "DemoCoin" -> 500/);
    assert.match(result.stdout, /resolved currency "Ether" -> 10/);
    assert.match(result.stdout, /base_currency=500&quote_currency=10/);
    assert.equal(mock.posts().length, 0);
  });

  it("apply then re-run skips the market", async () => {
    const first = await run(["market", "--batch", dir, "--apply"], env());
    assert.equal(first.code, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /market\s+created/);
    assert.equal(mock.markets.length, 1);
    const again = await run(["market", "--batch", dir, "--apply"], env());
    assert.equal(again.code, 0, again.stdout + again.stderr);
    assert.match(again.stdout, /market\s+skipped\s+exists:/);
    assert.match(again.stdout, /summary: created=0 would-create=0 skipped=1 failed=0/);
    assert.equal(mock.posts().length, 1);
  });
});

describe("example batch folder logo dry-run", () => {
  it("prints the png it would write and does not create the output folder", async () => {
    const out = path.join(mkdtempSync(path.join(tmpdir(), "batch-out-")), "out");
    const result = await run(["logo", "--batch", example, "--cdn-repo", cdn, "--out", out]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /mode: dry-run/);
    assert.match(result.stdout, /logos\/example\.png -> .*crypto\/example\.png \(\d+ B, 256x256\)/);
    assert.match(result.stdout, /example\s+logo\s+would-create/);
    assert.equal(existsSync(out), false);
    assert.equal(readFileSync(path.join(example, "logos", "example.png")).length > 0, true);
  });
});
