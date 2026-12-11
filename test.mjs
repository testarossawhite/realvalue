// Unit tests for the exit-value math and pool selection. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  exitProceeds, haircutPct, gentleExitUsd, normalizePool, screenPools,
  pickExitPool, valueToken, summarize, dexKind, isSolanaAddress,
  WSOL, USDC, MIN_POOL_MONEY_USD,
} from "./lib.mjs";
import { buildSample } from "./sample.mjs";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} !~= ${b}`);

// ---- constant-product math, checked against reserve-level arithmetic ----
test("exitProceeds equals x*y=k reserve math", () => {
  // Pool: 1,000,000 tokens x 500 SOL. Spot = 0.0005 SOL/token.
  // Sell 100,000 tokens: dy = 500*100000/1,100,000 = 45.4545... SOL.
  // In dollars at $60/SOL: Q = $30,000, V = 100k * 0.0005 * 60 = $3,000.
  close(exitProceeds(3000, 30000), (500 * 100000 / 1100000) * 60, 1e-9);
});

test("selling a position equal to the pool's money gets half the pool", () => {
  close(exitProceeds(10000, 10000), 5000);
  close(haircutPct(10000, 5000), 50);
});

test("proceeds can never reach the pool's money, however big the sale", () => {
  assert.ok(exitProceeds(10_000_000, 5000) < 5000);
  assert.ok(exitProceeds(10_000_000, 5000) > 4990);
});

test("tiny sale into a deep pool is nearly whole", () => {
  assert.ok(haircutPct(100, exitProceeds(100, 5_000_000)) < 0.01);
});

test("partial sales: half the position, more than half the money", () => {
  const all = exitProceeds(20000, 10000, 1);
  const half = exitProceeds(20000, 10000, 0.5);
  assert.ok(half > all / 2, "price impact is convex");
  close(half, 5000);
});

test("gentle exit is where the average price is 10% under spot", () => {
  const q = 90000, v = gentleExitUsd(q);
  close(exitProceeds(v, q) / v, 0.9);
});

test("zero and negative inputs stay zero, never NaN", () => {
  for (const [v, q] of [[0, 100], [100, 0], [-5, 100], [100, -5], [NaN, 100]]) {
    assert.equal(exitProceeds(v, q), 0);
  }
  assert.equal(haircutPct(0, 0), 0);
});

// ---- pool normalisation: the quote is the OTHER token, not assumed SOL ----
const rawPool = ({ base, quote, name, dex = "pumpswap", reserve = "50000", tokenPrice = "0.01",
  basePrice = "0.01", quotePrice = "60", address = "Pool1111111111111111111111111111111111111" }) => ({
  attributes: {
    address, name, reserve_in_usd: reserve, token_price_usd: tokenPrice,
    base_token_price_usd: basePrice, quote_token_price_usd: quotePrice,
    volume_usd: { h24: "1234" }, pool_created_at: "2026-12-01T00:00:00Z",
  },
  relationships: {
    base_token: { data: { id: `solana_${base}` } },
    quote_token: { data: { id: `solana_${quote}` } },
    dex: { data: { id: dex } },
  },
});
const MEME = "Meme111111111111111111111111111111111111111";
const WBTC = "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh";

test("non-SOL quote is identified, not assumed away", () => {
  const p = normalizePool(rawPool({ base: MEME, quote: WBTC, name: "MEME / WBTC", quotePrice: "90000" }), MEME);
  assert.equal(p.otherMint, WBTC);
  assert.equal(p.otherSymbol, "WBTC");
  assert.equal(p.otherPriceUsd, 90000);
});

test("token on the quote side of the pair still works", () => {
  const p = normalizePool(rawPool({ base: WSOL, quote: MEME, name: "SOL / MEME", basePrice: "60", quotePrice: "0.01" }), MEME);
  assert.equal(p.otherMint, WSOL);
  assert.equal(p.otherSymbol, "SOL");
  assert.equal(p.otherPriceUsd, 60);
});

test("pools that do not contain the token are rejected", () => {
  assert.equal(normalizePool(rawPool({ base: WSOL, quote: USDC, name: "SOL / USDC" }), MEME), null);
});

// ---- screening: dust and spoofed prices ----
test("pool quoting 10x the token price is dropped and counted", () => {
  const good = normalizePool(rawPool({ base: MEME, quote: WSOL, name: "MEME / SOL" }), MEME);
  const fake = normalizePool(rawPool({ base: MEME, quote: WSOL, name: "MEME / SOL", tokenPrice: "0.10",
    reserve: "9000000", address: "FakePool111111111111111111111111111111111" }), MEME);
  const { candidates, dropped } = screenPools([fake, good], 0.01);
  assert.equal(dropped.priceDeviation, 1);
  assert.deepEqual(candidates.map((c) => c.address), [good.address]);
});

test("candidates are richest-first and capped", () => {
  const mk = (r, i) => normalizePool(rawPool({ base: MEME, quote: WSOL, name: "MEME / SOL",
    reserve: String(r), address: `Pool${i}`.padEnd(40, "1") }), MEME);
  const { candidates } = screenPools([mk(10, 1), mk(999, 2), mk(500, 3), mk(700, 4), mk(100, 5)], 0.01, { maxCandidates: 3 });
  assert.deepEqual(candidates.map((c) => c.reportedReserveUsd), [999, 700, 500]);
});

// ---- exit selection on verified money ----
const verified = (poolMoneyUsd, otherMint = WSOL, dexId = "pumpswap") => ({
  address: "P".padEnd(40, "1"), name: "MEME / SOL", dexId, otherMint, otherSymbol: "SOL",
  poolMoneyUsd, poolMoneyAmount: null, reportedReserveUsd: poolMoneyUsd * 2, volume24hUsd: 0,
});

test("dust pools are not an exit", () => {
  assert.equal(pickExitPool([verified(MIN_POOL_MONEY_USD - 1), verified(4)], 5000), null);
});

test("verified money beats reported reserve", () => {
  // A pool reporting millions with $200 in the vault loses to an honest $20k.
  const liar = { ...verified(200), reportedReserveUsd: 1_800_000_000 };
  const honest = verified(20000);
  assert.equal(pickExitPool([liar, honest], 5000), honest);
});

test("dex kinds: DLMM/CLMM are concentrated, unknown stays cautious", () => {
  assert.equal(dexKind("meteora"), "concentrated");
  assert.equal(dexKind("raydium-clmm"), "concentrated");
  assert.equal(dexKind("pumpswap"), "constant-product");
  assert.equal(dexKind("pump-fun"), "bonding-curve");
  assert.equal(dexKind("some-new-dex"), "other");
});

// ---- token + wallet answers ----
test("cash keeps its value; dead token is carried separately", () => {
  const sol = valueToken({ mint: WSOL, symbol: "SOL", name: "Solana", balance: 10, priceUsd: 60, pool: null });
  const dead = valueToken({ mint: MEME, symbol: "GHOST", name: "Ghost", balance: 1e6, priceUsd: 0.002, pool: null });
  assert.equal(sol.status, "cash"); assert.equal(sol.exitUsd, 600);
  assert.equal(dead.status, "no-exit"); assert.equal(dead.exitUsd, 0); assert.equal(dead.paperUsd, 2000);
  const s = summarize([sol, dead]);
  assert.equal(s.paperTotalUsd, 2600);
  assert.equal(s.exitTotalUsd, 600);
  assert.equal(s.deadPaperUsd, 2000);
  close(s.realCentsPerDollar, 600 / 2600 * 100);
});

test("priced token: scenarios, position vs pool, confidence", () => {
  const t = valueToken({ mint: MEME, symbol: "MEME", name: "Meme", balance: 1e6, priceUsd: 0.01,
    pool: verified(10000, WSOL, "meteora") });
  assert.equal(t.paperUsd, 10000);
  assert.equal(t.exitUsd, 5000);
  assert.equal(t.positionVsPoolPct, 100);
  assert.equal(t.pool.confidence, "medium"); // DLMM approximation, labelled
  assert.deepEqual(t.scenarios.map((s) => s.fraction), [0.25, 0.5, 1]);
  assert.ok(t.scenarios[0].haircutPct < t.scenarios[2].haircutPct);
});

test("wallet scenarios keep cash whole and exclude dead tokens", () => {
  const tokens = [
    valueToken({ mint: USDC, symbol: "USDC", name: "USD Coin", balance: 1000, priceUsd: 1, pool: null }),
    valueToken({ mint: MEME, symbol: "MEME", name: "Meme", balance: 1e6, priceUsd: 0.01, pool: verified(10000) }),
    valueToken({ mint: "Dead111111111111111111111111111111111111111", symbol: "D", name: "D", balance: 5e6, priceUsd: 0.001, pool: null }),
  ];
  const s = summarize(tokens);
  assert.equal(s.scenarios[2].proceedsUsd, 1000 + 5000);
  assert.equal(s.worstGap.symbol, "MEME");
  assert.equal(s.counts.noExit, 1);
});

test("empty wallet summarises without NaN", () => {
  const s = summarize([]);
  assert.equal(s.paperTotalUsd, 0);
  assert.equal(s.realCentsPerDollar, null);
  assert.equal(s.worstGap, null);
});

test("demo sample is labelled and internally consistent", () => {
  const d = buildSample();
  assert.equal(d.mode, "demo");
  assert.match(d.label, /fictional/i);
  close(d.summary.paperTotalUsd, d.tokens.reduce((s, t) => s + t.paperUsd, 0), 1e-6);
  assert.ok(d.summary.exitTotalUsd < d.summary.paperTotalUsd);
});

test("address validation", () => {
  assert.ok(isSolanaAddress(WSOL));
  assert.ok(!isSolanaAddress("0x1234"));
  assert.ok(!isSolanaAddress(""));
  assert.ok(!isSolanaAddress("O".repeat(40))); // O is not base58
});

import { base58 } from "./lib.mjs";
test("base58 matches known Solana pubkeys", () => {
  // 32 zero bytes is the System Program; wSOL mint bytes round-trip via a
  // known vector (the Token program id decoded by hand is overkill — the
  // zero and leading-zero cases are where base58 implementations break).
  assert.equal(base58(Buffer.alloc(32)), "11111111111111111111111111111111");
  assert.equal(base58(Buffer.from([0, 0, 1])), "112");
  assert.equal(base58(Buffer.from("hello world")), "StV1DL6CwTryKyV");
});
