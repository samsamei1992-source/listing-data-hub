import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { stringify } from "yaml";
import {
  runListing,
  validateBatchFolder,
  validateContract,
} from "../listing.js";
import { canonicalNetwork } from "../networks.js";
import { validateSettings } from "../settings.js";
import { checkSvg } from "../svg.js";
import { readPng } from "../png.js";
import { makePng, makeSvg } from "../scripts/pnggen.js";
import { writeDemoBatch, writeSyntheticBatch } from "./helpers.js";
import {
  startMock,
  COOKIE,
  SESSION,
  CSRF,
  addMarket,
  type Mock,
} from "./mock-admin.js";

const address = "0xabcdef0000000000000000000000000000000001";
const settings = {
  currency: { display_precision: -2, scale: 0 },
  market: {
    status: "available",
    side: "both",
    is_prelaunch: false,
    default_slippage_pct: 2.5,
  },
};

async function scenario(
  fn: (ctx: {
    mock: Mock;
    dir: string;
    out: string;
    env: NodeJS.ProcessEnv;
    run: (
      args?: string[],
    ) => Promise<{ code: number; stdout: string; stderr: string }>;
  }) => Promise<void>,
) {
  const temp = mkdtempSync(path.join(tmpdir(), "listing-regression-"));
  const dir = path.join(temp, "batch"),
    out = path.join(temp, "output");
  mkdirSync(dir);
  writeDemoBatch(dir);
  const mock = await startMock();
  const env = {
    ADMIN_BASE_URL: mock.base,
    ADMIN_COOKIE: COOKIE,
    ADMIN_ALLOW_HTTP_LOCALHOST: "1",
  };
  const fetchBefore = globalThis.fetch;
  const run = async (args: string[] = []) => {
    const stdout: string[] = [],
      stderr: string[] = [];
    const code = await runListing([dir, "--output-dir", out, ...args], env, {
      out: (s) => stdout.push(s),
      err: (s) => stderr.push(s),
    });
    return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
  };
  try {
    await fn({ mock, dir, out, env, run });
  } finally {
    globalThis.fetch = fetchBefore;
    await mock.close();
    rmSync(temp, { recursive: true, force: true });
  }
}

function appendCoin(
  dir: string,
  symbol = "NewCoin",
  network = "Ethereum",
  quote = "Ether",
) {
  const csv = path.join(dir, "tokens.csv");
  writeFileSync(
    csv,
    readFileSync(csv, "utf8") +
      `${symbol},New Coin,${network},${address},18,9000,نمونه,نم,${quote}\n`,
  );
  writeFileSync(
    path.join(dir, "logos", `${symbol.toLowerCase()}.png`),
    makePng(256, 256),
  );
}

describe("runtime validation", () => {
  it("rejects incorrect setting types, enum values, and nonfinite numbers", () => {
    for (const patch of [
      { status: "banana" },
      { side: "sideways" },
      { is_prelaunch: "false" },
      { is_prelaunch: null },
      { default_slippage_pct: null },
      { default_slippage_pct: Infinity },
      { default_slippage_pct: -1 },
      { default_slippage_pct: 101 },
    ]) {
      assert.ok(
        validateSettings({
          ...settings,
          market: { ...settings.market, ...patch },
        }).errors.length,
      );
    }
    assert.ok(
      validateSettings({
        ...settings,
        currency: { display_precision: 2.5, scale: 0 },
      }).errors.length,
    );
    assert.equal(
      validateSettings(settings).settings?.market.is_prelaunch,
      false,
    );
    assert.ok(validateSettings({ ...settings, typo: true }).errors.length);
  });
  it("normalizes aliases without merging different chains", () => {
    assert.equal(canonicalNetwork(" ETH "), "ethereum");
    assert.equal(canonicalNetwork("SOL"), "solana");
    assert.notEqual(canonicalNetwork("arbitrum"), canonicalNetwork("BASE"));
  });
  it("validates TRON checksum and Solana byte length by declared network", () => {
    assert.equal(
      validateContract("tron", "TDp4x8kCJ6aHz8wnqZgkaVQAm2ajH1og3L"),
      undefined,
    );
    assert.match(
      validateContract("tron", "TDp4x8kCJ6aHz8wnqZgkaVQAm2ajH1og3M")!,
      /checksum/,
    );
    assert.equal(validateContract("solana", "1".repeat(32)), undefined);
    assert.match(validateContract("solana", "z".repeat(44))!, /32 bytes/);
    assert.ok(validateContract("solana", address));
    assert.ok(validateContract("unknown", address));
  });
  it("validates generated batches of different sizes", () => {
    for (const count of [7, 83]) {
      const dir = mkdtempSync(path.join(tmpdir(), "listing-generated-"));
      try {
        writeSyntheticBatch(dir, count);
        const result = validateBatchFolder(dir);
        assert.deepEqual(result.errors, []);
        assert.equal(result.batch?.rows.length, count);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });
  it("rejects network aliases used to evade duplicate-row checks", () =>
    scenario(async ({ dir }) => {
      const csv = path.join(dir, "tokens.csv"),
        lines = readFileSync(csv, "utf8").trimEnd().split("\n");
      writeFileSync(
        csv,
        lines.join("\n") +
          "\n" +
          lines[1]!.replace(",Ethereum,", ",ETH,") +
          "\n",
      );
      assert.match(
        validateBatchFolder(dir).errors.join("\n"),
        /duplicate symbol/,
      );
    }));
  it("honors optional currency overrides rather than silently ignoring columns", () =>
    scenario(async ({ dir }) => {
      const csv = path.join(dir, "tokens.csv"),
        lines = readFileSync(csv, "utf8").trimEnd().split("\n");
      writeFileSync(
        csv,
        `${lines[0]},display_precision,scale,binance_symbol\n${lines[1]},-4,2,DEMO\n`,
      );
      const currency = validateBatchFolder(dir).batch!.currencies[0]!;
      assert.equal(currency.display_precision, -4);
      assert.equal(currency.scale, 2);
      assert.equal(currency.binance_symbol, "DEMO");
    }));
});

describe("image validation", () => {
  it("rejects fake PNG shells and corrupted CRCs, accepts a decoded image", () => {
    assert.deepEqual(readPng(makePng(256, 256)), { width: 256, height: 256 });
    const shell = Buffer.alloc(45);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(shell);
    shell.writeUInt32BE(13, 8);
    shell.write("IHDR", 12);
    shell.writeUInt32BE(256, 16);
    shell.writeUInt32BE(256, 20);
    shell.write("IEND", 37);
    assert.throws(() => readPng(shell));
    const corrupted = makePng(256, 256);
    corrupted[29] = corrupted[29]! ^ 1;
    assert.throws(() => readPng(corrupted));
  });
  it("rejects stylesheet instructions, escaped CSS, uppercase external URLs, animation and scripts", () => {
    for (const svg of [
      '<?xml-stylesheet type="text/css" href="https://example.invalid/a.css"?>' +
        makeSvg(),
      makeSvg("URL(https://example.invalid/a.svg#p)"),
      makeSvg(
        "#fff",
        '<rect style="fill:u\\72l(https://example.invalid/a.svg#p)"/>',
      ),
      makeSvg(
        "#fff",
        '<animate attributeName="href" values="javascript:alert(1)"/>',
      ),
      makeSvg("#fff", "<script>alert(1)</script>"),
      makeSvg("#fff", '<path onload="alert(1)"/>'),
    ])
      assert.ok(checkSvg(svg).errors.length, svg);
    assert.deepEqual(checkSvg(makeSvg()).errors, []);
    assert.deepEqual(checkSvg(makeSvg("url(#gradient)")).errors, []);
  });
});

describe("preflight and writes", () => {
  it("blocks currency creation and logos when another currency is inactive", () =>
    scenario(async ({ mock, dir, out, run }) => {
      mock.ncCurrencies.find((r) => r.symbol === "DemoCoin")!.status =
        "Inactive";
      appendCoin(dir);
      const result = await run(["--apply"]);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /preflight failed/);
      assert.equal(mock.posts().length, 0);
      assert.ok(!existsSync(out));
      assert.ok(!mock.ncCurrencies.some((r) => r.symbol === "NewCoin"));
    }));
  it("explicit exclusions leave inactive currencies untouched while other rows apply", () =>
    scenario(async ({ mock, dir, run }) => {
      mock.ncCurrencies.find((r) => r.symbol === "DemoCoin")!.status =
        "Inactive";
      appendCoin(dir);
      const result = await run(["--apply", "--exclude", "DemoCoin"]);
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.equal(
        mock.ncCurrencies.find((r) => r.symbol === "DemoCoin")!.status,
        "Inactive",
      );
      assert.equal(
        mock.ncCurrencies.find((r) => r.symbol === "NewCoin")!.status,
        "Active",
      );
    }));
  it("rejects unknown exclusions, extra arguments, and unknown flags before requests", () =>
    scenario(async ({ mock, dir, env }) => {
      for (const args of [
        [dir, "--exclude", "missing"],
        [dir, "--bogus"],
        [dir, "second-folder"],
      ]) {
        assert.equal(
          await runListing(args, env, { out: () => {}, err: () => {} }),
          2,
        );
      }
      assert.equal(mock.requests.length, 0);
    }));
  it("resolves Ethereum and ETH consistently during apply", () =>
    scenario(async ({ mock, run }) => {
      mock.tokens.find((t) => t.id === 11)!.network = "ETH";
      const result = await run(["--apply"]);
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.equal(
        mock.markets.filter((m) => m.base_currency === 500).length,
        1,
      );
    }));
  it("rejects competing networks for one pair before any POST or logo write", () =>
    scenario(async ({ mock, dir, out, run }) => {
      const csv = path.join(dir, "tokens.csv"),
        content = readFileSync(csv, "utf8");
      writeFileSync(
        csv,
        content +
          content.trimEnd().split("\n")[1]!.replace(",Ethereum,", ",Base,") +
          "\n",
      );
      mock.tokens.push({ ...mock.tokens[0]!, id: 31, network: "Base" });
      const result = await run(["--apply"]);
      assert.equal(result.code, 1);
      assert.match(result.stdout, /duplicate market pair/);
      assert.equal(mock.posts().length, 0);
      assert.ok(!existsSync(out));
    }));
  it("reports an existing pair with a different token as a conflict", () =>
    scenario(async ({ mock, run }) => {
      addMarket(mock, {
        base_currency: 500,
        quote_currency: 10,
        base_token: 12,
        status: 1,
        side: 1,
        is_prelaunch: false,
        default_slippage_pct: "2.5",
        quote_contract_address: "",
      });
      const result = await run(["--apply"]);
      assert.equal(result.code, 1);
      assert.match(result.stdout, /requested token=11/);
      assert.equal(mock.posts().length, 0);
    }));
  it("blocks mismatched token decimals before any POST", () =>
    scenario(async ({ mock, run }) => {
      mock.tokens[0]!.precision = 9;
      const result = await run(["--apply"]);
      assert.equal(result.code, 1);
      assert.match(result.stdout, /precision 9 conflicts/);
      assert.equal(mock.posts().length, 0);
    }));
  it("blocks a missing token before creating a new draft", () =>
    scenario(async ({ mock, run }) => {
      mock.ncCurrencies = mock.ncCurrencies.filter(
        (r) => r.symbol !== "DemoCoin",
      );
      mock.tokens = mock.tokens.filter((t) => t.id !== 11);
      const result = await run(["--apply"]);
      assert.equal(result.code, 1);
      assert.match(result.stdout, /no alpha token matches/);
      assert.equal(mock.posts().length, 0);
    }));
  it("rejects bad CDN paths and output conflicts before a draft is created", () =>
    scenario(async ({ mock, dir, out, env, run }) => {
      mock.ncCurrencies = mock.ncCurrencies.filter(
        (r) => r.symbol !== "DemoCoin",
      );
      mkdirSync(out);
      writeFileSync(
        path.join(out, "democoin.png"),
        makePng(256, 256, { rgba: [1, 2, 3, 255] }),
      );
      const conflict = await run(["--apply"]);
      assert.equal(conflict.code, 1);
      assert.match(conflict.stdout, /different content/);
      assert.equal(mock.posts().length, 0);
      const logs: string[] = [];
      const code = await runListing(
        [dir, "--apply"],
        { ...env, CDN_REPO: path.join(dir, "missing") },
        { out: (s) => logs.push(s), err: (s) => logs.push(s) },
      );
      assert.equal(code, 1);
      assert.match(logs.join("\n"), /CDN_REPO\/crypto/);
      assert.equal(mock.posts().length, 0);
    }));
  it("shares rotated sessions across currency, launch and market steps", () =>
    scenario(async ({ mock, run }) => {
      const realFetch = globalThis.fetch;
      let rotated = false;
      globalThis.fetch = async (input, init) => {
        const response = await realFetch(input, init);
        if (
          !rotated &&
          new URL(String(input)).pathname === "/network-currency/currencies/"
        ) {
          rotated = true;
          mock.sessions.delete(SESSION);
          mock.sessions.add("reviewRotatedSessionValue");
          const headers = new Headers(response.headers);
          headers.append(
            "Set-Cookie",
            "sessionid=reviewRotatedSessionValue; Path=/",
          );
          return new Response(await response.text(), {
            status: response.status,
            headers,
          });
        }
        return response;
      };
      const result = await run(["--apply"]);
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.equal(mock.markets.length, 1);
      assert.doesNotMatch(result.stdout, /reviewRotatedSessionValue/);
    }));
  for (const step of ["currency", "launch", "market"] as const) {
    it(`preserves an unknown ${step} outcome after the server commits but its response is lost`, () =>
      scenario(async ({ mock, dir, run }) => {
        if (step === "currency")
          mock.ncCurrencies = mock.ncCurrencies.filter(
            (r) => r.symbol !== "DemoCoin",
          );
        if (step === "launch") {
          const row = mock.ncCurrencies.find((r) => r.symbol === "DemoCoin")!;
          row.status = "Draft";
          row.currencyId = null;
        }
        const realFetch = globalThis.fetch;
        const target =
          step === "currency"
            ? "/network-currency/currencies/create/"
            : step === "market"
              ? "/alpha/alpha-market/create/"
              : "/launch/";
        globalThis.fetch = async (input, init) => {
          const response = await realFetch(input, init);
          if (
            init?.method === "POST" &&
            new URL(String(input)).pathname.endsWith(target)
          )
            throw new TypeError("simulated lost response");
          return response;
        };
        const report = path.join(dir, "result.json");
        const result = await run(["--apply", "--report", report]);
        assert.equal(result.code, 1);
        assert.match(result.stdout, /failed-unknown/);
        assert.match(result.stdout, /unknown=1/);
        assert.match(result.stdout, /TOKEN/);
        const audit = JSON.parse(readFileSync(report, "utf8"));
        assert.equal(audit.counts.unknown, 1);
        assert.equal(audit.phase, "apply");
        assert.doesNotMatch(
          readFileSync(report, "utf8"),
          new RegExp(SESSION + "|" + CSRF),
        );
        assert.equal(
          mock.posts().filter((r) => r.path.endsWith(target)).length,
          1,
        );
        if (step === "market") assert.equal(mock.markets.length, 1);
      }));
  }
  it("keeps dry-run filesystem-free unless a report was explicitly requested", () =>
    scenario(async ({ mock, out, run }) => {
      const result = await run();
      assert.equal(result.code, 0);
      assert.equal(mock.posts().length, 0);
      assert.ok(!existsSync(out));
    }));
  it("keeps boolean false out of the POST prelaunch checkbox", () =>
    scenario(async ({ mock, dir, run }) => {
      writeFileSync(path.join(dir, "settings.yaml"), stringify(settings));
      const result = await run(["--apply"]);
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.equal(mock.markets[0]!.is_prelaunch, false);
      assert.equal(
        new URLSearchParams(
          mock
            .posts()
            .find((r) => r.path === "/alpha/alpha-market/create/")!.body,
        ).has("is_prelaunch"),
        false,
      );
    }));
  it("previews and applies a generated 83-token batch against a seeded local admin", () =>
    scenario(async ({ mock, dir, out, run }) => {
      writeSyntheticBatch(dir, 83);
      const batch = validateBatchFolder(dir).batch!;
      mock.currencies = new Map([
        [10, "ETH"],
        [20, "BNB"],
        [30, "SOL"],
      ]);
      mock.ncCurrencies = [...mock.currencies].map(([id, symbol]) => ({
        pk: id,
        symbol,
        name: symbol,
        currencyId: id,
        ucid: id,
        status: "Active" as const,
      }));
      mock.tokens = batch.rows.map((r, i) => ({
        id: 20000 + i,
        symbol: r.symbol,
        name: r.name,
        network: r.network === "ethereum" ? "ETH" : r.network.toUpperCase(),
        contract_address: r.contract_address,
        native_currency: r.quote === "ETH" ? 10 : r.quote === "BNB" ? 20 : 30,
        precision: r.decimals,
        usd_price: null,
      }));
      const preview = await run();
      assert.equal(preview.code, 0, preview.stdout + preview.stderr);
      assert.equal(mock.posts().length, 0);
      assert.ok(!existsSync(out));
      const applied = await run(["--apply"]);
      assert.equal(applied.code, 0, applied.stdout + applied.stderr);
      assert.equal(mock.markets.length, 83);
      assert.equal(mock.posts().length, 249);
      assert.equal(
        mock.ncCurrencies.filter((r) => r.status === "Active").length,
        86,
      );
      for (const r of batch.rows)
        assert.ok(existsSync(path.join(out, `${r.symbol.toLowerCase()}.png`)));
      const before = mock.posts().length;
      const again = await run(["--apply"]);
      assert.equal(again.code, 0, again.stdout + again.stderr);
      assert.equal(mock.posts().length, before);
    }));
  it("does not treat malformed existing-market markup as an empty list", () =>
    scenario(async ({ mock, run }) => {
      addMarket(mock, {
        base_currency: 500,
        quote_currency: 10,
        base_token: 11,
        status: 1,
        side: 1,
        is_prelaunch: false,
        default_slippage_pct: "2.5",
        quote_contract_address: "",
      });
      const realFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const response = await realFetch(input, init);
        if (new URL(String(input)).pathname === "/alpha/alpha-market/")
          return new Response(
            (await response.text()).replaceAll(
              "copy-onclick highlighted",
              "changed-class",
            ),
            { status: response.status, headers: response.headers },
          );
        return response;
      };
      const result = await run(["--apply"]);
      assert.equal(result.code, 1);
      assert.equal(mock.posts().length, 0);
    }));
  it("uses validated logo bytes if a source file changes during network checks", () =>
    scenario(async ({ dir, out, run }) => {
      const logo = path.join(dir, "logos", "democoin.png"),
        validated = readFileSync(logo),
        realFetch = globalThis.fetch;
      let changed = false;
      globalThis.fetch = async (input, init) => {
        if (!changed) {
          changed = true;
          writeFileSync(logo, makePng(128, 128));
        }
        return realFetch(input, init);
      };
      const result = await run(["--apply"]);
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.ok(readFileSync(path.join(out, "democoin.png")).equals(validated));
    }));
  it("refuses to overwrite an existing report before sending requests", () =>
    scenario(async ({ mock, dir, run }) => {
      const report = path.join(dir, "existing.json");
      writeFileSync(report, "keep");
      const result = await run(["--apply", "--report", report]);
      assert.equal(result.code, 2);
      assert.equal(mock.requests.length, 0);
      assert.equal(readFileSync(report, "utf8"), "keep");
    }));
  it("recognizes the market table without assuming English column headings", () =>
    scenario(async ({ run }) => {
      const realFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const response = await realFetch(input, init);
        if (new URL(String(input)).pathname === "/alpha/alpha-market/") {
          const html = (await response.text())
            .replaceAll("<th>ID</th>", "<th>شناسه</th>")
            .replaceAll("<th>Base</th>", "<th>ارز پایه</th>")
            .replaceAll("<th>Quote</th>", "<th>ارز مظنه</th>");
          return new Response(html, {
            status: response.status,
            headers: response.headers,
          });
        }
        return response;
      };
      const result = await run(["--apply"]);
      assert.equal(result.code, 0, result.stdout + result.stderr);
    }));
  it("recognizes a market creation form with a different modal ID", () =>
    scenario(async ({ mock, run }) => {
      const realFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const response = await realFetch(input, init);
        if (new URL(String(input)).pathname === "/alpha/alpha-market/")
          return new Response(
            (await response.text()).replaceAll(
              "marketCreateModal",
              "newMarketCreateDialog",
            ),
            { status: response.status, headers: response.headers },
          );
        return response;
      };
      const result = await run(["--apply"]);
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.equal(mock.markets.length, 1);
    }));
  it("still blocks writes when the market creation form is actually absent", () =>
    scenario(async ({ mock, run }) => {
      const realFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const response = await realFetch(input, init);
        if (new URL(String(input)).pathname === "/alpha/alpha-market/")
          return new Response(
            (await response.text()).replace(
              /<form method="post" action="\/alpha\/alpha-market\/create\/">[\s\S]*?<\/form>/g,
              "",
            ),
            { status: response.status, headers: response.headers },
          );
        return response;
      };
      const result = await run(["--apply"]);
      assert.equal(result.code, 1);
      assert.match(result.stdout, /no POST market-create form/);
      assert.equal(mock.posts().length, 0);
    }));
  it("applies and reruns when mismatched closing tags caused the live form-detection signature", () =>
    scenario(async ({ mock, run }) => {
      const realFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const response = await realFetch(input, init);
        if (new URL(String(input)).pathname === "/alpha/alpha-market/") {
          const html = (await response.text()).replace(
            '<form method="post" action="/alpha/alpha-market/create/">',
            '<form method="post" action="/alpha/alpha-market/create/"><div class="row">',
          );
          return new Response(html, {
            status: response.status,
            headers: response.headers,
          });
        }
        return response;
      };
      const preview = await run();
      assert.equal(preview.code, 0, preview.stdout + preview.stderr);
      assert.equal(mock.posts().length, 0);
      const applied = await run(["--apply"]);
      assert.equal(applied.code, 0, applied.stdout + applied.stderr);
      assert.equal(mock.markets.length, 1);
      const before = mock.posts().length;
      const again = await run(["--apply"]);
      assert.equal(again.code, 0, again.stdout + again.stderr);
      assert.equal(mock.posts().length, before);
    }));
  it("does not borrow required fields from a nested edit form", () =>
    scenario(async ({ mock, run }) => {
      const realFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const response = await realFetch(input, init);
        if (new URL(String(input)).pathname === "/alpha/alpha-market/") {
          const html = (await response.text()).replace(
            '<form method="post" action="/alpha/alpha-market/create/">',
            '<form method="post" action="/alpha/alpha-market/create/"><form method="post" action="/alpha/alpha-market/999/edit/">',
          );
          return new Response(html, {
            status: response.status,
            headers: response.headers,
          });
        }
        return response;
      };
      const result = await run(["--apply"]);
      assert.equal(result.code, 1);
      assert.equal(mock.posts().length, 0);
    }));
});
