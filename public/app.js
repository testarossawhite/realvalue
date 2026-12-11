// RealValue frontend — plain language first, evidence underneath.
// All exit figures come from the server (lib.mjs); the slider re-runs the
// same published formula locally so it can move without a network round trip.
"use strict";

// Public wallets found through CoinGecko pool trades and checked live before
// being listed here (see README). They keep trading, so their numbers move —
// that is the point of a live example.
const EXAMPLES = [
  { label: "Memecoin-heavy", wallet: "CuHtKrGjiDRRr7e1sx3YTBTrisrjm46MRAJG8Ej5Skpj" },
  { label: "A pool that lies", wallet: "FHpcNSe6tb2n15bAdq4BkeYWGyZKFD7yLYrH92ng7wCT" },
  { label: "Mostly cash", wallet: "EYnzxBr42eQG9uPn2bqa18mFU5ViWeXRxjtfFboYFGNL" },
];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function usd(n, { cents = false } = {}) {
  if (n == null || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs > 0 && abs < 0.01) return "$" + n.toFixed(4);
  return n.toLocaleString("en-US", {
    style: "currency", currency: "USD",
    minimumFractionDigits: cents || abs < 100 ? 2 : 0,
    maximumFractionDigits: cents || abs < 100 ? 2 : 0,
  });
}
const pct = (n, d = 1) => (n == null || !Number.isFinite(n) ? "—" : n.toFixed(d) + "%");
function amount(n) {
  if (n == null || !Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(2) + "K";
  return n.toLocaleString("en-US", { maximumFractionDigits: n < 10 ? 4 : 2 });
}
function price(n) {
  if (!n) return "—";
  if (n >= 0.01) return usd(n, { cents: true });
  return "$" + n.toPrecision(3);
}
const shortAddr = (a) => (a ? a.slice(0, 4) + "…" + a.slice(-4) : "");
// The published formula (lib.mjs exitProceeds), for the slider only.
const proceeds = (paper, poolMoney, f) =>
  paper * f > 0 && poolMoney > 0 ? (poolMoney * paper * f) / (poolMoney + paper * f) : 0;

let current = null;
let serverHasKey = false;

// ---------- examples + health ----------
$("#exampleRow").innerHTML = EXAMPLES.map((e) =>
  `<button type="button" class="example" data-wallet="${esc(e.wallet)}">
     <strong>${esc(e.label)}</strong> <span>${esc(shortAddr(e.wallet))}</span>
   </button>`).join("");

fetch("/api/health").then((r) => r.json()).then((h) => {
  serverHasKey = Boolean(h.hasApiKey);
  const pill = $("#modePill");
  pill.textContent = serverHasKey ? "live · CoinGecko + Solana" : "demo only · no API key";
  pill.className = "mode-pill " + (serverHasKey ? "live" : "demo");
  if (!serverHasKey) banner("demo", "This server has no CoinGecko API key, so live wallets are off. The labelled demo below uses fictional tokens and the real maths.");
}).catch(() => { $("#modePill").textContent = "server unreachable"; });

function banner(kind, html) {
  $("#banner").innerHTML = html ? `<div class="banner ${kind}">${html}</div>` : "";
}
function setBusy(busy) {
  document.querySelectorAll("#goBtn, #demoBtn, .example").forEach((b) => { b.disabled = busy; });
}

// ---------- fetch ----------
async function load(url, workingText) {
  setBusy(true);
  const t0 = Date.now();
  const tick = () => banner("working",
    `${esc(workingText)} <span aria-hidden="true">·</span> ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  tick();
  const timer = setInterval(tick, 100);
  try {
    const res = await fetch(url);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
    banner(data.mode === "demo" ? "demo" : "", data.mode === "demo"
      ? "Illustrative demo — fictional tokens, not a real wallet. The maths is the real maths." : "");
    current = data;
    render(data);
    $("#results").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) {
    banner("error", esc(e.message));
  } finally {
    clearInterval(timer);
    setBusy(false);
  }
}

function goWallet(wallet) {
  const w = String(wallet || "").trim();
  if (!w) { banner("error", "Paste a Solana wallet address first — or try one of the public examples."); return; }
  $("#walletInput").value = w;
  history.replaceState(null, "", "?wallet=" + encodeURIComponent(w));
  load("/api/value?wallet=" + encodeURIComponent(w),
    "Reading balances, pricing tokens, and counting the money inside each pool…");
}

$("#walletForm").addEventListener("submit", (e) => { e.preventDefault(); goWallet($("#walletInput").value); });
document.querySelectorAll(".example").forEach((b) =>
  b.addEventListener("click", () => goWallet(b.dataset.wallet)));
$("#demoBtn").addEventListener("click", () => {
  history.replaceState(null, "", location.pathname);
  load("/api/sample", "Loading the labelled demo…");
});

// ---------- render ----------
function render(d) {
  const el = $("#results");
  el.hidden = false;
  const s = d.summary;
  if (!d.tokens.length || s.paperTotalUsd <= 0) {
    el.innerHTML = `<div class="empty">
      <h3>Nothing to value here — and that's an answer too</h3>
      <p>${d.wallet ? `Wallet <span class="mono">${esc(shortAddr(d.wallet))}</span> holds` : "This wallet holds"}
      no SOL and no token CoinGecko can price${d.buckets.unpriced.count
        ? ` (there ${d.buckets.unpriced.count === 1 ? "is" : "are"} ${d.buckets.unpriced.count} unpriced token account${d.buckets.unpriced.count === 1 ? "" : "s"} — NFTs, spam airdrops or dead mints)` : ""}.
      Paper value $0, real value $0. Try one of the public examples above.</p>
      <p class="stamp">${esc(d.generatedAt)} UTC${d.slot ? " · Solana slot " + d.slot.toLocaleString() : ""}</p>
    </div>`;
    return;
  }

  const gapPriced = s.pricedPaperUsd - s.pricedExitUsd;
  const seg = (v) => Math.max(0, (v / s.paperTotalUsd) * 100);
  const cents = s.realCentsPerDollar;
  const mood = cents >= 97 ? "This wallet is basically all real money. Rare, and boring in the best way."
    : cents >= 85 ? "Mostly real — the pools can absorb most of what this wallet holds."
    : cents >= 65 ? "A serious chunk of this balance is price-tag, not money. The pools simply do not hold enough to pay it out."
    : cents >= 45 ? "Around half of this balance exists only on the screen. Selling is where the truth comes out."
    : "Most of this balance is a story a price tag tells. The money to pay it out is not in the pools.";

  const verdicts = [];
  if (s.worstGap && s.worstGap.paperUsd - s.worstGap.exitUsd >= 25 && s.worstGap.haircutPct >= 2) {
    verdicts.push(`The biggest gap is <strong>${esc(s.worstGap.symbol)}</strong>: the screen says
      <strong>${usd(s.worstGap.paperUsd)}</strong>, the pool can hand back about
      <strong>${usd(s.worstGap.exitUsd)}</strong> (${pct(s.worstGap.haircutPct, 0)} evaporates on the way out).`);
  }
  if (s.deadPaperUsd > 0.005) {
    verdicts.push(`<strong>${usd(s.deadPaperUsd)}</strong> sits in ${s.counts.noExit}
      token${s.counts.noExit === 1 ? "" : "s"} with <strong>no real exit today</strong> — priced by an
      aggregator, but no pool we could verify holds even $100 to pay a seller.`);
  }
  if (s.pricedPaperUsd > 0 && s.pricedHaircutPct >= 3) {
    const half = s.scenarios[1], all = s.scenarios[2];
    verdicts.push(`Selling <strong>half</strong> of everything that has an exit gets about
      <strong>${usd(half.proceedsUsd - s.cashUsd)}</strong> for the tokens — compare
      <strong>${usd(all.proceedsUsd - s.cashUsd)}</strong> for all of them. The second half is where
      pools run dry. Try the slider.`);
  }
  if (s.cashUsd >= 10) {
    verdicts.push(`<strong>${usd(s.cashUsd)}</strong> is SOL and stablecoins — cash for practical
      purposes, counted whole.`);
  }

  el.innerHTML = `
  <section class="answer" aria-label="The real number">
    ${d.wallet ? `<p class="who">Wallet <a href="https://solscan.io/account/${esc(d.wallet)}" rel="noopener">${esc(d.wallet)}</a></p>`
               : `<p class="who">${esc(d.label || "Demo")}</p>`}
    <p class="bigline">The screen says <span class="paper">${usd(s.paperTotalUsd)}</span>.<br>
    Selling everything today gets you about <span class="real">${usd(s.exitTotalUsd)}</span>.</p>
    <p class="cents">That is <strong>${cents.toFixed(0)} cents of real money for every paper dollar</strong>
    (${pct(s.haircutPct, 0)} gap, ${usd(s.gapUsd)} that exists only as a price tag). ${mood}</p>

    <div class="moneybar" role="img" aria-label="Cash ${usd(s.cashUsd)}, tokens you can actually sell for ${usd(s.pricedExitUsd)}, price impact gap ${usd(gapPriced)}, no-exit tokens ${usd(s.deadPaperUsd)}">
      <div class="track">
        <div class="seg-cash" style="width:${seg(s.cashUsd)}%"></div>
        <div class="seg-exit" style="width:${seg(s.pricedExitUsd)}%"></div>
        <div class="seg-gap" style="width:${seg(gapPriced)}%"></div>
        <div class="seg-dead" style="width:${seg(s.deadPaperUsd)}%"></div>
      </div>
      <div class="legend">
        <span><i class="dot" style="background:#14532d"></i>Cash <b>${usd(s.cashUsd)}</b></span>
        <span><i class="dot" style="background:#0e7a4f"></i>Actually sellable <b>${usd(s.pricedExitUsd)}</b></span>
        <span><i class="dot" style="background:#e0a08e"></i>Evaporates in the pool <b>${usd(gapPriced)}</b></span>
        <span><i class="dot" style="background:#c9c2b2"></i>No real exit <b>${usd(s.deadPaperUsd)}</b></span>
      </div>
    </div>

    <div class="piles">
      <div class="pile"><h4>Paper value</h4><div class="n">${usd(s.paperTotalUsd)}</div>
        <p>Balance × latest price, the wallet-app number.</p></div>
      <div class="pile"><h4>Real value today</h4><div class="n">${usd(s.exitTotalUsd)}</div>
        <p>Cash plus what the pools can actually pay, before fees.</p></div>
      <div class="pile ${s.deadPaperUsd > 0 ? "bad" : ""}"><h4>Stuck</h4><div class="n">${usd(s.deadPaperUsd)}</div>
        <p>${s.counts.noExit} token${s.counts.noExit === 1 ? "" : "s"} with no verified pool money behind ${s.counts.noExit === 1 ? "it" : "them"}.</p></div>
      <div class="pile"><h4>Token haircut</h4><div class="n">${s.pricedPaperUsd > 0 ? pct(s.pricedHaircutPct, 0) : "—"}</div>
        <p>On tokens that have an exit at all (${usd(s.pricedPaperUsd)} → ${usd(s.pricedExitUsd)}).</p></div>
    </div>

    <ul class="verdict">${verdicts.map((v) => `<li>${v}</li>`).join("")}</ul>
    <p class="stamp">${d.mode === "live" ? "Live" : "Demo"} · ${esc(d.generatedAt.replace("T", " ").slice(0, 19))} UTC
      ${d.slot ? "· Solana slot " + d.slot.toLocaleString() : ""} · ${esc(d.attribution)}</p>
    <div class="actions">
      <button type="button" id="copyLink">Copy share link</button>
      <button type="button" id="dlCsv">Download CSV</button>
      <button type="button" id="dlJson">Download JSON</button>
    </div>
  </section>

  ${s.pricedPaperUsd > 0 ? `
  <section class="slider-card" aria-label="What if you sell only some of it">
    <h3>“Fine — what if I only sell some of it?”</h3>
    <p>Price impact is not linear: the first slice sells near the screen price, the last slice sells
    into an empty pool. Drag and watch. Cash is kept whole; stuck tokens stay stuck.</p>
    <input type="range" id="sellSlider" min="5" max="100" step="5" value="100"
           aria-label="Percent of each sellable token to sell">
    <div class="slider-read" id="sliderRead"></div>
  </section>` : ""}

  <h3 class="section-title">Token by token</h3>
  <p class="section-sub">Sorted by paper value. “Pool money” is the other side of the best verified pool,
  read from its vault on Solana — not an aggregator's claim. Your position next to that number is the
  whole story: at 100%, you <em>are</em> the exit liquidity.</p>
  ${d.tokens.map(tokenCard).join("")}
  ${bucketsCard(d)}`;

  const slider = $("#sellSlider");
  if (slider) {
    const update = () => {
      const f = Number(slider.value) / 100;
      const tokenProceeds = d.tokens.filter((t) => t.status === "priced")
        .reduce((sum, t) => sum + proceeds(t.paperUsd, t.pool.poolMoneyUsd, f), 0);
      const paperSold = s.pricedPaperUsd * f;
      const keep = paperSold > 0 ? (tokenProceeds / paperSold) * 100 : 100;
      $("#sliderRead").innerHTML = `
        <span class="pct">${slider.value}%</span>
        <span class="gets">of each sellable token → <b>${usd(tokenProceeds)}</b>
          <span style="color:#bcd8c8">for ${usd(paperSold)} of paper</span></span>
        <span class="note">You keep ${keep >= 99.5 && keep < 100 ? keep.toFixed(1) : keep.toFixed(0)} cents per paper dollar sold at this size
          ${f < 1 ? `— and still hold the other ${100 - slider.value}% for a day when buyers show up.`
                  : "— the whole position, into today's pools, in one go."}
          Plus ${usd(s.cashUsd)} cash either way.</span>`;
    };
    slider.addEventListener("input", update);
    update();
  }
  $("#copyLink").addEventListener("click", async (e) => {
    await navigator.clipboard.writeText(location.href).catch(() => {});
    e.target.textContent = "Link copied";
    setTimeout(() => { e.target.textContent = "Copy share link"; }, 1800);
  });
  $("#dlCsv").addEventListener("click", () => download("realvalue.csv", toCsv(d), "text/csv"));
  $("#dlJson").addEventListener("click", () => download("realvalue.json", JSON.stringify(d, null, 2), "application/json"));
}

function tokenCard(t) {
  const img = t.imageUrl
    ? `<img src="${esc(t.imageUrl)}" alt="" loading="lazy" onerror="this.outerHTML='<div class=noimg>${esc((t.symbol || "?")[0])}</div>'">`
    : `<div class="noimg">${esc((t.symbol || "?")[0])}</div>`;
  let chip, bar, plain, facts = "", details = "";

  if (t.status === "cash") {
    chip = `<span class="chip cash">cash</span>`;
    bar = `<div class="tbar"><div class="keep" style="width:100%"></div></div>`;
    plain = t.symbol === "SOL"
      ? "Native SOL. The market for it is enormous next to this wallet, so it counts whole."
      : "A big dollar stablecoin. Counts whole — that is the entire point of holding it.";
  } else if (t.status === "no-exit") {
    chip = `<span class="chip dead">no real exit</span>`;
    bar = `<div class="tbar"><div class="none"></div></div>`;
    const liar = (t.poolStats?.verified || []).filter((v) => v.vaultFound && v.reportedReserveUsd > 1000)
      .sort((a, b) => b.reportedReserveUsd - a.reportedReserveUsd)[0];
    plain = `${liar ? `Its best-listed pool (${esc(liar.name || liar.dexId)}) <strong>reports
      ${usd(liar.reportedReserveUsd)} in reserves</strong> — we opened the vault: it holds
      <strong>${usd(liar.poolMoneyUsd, { cents: true })}</strong> to pay a seller. ` : ""}An aggregator still prints a price for this, but we checked
      ${t.poolStats ? `${t.poolStats.poolsListed} listed pool${t.poolStats.poolsListed === 1 ? "" : "s"}` : "its pools"}
      and no verified pool holds even $100 to pay a seller today. On the screen it is
      ${usd(t.paperUsd)}; in your hand, right now, it is a souvenir.`;
  } else {
    const p = t.pool;
    const keepPct = t.paperUsd > 0 ? (t.exitUsd / t.paperUsd) * 100 : 0;
    chip = t.haircutPct < 5 ? `<span class="chip ok">deep pool</span>`
      : t.haircutPct < 25 ? `<span class="chip warn">thin ice</span>`
      : `<span class="chip bad">you are the exit</span>`;
    bar = `<div class="tbar"><div class="keep" style="width:${keepPct}%"></div>
             <div class="lose" style="width:${100 - keepPct}%"></div></div>`;
    plain = `The best pool we could verify (${esc(p.dexLabel)}${p.name ? ", " + esc(p.name) : ""}) holds
      <strong>${usd(p.poolMoneyUsd)}</strong> of ${esc(p.otherSymbol || "the other token")} — and this
      position is <strong>${pct(t.positionVsPoolPct, t.positionVsPoolPct < 10 ? 1 : 0)}</strong> of that.
      Selling it all in one go keeps about <strong>${usd(t.exitUsd)}</strong> of the
      ${usd(t.paperUsd)} on screen. You could sell roughly <strong>${usd(t.gentleExitUsd)}</strong> worth
      before the price you get slips 10% under the screen price.
      ${p.otherIsCash ? "" : `Proceeds arrive as ${esc(p.otherSymbol || "another token")}, so there is still a second hop home.`}
      ${p.confidence !== "high" ? `(${p.kind === "bonding-curve" ? "Bonding curve — our formula is conservative here." : "Concentrated liquidity — labelled approximation, see limits below."})` : ""}`;
    facts = `<div class="facts">
      <span>Haircut <b>${pct(t.haircutPct)}</b></span>
      <span>Pool money <b>${usd(p.poolMoneyUsd)}</b>${p.poolMoneyAmount ? ` (${amount(p.poolMoneyAmount)} ${esc(p.otherSymbol || "")})` : ""} ✓ on-chain</span>
      <span>DEX <b>${esc(p.dexLabel)}</b></span>
      <span>Confidence <b>${esc(p.confidence)}</b></span>
      ${p.volume24hUsd != null ? `<span>Pool 24h volume <b>${usd(p.volume24hUsd)}</b></span>` : ""}
      <span>Sell 25% <b>${usd(t.scenarios[0].proceedsUsd)}</b> · 50% <b>${usd(t.scenarios[1].proceedsUsd)}</b> · 100% <b>${usd(t.scenarios[2].proceedsUsd)}</b></span>
      <span><a href="https://solscan.io/account/${esc(p.address)}" rel="noopener">pool on Solscan</a></span>
    </div>`;
  }
  if (t.poolStats?.verified?.length) {
    details = `<details><summary>Pools we checked (${t.poolStats.poolsVerified} vault-verified of ${t.poolStats.poolsListed} listed${t.poolStats.droppedPriceDeviation ? `, ${t.poolStats.droppedPriceDeviation} dropped for a spoofed/stale price` : ""})</summary>
      <table><tr><th>Pool</th><th>DEX</th><th>Reported reserves</th><th>Money actually in vault</th></tr>
      ${t.poolStats.verified.map((v) => `<tr><td>${esc(v.name || shortAddr(v.address))}</td><td>${esc(v.dexId)}</td>
        <td>${usd(v.reportedReserveUsd)}</td><td>${v.vaultFound ? usd(v.poolMoneyUsd) : "no vault found"}</td></tr>`).join("")}
      </table><p>Reported reserves count both sides of the pool and come from the aggregator;
      the vault column is the money side we read from Solana ourselves. When they disagree wildly,
      believe the vault.</p></details>`;
  }

  return `<article class="token">
    <div class="token-head">${img}
      <div><div class="sym">${esc(t.symbol)} ${chip}</div>
      <div class="name">${esc(t.name)} · ${amount(t.balance)} tokens · ${price(t.priceUsd)} each ·
        <a href="https://solscan.io/token/${esc(t.mint)}" rel="noopener">${esc(shortAddr(t.mint))}</a></div></div>
      <div class="amounts"><div class="real">${t.status === "no-exit" ? "$0 today" : usd(t.exitUsd)}</div>
      <div class="paper">screen says ${t.status === "cash" ? usd(t.paperUsd) : `<s>${usd(t.paperUsd)}</s>`}</div></div>
    </div>
    ${bar}<p class="plain">${plain}</p>${facts}${details}
  </article>`;
}

function bucketsCard(d) {
  const b = d.buckets;
  const rows = [];
  if (b.unpriced.count) rows.push(`<li><strong>${b.unpriced.count} unpriced token accounts</strong> — no CoinGecko price at all. NFTs, spam airdrops and dead mints mostly live here. Counted, never valued.</li>`);
  if (b.dust.count) rows.push(`<li><strong>${b.dust.count} dust holdings</strong> worth ${usd(b.dust.paperUsd)} together (under 10 cents each) — left out of the headline so rounding doesn't pretend to be insight.</li>`);
  if (b.notChecked.count) rows.push(`<li><strong>${b.notChecked.count} more priced tokens</strong> (${usd(b.notChecked.paperUsd)} paper) beyond the 40 largest we checked pool-by-pool. Not in the headline; say so if you quote it.</li>`);
  if (b.errors?.length) rows.push(`<li><strong>${b.errors.length} token(s) failed upstream</strong> and are excluded: ${b.errors.map((e) => esc(e.symbol)).join(", ")}.</li>`);
  if (!rows.length) return "";
  return `<section class="buckets"><h4>Also in this wallet, honestly</h4><ul>${rows.join("")}</ul></section>`;
}

function toCsv(d) {
  const head = ["symbol", "name", "mint", "status", "balance", "price_usd", "paper_usd", "exit_usd",
    "haircut_pct", "pool_dex", "pool_name", "pool_address", "pool_money_usd_verified", "pool_quote",
    "position_vs_pool_pct", "confidence", "generated_at_utc"];
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = d.tokens.map((t) => [t.symbol, t.name, t.mint, t.status, t.balance, t.priceUsd,
    t.paperUsd.toFixed(2), t.exitUsd.toFixed(2), t.haircutPct.toFixed(2), t.pool?.dexLabel ?? "",
    t.pool?.name ?? "", t.pool?.address ?? "", t.pool ? t.pool.poolMoneyUsd.toFixed(2) : "",
    t.pool?.otherSymbol ?? "", t.positionVsPoolPct?.toFixed(2) ?? "", t.pool?.confidence ?? "",
    d.generatedAt].map(q).join(","));
  return [head.join(","), ...rows].join("\n") + "\n# Data by CoinGecko; exit values are RealValue's own calculation\n";
}
function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

// Deep link: ?wallet=...
const initial = new URLSearchParams(location.search).get("wallet");
if (initial) goWallet(initial);
