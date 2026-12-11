// RealValue API core — shared by the long-lived Node server (server.mjs) and
// the Vercel serverless function (api/[...path].js). Zero dependencies.
//
// Who provides what, honestly:
//   CoinGecko onchain API — token prices, names, images, and which pools a
//     token trades in (DEX, pair, reported reserves, 24h volume). CoinGecko
//     has no wallet-holdings endpoint on this plan (we probed: 404), and its
//     pool reserve is a single USD total, not per-side balances.
//   Solana JSON-RPC (public mainnet, or SOLANA_RPC_URL) — the wallet's actual
//     balances, and the actual quote-side vault balance of every candidate
//     pool. That vault check is the product: it turns an aggregator's
//     liquidity claim into money we have seen on-chain.
//   lib.mjs — the exit math. RealValue's own calculation, not a CoinGecko
//     field, and labelled that way everywhere it appears.
//
// COINGECKO_API_KEY is read from the server environment only.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isSolanaAddress, normalizePool, screenPools, pickExitPool, valueToken,
  summarize, CASH_MINTS, WSOL, base58,
} from "./lib.mjs";
import { buildSample, SAMPLE_LABEL } from "./sample.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const CG_BASE = "https://pro-api.coingecko.com/api/v3";
const RPC_URL = () => process.env.SOLANA_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com";
const TOKEN_PROGRAMS = [
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", // Token-2022 (pump.fun mints live here)
];
const MAX_TOKENS_CHECKED = 40;   // by paper value; the rest is reported, not hidden
const MIN_PAPER_USD = 0.1;       // below this a holding is dust, counted separately
const POOL_CANDIDATES = 3;       // pools vault-verified per token
const CACHE_TTL_MS = 45_000;

for (const p of [join(ROOT, ".env"), join(ROOT, "..", ".env")]) {
  try { process.loadEnvFile(p); } catch { /* no .env there — fine */ }
}
const apiKey = () => process.env.COINGECKO_API_KEY?.trim() || null;
export const hasApiKey = () => Boolean(apiKey());

// ---------- CoinGecko (cached, key server-side) ----------
const cache = new Map();

// Transient socket drops are a fact of life on hosted platforms; two short
// retries turn them into a slower answer instead of an error page.
async function fetchRetry(url, opts) {
  for (let attempt = 0; ; attempt++) {
    try { return await fetch(url, opts); }
    catch (e) {
      if (attempt >= 2) throw e;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
}
async function cgJson(path, { allow404 = false } = {}) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.json;
  const key = apiKey();
  if (!key) { const e = new Error("COINGECKO_API_KEY is not set on the server."); e.code = "NO_API_KEY"; throw e; }
  const res = await fetchRetry(CG_BASE + path, {
    headers: { "x-cg-pro-api-key": key, accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 404 && allow404) return null;
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) {
    const e = new Error(`CoinGecko API error (HTTP ${res.status}) for ${path.split("?")[0]}`);
    e.code = "UPSTREAM"; e.status = res.status; throw e;
  }
  cache.set(path, { at: Date.now(), json });
  if (cache.size > 600) cache.delete(cache.keys().next().value);
  return json;
}

// ---------- Solana RPC (bounded, polite) ----------
// The public mainnet endpoint rate-limits getTokenAccountsByOwner hard, and
// a hosted demo shares its IP with strangers. So at most five RPC calls are
// in flight at once (CoinGecko calls parallelise around them) and a 429 gets
// patient backoff instead of an error page. A dedicated
// SOLANA_RPC_URL makes all of this merely belt-and-braces.
let rpcInFlight = 0;
const rpcWaiters = [];
async function rpcSlot() {
  if (rpcInFlight >= 5) await new Promise((r) => rpcWaiters.push(r));
  rpcInFlight++;
}
function rpcRelease() { rpcInFlight--; rpcWaiters.shift()?.(); }
async function rpcBatch(calls) {
  return Promise.all(calls.map(async (c) => {
    await rpcSlot();
    try { return await rpcOne(c.method, c.params); } finally { rpcRelease(); }
  }));
}
// Deliberately NOT a JSON-RPC batch: the public endpoint 429s batches of
// indexed calls that it happily serves individually (verified live).
async function rpcOne(method, params) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  for (let attempt = 0; ; attempt++) {
    const res = await fetchRetry(RPC_URL(), {
      method: "POST", headers: { "content-type": "application/json" }, body,
      signal: AbortSignal.timeout(25_000),
    });
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue;
    }
    if (!res.ok) { const e = new Error(`Solana RPC error (HTTP ${res.status}) — the public endpoint is rate-limiting; try again in a minute.`); e.code = "UPSTREAM"; throw e; }
    return res.json();
  }
}
const rpc = async (method, params) => (await rpcBatch([{ method, params }]))[0];

async function fetchHoldings(wallet) {
  const [bal, ...programs] = await rpcBatch([
    { method: "getBalance", params: [wallet] },
    ...TOKEN_PROGRAMS.map((programId) => ({
      method: "getTokenAccountsByOwner",
      params: [wallet, { programId }, { encoding: "jsonParsed" }],
    })),
  ]);
  if (bal.error) { const e = new Error(`Solana RPC: ${bal.error.message}`); e.code = "UPSTREAM"; throw e; }
  const byMint = new Map();
  let tokenAccounts = 0;
  for (const p of programs) {
    for (const acct of p.result?.value ?? []) {
      tokenAccounts++;
      const info = acct.account?.data?.parsed?.info;
      const amount = Number(info?.tokenAmount?.uiAmountString ?? info?.tokenAmount?.uiAmount);
      if (!info?.mint || !(amount > 0)) continue;
      const cur = byMint.get(info.mint) ?? { mint: info.mint, balance: 0, decimals: info.tokenAmount.decimals };
      cur.balance += amount;
      byMint.set(info.mint, cur);
    }
  }
  // Wrapped SOL in a token account is SOL; fold it into the native balance
  // so the wallet does not show two SOL rows.
  const wrapped = byMint.get(WSOL)?.balance ?? 0;
  byMint.delete(WSOL);
  const solBalance = (bal.result?.value ?? 0) / 1e9 + wrapped;
  return { solBalance, holdings: [...byMint.values()], tokenAccounts, slot: bal.result?.context?.slot ?? null };
}

// Token price/name/image from CoinGecko, 30 mints per call.
async function fetchTokenInfo(mints) {
  const info = new Map();
  const chunks = [];
  for (let i = 0; i < mints.length; i += 30) chunks.push(mints.slice(i, i + 30));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(8, chunks.length) }, async () => {
    while (next < chunks.length) {
      const chunk = chunks[next++];
      const json = await cgJson(`/onchain/networks/solana/tokens/multi/${chunk.join(",")}`, { allow404: true });
      for (const t of json?.data ?? []) {
        const a = t.attributes;
        if (!a?.address) continue;
        info.set(a.address, {
          symbol: a.symbol ?? "?", name: a.name ?? a.symbol ?? "Unknown token",
          imageUrl: a.image_url && !a.image_url.includes("missing") ? a.image_url : null,
          priceUsd: Number(a.price_usd) > 0 ? Number(a.price_usd) : null,
          fdvUsd: Number(a.fdv_usd) || null,
        });
      }
    }
  }));
  return info;
}

// Some DEXes (Raydium AMM v4, Meteora DAMM v2, ...) keep vaults under a
// shared program authority, not under the pool account, so
// getTokenAccountsByOwner(pool) finds nothing — and "nothing found" must
// never be reported as "no money in the pool" (we caught exactly that false
// positive in live testing: a DAMM v2 pool with $113k of USDC in its vault).
// The vault addresses are, however, sitting in the pool's own account data.
// So: scan every 32-byte window of the pool state as a candidate pubkey, ask
// Solana which of them are token accounts, and keep the ones holding the two
// mints of the pair. DEX-agnostic, no layout tables to rot, and the balance
// still comes from the vault itself.
const vaultAddrCache = new Map(); // pool -> [{mint, address}]
async function findVaultsInPoolState(pool) {
  const hit = vaultAddrCache.get(pool.address);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.vaults;
  const ai = await rpc("getAccountInfo", [pool.address, { encoding: "base64" }]);
  const raw = ai.result?.value?.data?.[0];
  if (!raw) { vaultAddrCache.set(pool.address, { at: Date.now(), vaults: [] }); return []; }
  const data = Buffer.from(raw, "base64");
  const candidates = new Set();
  for (let i = 0; i + 32 <= data.length; i++) {
    const w = data.subarray(i, i + 32);
    if (w.every((b) => b === 0)) continue;
    const k = base58(w);
    if (k.length >= 32 && k.length <= 44) candidates.add(k);
  }
  const keys = [...candidates];
  const chunks = [];
  for (let i = 0; i < keys.length; i += 100) chunks.push(keys.slice(i, i + 100));
  const responses = await rpcBatch(chunks.map((c) => ({
    method: "getMultipleAccounts", params: [c, { encoding: "jsonParsed" }],
  })));
  const vaults = [];
  responses.forEach((r, ci) => (r.result?.value ?? []).forEach((v, j) => {
    const info = v?.data?.parsed?.info;
    if (info?.mint && info.tokenAmount) {
      vaults.push({ mint: info.mint, address: chunks[ci][j], amount: Number(info.tokenAmount.uiAmountString) });
    }
  }));
  vaultAddrCache.set(pool.address, { at: Date.now(), vaults });
  if (vaultAddrCache.size > 400) vaultAddrCache.delete(vaultAddrCache.keys().next().value);
  return vaults;
}

// Verify candidate pools: how much of the *other* token can this pool
// actually pay out right now? First the pool's own token accounts (PumpSwap,
// Orca, CLMM, DLMM, bonding curves — largest account per mint wins, because
// pools get spammed with dust airdrops), then the vault hunt above.
async function verifyPools(candidates) {
  const results = await rpcBatch(candidates.map((p) => ({
    method: "getTokenAccountsByOwner",
    params: [p.address, { mint: p.otherMint }, { encoding: "jsonParsed" }],
  })));
  return Promise.all(candidates.map(async (p, i) => {
    const amounts = (results[i].result?.value ?? [])
      .map((x) => Number(x.account?.data?.parsed?.info?.tokenAmount?.uiAmountString))
      .filter((n) => Number.isFinite(n));
    let poolMoneyAmount = amounts.length ? Math.max(...amounts) : 0;
    let vaultFound = amounts.length > 0;
    let vaultSource = vaultFound ? "pool token account" : null;
    if (!vaultFound && p.reportedReserveUsd >= 200) {
      const vaults = await findVaultsInPoolState(p).catch(() => []);
      const mine = vaults.filter((v) => v.mint === p.otherMint);
      if (mine.length) {
        poolMoneyAmount = Math.max(...mine.map((v) => v.amount));
        vaultFound = true;
        vaultSource = "vault in pool state";
      }
    }
    return {
      ...p,
      poolMoneyAmount,
      poolMoneyUsd: p.otherPriceUsd > 0 ? poolMoneyAmount * p.otherPriceUsd : 0,
      vaultFound, vaultSource,
    };
  }));
}

async function valueOneToken(holding, info) {
  const { mint, balance } = holding;
  const meta = { mint, balance, symbol: info.symbol, name: info.name, imageUrl: info.imageUrl, priceUsd: info.priceUsd };
  if (CASH_MINTS.has(mint)) return valueToken({ ...meta, pool: null });
  const paperUsd = balance * info.priceUsd;
  const json = await cgJson(`/onchain/networks/solana/tokens/${mint}/pools?page=1`, { allow404: true });
  const pools = (json?.data ?? []).map((p) => normalizePool(p, mint)).filter(Boolean);
  const { candidates, dropped } = screenPools(pools, info.priceUsd, { maxCandidates: POOL_CANDIDATES });
  const verified = candidates.length ? await verifyPools(candidates) : [];
  const pool = pickExitPool(verified, paperUsd);
  const poolStats = {
    poolsListed: pools.length,
    poolsVerified: verified.length,
    droppedPriceDeviation: dropped.priceDeviation,
    // The most flattering lie we caught, if any: reported reserve vs the
    // money actually in the vault (reported is both sides, so compare to 2x).
    biggestReportedUsd: pools.reduce((m, p) => Math.max(m, p.reportedReserveUsd ?? 0), 0) || null,
    verified: verified.map((p) => ({
      dexId: p.dexId, name: p.name, address: p.address,
      reportedReserveUsd: p.reportedReserveUsd, poolMoneyUsd: p.poolMoneyUsd, vaultFound: p.vaultFound,
    })),
  };
  return valueToken({ ...meta, pool, poolStats });
}

export async function analyzeWallet(wallet) {
  const started = Date.now();
  const { solBalance, holdings, tokenAccounts, slot } = await fetchHoldings(wallet);
  const info = await fetchTokenInfo([WSOL, ...holdings.map((h) => h.mint)]);

  const unpriced = [];
  const pricedHoldings = [];
  for (const h of holdings) {
    const i = info.get(h.mint);
    if (!i?.priceUsd) { unpriced.push(h); continue; }
    pricedHoldings.push({ ...h, info: i, paperUsd: h.balance * i.priceUsd });
  }
  pricedHoldings.sort((a, b) => b.paperUsd - a.paperUsd);
  const dust = pricedHoldings.filter((h) => h.paperUsd < MIN_PAPER_USD);
  const meaningful = pricedHoldings.filter((h) => h.paperUsd >= MIN_PAPER_USD);
  const checked = meaningful.slice(0, MAX_TOKENS_CHECKED);
  const notChecked = meaningful.slice(MAX_TOKENS_CHECKED);

  const tokens = [];
  const solInfo = info.get(WSOL);
  if (solBalance > 0 && solInfo?.priceUsd) {
    tokens.push(valueToken({
      mint: WSOL, balance: solBalance, symbol: "SOL", name: "Solana",
      imageUrl: solInfo.imageUrl, priceUsd: solInfo.priceUsd, pool: null,
    }));
  }
  // Work queue: CoinGecko + RPC per token, 6 in flight. One token failing
  // upstream must not sink the wallet — it lands in `errors`, named.
  const errors = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, checked.length) }, async () => {
    while (next < checked.length) {
      const h = checked[next++];
      try { tokens.push(await valueOneToken(h, h.info)); }
      catch (e) { errors.push({ mint: h.mint, symbol: h.info.symbol, error: e.message }); }
    }
  }));
  tokens.sort((a, b) => b.paperUsd - a.paperUsd);

  return {
    mode: "live",
    wallet,
    generatedAt: new Date().toISOString(),
    slot,
    elapsedMs: Date.now() - started,
    summary: summarize(tokens),
    tokens,
    buckets: {
      tokenAccounts,
      unpriced: { count: unpriced.length, note: "No CoinGecko price — NFTs, spam airdrops and dead mints mostly live here. Counted, never valued." },
      dust: { count: dust.length, paperUsd: dust.reduce((s, h) => s + h.paperUsd, 0), note: `Priced holdings under $${MIN_PAPER_USD.toFixed(2)}.` },
      notChecked: { count: notChecked.length, paperUsd: notChecked.reduce((s, h) => s + h.paperUsd, 0), note: `Beyond the ${MAX_TOKENS_CHECKED} largest holdings checked pool-by-pool.` },
      errors,
    },
    attribution: "Data by CoinGecko · balances and pool vaults from Solana RPC · exit values are RealValue's own calculation",
  };
}

// ---------- HTTP ----------
export function sendJson(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
}

const buckets = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const b = buckets.get(ip) ?? { tokens: 20, at: now };
  b.tokens = Math.min(20, b.tokens + ((now - b.at) / 60_000) * 20);
  b.at = now;
  if (b.tokens < 1) { buckets.set(ip, b); return true; }
  b.tokens -= 1; buckets.set(ip, b); return false;
}

// No raw CoinGecko proxy at all: the browser only ever talks to /api/value,
// so there is no allowlist to get wrong and the key has exactly one job.
export async function handleApi(req, res, url) {
  const path = url.pathname;
  if (!path.startsWith("/api/")) return false;
  if (req.method !== "GET") { sendJson(res, 405, { error: "GET only" }); return true; }
  const clientIp = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket?.remoteAddress || "?";
  if (path !== "/api/health" && rateLimited(clientIp)) {
    sendJson(res, 429, { error: "Too many requests — wait a minute and try again." });
    return true;
  }
  if (path === "/api/health") {
    sendJson(res, 200, { ok: true, hasApiKey: hasApiKey(), mode: hasApiKey() ? "live" : "demo-only", sampleLabel: SAMPLE_LABEL });
    return true;
  }
  if (path === "/api/sample") { sendJson(res, 200, buildSample()); return true; }
  if (path === "/api/value") {
    const wallet = url.searchParams.get("wallet")?.trim() ?? "";
    if (!isSolanaAddress(wallet)) {
      sendJson(res, 400, { error: "That does not look like a Solana wallet address (32–44 characters, no 0, O, I or l)." });
      return true;
    }
    if (!hasApiKey()) {
      sendJson(res, 503, { error: "Server has no COINGECKO_API_KEY configured. Add it to .env (see .env.example) or explore the labelled demo.", code: "NO_API_KEY" });
      return true;
    }
    sendJson(res, 200, await analyzeWallet(wallet));
    return true;
  }
  sendJson(res, 404, { error: "Unknown API route." });
  return true;
}

export async function handleApiSafely(req, res, url) {
  try { return await handleApi(req, res, url); }
  catch (e) {
    const status = e.code === "NO_API_KEY" ? 503 : e.code === "UPSTREAM" ? 502 : 500;
    sendJson(res, status, { error: e.message ?? "Internal error", code: e.code ?? null });
    return true;
  }
}
