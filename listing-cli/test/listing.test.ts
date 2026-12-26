import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { run, writeDemoBatch, writeInvalidBatch, mkBatchDir } from "./helpers.js";
import { COOKIE, CSRF, SESSION, startMock, type Mock } from "./mock-admin.js";
import { evmAddressError, runListing, validateBatchFolder } from "../listing.js";

describe("listing.ts", () => {
  describe("EVM contract_address (EIP-55)", () => {
    it("accepts an all-lowercase address", () => {
      assert.equal(evmAddressError("0xabcdef0000000000000000000000000000000001"), undefined);
    });

    it("accepts a valid checksummed address", () => {
      assert.equal(evmAddressError("0xaBCdEf0000000000000000000000000000000001"), undefined);
    });

    it("rejects mixed case with a bad checksum", () => {
      assert.match(evmAddressError("0xAbCdEf0000000000000000000000000000000001") ?? "", /invalid EIP-55 checksum/);
    });

    it("treats a lowercase copy of an EVM row as a duplicate row", () => {
      const dir = mkBatchDir("listing-dup-");
      try {
        writeDemoBatch(dir);
        const csv = path.join(dir, "tokens.csv");
        writeFileSync(csv, readFileSync(csv, "utf8") + "DemoCoin,Demo Coin,Ethereum,0xabcdef0000000000000000000000000000000001,18,500,نمونه,نم,Ether\n");
        const { errors } = validateBatchFolder(dir);
        assert.ok(errors.some((e) => /row 3 .*duplicate row/.test(e)), errors.join("; "));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  it("bad input fails the whole batch with no admin requests", async () => {
    const dir = mkBatchDir("listing-bad-");
    writeInvalidBatch(dir);
    const mock = await startMock();
    try {
      const result = await run([dir], {
        ADMIN_BASE_URL: mock.base,
        ADMIN_COOKIE: COOKIE,
        ADMIN_ALLOW_HTTP_LOCALHOST: "1",
      });
      assert.equal(result.code, 1, result.stderr);
      assert.match(result.stderr, /batch validation failed/);
      assert.match(result.stderr, /symbol must match|128x128/);
      assert.equal(mock.requests.length, 0);
    } finally {
      await mock.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("against combined mock", () => {
    let mock: Mock;
    let dir: string;
    let outRoot: string;
    beforeEach(async () => {
      mock = await startMock();
      dir = mkBatchDir("listing-mock-");
      outRoot = mkdtempSync(path.join(tmpdir(), "listing-out-"));
      mkdirSync(path.join(outRoot, "crypto"));
      writeDemoBatch(dir);
    });
    afterEach(async () => {
      await mock.close();
      rmSync(dir, { recursive: true, force: true });
      rmSync(outRoot, { recursive: true, force: true });
    });

    const env = () => ({
      ADMIN_BASE_URL: mock.base,
      ADMIN_COOKIE: COOKIE,
      ADMIN_ALLOW_HTTP_LOCALHOST: "1",
      CDN_REPO: outRoot,
    });

    it("dry-run prints would-create and sends no POSTs", async () => {
      const result = await run([dir], env());
      assert.equal(result.code, 0, result.stderr + result.stdout);
      assert.match(result.stdout, /dry-run/);
      assert.match(result.stdout, /would-create/);
      assert.match(result.stdout, /network=Ethereum/);
      assert.match(result.stdout, /out\/crypto\/democoin\.png/);
      assert.doesNotMatch(result.stdout, /out\/crypto\/DemoCoin\.png/);
      const creates = result.stdout.match(/POST \S+\/alpha-market\/create\/[\s\S]*?body: .*/g) ?? [];
      assert.ok(creates.length >= 1, "dry run shows a market create request");
      for (const c of creates) assert.match(c, /body: .*is_prelaunch=on/);
      assert.equal(mock.posts().length, 0);
    });

    it("streams log lines live with per-row progress", async () => {
      const lines: { text: string; requests: number }[] = [];
      const code = await runListing([dir], env(), { out: (t) => lines.push({ text: t, requests: mock.requests.length }), err: () => {} });
      assert.equal(code, 0);
      const at = (re: RegExp) => lines.findIndex((l) => re.test(l.text));
      const cur = at(/^currency \[1\/1\] DemoCoin/);
      const mkt = at(/^market \[1\/1\] DemoCoin\/Ether/);
      assert.ok(cur > 0 && at(/^launch \[1\/1\] DemoCoin/) > cur && mkt > cur, lines.map((l) => l.text).join("\n"));
      // Printed before any admin request, and request lines arrive while the run is still going.
      assert.equal(lines[cur]!.requests, 0);
      assert.ok(lines[mkt]!.requests < mock.requests.length, "market progress printed before the market requests");
      assert.ok(lines[at(/^GET /)]!.requests > 0 && lines[at(/^GET /)]!.requests < mock.requests.length);
      assert.ok(at(/^TOKEN\s+STEP/) > mkt);
      assert.doesNotMatch(lines.map((l) => l.text).join("\n"), new RegExp(SESSION + "|" + CSRF));
    });

    it("writes logo files under lowercase symbol stem when CSV symbol is mixed case", async () => {
      const cwd = process.cwd();
      process.chdir(outRoot);
      try {
        const result = await run([dir, "--apply"], env());
        assert.equal(result.code, 0, result.stderr + result.stdout);
        assert.ok(existsSync(path.join(outRoot, "out", "crypto", "democoin.png")));
      } finally {
        process.chdir(cwd);
      }
    });

    it("reuses an existing currency to create its missing Alpha market; second run skips", async () => {
      const cwd = process.cwd();
      process.chdir(outRoot);
      try {
        const currencyCount = mock.ncCurrencies.length;
        assert.ok(mock.ncCurrencies.some(row => row.symbol === "DemoCoin" && row.currencyId === 500));
        assert.equal(mock.markets.filter(row => row.base_currency === 500).length, 0);
        const first = await run([dir, "--apply"], env());
        assert.equal(first.code, 0, first.stderr + first.stdout);
        assert.match(first.stdout, /DemoCoin\s+currency\s+skipped\s+exists:/);
        assert.equal(mock.ncCurrencies.length, currencyCount, "reuse the currency instead of creating another one");
        assert.equal(mock.posts().filter(row => row.path.startsWith("/network-currency/")).length, 0);
        assert.ok(existsSync(path.join(outRoot, "out", "crypto", "democoin.png")));
        // Probe actual directory-entry spelling: existsSync resolves aliases on
        // case-insensitive filesystems such as the usual macOS APFS configuration.
        const filenames = readdirSync(path.join(outRoot, "out", "crypto"));
        assert.ok(filenames.includes("democoin.png"));
        assert.ok(!filenames.includes("DemoCoin.png"));
        assert.ok(mock.posts().length >= 1);
        const created = mock.markets.filter((m) => m.base_token === 11);
        assert.ok(created.length >= 1, "market created");
        assert.ok(created.every((m) => m.is_prelaunch), "created markets are prelaunch");
        const postsAfterFirst = mock.posts().length;
        const again = await run([dir, "--apply"], env());
        assert.equal(again.code, 0, again.stderr + again.stdout);
        assert.match(again.stdout, /skipped/);
        assert.equal(mock.posts().length, postsAfterFirst);
      } finally {
        process.chdir(cwd);
      }
    });

    describe("same contract on two networks", () => {
      const folks = "0xff7f8f301f7a706e3cfd3d2275f5dc0b9ee8009b";
      const withRow = (network: string) => {
        writeDemoBatch(dir, folks);
        const csv = path.join(dir, "tokens.csv");
        writeFileSync(csv, readFileSync(csv, "utf8").replace(",Ethereum,", `,${network},`));
        mock.tokens.push(
          { id: 310, symbol: "FOLKS", name: "Folks", network: "ETH", contract_address: folks, native_currency: 10, precision: 18, usd_price: null },
          { id: 13633, symbol: "FOLKS", name: "Folks", network: "BASE", contract_address: folks, native_currency: 10, precision: 18, usd_price: null },
        );
      };

      it("picks the token on the row's network (dry run and apply)", async () => {
        withRow(" eth ");
        const dry = await run([dir], env());
        assert.equal(dry.code, 0, dry.stdout);
        assert.match(dry.stdout, /market\s+would-create\s+base_token=310 \("310 - FOLKS \(ETH\)", network=ETH/);
        assert.match(dry.stdout, /base_token=310&/);
        const cwd = process.cwd();
        process.chdir(outRoot);
        try {
          const applied = await run([dir, "--apply"], env());
          assert.equal(applied.code, 0, applied.stdout);
        } finally {
          process.chdir(cwd);
        }
        assert.equal(mock.markets.filter((m) => m.base_token === 310).length, 1);
        assert.equal(mock.markets.filter((m) => m.base_token === 13633).length, 0);
      });

      it("fails clearly when no token is on the row's network", async () => {
        withRow("Arbitrum");
        const result = await run([dir], env());
        assert.equal(result.code, 1);
        assert.match(result.stdout, /market\s+failed\s+no alpha token matches contract 0xff7f\S+ native_currency 10 network arbitrum \(networks seen: ETH, BASE\)/);
      });
    });

    it("lowercase CSV contract matches checksummed contract from autocomplete", async () => {
      writeDemoBatch(dir, "0xabcdef0000000000000000000000000000000001");
      const result = await run([dir], env());
      assert.equal(result.code, 0, result.stderr + result.stdout);
      assert.match(result.stdout, /base_token=11/);
      assert.match(result.stdout, /q=0xabcdef0000000000000000000000000000000001/);
      assert.equal(mock.posts().length, 0);
    });

    describe("launch step", () => {
      const demo = () => mock.ncCurrencies.find((r) => r.symbol === "DemoCoin")!;
      const launchPosts = () => mock.posts().filter((r) => /\/launch\/$/.test(r.path));
      const inOut = async (fn: () => Promise<void>) => {
        const cwd = process.cwd();
        process.chdir(outRoot);
        try {
          await fn();
        } finally {
          process.chdir(cwd);
        }
      };

      it("creates a draft, launches it and creates the market in one --apply run; a re-run skips everything", () =>
        inOut(async () => {
          mock.ncCurrencies = mock.ncCurrencies.filter((r) => r.symbol !== "DemoCoin");
          mock.currencies.delete(500);
          const first = await run([dir, "--apply"], env());
          assert.equal(first.code, 0, first.stderr + first.stdout);
          assert.match(first.stdout, /DemoCoin\s+currency\s+created\s+pk=\d+ \(draft\)/);
          const m = /DemoCoin\s+launch\s+created\s+launched: pk=(\d+) currency_id=(\d+)/.exec(first.stdout);
          assert.ok(m, first.stdout);
          const [pk, id] = [Number(m[1]), Number(m[2])];
          assert.deepEqual([demo().pk, demo().currencyId, demo().status], [pk, id, "Active"]);
          const [lp] = launchPosts();
          assert.equal(launchPosts().length, 1);
          assert.equal(lp!.path, `/network-currency/currencies/${pk}/launch/`);
          assert.equal(lp!.headers.referer, `${mock.base}/network-currency/currencies/${pk}/`);
          assert.equal(lp!.body, "csrfmiddlewaretoken=csrfSECRETtoken0123456789ABCDEFghijkl");
          assert.match(first.stdout, /DemoCoin\s+logo\s+created/);
          assert.match(first.stdout, /market\s+created/);
          assert.equal(mock.markets.filter((x) => x.base_currency === id && x.quote_currency === 10).length, 1, "market uses the fresh currency_id");
          // Order: currency -> launch -> logo -> market.
          const order = ["currency", "launch", "logo", "market"].map((s) => first.stdout.search(new RegExp(`\\s${s}\\s+(created|skipped)`)));
          assert.deepEqual([...order].sort((a, b) => a - b), order);

          const posts = mock.posts().length;
          const again = await run([dir, "--apply"], env());
          assert.equal(again.code, 0, again.stderr + again.stdout);
          assert.match(again.stdout, /summary: created=0 would-create=0 skipped=4 failed=0/);
          assert.match(again.stdout, new RegExp(`DemoCoin\\s+launch\\s+skipped\\s+already active: pk=${pk} currency_id=${id}`));
          assert.equal(mock.posts().length, posts);
        }));

      it("skips a currency that is already active", () =>
        inOut(async () => {
          const result = await run([dir, "--apply"], env());
          assert.equal(result.code, 0, result.stderr + result.stdout);
          assert.match(result.stdout, /DemoCoin\s+launch\s+skipped\s+already active: pk=\d+ currency_id=500/);
          assert.equal(launchPosts().length, 0);
        }));

      it("fails an inactive currency without a launch POST, and its market with currency not launched", () =>
        inOut(async () => {
          demo().status = "Inactive";
          const result = await run([dir, "--apply"], env());
          assert.equal(result.code, 1, result.stdout);
          assert.match(result.stdout, /DemoCoin\s+launch\s+failed\s+currency pk=\d+ has status "Inactive"/);
          assert.match(result.stdout, /market\s+failed\s+currency democoin not launched/);
          assert.equal(mock.posts().length, 0);
          assert.ok(!existsSync(path.join(outRoot, "out", "crypto", "democoin.png")), "logo not written after a failure");
        }));

      it("fails with the flash text when the admin rejects the launch", () =>
        inOut(async () => {
          demo().currencyId = null;
          demo().status = "Draft";
          mock.beforeLaunch = () => {
            demo().status = "Inactive"; // changed by someone else between the read and the POST
          };
          const result = await run([dir, "--apply"], env());
          assert.equal(result.code, 1, result.stdout);
          assert.match(result.stdout, /DemoCoin\s+launch\s+failed\s+launch rejected: .*Currency must be in draft state\./);
          assert.match(result.stdout, /market\s+failed\s+currency democoin not launched/);
          assert.equal(launchPosts().length, 1);
          assert.equal(mock.markets.length, mock.markets.filter((x) => x.base_currency !== 500).length);
        }));

      it("dry run of a draft prints the launch request, sends no POSTs, and the market would-create", async () => {
        demo().currencyId = null;
        demo().status = "Draft";
        const pk = demo().pk;
        const result = await run([dir], env());
        assert.equal(result.code, 0, result.stderr + result.stdout);
        assert.ok(
          result.stdout.includes(
            [
              `POST ${mock.base}/network-currency/currencies/${pk}/launch/`,
              `  Cookie: csrftoken=[REDACTED]; sessionid=[REDACTED]`,
              `  Accept: text/html`,
              `  User-Agent: listing-cli`,
              `  Content-Type: application/x-www-form-urlencoded`,
              `  Origin: ${mock.base}`,
              `  Referer: ${mock.base}/network-currency/currencies/${pk}/`,
              `  body: csrfmiddlewaretoken=[REDACTED]`,
            ].join("\n"),
          ),
          result.stdout,
        );
        assert.doesNotMatch(result.stdout, /csrfSECRETtoken/);
        assert.match(result.stdout, /DemoCoin\s+launch\s+would-create\s+would launch draft pk=/);
        assert.match(result.stdout, /market\s+would-create\s+depends on the launch in this run/);
        assert.match(result.stdout, /base_token=11/);
        assert.equal(mock.posts().length, 0);
      });

      it("dry run of a new currency: currency, launch and market all would-create", async () => {
        mock.ncCurrencies = mock.ncCurrencies.filter((r) => r.symbol !== "DemoCoin");
        const result = await run([dir], env());
        assert.equal(result.code, 0, result.stderr + result.stdout);
        assert.match(result.stdout, /DemoCoin\s+currency\s+would-create/);
        assert.match(result.stdout, /DemoCoin\s+launch\s+would-create\s+would launch after the currency step creates it/);
        assert.match(result.stdout, /POST http:\/\/[^\n]*\/network-currency\/currencies\/<pk>\/launch\//);
        assert.match(result.stdout, /market\s+would-create\s+depends on the launch in this run/);
        assert.equal(mock.posts().length, 0);
      });
    });

    it("dry-run on generated desk-shaped batch folder", async () => {
      mock.ncCurrencies = mock.ncCurrencies.filter((r) => r.symbol !== "DemoCoin");
      const result = await run([dir], env());
      assert.match(result.stdout, /would-create/);
      assert.match(result.stdout, /DemoCoin.*currency.*would-create/);
      assert.equal(mock.posts().length, 0);
    });
  });
});
