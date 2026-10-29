import assert from "node:assert/strict";
import test from "node:test";

import { presentedAnnouncementCategory, storedAnnouncementCategory } from "./category";
import { classificationFromSource, classifyAnnouncement } from "./classify";
import {
  announcementDetailLabel,
  announcementKindClause,
  announcementKindLabel,
  parseAnnouncementQuery,
  serializeAnnouncementQuery,
} from "./filter";
import { sharedExcerptIds } from "./excerpts";
import { lbankContentTarget, lbankNoticeCode, plainLbankBody } from "./lbank";
import { planAnnouncementTag } from "./retag";
import { pickOkxTradingType } from "./sources";
import { extractTokens, isVisibleConfidence } from "./tokens";

test("stored market_change is market_condition", () => {
  assert.equal(storedAnnouncementCategory("market_change"), "market_condition");
  assert.equal(storedAnnouncementCategory("delisting"), "delisting");
  assert.equal(presentedAnnouncementCategory("market_condition"), "market_change");
  assert.equal(presentedAnnouncementCategory("listing"), "listing");
});

test("english and persian delistings stay out of the futures market type", () => {
  assert.equal(classifyAnnouncement("Binance Futures Will Delist PTBUSDT Perpetual Contracts").category, "delisting");
  assert.equal(classifyAnnouncement("Binance Futures Will Delist PTBUSDT Perpetual Contracts").subcategory, "futures_delisting");
  assert.equal(classifyAnnouncement("حذف (دی‌لیست شدن) Storj").category, "delisting");
  assert.equal(classifyAnnouncement("Notice of Removal of Spot Trading Pairs - 2026-10-23").category, "market_change");
  assert.equal(classifyAnnouncement("Notice of Removal of Spot Trading Pairs - 2026-10-23").subcategory, "pair_removal");
  assert.equal(announcementKindLabel("market_condition", "pair_removal"), "Pair removal");
});

test("rebrands, halts, and leverage are not delistings", () => {
  assert.equal(classifyAnnouncement("CoinEx Will Support BB Smart Contract Swap").category, "rebrand");
  assert.equal(classifyAnnouncement("تغییر نام توکن OM").subcategory, "rename");
  assert.equal(classifyAnnouncement("LBank has suspended Deposit and Withdrawal of TIA").subcategory, "deposit_withdrawal");
  assert.equal(classifyAnnouncement("توقف واریز و برداشت تتر").subcategory, "deposit_withdrawal");
  assert.equal(classifyAnnouncement("Adjustment to Risk Limits of ESPUSDT Perpetual Futures").subcategory, "leverage");
  assert.equal(classifyAnnouncement("افزایش اهرم بیت‌کوین").category, "market_change");
});

test("an explainer or a new listing is not an announcement", () => {
  assert.equal(classifyAnnouncement("تفاوت Diversification و Hedging چیست؟").category, "other");
  assert.equal(classifyAnnouncement("What is leverage in futures trading").category, "other");
  assert.equal(classifyAnnouncement("چک‌لیست هشت مرحله‌ای حذف یک ارز از سبد").category, "other");
  assert.equal(
    classifyAnnouncement("LBank Futures Will Launch PAPER USDT-Margined Perpetual Contract", "up to 50x leverage").category,
    "other",
  );
  assert.equal(classifyAnnouncement("Binance Alpha Will Remove SUP and CUDIS (2026-10-21)").category, "delisting");
});

test("tickers match the known book and persian names do too", () => {
  const known = new Set(["PTB", "MITO", "STORJ", "BTC", "PEPE", "FOR"]);
  const delist = extractTokens("Binance Futures Will Delist PTBUSDT and MITOUSDT", "", known);
  assert.deepEqual(delist.map((hit) => hit.canonical).sort(), ["MITO", "PTB"]);
  assert.equal(delist[0]?.market, "futures");
  assert.equal(delist.every((hit) => hit.matchConfidence === "high"), true);
  const persian = extractTokens("افزایش اهرم بیت‌کوین", "", known);
  assert.equal(persian[0]?.canonical, "BTC");
  assert.equal(persian[0]?.matchConfidence, "medium");
  const stopped = extractTokens("FOR the new listing", "", known);
  assert.equal(stopped.length, 0);
  const pair = extractTokens("Delist FORUSDT", "", known);
  assert.equal(pair[0]?.canonical, "FOR");
  const multiplier = extractTokens("Delist 1000PEPEUSDT", "", known);
  assert.equal(multiplier[0]?.canonical, "PEPE");
  const prose = extractTokens(
    "Bitunix to Delist PTBUSDT, MITOUSDT Perpetual Futures Trading Pair",
    "Users should be on the based index.",
    new Set(["PTB", "MITO", "PAIR", "ON", "BE", "BASED"]),
  );
  assert.deepEqual(prose.map((hit) => hit.canonical).sort(), ["MITO", "PTB"]);
});

test("the default filter is every source, limited to tokens on a Nobitex market", () => {
  const parsed = parseAnnouncementQuery(new URLSearchParams("exclude=Nobitex&listed=Nobitex"));
  assert.deepEqual(parsed.excludeExchanges, ["Nobitex"]);
  assert.equal(parsed.listedExchange, "Nobitex");
  assert.equal(serializeAnnouncementQuery(parsed), "exclude=Nobitex&listed=Nobitex");
  const empty = parseAnnouncementQuery(new URLSearchParams(""));
  assert.equal(empty.listedExchange, "Nobitex");
  assert.equal(empty.excludeExchanges.length, 0);
  assert.equal(serializeAnnouncementQuery(empty), "listed=Nobitex");
  const lower = parseAnnouncementQuery(new URLSearchParams("listed=nobitex"));
  assert.equal(lower.listedExchange, "Nobitex");
  assert.equal(lower.listedMarket, null);
  assert.equal(serializeAnnouncementQuery(lower), "listed=Nobitex");
  const kind = parseAnnouncementQuery(new URLSearchParams("kind=futures&listed=nobitex"));
  assert.equal(kind.kind, "futures");
  assert.match(announcementKindClause("futures"), /futures_delisting/);
  assert.match(announcementKindClause("deposit_withdrawal"), /wallet_maintenance/);
  assert.match(announcementKindClause("deposit_withdrawal"), /network_upgrade/);
  assert.match(announcementKindClause("market_change"), /market_condition/);
  assert.match(announcementKindClause("market_change"), /pair_removal/);
  assert.equal(announcementKindClause("pair_removal"), "a.subcategory = 'pair_removal'");
  assert.equal(announcementKindClause("other").includes("market_condition"), false);
  const maintenanceAlias = parseAnnouncementQuery(new URLSearchParams("kind=maintenance&all=1"));
  assert.equal(maintenanceAlias.kind, "deposit_withdrawal");
  assert.equal(serializeAnnouncementQuery(maintenanceAlias), "kind=deposit_withdrawal");
  const cleared = parseAnnouncementQuery(new URLSearchParams("all=1"));
  assert.equal(cleared.all, true);
  assert.equal(cleared.listedExchange, null);
  assert.equal(serializeAnnouncementQuery(cleared), "all=1");
  const listed = parseAnnouncementQuery(new URLSearchParams("listed=Wallex:margin"));
  assert.equal(listed.listedExchange, "Wallex");
  assert.equal(listed.listedMarket, "margin");
  const alias = parseAnnouncementQuery(new URLSearchParams("listedExchange=Nobitex"));
  assert.equal(alias.listedExchange, "Nobitex");
  assert.equal(alias.listedMarket, null);
  assert.equal(alias.excludeExchanges.length, 0);
  const aliasMarket = parseAnnouncementQuery(new URLSearchParams("listedExchange=Wallex&listedMarket=spot"));
  assert.equal(aliasMarket.listedExchange, "Wallex");
  assert.equal(aliasMarket.listedMarket, "spot");
  const listedWins = parseAnnouncementQuery(new URLSearchParams("listed=Wallex&listedExchange=Nobitex"));
  assert.equal(listedWins.listedExchange, "Wallex");
});

test("OKX trading updates follow the type list for that host", () => {
  assert.equal(
    pickOkxTradingType([
      { annType: "announcements-delistings", annTypeDesc: "Delistings" },
      { annType: "trading-updates-us-aus", annTypeDesc: "Trading updates" },
    ]),
    "trading-updates-us-aus",
  );
  assert.equal(
    pickOkxTradingType([
      { annType: "announcements-delistings", annTypeDesc: "Delistings" },
      { annType: "announcements-trading-updates", annTypeDesc: "Trading updates" },
    ]),
    "announcements-trading-updates",
  );
  assert.equal(pickOkxTradingType([{ annType: "announcements-api", annTypeDesc: "API" }]), null);
});

const BOOK = new Set([
  "ETH", "WALLET", "NETWORK", "MAINTENANCE", "UPGRADE", "FIL", "VELODROME", "AERO", "MU", "TIA", "STORJ", "BTC", "FOR",
  "PTB", "PEPE", "USDT", "IOTX", "RONIN", "STG", "ZRO",
]);

test("wallet maintenance names the network asset and not the English words", () => {
  const title = "Wallet Maintenance for Ethereum Network (ETH) - 2026-10-28";
  const planned = planAnnouncementTag(title, "", BOOK, "Maintenance Updates");
  assert.equal(planned.category, "market_condition");
  assert.equal(planned.subcategory, "wallet_maintenance");
  assert.deepEqual(
    planned.tokens.map((hit) => hit.canonical),
    ["ETH"],
  );
  assert.equal(planned.tokens[0]?.matchConfidence, "high");
  assert.equal(announcementKindLabel("market_condition", planned.subcategory), "Deposit & withdrawal");
  assert.equal(announcementDetailLabel("market_condition", planned.subcategory), null);
  assert.equal(classificationFromSource("Maintenance Updates"), null);
});

test("network upgrades, token merges, and dividends keep their own kinds", () => {
  const fork = planAnnouncementTag(
    "Binance Will Support the Filecoin (FIL) Network Upgrade & Hard Fork - 2026-10-19",
    "",
    BOOK,
    "Maintenance Updates",
  );
  assert.equal(fork.subcategory, "network_upgrade");
  assert.deepEqual(fork.tokens.map((hit) => hit.canonical), ["FIL"]);
  assert.equal(announcementKindLabel(fork.category, fork.subcategory), "Deposit & withdrawal");

  const merge = planAnnouncementTag(
    "Binance Will Support the Velodrome Finance (VELODROME) Token Merge to Aerodrome (AERO) and the AERO Contract Swap",
    "",
    BOOK,
    "Maintenance Updates",
  );
  assert.equal(merge.category, "rebrand");
  assert.equal(merge.subcategory, "token_swap");
  assert.deepEqual(merge.tokens.map((hit) => hit.canonical).sort(), ["AERO", "VELODROME"]);
  assert.equal(merge.tokens.every((hit) => hit.matchConfidence === "high"), true);

  const dividend = planAnnouncementTag(
    "Binance Will Support Micron Technology (MU) Cash Dividend Distribution via bStocks",
    "",
    BOOK,
    "Maintenance Updates",
  );
  assert.equal(dividend.category, "other");
  assert.deepEqual(dividend.tokens.map((hit) => hit.canonical), ["MU"]);

  const stock = planAnnouncementTag(
    "Binance Will Support Scheduled Upgrade for Stock Trading Services - 2026-10-10",
    "",
    BOOK,
    "Maintenance Updates",
  );
  assert.equal(stock.category, "other");
  assert.equal(stock.tokens.length, 0);

  const iotx = planAnnouncementTag("Binance Will Support the IoTeX (IOTX) Network Upgrade & Hard Fork - 2026-10-19", "", BOOK);
  assert.deepEqual(iotx.tokens.map((hit) => hit.canonical), ["IOTX"]);
  const ronin = planAnnouncementTag("Binance Will Support the Ronin (RONIN) Network Upgrade & Hard Fork - 2026-10-07", "", BOOK);
  assert.deepEqual(ronin.tokens.map((hit) => hit.canonical), ["RONIN"]);
});

test("a deposit notice keeps an explicit ticker and a source catalog can fill a blank title", () => {
  const suspended = planAnnouncementTag("LBank has suspended Deposit and Withdrawal of TIA", "", BOOK);
  assert.equal(suspended.subcategory, "deposit_withdrawal");
  assert.equal(suspended.tokens.find((hit) => hit.canonical === "TIA")?.matchConfidence, "high");
  assert.equal(suspended.tokens.some((hit) => hit.canonical === "DEPOSIT"), false);

  const named = classifyAnnouncement("Service notice", "", "Deposit & Withdrawal");
  assert.equal(named.subcategory, "deposit_withdrawal");
  const catalog = classifyAnnouncement("Notice of the pair adjustment", "", "Delistings");
  assert.equal(catalog.category, "delisting");
  assert.equal(classifyAnnouncement("What is a hard fork", "", "Delistings").category, "other");
  assert.equal(classificationFromSource("Trading updates"), null);
  assert.equal(classificationFromSource("delistings")?.category, "delisting");
  assert.equal(classificationFromSource("New Cryptocurrency Listing")?.category, "listing");
});

test("a dollar ticker stays high and low confidence stays hidden", () => {
  assert.equal(isVisibleConfidence("low"), false);
  assert.equal(isVisibleConfidence("high"), true);
  const dollar = extractTokens("Listing $WALLET today", "", new Set(["WALLET"]));
  assert.equal(dollar[0]?.matchConfidence, "high");
});

const NETWORK_BOOK = new Set([
  ...BOOK,
  "WLD", "CYBER", "WCT", "OP", "AP3X", "ETHW", "TAC", "CHZ", "CORE", "CRO", "SONIC", "SUI", "MMT", "HAEDAL",
  "CETUS", "GLDX", "SPYX", "XTZ", "ZKSYNC", "BERA", "CFX", "ICP", "ONG", "ONT", "TRX", "HBAR", "ATOM", "MANTA",
  "ALGO", "GROVE", "CAW", "IVVON", "SNAI", "GLMR", "MOVR", "LUNC", "USTC", "USDC", "STBL", "HFT", "ONDO", "SPCXON",
  "SEI", "APT", "MITO", "APEX", "CRAT",
  "CRYPTOBURG", "AIGENSYN", "MAME", "RON", "BNB", "SOL", "BASE",
]);

function symbols(title: string, excerpt = ""): string[] {
  return planAnnouncementTag(title, excerpt, NETWORK_BOOK).tokens.filter((hit) => isVisibleConfidence(hit.matchConfidence)).map((hit) => hit.canonical).sort();
}

test("network notices keep every ticker in a pair list or a comma list", () => {
  assert.deepEqual(
    symbols("LBank Has Suspended Deposit and Withdrawal of ETH-OPTIMISM, OP-OPTIMISM, WLD-OPTIMISM, CYBER-OPTIMISM, WCT-OPTIMISM, VELODROME-OPTIMISM, APT-APT"),
    ["APT", "CYBER", "ETH", "OP", "VELODROME", "WCT", "WLD"],
  );
  assert.deepEqual(
    symbols("LBank Has Suspended Deposit and Withdrawal of AP3X-APEX、CRAT-CRATD2C"),
    ["AP3X", "APEX", "CRAT"],
  );
  assert.deepEqual(
    symbols("Wallet Maintenance for ETHW, TAC, CHZ, CORE, CRO and SONIC Networks"),
    ["CHZ", "CORE", "CRO", "ETHW", "SONIC", "TAC"],
  );
  assert.deepEqual(
    symbols("LBank has suspended Deposit and Withdrawal of CETUS-sui, SUI-sui, MMT-sui, HAEDAL-sui"),
    ["CETUS", "HAEDAL", "MMT", "SUI"],
  );
  assert.deepEqual(
    symbols("LBank has suspended Deposit and Withdrawal of GLDX-SOLANA，SPYX-SOLANA"),
    ["GLDX", "SPYX"],
  );
  assert.equal(symbols("LBank has suspended Deposit and Withdrawal of SNAI-SOLANA").includes("SOL"), false);
  assert.equal(symbols("LBank Has Suspended Deposit and Withdrawal of GLMR-BASE MAINNET").includes("BASE"), false);
  assert.deepEqual(
    symbols("LBank has suspended Deposit and Withdrawal of CAW-ERC20, ITOTON-ERC20, IVVON-ERC20, SNAI-SOLANA"),
    ["CAW", "IVVON", "SNAI"],
  );
  assert.deepEqual(
    symbols("LBank Has Suspended Deposit and Withdrawal of GLMR-BASE MAINNET, MOVR-BASE MAINNET"),
    ["GLMR", "MOVR"],
  );
  assert.deepEqual(
    symbols("LBank has suspended Deposit and Withdrawal of USTC-TERRA CLASSIC, LUNC-TERRA CLASSIC"),
    ["LUNC", "USTC"],
  );
});

test("chain names and parenthetical network names keep the network asset", () => {
  assert.deepEqual(symbols("Announcement Regarding Wallet Maintenance on the ERC20 Chain (ETH Network)"), ["ETH"]);
  assert.deepEqual(symbols("Announcement Regarding Wallet Maintenance on the TRC20 Chain (TRX Network)"), ["TRX"]);
  assert.deepEqual(symbols("CoinEx Will Support BSC (BEP20) Network Upgrade & Hard Fork"), ["BNB"]);
  assert.deepEqual(symbols("Announcement on LBank Supporting the SEI (Sei) Network Upgrade"), ["SEI"]);
  assert.deepEqual(symbols("Announcement Regarding LBank Support for the HBAR Network Upgrade"), ["HBAR"]);
  assert.deepEqual(symbols("Announcement Regarding LBank Support for the ATOM Network Upgrade"), ["ATOM"]);
  assert.deepEqual(symbols("Announcement Regarding LBank Support for the MANTA (Manta Network) Network Upgrade"), ["MANTA"]);
  assert.deepEqual(symbols("Bitunix Has Completed Algo (Algorand) Network Wallet Service Upgrade"), ["ALGO"]);
  assert.deepEqual(symbols("Bybit supports GROVE deposits and withdrawals on Mantle Network"), ["GROVE"]);
  assert.deepEqual(
    symbols("Completion of Wallet Upgrade for BERA, XTZ and zkSync Networks"),
    ["BERA", "XTZ", "ZKSYNC"],
  );
  assert.deepEqual(symbols("Wallet Maintenance for ONT, ONG and ONE Networks"), ["ONG", "ONT"]);
  assert.deepEqual(
    symbols("Wallet Maintenance for ICP, CFX, Tezos (XTZ), Vaulta (A), Bera (BERA) and zkSync Networks"),
    ["BERA", "CFX", "ICP", "XTZ", "ZKSYNC"],
  );
});

test("quote assets are linked only when they are the subject, not the pair quote", () => {
  assert.deepEqual(symbols("Bitunix to Adjust Risk Limits for the STBLUSDT and HFT/USDT pairs"), ["HFT", "STBL"]);
  assert.deepEqual(symbols("Delist ETHUSDT"), ["ETH"]);
  assert.deepEqual(symbols("Wallet Maintenance for USDC Withdrawals on SEIEVM Network"), ["USDC"]);
  assert.deepEqual(symbols("Wallet Maintenance for USDT Network"), ["USDT"]);
  assert.deepEqual(symbols("(USDT) deposits resume"), ["USDT"]);
});

test("project names in brackets and boilerplate words are not tokens", () => {
  assert.deepEqual(symbols("LBank has suspended Trading, Deposit and Withdrawal of CRYPTOBURG (Crypto Burger)"), ["CRYPTOBURG"]);
  assert.deepEqual(symbols("LBank has suspended Deposit and Withdrawal of AIGENSYN (Gensyn)"), ["AIGENSYN"]);
  assert.deepEqual(symbols("LBank Has Suspended Deposit and Withdrawal of RON (Ronin)"), ["RON"]);
  assert.deepEqual(symbols("LBank Will Delist the Trading of MAME (Mame Inu)"), ["MAME"]);
  assert.deepEqual(symbols("LBank has suspended Deposit and Withdrawal of GLDX (SPDR Gold Shares)"), ["GLDX"]);
  const based = symbols(
    "Bitunix to Delist PTBUSDT, MITOUSDT Perpetual Futures Trading Pair",
    "Digital assets listed on the platform are regularly evaluated. Based on the review, projects that no longer meet the standard are removed.",
  );
  assert.equal(based.includes("BASED"), false);
  assert.equal(based.includes("USDT"), false);
  assert.deepEqual(based, ["MITO", "PTB"]);
  assert.equal(symbols("Announcement Regarding the Conversion of OURA Pre-Market Contract to Standard Contract").includes("STANDARD"), false);
  assert.equal(symbols("Binance Will Close UAH Deposits and Withdrawals via Fiat Trade UAH and Delist USDT/UAH Spot Trading Pair").includes("TRADE"), false);
  assert.equal(
    symbols("Ourbit to Support the SpaceX (SPAX) Token Swap to SpaceX (Ondo Tokenized) (SPCXON)").includes("ONDO"),
    true,
  );
  const ondo = planAnnouncementTag("Ourbit to Support the SpaceX (SPAX) Token Swap to SpaceX (Ondo Tokenized) (SPCXON)", "", NETWORK_BOOK);
  assert.equal(ondo.tokens.find((hit) => hit.canonical === "ONDO")?.matchConfidence, "high");
});

test("sentence words are not tickers, and a quote in a table is a unit", () => {
  const book = new Set([...NETWORK_BOOK, "AT", "IN", "ON", "NOTE", "TEAM", "COIN", "MA", "PUMPBTC", "DOG", "XTER", "SCA"]);
  const found = (title: string, excerpt = "") =>
    planAnnouncementTag(title, excerpt, book).tokens.filter((hit) => isVisibleConfidence(hit.matchConfidence)).map((hit) => hit.canonical);
  assert.equal(found("LBank has suspended Deposit and Withdrawal of ABC", "At the request of the project owner, LBank has suspended ABC.").includes("AT"), false);
  assert.equal(found("Bitunix to Update Tick Size", "Dear Bitunix Users, In order to enhance the market liquidity.").includes("IN"), false);
  assert.equal(found("Bybit to Delist a pair", "In line with the Bybit Token Management Rules.").includes("IN"), false);
  assert.equal(found("Bitunix P2P maintenance", "On Monday Bitunix will maintain P2P trading.").includes("ON"), false);
  assert.equal(found("CoinEx BSC upgrade", "Note: Trading of tokens on the BSC network will not be affected.").includes("NOTE"), false);
  assert.equal(found("Some notice", "The Coin listing follows the rules.").includes("COIN"), false);
  assert.equal(found("Bitunix to Support USDC deposits", "Thank you for your support! The Bitunix Team").includes("TEAM"), false);
  assert.equal(found("Risk limits", "Tier Value (USDT) Max Leverage MMR Value (USDT) Ma").includes("MA"), false);
  assert.equal(found("Bitunix to Adjust Risk Limits for STBLUSDT", "Please see the details below: STBLUSDT Before After Tier Value (USDT) Max Leverage MMR Value (USDT)").includes("USDT"), false);
  assert.equal(found("STBLUSDT risk limits", "Tier Value (USDT)").includes("STBL"), true);
  assert.equal(
    found("CoinEx Will Delist DOGUSDT USDⓈ-Margined Contract", "Delisted Contracts DOGUSDT The settlement price is: 0.001 USDT").includes("USDT"),
    false,
  );
  assert.deepEqual(found("CoinEx Will Delist DOGUSDT", "The settlement price is: 0.001 USDT").sort(), ["DOG"]);
  assert.equal(found("(AT) deposits resume").includes("AT"), true);
  assert.equal(found("Delist AT/USDT and ATUSDT").includes("AT"), true);
  assert.deepEqual(found("Suspended Deposit and Withdrawal of AT-BEP20(BSC)").sort(), ["AT"]);
  assert.deepEqual(found("LBank Has Suspended the Deposit and Withdrawal of PUMPBTC-BEP20(BSC)"), ["PUMPBTC"]);
  assert.equal(found("Delisting of XTER,SCA,TOKEN,HPOS10I,PUMPBTC,AFC,INTER,XAVA,AO").includes("PUMPBTC"), true);
  assert.equal(found("Delisting of XTER,SCA,TOKEN,HPOS10I,PUMPBTC,AFC,INTER,XAVA,AO").includes("PUMP"), false);
  assert.equal(found("Risk limits", "Tier Value (USDT…").includes("USDT"), false);
  assert.equal(found("Risk limits", "Before After Tier Value (USDT...").includes("USDT"), false);
});

test("persian title-case, whole stables, list stopwords, and all-caps names stay linked", () => {
  const book = new Set([
    ...NETWORK_BOOK,
    "STORJ", "TUSD", "PYUSD", "RLUSD", "FDUSD", "USDE", "COIN", "AMZN", "INTC", "SNDK", "GENSYN", "MLN", "XEM",
    "ELIZAOS", "PRCL",
  ]);
  const found = (title: string, excerpt = "") =>
    planAnnouncementTag(title, excerpt, book)
      .tokens.filter((hit) => isVisibleConfidence(hit.matchConfidence))
      .map((hit) => hit.canonical);
  assert.equal(found("حذف (دی‌لیست شدن) Storj").includes("STORJ"), true);
  assert.equal(found("Delist Storj from spot").includes("STORJ"), false);
  assert.equal(found("Delisting of ELIZAOS,PRCL,TUSD").includes("TUSD"), true);
  assert.equal(found("Delisting of ELIZAOS,PRCL,TUSD").includes("T"), false);
  assert.equal(found("Will delist PYUSD and RLUSD").includes("PYUSD"), true);
  assert.equal(found("Will delist PYUSD and RLUSD").includes("RLUSD"), true);
  assert.equal(found("Leverage update for AMZN, COIN, INTC, SNDK").includes("COIN"), true);
  assert.equal(found("The Coin listing follows the rules.").includes("COIN"), false);
  assert.equal(found("Delist MLN, XEM, GENSYN, and MORE").includes("GENSYN"), true);
  assert.equal(found("LBank has suspended Deposit and Withdrawal of AIGENSYN (Gensyn)").includes("GENSYN"), false);
});

test("an LBank body file is the excerpt, and a reused summary is shared", () => {
  const html =
    '<p>Dear LBank users, LBank will suspend deposit and withdrawal services for [[0]]ERC20[[/0]] chain tokens at [[2]]05:30 on October 28, 2026 (UTC)[[/2]] to support wallet upgrade.</p>';
  const plain = plainLbankBody(html);
  assert.match(plain, /ERC20/);
  assert.match(plain, /October 28, 2026/);
  assert.equal(plain.includes("[[0]]"), false);
  assert.equal(lbankNoticeCode("https://www.lbank.com/en-US/support/articles/2114925564996354048"), "2114925564996354048");
  assert.equal(
    lbankNoticeCode("https://support.bitunix.com/hc/en-us/articles/63671238470553-Bitunix-to-Update-Tick-Size"),
    null,
  );
  assert.equal(
    lbankContentTarget("https://jiz.lbank.com/notice/2114925564996354048/37c_1027114202772.stxt"),
    "https://jiz.lbank.com/notice/2114925564996354048/37c_1027114202772.stxt",
  );
  assert.equal(lbankContentTarget("https://evil.example/notice.stxt"), null);
  const bep20 = "Dear LBank users, LBank will suspend deposit and withdrawal services for BEP20 chain tokens at 05:00 (UTC) on March 2, 2026";
  const shared = sharedExcerptIds([
    { id: "1", excerpt: bep20 },
    { id: "2", excerpt: bep20 },
    { id: "3", excerpt: "Dear LBank users, LBank has suspended the deposit and withdrawal of AIA-BEP20 at 10:15 on October 27, 2026 (UTC)." },
  ]);
  assert.deepEqual([...shared].sort(), ["1", "2"]);
});

test("a body links explicit bases only, and a pair removal or a token merge does not become a delisting", () => {
  const book = new Set([
    "ETH", "BTC", "AVNT", "USDT", "USDC", "USDS", "USD1", "BBSOL", "SOL", "BANK", "PLC", "CAD", "CHF", "GBP",
    "HBAR", "AERO", "TIA", "VELODROME", "SPAX", "ONDO", "SPCXON",
  ]);
  const removal = planAnnouncementTag(
    "Notice of Removal of Margin Trading Pairs - 2026-10-30",
    "The following pairs will be removed: ETH/USDS, BTC/USDS, AVNT/U. Settlement uses USDT and USDC. Bank of America and Seagate Technology Holdings PLC. CAD/CHF and GBP.",
    book,
  );
  assert.equal(removal.category, "market_condition");
  assert.equal(removal.subcategory, "pair_removal");
  assert.deepEqual(removal.tokens.map((hit) => hit.canonical), []);
  const titled = planAnnouncementTag("Notice of Removal of Spot Trading Pairs ETH/USDS and AVNT/U", "", book);
  assert.equal(titled.subcategory, "pair_removal");
  assert.deepEqual(titled.tokens.map((hit) => hit.canonical), []);

  const network = planAnnouncementTag(
    "Bybit to End Token Deposits and Withdrawals via Select Networks",
    "USDC and USDT deposits on Hedera Network (HBAR) will stop at 2026-11-6 08:00 (UTC). Ethereum (ERC20) network is unaffected.",
    book,
  );
  assert.equal(network.subcategory, "deposit_withdrawal");
  assert.equal(network.tokens.some((hit) => ["HBAR", "ETH", "USDT", "USDC"].includes(hit.canonical)), false);

  const merge = planAnnouncementTag(
    "Binance Will Support the Velodrome Finance (VELODROME) Token Merge to Aerodrome (AERO) and the AERO Contract Swap",
    "VELODROME will be delisted. Binance will remove VELODROME deposits after the merge into AERO.",
    book,
  );
  assert.equal(merge.category, "rebrand");
  assert.equal(merge.subcategory, "token_swap");
  assert.deepEqual(merge.tokens.map((hit) => hit.canonical).sort(), ["AERO", "VELODROME"]);
  assert.equal(merge.tokens.every((hit) => hit.matchConfidence === "high"), true);

  const spax = planAnnouncementTag(
    "Ourbit to Support the SpaceX (SPAX) Token Swap to SpaceX (Ondo Tokenized) (SPCXON)",
    "The old SPAX token will be delisted and Ourbit will remove it from spot.",
    book,
  );
  assert.equal(spax.category, "rebrand");
  assert.equal(spax.subcategory, "token_swap");
  assert.equal(spax.tokens.find((hit) => hit.canonical === "SPAX")?.matchConfidence, "high");

  const mentioned = planAnnouncementTag(
    "Wallet maintenance for an unnamed window",
    "Deposits of (TIA) and AEROUSDT pause. SOL/USDT continues. XXX/SOL is quoted in SOL. USD1 and BBSOL settle the book.",
    book,
  );
  assert.equal(mentioned.tokens.find((hit) => hit.canonical === "TIA")?.matchConfidence, "medium");
  assert.equal(mentioned.tokens.find((hit) => hit.canonical === "AERO")?.matchConfidence, "medium");
  assert.equal(mentioned.tokens.find((hit) => hit.canonical === "SOL")?.matchConfidence, "medium");
  assert.equal(mentioned.tokens.some((hit) => ["USDT", "USD1", "BBSOL"].includes(hit.canonical)), false);

  const pairs = planAnnouncementTag("Bitunix to Delist spot markets", "Remove ETH/USDS and keep the asset listed.", book);
  assert.equal(pairs.category, "delisting");
  assert.deepEqual(pairs.tokens.map((hit) => hit.canonical), ["ETH"]);
  assert.equal(pairs.tokens[0]?.matchConfidence, "medium");

  const many = Array.from({ length: 18 }, (_, index) => `X${String(index).padStart(2, "0")}USDT`);
  const wide = new Set(many.map((item) => item.slice(0, -4)));
  const bulk = planAnnouncementTag("Adjustment to Risk Limits of the book", many.join(", "), wide);
  assert.equal(bulk.subcategory, "leverage");
  assert.equal(bulk.tokens.length, 0);
});

test("a deposit title stays a rebrand when the body names a token merger", () => {
  const planned = planAnnouncementTag(
    "LBank has suspended Deposit and Withdrawal of STG",
    "STG is undergoing a token merger into ZRO. Deposits stay closed until the merger completes.",
    new Set(["STG", "ZRO"]),
  );
  assert.equal(planned.category, "rebrand");
  assert.equal(planned.subcategory, "token_swap");
  assert.equal(planned.tokens.find((hit) => hit.canonical === "STG")?.matchConfidence, "high");
  assert.ok(planned.tokens.some((hit) => hit.canonical === "ZRO"));
});

test("a delist title keeps spot when the body is about spot", () => {
  const spot = planAnnouncementTag("Bybit will delist ABC and DEF", "These spot trading pairs will no longer be available.", new Set(["ABC", "DEF"]));
  assert.equal(spot.category, "delisting");
  assert.equal(spot.subcategory, "spot_delisting");
  const futures = planAnnouncementTag(
    "Bybit Futures Will Delist ABC Perpetual Contracts",
    "The mark price uses the spot index.",
    new Set(["ABC"]),
  );
  assert.equal(futures.subcategory, "futures_delisting");
});

test("bybit alpha settlement lists and a glued chain ticker are not assets", () => {
  const book = new Set(["SOL", "PEPE", "BERA", "HBAR", "TIA"]);
  const alpha = planAnnouncementTag(
    "Bybit Alpha will delist several tokens",
    "Settlement currencies: USDT, USDC, SOL. The memecoin (SOL) is not Solana. (PEPE) is delisted.",
    book,
  );
  assert.equal(alpha.tokens.some((hit) => hit.canonical === "SOL"), false);
  assert.equal(alpha.tokens.some((hit) => hit.canonical === "PEPE"), true);
  const network = planAnnouncementTag(
    "Bybit to End Token Deposits and Withdrawals via Select Networks",
    "Assets on Berachain(BERA) and Hedera Network (HBAR) pause. (TIA) on that network is paused.",
    book,
  );
  assert.equal(network.tokens.some((hit) => hit.canonical === "BERA"), false);
  assert.equal(network.tokens.some((hit) => hit.canonical === "HBAR"), false);
  assert.equal(network.tokens.find((hit) => hit.canonical === "TIA")?.matchConfidence, "medium");
});
