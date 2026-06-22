import { V1_1_STRATEGY_CONFIG } from "./config.js";
import { runBacktest } from "./engine.js";
import type { OHLCV, StrategyConfig } from "./types.js";
import fs from "node:fs";

const DOGE_15M_CONFIG = {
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

async function fetchBatch(symbol: string, interval: string, startTime: number, endTime: number): Promise<OHLCV[]> {
  const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${startTime}&endTime=${endTime}&limit=1500`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
  const data = (await res.json()) as unknown[][];
  return data.map((k) => ({
    openTime: Number(k[0]), open: Number(k[1]), high: Number(k[2]),
    low: Number(k[3]), close: Number(k[4]), volume: Number(k[5]),
  }));
}

async function loadAllKlines(symbol: string, interval: string, startMs: number, endMs: number): Promise<OHLCV[]> {
  const all: OHLCV[] = [];
  let cursor = startMs;
  const step = 1440 * 60_000;
  let batch = 0;

  while (cursor < endMs) {
    const batchEnd = Math.min(cursor + step - 1, endMs);
    process.stdout.write(`\r  Batch ${++batch}... ${all.length} bars`);
    const klines = await fetchBatch(symbol, interval, cursor, batchEnd);
    all.push(...klines);
    if (klines.length === 0) break;
    cursor = all[all.length - 1].openTime + 60_000 * 15;
    await new Promise(r => setTimeout(r, 250));
  }
  process.stdout.write(`\r  Fetched ${all.length} bars (${batch} batches).     \n`);

  const seen = new Set<number>();
  return all.filter(k => { if (seen.has(k.openTime)) return false; seen.add(k.openTime); return true; }).sort((a, b) => a.openTime - b.openTime);
}

function runSubPeriod(klines: OHLCV[], label: string, stratCfg: StrategyConfig): {
  label: string; bars: number; trades: number; profitFactor: number; winRate: number;
  returnPct: number; maxDrawdownPct: number; sharpe: number; totalFees: number; skipped: boolean;
} {
  const cfg = {
    symbol: "DOGEUSDT", interval: "15m", startDate: label, endDate: label,
    initialEquity: DOGE_15M_CONFIG.initialEquity, riskPerTrade: DOGE_15M_CONFIG.riskPerTrade,
    maxLeverage: DOGE_15M_CONFIG.maxLeverage, commissionRate: DOGE_15M_CONFIG.commissionRate,
    slippage: DOGE_15M_CONFIG.slippage,
  };
  const m = runBacktest(klines, stratCfg, cfg).metrics;
  return { label, bars: klines.length, trades: m.totalTrades, profitFactor: m.profitFactor, winRate: m.winRate, returnPct: m.totalReturnPercent, maxDrawdownPct: m.maxDrawdownPercent, sharpe: m.sharpeRatio, totalFees: m.totalFees, skipped: false };
}

function fmt(n: number): string { return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

function printResults(results: ReturnType<typeof runSubPeriod>[], verdict: string) {
  console.log("\n╔══════════════════════════════════════════════════════════════════════════════════════╗");
  console.log("║  DOGE/USDT 15m — v1.1 (EMA20/50+RSI14+ATR14+Volume)                              ║");
  console.log("║  Costs: 0.05% taker + 0.02% slippage (2x DOGE) | Source: Binance Futures          ║");
  console.log("╚══════════════════════════════════════════════════════════════════════════════════════╝\n");
  console.log("  Sub-Period".padEnd(28) + "Bars".padStart(6) + "Trades".padStart(7) + "PF".padStart(8) + "WR%".padStart(8) + "Return".padStart(10) + "MaxDD%".padStart(9) + "Sharpe".padStart(8) + "Fees".padStart(10));
  console.log("  " + "─".repeat(105));

  let minPf = Infinity, periodsPass = 0, totalFees = 0, totalTrades = 0, totalRet = 0;
  for (const r of results) {
    if (r.skipped) { console.log(`  ${r.label.padEnd(28)}SKIP`); continue; }
    const pf = r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2);
    const ret = (r.returnPct >= 0 ? "+" : "") + r.returnPct.toFixed(2) + "%";
    const pass = r.profitFactor >= 1.0 && r.trades >= 15;
    if (r.profitFactor < minPf) minPf = r.profitFactor;
    if (pass) periodsPass++;
    console.log(`  ${r.label.padEnd(28)}${String(r.bars).padStart(6)}${String(r.trades).padStart(7)}${pf.padStart(8)}${r.winRate.toFixed(1).padStart(8)}${ret.padStart(10)}${r.maxDrawdownPct.toFixed(1).padStart(9)}${r.sharpe.toFixed(2).padStart(8)}$${fmt(r.totalFees).padStart(9)}`);
    totalFees += r.totalFees; totalTrades += r.trades; totalRet += r.returnPct;
  }
  const avail = results.filter(r => !r.skipped).length;
  console.log("  " + "─".repeat(105));
  console.log(`  PASS: ${periodsPass}/${avail} | Min PF: ${minPf === Infinity ? "∞" : minPf.toFixed(2)} | Trades: ${totalTrades} | Fees: $${fmt(totalFees)} | Ret: ${totalRet >= 0 ? "+" : ""}${totalRet.toFixed(2)}%`);
  console.log(`\n  VERDICT: ${verdict}\n`);
}

async function main() {
  console.log("\n╔══════════════════════════════════════════════════════════════╗");
  console.log("║  DOGE/USDT 15m Validation                                  ║");
  console.log("╚══════════════════════════════════════════════════════════════╝\n");
  console.log("  Source: Binance Futures (DOGEUSDT) | Bar: 15m");
  console.log("  Window: 2024-01-01 → 2026-06-20\n");

  const allKlines = await loadAllKlines("DOGEUSDT", "15m", new Date("2024-01-01").getTime(), Date.now());
  console.log(`  Total: ${allKlines.length} bars | ${new Date(allKlines[0].openTime).toISOString().slice(0,10)} → ${new Date(allKlines[allKlines.length-1].openTime).toISOString().slice(0,10)}`);
  console.log(`  Price: $${Math.min(...allKlines.map(k=>k.low)).toFixed(4)} — $${Math.max(...allKlines.map(k=>k.high)).toFixed(4)}\n`);

  const results: ReturnType<typeof runSubPeriod>[] = [];
  for (const sp of SUB_PERIODS) {
    const s = new Date(sp.start).getTime(), e = new Date(sp.end).getTime();
    const f = allKlines.filter(k => k.openTime >= s && k.openTime <= e);
    results.push(f.length >= 200 ? runSubPeriod(f, sp.label, V1_1_STRATEGY_CONFIG) : { label: sp.label, bars: f.length, trades: 0, profitFactor: 0, winRate: 0, returnPct: 0, maxDrawdownPct: 0, sharpe: 0, totalFees: 0, skipped: true });
  }

  const avail = results.filter(r => !r.skipped);
  const pp = avail.filter(r => r.profitFactor >= 1.0 && r.trades >= 15).length;
  const mpf = avail.length > 0 ? Math.min(...avail.map(r => r.profitFactor)) : 0;
  const verdict = pp === avail.length && avail.length >= 3 ? "PASS" : mpf >= 0.85 && pp >= avail.length * 0.7 ? "MARGINAL" : "FAIL";

  printResults(results, verdict);

  if (verdict !== "PASS") {
    console.log("═══ PARAMETER SWEEP ═══\n");
    const attempts: Array<{ name: string; cfg: Partial<StrategyConfig> }> = [
      { name: "EMA 10/30",             cfg: { emaFast: 10, emaSlow: 30 } },
      { name: "ATR 2/4",               cfg: { atrStopMultiplier: 2, atrTakeMultiplier: 4 } },
      { name: "ATR 1/2",               cfg: { atrStopMultiplier: 1, atrTakeMultiplier: 2 } },
      { name: "RSI 40-60",             cfg: { rsiLongMin: 40, rsiLongMax: 60, rsiShortMin: 40, rsiShortMax: 60 } },
      { name: "EMA10/30+ATR2/4",       cfg: { emaFast: 10, emaSlow: 30, atrStopMultiplier: 2, atrTakeMultiplier: 4 } },
      { name: "RSI45-65+ATR2/3",       cfg: { rsiLongMin: 45, rsiLongMax: 65, rsiShortMin: 35, rsiShortMax: 55, atrStopMultiplier: 2, atrTakeMultiplier: 3 } },
      { name: "EMA8/21+ATR1.5/3",      cfg: { emaFast: 8, emaSlow: 21, atrStopMultiplier: 1.5, atrTakeMultiplier: 3 } },
      { name: "RSI45-65+ATR1.5/4",     cfg: { rsiLongMin: 45, rsiLongMax: 65, rsiShortMin: 35, rsiShortMax: 55, atrStopMultiplier: 1.5, atrTakeMultiplier: 4 } },
    ];
    let best = { name: "", mpf: -Infinity, pp: 0 };
    for (const at of attempts) {
      const cfg: StrategyConfig = { ...V1_1_STRATEGY_CONFIG, ...at.cfg };
      const ar: ReturnType<typeof runSubPeriod>[] = [];
      for (const sp of SUB_PERIODS) {
        const s = new Date(sp.start).getTime(), e = new Date(sp.end).getTime();
        const f = allKlines.filter(k => k.openTime >= s && k.openTime <= e);
        if (f.length >= 200) ar.push(runSubPeriod(f, sp.label, cfg));
      }
      const aa = ar.filter(r => !r.skipped);
      const p = aa.filter(r => r.profitFactor >= 1.0 && r.trades >= 15).length;
      const m = aa.length > 0 ? Math.min(...aa.map(r => r.profitFactor)) : 0;
      const ret = aa.reduce((s, r) => s + r.returnPct, 0);
      const trades = aa.reduce((s, r) => s + r.trades, 0);
      console.log(`  ${p===aa.length&&aa.length>=3?"✅":"❌"} ${at.name.padEnd(25)} PF_min=${(m===Infinity?"∞":m.toFixed(2)).padStart(6)} Trades=${String(trades).padStart(5)} Ret=${(ret>=0?"+":"") + ret.toFixed(2)}% Pass=${p}/${aa.length}`);
      if (p > best.pp || (p===best.pp && m>best.mpf)) best = { name: at.name, mpf: m, pp: p };
    }
    console.log(best.pp>=3&&best.mpf>=1.0 ? `\n  🎯 Best: ${best.name} — ${best.pp} pass, PF_min=${best.mpf.toFixed(2)}` : "\n  ❌ No robust set found.\n");
  }

  const lines = ["# DOGE/USDT 15m Validation","","v1.1 (EMA20/50+RSI14+ATR14+Volume) | 0.05% taker | 0.02% slippage",""];
  lines.push("| Period | Bars | Trades | PF | WR% | Return | MaxDD% | Sharpe | Fees |");
  lines.push("|--------|------|--------|-----|-----|--------|--------|--------|------|");
  for (const r of results.filter(r => !r.skipped)) {
    lines.push(`| ${r.label} | ${r.bars} | ${r.trades} | ${r.profitFactor===Infinity?"∞":r.profitFactor.toFixed(2)} | ${r.winRate.toFixed(1)} | ${(r.returnPct>=0?"+":"") + r.returnPct.toFixed(2)}% | ${r.maxDrawdownPct.toFixed(1)} | ${r.sharpe.toFixed(2)} | $${r.totalFees.toFixed(2)} |`);
  }
  lines.push(`\n**Verdict: ${verdict}**`);
  fs.writeFileSync("DOGE_15M_VALIDATION.md", lines.join("\n"));
  console.log("  Report saved to DOGE_15M_VALIDATION.md\n");
}

main().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
