import { V1_1_STRATEGY_CONFIG } from "./config.js";
import { runBacktest } from "./engine.js";
import type { OHLCV, StrategyConfig } from "./types.js";
import fs from "node:fs";

const BT_CONFIG = {
  commissionRate: 0.0005,
  slippage: 0.0002,
  riskPerTrade: 0.01,
  maxLeverage: 3,
  initialEquity: 10000,
};

const SUB_PERIODS = [
  { label: "2024-Q1", start: "2024-01-01", end: "2024-03-31" },
  { label: "2024-Q2", start: "2024-04-01", end: "2024-06-30" },
  { label: "2024-Q3-Q4", start: "2024-07-01", end: "2024-12-31" },
  { label: "2025-H1", start: "2025-01-01", end: "2025-06-30" },
  { label: "2025-Q3-Q4", start: "2025-07-01", end: "2025-12-31" },
  { label: "2026-H1", start: "2026-01-01", end: "2026-06-30" },
];

// 4h = 4 candles/day
const BATCH_STEP_HOURS = 1440;

const CANDIDATES = [
  "BNB", "XRP", "ADA", "AVAX", "LINK", "LTC", "DOT", "ATOM",
  "NEAR", "APT", "ARB", "OP", "INJ", "SUI", "TRX", "BCH",
  "FIL", "AAVE", "RUNE", "TIA",
];

async function fetchKlines(symbol: string, interval: string, startTime: number, endTime: number): Promise<OHLCV[]> {
  const fullSymbol = symbol.endsWith("USDT") ? symbol : `${symbol}USDT`;
  const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${fullSymbol}&interval=${interval}&startTime=${startTime}&endTime=${endTime}&limit=1500`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Binance HTTP ${res.status} for ${fullSymbol}`);
  const data = (await res.json()) as unknown[][];
  return data.map((k) => ({
    openTime: Number(k[0]), open: Number(k[1]), high: Number(k[2]),
    low: Number(k[3]), close: Number(k[4]), volume: Number(k[5]),
  }));
}

async function loadKlines(symbol: string, interval: string): Promise<OHLCV[]> {
  const startMs = new Date("2024-01-01").getTime();
  const endMs = Date.now();
  const all: OHLCV[] = [];
  let cursor = startMs;
  const step = BATCH_STEP_HOURS * 3_600_000;
  let batch = 0;

  while (cursor < endMs) {
    const batchEnd = Math.min(cursor + step - 1, endMs);
    try {
      const klines = await fetchKlines(symbol, interval, cursor, batchEnd);
      all.push(...klines);
      if (klines.length === 0) break;
      cursor = all[all.length - 1].openTime + 4 * 3_600_000;
    } catch (e: any) {
      process.stdout.write(`\r  ${symbol}: Error fetching batch ${batch + 1}: ${e.message}       \n`);
      break;
    }
    batch++;
    if (batch % 10 === 0) process.stdout.write(`\r  ${symbol}: ${all.length} bars (${batch} batches)`);
    await new Promise(r => setTimeout(r, 150));
  }
  process.stdout.write(`\r  ${symbol}: ${all.length} bars (${batch} batches)                \n`);

  const seen = new Set<number>();
  return all.filter(k => { if (seen.has(k.openTime)) return false; seen.add(k.openTime); return true; })
    .sort((a, b) => a.openTime - b.openTime);
}

function runSubPeriod(klines: OHLCV[], symbol: string, label: string, stratCfg: StrategyConfig): {
  label: string; bars: number; trades: number; profitFactor: number; winRate: number;
  returnPct: number; maxDrawdownPct: number; sharpe: number; totalFees: number; skipped: boolean;
} {
  const fullSymbol = symbol.endsWith("USDT") ? symbol : `${symbol}USDT`;
  const cfg = {
    symbol: fullSymbol, interval: "4h", startDate: label, endDate: label,
    initialEquity: BT_CONFIG.initialEquity, riskPerTrade: BT_CONFIG.riskPerTrade,
    maxLeverage: BT_CONFIG.maxLeverage, commissionRate: BT_CONFIG.commissionRate,
    slippage: BT_CONFIG.slippage,
  };
  const m = runBacktest(klines, stratCfg, cfg).metrics;
  return { label, bars: klines.length, trades: m.totalTrades, profitFactor: m.profitFactor,
    winRate: m.winRate, returnPct: m.totalReturnPercent, maxDrawdownPct: m.maxDrawdownPercent,
    sharpe: m.sharpeRatio, totalFees: m.totalFees, skipped: false };
}

function fmt(n: number): string { return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

interface CoinResult {
  symbol: string;
  allKlines: number;
  results: ReturnType<typeof runSubPeriod>[];
  periodsPass: number;
  periodsTotal: number;
  minPf: number;
  totalTrades: number;
  totalRetPct: number;
  verdict: string;
}

async function validateCoin(symbol: string): Promise<CoinResult> {
  process.stdout.write(`\n  ── ${symbol}USDT ──\n`);
  const allKlines = await loadKlines(symbol, "4h");

  if (allKlines.length < 500) {
    console.log(`    SKIP — insufficient data (${allKlines.length} bars)`);
    return {
      symbol, allKlines: allKlines.length, results: [], periodsPass: 0, periodsTotal: 0,
      minPf: 0, totalTrades: 0, totalRetPct: 0, verdict: "SKIP",
    };
  }

  const results: ReturnType<typeof runSubPeriod>[] = [];
  for (const sp of SUB_PERIODS) {
    const s = new Date(sp.start).getTime(), e = new Date(sp.end).getTime();
    const f = allKlines.filter(k => k.openTime >= s && k.openTime <= e);
    results.push(f.length >= 200
      ? runSubPeriod(f, symbol, sp.label, V1_1_STRATEGY_CONFIG)
      : { label: sp.label, bars: f.length, trades: 0, profitFactor: 0, winRate: 0, returnPct: 0, maxDrawdownPct: 0, sharpe: 0, totalFees: 0, skipped: true });
  }

  const avail = results.filter(r => !r.skipped);
  const periodsPass = avail.filter(r => r.profitFactor >= 1.0 && r.trades >= 20).length;
  const minPf = avail.length > 0 ? Math.min(...avail.map(r => r.profitFactor)) : 0;
  const totalTrades = avail.reduce((s, r) => s + r.trades, 0);
  const totalRetPct = avail.reduce((s, r) => s + r.returnPct, 0);

  let verdict: string;
  if (periodsPass === avail.length && avail.length >= 3 && minPf >= 1.0) {
    verdict = "PASS";
  } else if (periodsPass >= avail.length * 0.5 && minPf >= 0.85) {
    verdict = "PARTIAL";
  } else {
    verdict = "FAIL";
  }

  // Print per-period results
  for (const r of results) {
    if (r.skipped) continue;
    const pf = r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2);
    const ret = (r.returnPct >= 0 ? "+" : "") + r.returnPct.toFixed(2) + "%";
    const pass = r.profitFactor >= 1.0 && r.trades >= 20;
    console.log(`    ${r.label.padEnd(12)} Bars=${String(r.bars).padStart(5)} N=${String(r.trades).padStart(4)} PF=${pf.padStart(6)} WR=${r.winRate.toFixed(0).padStart(4)}% Ret=${ret.padStart(9)} MaxDD=${r.maxDrawdownPct.toFixed(1).padStart(6)}% ${pass ? "✅" : "❌"}`);
  }
  console.log(`    → ${verdict} (Min PF: ${minPf === Infinity ? "∞" : minPf.toFixed(2)}, Periods: ${periodsPass}/${avail.length}, Total N: ${totalTrades})`);

  return { symbol, allKlines: allKlines.length, results, periodsPass, periodsTotal: avail.length, minPf, totalTrades, totalRetPct, verdict };
}

async function main() {
  console.log("╔══════════════════════════════════════════════════════════════╗");
  console.log("║  Basket Expansion: 4h v1.1 on New Candidates               ║");
  console.log("║  Strategy: EMA20/50 + RSI14 + ATR14 + Volume              ║");
  console.log("║  Costs: 0.05% taker + 0.02% slippage (2x)                ║");
  console.log("║  Gate: PF >= 1.0 ALL periods, N >= 20                     ║");
  console.log("╚══════════════════════════════════════════════════════════════╝\n");
  console.log(`  Candidates: ${CANDIDATES.join(", ")}\n`);

  const coinResults: CoinResult[] = [];
  for (const symbol of CANDIDATES) {
    try {
      const result = await validateCoin(symbol);
      coinResults.push(result);
    } catch (e: any) {
      console.log(`    ERROR: ${e.message}`);
      coinResults.push({ symbol, allKlines: 0, results: [], periodsPass: 0, periodsTotal: 0, minPf: 0, totalTrades: 0, totalRetPct: 0, verdict: "ERROR" });
    }
  }

  // Print summary table
  console.log("\n╔════════════════════════════════════════════════════════════════════════════════╗");
  console.log("║  BASKET EXPANSION SUMMARY — v1.1 (EMA20/50+RSI14+ATR14+Volume, 4h)           ║");
  console.log("╚════════════════════════════════════════════════════════════════════════════════╝\n");
  console.log("  Symbol".padEnd(12) + "Bars".padStart(7) + "Periods".padStart(10) + "Min PF".padStart(9) + "Total N".padStart(9) + "Total Ret".padStart(10) + "Verdict".padEnd(10));
  console.log("  " + "─".repeat(75));

  const passed: string[] = [];
  const partial: string[] = [];
  const failed: string[] = [];

  for (const r of coinResults) {
    const ret = (r.totalRetPct >= 0 ? "+" : "") + r.totalRetPct.toFixed(2) + "%";
    const pf = r.minPf === Infinity ? "∞" : r.minPf.toFixed(2);
    const icon = r.verdict === "PASS" ? "✅" : r.verdict === "PARTIAL" ? "⚠️" : "❌";
    console.log(`  ${r.symbol.padEnd(10)}${String(r.allKlines).padStart(7)}${String(r.periodsPass).padStart(4)}/${String(r.periodsTotal).padStart(2)}${pf.padStart(9)}${String(r.totalTrades).padStart(9)}${ret.padStart(10)} ${icon} ${r.verdict}`);

    if (r.verdict === "PASS") passed.push(r.symbol);
    else if (r.verdict === "PARTIAL") partial.push(r.symbol);
    else failed.push(r.symbol);
  }

  console.log("\n  PASS:    " + (passed.length > 0 ? passed.join(", ") : "none"));
  console.log("  PARTIAL: " + (partial.length > 0 ? partial.join(", ") : "none"));
  console.log("  FAIL:    " + (failed.length > 0 ? failed.join(", ") : "none"));

  // Write markdown report
  const md: string[] = [];
  md.push("# Basket Expansion Report\n");
  md.push("**Strategy:** v1.1 (EMA20/50+RSI14+ATR14+Volume) | **TF:** 4h\n");
  md.push("**Costs:** 0.05% taker + 0.02% slippage (2x DOGE) | **Gate:** PF >= 1.0 ALL periods, N >= 20\n");
  md.push("| Symbol | Bars | Periods | Min PF | Total N | Total Ret | Verdict |");
  md.push("|--------|------|---------|--------|---------|-----------|---------|");
  for (const r of coinResults) {
    const ret = (r.totalRetPct >= 0 ? "+" : "") + r.totalRetPct.toFixed(2) + "%";
    const pf = r.minPf === Infinity ? "∞" : r.minPf.toFixed(2);
    md.push(`| ${r.symbol} | ${r.allKlines} | ${r.periodsPass}/${r.periodsTotal} | ${pf} | ${r.totalTrades} | ${ret} | ${r.verdict} |`);
  }
  md.push("");
  md.push(`**PASS:** ${passed.join(", ") || "none"}`);
  md.push(`**PARTIAL:** ${partial.join(", ") || "none"}`);
  md.push(`**FAIL:** ${failed.join(", ") || "none"}`);

  fs.writeFileSync("BASKET_EXPANSION.md", md.join("\n"));
  console.log("\n  Report saved to BASKET_EXPANSION.md\n");
}

main().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
