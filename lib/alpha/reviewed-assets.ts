/** Reviewed production identity/label corrections, audited 2026-11-08.
 * These are contract-scoped metadata, not exported batch fixtures or image assets.
 * UCIDs/contracts were checked against CMC; decimals remain live on-chain readings.
 */
export type ReviewedAsset = {
  symbol: string; chain: string; address: string; ucid: number;
  name: string; faName: string; faSymbol: string;
};
const ROWS: Array<[string, string, string, number, string, string, string]> = [
  ["4", "bsc", "0x0a43fc31a73013089df59194872ecae4cae14444", 38557, "4", "فور", "فور"],
  ["4STOCK", "bsc", "0xd270d4e1ec6e6e0d28c0ecb8be966ec75997ffff", 42249, "4Stock", "فور استاک", "فور استاک"],
  ["ACU", "base", "0xc5fed7c8ccc75d8a72b601a66dffd7a489073f0b", 36492, "Acurast", "آکیورست", "ای سی یو"],
  ["ALEO", "bsc", "0x6cfffa5bfd4277a04d83307feedfe2d18d944dd2", 32193, "Aleo", "آلئو", "آلئو"],
  ["AXIS", "base", "0x5be75e3b0aff5d1a042a5363ae36acb1d6d755ea", 42525, "Axis Robotics", "آکسیس توکن", "آکسیس"],
  ["B3", "base", "0xb3b32f9f8827d4634fe7d973fa1034ec9fddb3b3", 35690, "B3 (Base)", "بی 3 (بیس)", "بی ۳"],
  ["BAY", "bsc", "0xa7bef5abd9265ab97ee43d2fc4a56e0ba25aca25", 38829, "Marina Protocol", "مارینا پروتکل", "بی ای وای"],
  ["BILL", "bsc", "0xdf24f8c21cb404b3031a450d8e049d6e39fc1fa5", 39545, "Billions Network", "بیلیونز نتورک", "بیل"],
  ["BNBHOLDER", "bsc", "0x44440f83419de123d7d411187adb9962db017d03", 38637, "BNBHOLDER", "بنبهولدر", "بی ان بی هولدر"],
  ["BREW", "bsc", "0xfa6d9b504848606eb9aec04ccc161d169b3f2159", 42025, "BREW", "برو", "برو"],
  ["BULLA", "bsc", "0x595e21b20e78674f8a64c1566a20b2b316bc3511", 36769, "BULLA", "بولا", "بولا"],
  ["CESS", "bsc", "0x0c78d4605c2972e5f989de9019de1fb00c5d3462", 36957, "CESS Network", "سس‌توکن", "سس"],
  ["CLANKER", "base", "0x1bc0c42215582d5a085795f4badbac3ff36d1bcb", 34285, "tokenbot", "توکن بات", "کلنکر"],
  ["DEBIT", "bsc", "0x66661c7229901f568f16bd1551b3ba826f83ce49", 41911, "Teller", "تلر", "دبیت"],
  ["DNA", "bsc", "0xa991f61940095aea0724ef54077223b048c5cf7b", 42524, "NeoSoul", "نئو سول", "دی ان ای"],
  ["DOYR", "bsc", "0x925c8ab7a9a8a148e87cd7f1ec7ecc3625864444", 39101, "DOYR", "دی او وای آر", "دی او وای آر"],
  ["FIGHT", "bsc", "0xb2d97c4ed2d0ef452654f5cab3da3735b5e6f3ab", 38963, "FIGHT", "فایت", "فایت"],
  ["FOLKS", "base", "0xff7f8f301f7a706e3cfd3d2275f5dc0b9ee8009b", 38864, "Folks Finance", "فولکس فایننس", "فولکز"],
  ["FROGGIE", "bsc", "0xa45f5eb48cecd034751651aeeda6271bd5df8888", 36979, "FROGGIE", "فروگی", "فروگی"],
  ["FUEL", "ethereum", "0x675b68aa4d9c2d3bb3f0397048e62e6b7192079c", 24087, "Fuel Network", "فیول نتورک", "فیول"],
  ["GAIB", "bsc", "0xc19d38925f9f645337b1d1f37baf3c0647a48e50", 38946, "GAIB", "گایب", "گایب"],
  ["GOATED", "bsc", "0x5d7909f951436d4e6974d841316057df3a622962", 38494, "GOAT Network", "گوت نتورک", "گوتد"],
  ["GSTOCK", "bsc", "0xcafdbce93477261db8250e42bdae6e66733f9e20", 42337, "Gstock", "جی استاک", "جی استاک"],
  ["IN", "bsc", "0x61fac5f038515572d6f42d4bcb6b581642753d50", 37609, "INFINIT", "اینفینیت", "آی ان"],
  ["IRYS", "bsc", "0x91152b4ef635403efbae860edd0f8c321d7c035d", 38978, "Irys", "آیریس", "آیریس"],
  ["JCT", "bsc", "0xea37a8de1de2d9d10772eeb569e28bfa5cb17707", 38909, "Janction", "جانکشن", "جی سی تی"],
  ["KGEN", "base", "0xf3d5b4c34ed623478cc5141861776e6cf7ae3a1e", 38554, "KGeN", "کی‌ جن", "کی جن"],
  ["KOMA", "bsc", "0xd5eaaac47bd1993d661bc087e15dfb079a7f3c19", 33405, "Koma Inu", "کوما", "کوما"],
  ["LOT", "bsc", "0xbfe78de7d1c51e0868501d5fa3e88e674c79acdd", 36866, "League of Traders", "لیگ اف تریدرز", "لات"],
  ["MERL", "bsc", "0xa0c56a8c0692bd10b3fa8f8ba79cf5332b7107f9", 30712, "Merlin Chain", "مرلین چین", "مرل"],
  ["MIA", "bsc", "0x7cea5b9548a4b48cf9551813ef9e73de916e41e0", 36535, "MIA", "میا", "میا"],
  ["NAORIS", "ethereum", "0x1b379a79c91a540b2bcd612b4d713f31de1b80cc", 35114, "NaoX Protocol", "نائوایکس پروتکل", "ناوریس"],
  ["OLAS", "ethereum", "0x0001a500a6b18995b03f44bb040a5ffc28e45cb0", 28458, "Autonolas", "آتونولاس", "اولاس"],
  ["PAAL", "ethereum", "0x14fee680690900ba0cccfc76ad70fd1b95d10e16", 27178, "PAAL AI", "پال ای آی", "پال"],
  ["PROMPT", "ethereum", "0x28d38df637db75533bd3f71426f3410a82041544", 36223, "Wayfinder", "وی فایندر", "پرامپ"],
  ["RECALL", "base", "0x1f16e03c1a5908818f47f6ee7bb16690b40d0671", 38669, "Recall", "ریکال", "ریکال"],
  ["ROLL", "base", "0xab6363da0c80cef3ae105bd6241e30872355d021", 39355, "RollX", "رول", "رول"],
  ["TAC", "bsc", "0xb305e6954e4e0cd021c06ec355681abc8a00dbd7", 37338, "TAC Protocol", "تاک", "تاک"],
  ["TAIKO", "ethereum", "0x10dea67478c5f8c5e2d90e5e9b26dbe60c54d800", 31525, "Taiko", "تایکو", "تایکو"],
  ["UAI", "bsc", "0x3e5d4f8aee0d9b3082d5f6da5d6e225d17ba9ea0", 38841, "UnifAI Network", "یونیفای نتورک", "یو ای آی"],
  ["VELVET", "base", "0xbf927b841994731c573bdf09ceb0c6b0aa887cdd", 37298, "Velvet", "ولوت", "ولوت"],
  ["VFY", "base", "0xa749de6c28262b7ffbc5de27dc845dd7ecd2b358", 38436, "zkVerify", "زی کی وریفای", "وی اف وای"],
  ["WILD", "ethereum", "0x2a3bff78b79a009976eea096a51a948a3dc00e34", 9674, "Wilder World", "وایلدر ورلد", "وایلد"],
  ["XAN", "bsc", "0x7427bd9542e64d1ac207a540cfce194b7390a07f", 38481, "Anoma", "آنوما", "ایکس ای ان"],
  ["ZETA", "ethereum", "0xf091867ec603a6628ed83d274e835539d82e9cc8", 21259, "ZetaChain", "زتا چین", "زتا"],
];
export const REVIEWED_ASSETS: readonly ReviewedAsset[] = ROWS.map(
  ([symbol, chain, address, ucid, name, faName, faSymbol]) => ({ symbol, chain, address, ucid, name, faName, faSymbol }),
);
export function normalizedAssetChain(chain: string): string {
  const value = chain.trim().toLowerCase();
  return ({ eth: "ethereum", "1": "ethereum", bep20: "bsc", "56": "bsc", "binance-smart-chain": "bsc", "bnb smart chain (bep20)": "bsc", "8453": "base", sol: "solana", "501": "solana",
    "sui network": "sui", tron20: "tron", trc20: "tron", "robinhood chain": "robinhood",
    "arbitrum one": "arbitrum", "polygon pos": "polygon", "avalanche c-chain": "avalanche",
  } as Record<string, string>)[value] ?? value;
}
export function assetAddressKey(address: string): string {
  // Move coin types also start with 0x; their module and type names are case-sensitive.
  return /^0x[0-9a-f]+$/i.test(address) ? address.toLowerCase() : address;
}
export function reviewedAsset(symbol: string, chain: string, address: string): ReviewedAsset | null {
  return REVIEWED_ASSETS.find(row => row.symbol === symbol.trim().toUpperCase() &&
    row.chain === normalizedAssetChain(chain) && assetAddressKey(row.address) === assetAddressKey(address.trim())) ?? null;
}
