// RealValue — pure exit-value math and pool selection. No I/O here, so every
// rule below is unit-tested in test.mjs.
//
// THE MODEL, in one paragraph:
// A wallet app shows balance x spot price ("paper value"). That price is the
// price of the *next tiny trade*, not the price of your whole position. The
// money you can actually take out of a pool is bounded by the money sitting
// on the other side of that pool. RealValue finds a token's pools with
// CoinGecko, then verifies the quote-side vault balance directly on Solana
// (aggregator liquidity figures include dust pools and, occasionally,
// pools whose reported reserves are wildly wrong — a vault balance cannot
// lie). If the verified money side is Q dollars and your position is worth
// V dollars at spot, selling into a constant-product pool returns
//
//     proceeds = Q * V / (Q + V)
//
// That formula is exact (before fees) for constant-product AMMs when Q is
// the real quote reserve and V is valued at that pool's spot price. For
// concentrated-liquidity pools (CLMM/DLMM/Whirlpool) and bonding curves it
// is an approximation, and the UI labels it as one: concentrated liquidity
// usually pays a small sale slightly better and a huge sale abruptly worse
// once the active range is exhausted; bonding curves use virtual reserves,
// so this model is conservative there. In every case Q is a hard ceiling —
// no sale into that pool can extract more money than the pool holds.

export const WSOL = "So11111111111111111111111111111111111111112";
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

// Treated as cash: native SOL and the two big dollar stablecoins. Their
// Solana markets are orders of magnitude deeper than a consumer wallet, so
// modelling a haircut for them would be false precision. The methodology
// says this out loud, including that it stops being true for whale sizes.
export const CASH_MINTS = new Map([
  [WSOL, { symbol: "SOL", name: "Solana", kind: "native" }],
  [USDC, { symbol: "USDC", name: "USD Coin", kind: "stable" }],
  [USDT, { symbol: "USDT", name: "Tether", kind: "stable" }],
]);

// A pool whose verified money side is under this is not an exit, it is a
// puddle. Tokens with no pool above it are reported as "no real exit"
// instead of being valued through a $4 dust pool.
export const MIN_POOL_MONEY_USD = 100;

// A pool quoting the token more than this far from CoinGecko's token price
// is stale, spoofed, or a different animal. It is excluded from exit
// selection (and counted, so the exclusion is visible).
export const MAX_POOL_PRICE_DEVIATION = 0.5;

export function isSolanaAddress(s) {
  return typeof s === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
}

// Constant-product proceeds for selling `fraction` of a position worth
// `paperUsd` at spot into a pool holding `poolMoneyUsd` on the money side.
export function exitProceeds(paperUsd, poolMoneyUsd, fraction = 1) {
  const v = paperUsd * fraction;
  if (!(v > 0) || !(poolMoneyUsd > 0)) return 0;
  return (poolMoneyUsd * v) / (poolMoneyUsd + v);
}

export function haircutPct(paperUsd, proceedsUsd) {
  if (!(paperUsd > 0)) return 0;
  return Math.max(0, (1 - proceedsUsd / paperUsd) * 100);
}

// How much of the position you can sell before the average price you get
// drops 10% below spot — the consumer version of "depth". Solving
// Q/(Q+v) = 0.9 gives v = Q/9 dollars at spot.
export function gentleExitUsd(poolMoneyUsd) {
  return poolMoneyUsd > 0 ? poolMoneyUsd / 9 : 0;
}

// DEX ids as CoinGecko's onchain API reports them, grouped by how literally
// the constant-product formula applies. Unknown DEXes get the cautious
// label rather than the flattering one.
const DEX_KIND = new Map([
  ["pumpswap", "constant-product"],
  ["raydium", "constant-product"],
  ["raydium-cpmm", "constant-product"],
  ["meteora-damm", "constant-product"],
  ["meteora-damm-v2", "constant-product"],
  ["fluxbeam", "constant-product"],
  ["saber", "constant-product"],
  ["pump-fun", "bonding-curve"],
  ["moonshot", "bonding-curve"],
  ["orca", "concentrated"],
  ["raydium-clmm", "concentrated"],
  ["meteora", "concentrated"], // Meteora DLMM is reported as plain "meteora"
  ["meteora-dlmm", "concentrated"],
  ["meteora-dlmm-pro", "concentrated"],
  ["crema", "concentrated"],
]);

export function dexKind(dexId) {
  return DEX_KIND.get(String(dexId || "").toLowerCase()) ?? "other";
}

export function confidenceFor(kind) {
  if (kind === "constant-product") return "high";
  if (kind === "concentrated" || kind === "bonding-curve") return "medium";
  return "low";
}

export function dexLabel(dexId) {
  const pretty = {
    pumpswap: "PumpSwap", "pump-fun": "pump.fun curve", raydium: "Raydium",
    "raydium-clmm": "Raydium CLMM", "raydium-cpmm": "Raydium CPMM",
    orca: "Orca", meteora: "Meteora DLMM", "meteora-dlmm": "Meteora DLMM",
    "meteora-dlmm-pro": "Meteora DLMM", "meteora-damm": "Meteora DAMM",
    "meteora-damm-v2": "Meteora DAMM v2", moonshot: "Moonshot",
  };
  return pretty[String(dexId || "").toLowerCase()] ?? String(dexId || "unknown DEX");
}

// Normalise one CoinGecko onchain pool object for the token we asked about.
// The token can sit on either side of the pair, and the "quote" we care
// about is simply *the other token* — assuming SOL is how people get fooled
// by pools paired against something else entirely.
export function normalizePool(raw, mint) {
  const a = raw?.attributes;
  const rel = raw?.relationships;
  if (!a?.address || !rel) return null;
  const strip = (id) => String(id || "").replace(/^solana_/, "");
  const base = strip(rel.base_token?.data?.id);
  const quote = strip(rel.quote_token?.data?.id);
  if (base !== mint && quote !== mint) return null;
  const otherMint = base === mint ? quote : base;
  if (!otherMint || otherMint === mint) return null;
  const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : null; };
  return {
    address: a.address,
    name: a.name ?? null,
    dexId: rel.dex?.data?.id ?? "unknown",
    otherMint,
    // Pool names read "BASE / QUOTE"; take the side that is not our token.
    otherSymbol: (() => { const parts = String(a.name || "").split("/").map((x) => x.trim());
      return parts.length === 2 ? (base === mint ? parts[1] : parts[0]) : null; })(),
    // CoinGecko's reported total reserve and the token's price in this pool.
    reportedReserveUsd: num(a.reserve_in_usd),
    poolTokenPriceUsd: num(a.token_price_usd) ??
      (base === mint ? num(a.base_token_price_usd) : num(a.quote_token_price_usd)),
    otherPriceUsd: base === mint ? num(a.quote_token_price_usd) : num(a.base_token_price_usd),
    volume24hUsd: num(a.volume_usd?.h24),
    createdAt: a.pool_created_at ?? null,
  };
}

// Decide which pools are even worth verifying on-chain, and say why the rest
// were dropped. Candidates come back richest-first by *reported* reserve;
// the vault check in api-core decides what is real.
export function screenPools(pools, tokenPriceUsd, { maxCandidates = 6 } = {}) {
  const dropped = { priceDeviation: 0, noReportedReserve: 0, duplicate: 0 };
  const seen = new Set();
  const kept = [];
  for (const p of pools) {
    if (!p) continue;
    if (seen.has(p.address)) { dropped.duplicate++; continue; }
    seen.add(p.address);
    if (!(p.reportedReserveUsd > 0)) { dropped.noReportedReserve++; continue; }
    if (tokenPriceUsd > 0 && p.poolTokenPriceUsd > 0) {
      const dev = Math.abs(p.poolTokenPriceUsd / tokenPriceUsd - 1);
      if (dev > MAX_POOL_PRICE_DEVIATION) { dropped.priceDeviation++; continue; }
    }
    kept.push(p);
  }
  kept.sort((a, b) => b.reportedReserveUsd - a.reportedReserveUsd);
  return { candidates: kept.slice(0, maxCandidates), dropped, screened: pools.length };
}

// Pick the exit pool for THIS position size from vault-verified pools.
// "Biggest pool" is the wrong question when quotes differ; the right one is
// "which verified pool hands back the most dollars for a position this
// size". Cash-quoted pools win ties, because proceeds in some other token
// still need a second hop we do not model.
export function pickExitPool(verifiedPools, paperUsd) {
  const usable = verifiedPools.filter((p) => p.poolMoneyUsd >= MIN_POOL_MONEY_USD);
  if (usable.length === 0) return null;
  return usable
    .map((p) => ({ p, proceeds: exitProceeds(paperUsd, p.poolMoneyUsd) }))
    .sort((a, b) =>
      b.proceeds - a.proceeds ||
      Number(CASH_MINTS.has(b.p.otherMint)) - Number(CASH_MINTS.has(a.p.otherMint)))[0].p;
}

// One token's full answer. `pool` is the verified exit pool or null.
export function valueToken({ mint, symbol, name, imageUrl, balance, priceUsd, pool, poolStats }) {
  const paperUsd = balance * priceUsd;
  const base = { mint, symbol, name, imageUrl: imageUrl ?? null, balance, priceUsd, paperUsd, poolStats: poolStats ?? null };
  if (CASH_MINTS.has(mint)) {
    return { ...base, status: "cash", exitUsd: paperUsd, haircutPct: 0, pool: null, scenarios: null };
  }
  if (!pool) {
    // Priced by an aggregator, but no pool with real verified money in it.
    // Calling this $0 in the headline would be as dishonest as calling it
    // paper value, so it is carried separately all the way to the UI.
    return { ...base, status: "no-exit", exitUsd: 0, haircutPct: 100, pool: null, scenarios: null };
  }
  const kind = dexKind(pool.dexId);
  const exitUsd = exitProceeds(paperUsd, pool.poolMoneyUsd);
  const scenario = (f) => ({
    fraction: f,
    paperUsd: paperUsd * f,
    proceedsUsd: exitProceeds(paperUsd, pool.poolMoneyUsd, f),
    haircutPct: haircutPct(paperUsd * f, exitProceeds(paperUsd, pool.poolMoneyUsd, f)),
  });
  return {
    ...base,
    status: "priced",
    exitUsd,
    haircutPct: haircutPct(paperUsd, exitUsd),
    // Your position as a share of the money in the pool — the single number
    // that explains the haircut. 100% means you ARE the exit liquidity.
    positionVsPoolPct: (paperUsd / pool.poolMoneyUsd) * 100,
    gentleExitUsd: Math.min(paperUsd, gentleExitUsd(pool.poolMoneyUsd)),
    scenarios: [scenario(0.25), scenario(0.5), scenario(1)],
    pool: {
      address: pool.address, name: pool.name, dexId: pool.dexId,
      dexLabel: dexLabel(pool.dexId), kind, confidence: confidenceFor(kind),
      otherMint: pool.otherMint, otherSymbol: pool.otherSymbol ?? null,
      otherIsCash: CASH_MINTS.has(pool.otherMint),
      poolMoneyUsd: pool.poolMoneyUsd,
      poolMoneyAmount: pool.poolMoneyAmount ?? null,
      reportedReserveUsd: pool.reportedReserveUsd,
      volume24hUsd: pool.volume24hUsd,
      verifiedOnChain: true,
    },
  };
}

// Wallet totals. Three piles, never blended: cash, tokens with a verified
// exit, and paper-only tokens. The headline haircut is computed on the
// money that has an exit at all, and the paper-only pile is stated next to
// it — folding dead tokens into one percentage would hide both facts.
export function summarize(tokens) {
  const sum = (xs, f) => xs.reduce((s, x) => s + f(x), 0);
  const cash = tokens.filter((t) => t.status === "cash");
  const priced = tokens.filter((t) => t.status === "priced");
  const dead = tokens.filter((t) => t.status === "no-exit");
  const cashUsd = sum(cash, (t) => t.paperUsd);
  const pricedPaper = sum(priced, (t) => t.paperUsd);
  const pricedExit = sum(priced, (t) => t.exitUsd);
  const deadPaper = sum(dead, (t) => t.paperUsd);
  const paperTotal = cashUsd + pricedPaper + deadPaper;
  const exitTotal = cashUsd + pricedExit;
  const scenarioTotal = (f) => cashUsd + sum(priced, (t) =>
    t.scenarios.find((s) => s.fraction === f).proceedsUsd);
  const worst = [...priced].sort((a, b) => (b.paperUsd - b.exitUsd) - (a.paperUsd - a.exitUsd))[0] ?? null;
  return {
    paperTotalUsd: paperTotal,
    exitTotalUsd: exitTotal,
    gapUsd: paperTotal - exitTotal,
    // Of every dollar the wallet app shows, how many cents are real today?
    realCentsPerDollar: paperTotal > 0 ? (exitTotal / paperTotal) * 100 : null,
    haircutPct: haircutPct(paperTotal, exitTotal),
    cashUsd, pricedPaperUsd: pricedPaper, pricedExitUsd: pricedExit,
    pricedHaircutPct: haircutPct(pricedPaper, pricedExit),
    deadPaperUsd: deadPaper,
    counts: { cash: cash.length, priced: priced.length, noExit: dead.length },
    // "Sell a quarter / half of everything that has an exit" — cash kept
    // whole, dead tokens still excluded, remainder not counted as money.
    scenarios: [0.25, 0.5, 1].map((f) => ({
      fraction: f,
      proceedsUsd: scenarioTotal(f),
      paperSoldUsd: cashUsd + pricedPaper * f,
    })),
    worstGap: worst && worst.paperUsd - worst.exitUsd > 0.005
      ? { symbol: worst.symbol, mint: worst.mint, paperUsd: worst.paperUsd, exitUsd: worst.exitUsd, haircutPct: worst.haircutPct }
      : null,
  };
}

// Base58 (Bitcoin alphabet), for turning 32-byte windows of a pool's account
// data into candidate pubkeys when hunting for its vaults. Zero dependencies
// means writing the twenty lines instead of importing them.
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58(buf) {
  let n = 0n;
  for (const b of buf) n = n * 256n + BigInt(b);
  let s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = "1" + s; else break; }
  return s;
}
