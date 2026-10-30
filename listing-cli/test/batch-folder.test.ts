import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, before, beforeEach, describe, it } from "node:test";
import { stringify } from "yaml";
import { loadBatchFolder } from "../src/batch-folder.js";
import { ManifestError } from "../src/manifest.js";
import { makePng } from "../scripts/pnggen.js";
import { run } from "./helpers.js";
import { COOKIE, startMock, type Mock } from "./mock-admin.js";
import { NC_COOKIE, startNcMock, type NcMock } from "./mock-network-currency.js";

const root = path.dirname(new URL(import.meta.url).pathname);
const example = path.join(root, "..", "examples", "batch-folder");
const cdn = path.join(root, "fixtures", "cdn-sample");
const alphaFixture = path.join(root, "fixtures", "alpha.test.yaml");

const deskSettings = {
  currency: { display_precision: -2, scale: 0 },
  market: { status: "available", side: "both", is_prelaunch: false, default_slippage_pct: 2.5 },
};

function writeBatch(dir: string, csv: string, extra: Record<string, unknown> = {}, png = true) {
  writeFileSync(path.join(dir, "settings.yaml"), stringify({ ...deskSettings, ...extra }));
  writeFileSync(path.join(dir, "tokens.csv"), csv);
  const logos = path.join(dir, "logos");
  mkdirSync(logos, { recursive: true });
  if (png) writeFileSync(path.join(logos, "example.png"), makePng(256, 256));
}

const header = "symbol,name,network,contract_address,decimals,ucid,fa_name,fa_symbol,quote";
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
    quote: "USDT",
    ...over,
  };
  return [cell.symbol, cell.name, cell.network, cell.contract_address, cell.decimals, cell.ucid, cell.fa_name, cell.fa_symbol, cell.quote].join(",");
};

function load(dir: string, requireAlphaConfig = false) {
  try {
    return { manifest: loadBatchFolder(dir, { requireAlphaConfig }).manifest, errors: [] as string[] };
  } catch (e) {
    if (e instanceof ManifestError) return { manifest: undefined, errors: e.errors };
    throw e;
  }
}

before(() => {
  process.env.LISTING_CLI_ALPHA_CONFIG = alphaFixture;
});

describe("batch folder", () => {
  it("parses desk-shaped export into currency without network links, markets per row, and listing_rows", () => {
    const loaded = loadBatchFolder(example, { requireAlphaConfig: true });
    assert.equal(loaded.manifest.currencies.length, 1);
    assert.equal(loaded.manifest.currencies[0]?.symbol, "EXAMPLE");
    assert.deepEqual(loaded.manifest.currencies[0]?.network_links, []);
    assert.equal(loaded.manifest.markets.length, 2);
    assert.equal(loaded.manifest.markets[0]?.quote_currency, "USDT");
    assert.equal(loaded.manifest.markets[1]?.quote_currency, "BNB");
    assert.equal(loaded.manifest.markets[0]?.default_slippage_pct, 2.5);
    const token = loaded.manifest.markets[0]?.base_token;
    assert.equal(typeof token === "object" && token ? token.network : "", "ExampleAlphaA");
    assert.equal(loaded.manifest.listing_rows?.length, 2);
    assert.equal(loaded.manifest.translations?.fa?.EXAMPLE?.fa_name, "نمونه");
    assert.equal(loaded.manifest.tokens[0]?.logo.png, "logos/example.png");
  });

  it("loads currency and logo data without config/alpha.yaml", () => {
    const loaded = loadBatchFolder(example);
    assert.equal(loaded.manifest.currencies.length, 1);
    assert.equal(loaded.manifest.markets.length, 0);
    assert.equal(loaded.manifest.listing_rows?.length, 2);
    assert.equal(loaded.manifest.tokens.length, 1);
  });

  it("accepts a quoted comma and a BOM", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "batch-folder-"));
    const csv = `\uFEFF${header}\nEXAMPLE,"Name, with comma",EXAMPLE_NET,0x0000000000000000000000000000000000000001,18,9999001,نمونه,نم,USDT\n`;
    writeBatch(dir, csv);
    const loaded = loadBatchFolder(dir);
    assert.equal(loaded.manifest.currencies[0]?.name, "Name, with comma");
  });

  it("rejects legacy network_link keys in settings.yaml", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "batch-folder-"));
    writeBatch(dir, `${header}\n${row()}\n`, { network_link: { withdraw_fee: "0" } });
    const result = load(dir);
    assert.equal(result.manifest, undefined);
    assert.ok(result.errors.some((e) => /settings\.yaml:/.test(e)), result.errors.join(" | "));
  });

  it("fails when a desk chain is missing from alpha config networks", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "batch-folder-"));
    writeBatch(dir, `${header}\n${row({ network: "unknown_chain", quote: "ETH" })}\n`);
    const result = load(dir, true);
    assert.equal(result.manifest, undefined);
    assert.ok(result.errors.some((e) => /unknown_chain/.test(e) && /alpha\.yaml networks/.test(e)), result.errors.join(" | "));
  });

  it("reports every CSV problem with row and column", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "batch-folder-"));
    const cases: Array<[string, string, RegExp]> = [
      ["missing column", "symbol,name\nEXAMPLE,Example Token\n", /tokens\.csv: missing column contract_address/],
      ["unknown column", `${header},withdraw_fee\n${row()},x\n`, /tokens\.csv: unknown column withdraw_fee/],
      ["bad decimals", `${header}\n${row({ decimals: "99" })}\n`, /row \d+ column decimals: must be 0\.\.36/],
      ["blank contract", `${header}\n${row({ contract_address: "" })}\n`, /row \d+ column contract_address: blank contract_address is not allowed \(native coins are out of scope\)/],
      [
        "conflicting name",
        `${header}\n${row()}\n${row({ network: "EXAMPLE_NET_B", contract_address: "0x0000000000000000000000000000000000000002", name: "Other", quote: "BNB" })}\n`,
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
    writeFileSync(path.join(dir, "settings.yaml"), stringify(deskSettings));
    writeFileSync(
      path.join(dir, "tokens.csv"),
      [header, "DemoCoin,Demo Coin,Ethereum,0xAbCdEf0000000000000000000000000000000001,18,1,نمونه,نم,Ether", ""].join("\n"),
    );
  });
  afterEach(() => mock.close());

  const env = () => ({ ADMIN_BASE_URL: mock.base, ADMIN_COOKIE: COOKIE, ADMIN_ALLOW_HTTP_LOCALHOST: "1" });

  it("dry-run prints the resolved quote id, slippage 2.5, and sends no POST", async () => {
    const result = await run(["market", "--batch", dir], env());
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /resolved currency "DemoCoin" -> 500/);
    assert.match(result.stdout, /resolved currency "Ether" -> 10/);
    assert.match(result.stdout, /default_slippage_pct=2\.5/);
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

  it("reports token not synced and skips without failing the batch", async () => {
    writeFileSync(
      path.join(dir, "tokens.csv"),
      [header, "DemoCoin,Demo Coin,Ethereum,0x9999999999999999999999999999999999999999,18,1,نمونه,نم,Ether", ""].join("\n"),
    );
    const result = await run(["market", "--batch", dir], env());
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /token not synced/);
    assert.match(result.stdout, /skipped\s+token not synced/);
  });
});

describe("batch folder currency dry-run", () => {
  let nc: NcMock;
  beforeEach(async () => {
    nc = await startNcMock();
  });
  afterEach(() => nc.close());

  it("prints currency create only (no network-link rows)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "batch-folder-cur-"));
    writeBatch(dir, `${header}\n${row()}\n`);
    const result = await run(["currency", "--batch", dir], {
      ADMIN_BASE_URL: nc.base,
      ADMIN_COOKIE: NC_COOKIE,
      ADMIN_ALLOW_HTTP_LOCALHOST: "1",
    });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /admin network: chain=EXAMPLE_NET/);
    assert.doesNotMatch(result.stdout, /network-link/);
    assert.equal(nc.posts().length, 0);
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

describe("alpha config scope", () => {
  let savedAlphaEnv: string | undefined;

  beforeEach(() => {
    savedAlphaEnv = process.env.LISTING_CLI_ALPHA_CONFIG;
    delete process.env.LISTING_CLI_ALPHA_CONFIG;
  });

  afterEach(() => {
    if (savedAlphaEnv === undefined) delete process.env.LISTING_CLI_ALPHA_CONFIG;
    else process.env.LISTING_CLI_ALPHA_CONFIG = savedAlphaEnv;
  });

  it("currency and logo dry-run without alpha.yaml", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "batch-no-alpha-"));
    writeBatch(dir, `${header}\n${row()}\n`);
    const nc = await startNcMock();
    try {
      const curOk = await run(["currency", "--batch", dir], {
        ADMIN_BASE_URL: nc.base,
        ADMIN_COOKIE: NC_COOKIE,
        ADMIN_ALLOW_HTTP_LOCALHOST: "1",
      });
      assert.equal(curOk.code, 0, curOk.stdout + curOk.stderr);
      assert.doesNotMatch(curOk.stderr + curOk.stdout, /alpha config/);
    } finally {
      await nc.close();
    }
    const out = path.join(mkdtempSync(path.join(tmpdir(), "batch-logo-")), "out");
    const logo = await run(["logo", "--batch", dir, "--cdn-repo", cdn, "--out", out]);
    assert.equal(logo.code, 0, logo.stdout + logo.stderr);
    assert.doesNotMatch(logo.stderr + logo.stdout, /alpha config/);
  });

  it("market fails validation before any request when alpha.yaml is missing", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "batch-no-alpha-mkt-"));
    writeBatch(dir, `${header}\n${row()}\n`);
    const mock = await startMock();
    try {
      const result = await run(["market", "--batch", dir], {
        ADMIN_BASE_URL: mock.base,
        ADMIN_COOKIE: COOKIE,
        ADMIN_ALLOW_HTTP_LOCALHOST: "1",
      });
      assert.equal(result.code, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /alpha config .* not found/);
      assert.doesNotMatch(result.stderr, /dist\/config\/alpha\.yaml/);
      assert.equal(mock.requests.length, 0);
    } finally {
      await mock.close();
    }
  });

  it("default alpha path points at listing-cli/config (dist build)", () => {
    const pkgRoot = path.join(root, "..");
    const cfgPath = path.join(pkgRoot, "config", "alpha.yaml");
    writeFileSync(cfgPath, readFileSync(alphaFixture));
    try {
      execSync("npm run build", { cwd: pkgRoot, stdio: "pipe" });
      const out = execSync(
        `node --input-type=module -e "import { defaultAlphaConfigPath } from './dist/src/alpha-config.js'; console.log(defaultAlphaConfigPath());"`,
        { cwd: pkgRoot, encoding: "utf8" },
      ).trim();
      assert.equal(out, cfgPath);
      assert.doesNotMatch(out, /dist[/\\]config/);
    } finally {
      try {
        unlinkSync(cfgPath);
      } catch {
        /* removed test file */
      }
    }
  });
});

describe("alpha config validation", () => {
  it("rejects an empty networks map before any request", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "batch-alpha-"));
    const cfg = path.join(dir, "alpha.yaml");
    writeFileSync(cfg, stringify({ networks: {}, market_defaults: { status: "available", side: "both" } }));
    const prev = process.env.LISTING_CLI_ALPHA_CONFIG;
    process.env.LISTING_CLI_ALPHA_CONFIG = cfg;
    try {
      const batch = mkdtempSync(path.join(tmpdir(), "batch-empty-net-"));
      writeBatch(batch, `${header}\n${row()}\n`);
      const result = load(batch, true);
      assert.equal(result.manifest, undefined);
      assert.ok(result.errors.some((e) => /networks map must not be empty/.test(e)), result.errors.join(" | "));
    } finally {
      process.env.LISTING_CLI_ALPHA_CONFIG = prev;
    }
  });
});
