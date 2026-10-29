/** Editable keyword rules for announcement classification and Persian token names.

A rule matches when every phrase in `all` is present and, if `any` is set, at least
one phrase in `any` is present. The first matching rule wins. Latin matching is
case-insensitive. Persian is matched after optional ZWNJ characters are removed.
*/

export type AnnouncementCategory = "delisting" | "rebrand" | "market_change" | "listing" | "other";

export type AnnouncementRule = {
  category: Exclude<AnnouncementCategory, "other">;
  subcategory: string;
  all?: string[];
  any: string[];
};

export const RULES: AnnouncementRule[] = [
  {
    category: "delisting",
    subcategory: "futures_delisting",
    all: ["delist"],
    any: ["futures", "perpetual", "usdⓢ-m", "فیوچرز", "قرارداد دائمی"],
  },
  {
    category: "delisting",
    subcategory: "futures_delisting",
    all: ["حذف"],
    any: ["فیوچرز", "قرارداد دائمی", "پرپچوال"],
  },
  {
    category: "delisting",
    subcategory: "spot_delisting",
    all: ["delist"],
    any: ["spot"],
  },
  {
    category: "delisting",
    subcategory: "spot_delisting",
    all: ["حذف"],
    any: ["اسپات"],
  },
  {
    category: "market_change",
    subcategory: "pair_removal",
    any: [
      "removal of spot trading pairs",
      "removal of margin trading pairs",
      "removal of spot pairs",
      "removal of margin pairs",
      "remove spot trading pairs",
      "remove margin trading pairs",
      "spot trading pairs will be removed",
      "margin trading pairs will be removed",
    ],
  },
  {
    category: "delisting",
    subcategory: "delisting",
    any: [
      "delist",
      "delisting",
      "removal of spot trading",
      "will remove the spot",
      "will remove",
      "notice of removal",
      "removal of margin",
      "حذف",
      "دی‌لیست",
      "دلیست",
      "از فهرست حذف",
    ],
  },
  {
    category: "rebrand",
    subcategory: "rename",
    any: ["rebrand", "ticker change", "will be renamed", "renamed to", "تغییر نام", "تغییر نماد", "تغییر تیکر"],
  },
  {
    category: "rebrand",
    subcategory: "token_swap",
    any: [
      "token swap",
      "token merge",
      "token merger",
      "merger into",
      "merge into",
      "merged into",
      "token migration",
      "contract swap",
      "smart contract swap",
      "redenominat",
      "mainnet swap",
      "conversion of",
      "سواپ توکن",
      "تبدیل توکن",
      "مهاجرت توکن",
      "تعویض توکن",
      "تغییر قرارداد",
    ],
  },
  {
    category: "market_change",
    subcategory: "monitoring_tag",
    any: [
      "monitoring tag",
      "seed tag",
      "special treatment",
      "risk tag",
      "st tag",
      "innovation zone",
      "برچسب نظارتی",
      "برچسب ریسک",
      "منطقه نظارت",
    ],
  },
  {
    category: "market_change",
    subcategory: "leverage",
    any: ["leverage", "margin tier", "risk limit", "max leverage", "اهرم", "حد ریسک", "ضریب اهرم", "طبقه مارجین"],
  },
  {
    category: "market_change",
    subcategory: "wallet_maintenance",
    any: ["wallet maintenance"],
  },
  {
    category: "market_change",
    subcategory: "network_upgrade",
    any: ["network upgrade", "network maintenance"],
  },
  {
    category: "market_change",
    subcategory: "hard_fork",
    any: ["hard fork"],
  },
  {
    category: "market_change",
    subcategory: "deposit_withdrawal",
    any: [
      "suspend deposit",
      "suspend withdrawal",
      "deposits suspended",
      "withdrawals suspended",
      "deposit and withdrawal",
      "deposits and withdrawals",
      "توقف واریز",
      "توقف برداشت",
      "تعلیق واریز",
      "تعلیق برداشت",
      "واریز و برداشت",
    ],
  },
  {
    category: "market_change",
    subcategory: "trading_halt",
    any: [
      "trading halt",
      "halt trading",
      "suspend trading",
      "trading suspended",
      "trading suspension",
      "trading will be suspended",
      "توقف معاملات",
      "تعلیق معاملات",
      "توقف معامله",
      "تعلیق معامله",
    ],
  },
  {
    category: "market_change",
    subcategory: "contract_parameter",
    any: [
      "tick size",
      "funding rate",
      "quantity precision",
      "contract parameter",
      "funding interval",
      "ضریب ریسک",
      "نرخ تامین مالی",
    ],
  },
];

/** Titles that teach a concept rather than announce a market change. */
export const EDUCATIONAL_TITLE = /چیست|چگونه|آموزش|\bwhat is\b|\bhow to\b|\bbeginner'?s guide\b/i;

/** Guides and checklists stay out of the feed even when they use حذف or اهرم. */
export const LESSON_TITLE = /استراتژی|چک[\s\u200c-]*لیست|راهنمای|\bchecklist\b|\bstrategy guide\b/i;

/** New listings are outside this feed, even when the body mentions leverage. */
export const LISTING_TITLE = /\bwill launch\b|\blaunching\b|\bwill list\b|\bnewly listed\b|\bnew listing\b/i;

/** A title with one of these is an announcement even if it also reads like a guide. */
export const STRONG_TITLE = /delist|حذف|دی[\u200c-]?لیست|توقف معاملات|تعلیق معاملات|suspend(?:ed)? trading/i;

export const PERSIAN_TOKEN_NAMES: { name: string; canonical: string }[] = [
  { name: "بیت‌کوین", canonical: "BTC" },
  { name: "بیتکوین", canonical: "BTC" },
  { name: "اتریوم", canonical: "ETH" },
  { name: "تتر", canonical: "USDT" },
  { name: "ریپل", canonical: "XRP" },
  { name: "سولانا", canonical: "SOL" },
  { name: "دوج‌کوین", canonical: "DOGE" },
  { name: "دوج کوین", canonical: "DOGE" },
  { name: "شیبا", canonical: "SHIB" },
  { name: "ترون", canonical: "TRX" },
  { name: "کاردانو", canonical: "ADA" },
  { name: "آوالانچ", canonical: "AVAX" },
  { name: "لایت‌کوین", canonical: "LTC" },
  { name: "پولکادات", canonical: "DOT" },
  { name: "چین‌لینک", canonical: "LINK" },
  { name: "تون‌کوین", canonical: "TON" },
  { name: "پالیگان", canonical: "POL" },
  { name: "بایننس کوین", canonical: "BNB" },
];
