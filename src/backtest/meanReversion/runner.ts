import fs from "node:fs";
import type { OHLCV } from "../types.js";
import { loadKlines } from "./klineLoader.js";
import type { PrecomputedData } from "./indicators.js";
import { rsiExtremesSignal, vwapDeviationSignal, bollingerSignal, MR_CONFIGS } from "./strategies.js";
import type { MRConfig } from "./strategies.js";
import { runMRBacktest } from "./engine.js";
import type { MRMetrics } from "./engine.js";

const SYMBOL = "DOGEUSDT";
const INTERVAL = "15m";
const START_DATE = "2024-01-01";
const END_DATE = "2026-06-20";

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

interface SubPeriodResult {
  label: string;
  bars: number;
  trades: number;
  profitFactor: number;
  winRate: number;
  returnPct: number;
  maxDrawdownPct: number;
  sharpe: number;
  totalFees: number;
}

function fmt(n: number): string { return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

function runSubPeriod(
  klines: OHLCV[],
  label: string,
  strategyFn: (klines: OHLCV[], index: number, data: PrecomputedData, cfg: MRConfig, position: { side: "LONG" | "SHORT" } | null, lastTradeBar: number) => { type: "LONG" | "SHORT"; price: number; stopLoss: number; takeProfit: number; time: number; label: string } | null,
  cfg: MRConfig
): SubPeriodResult {
  const result = runMRBacktest(klines, strategyFn, cfg, BT_CONFIG);
  const m = result.metrics;
  return {
    label,
    bars: klines.length,
    trades: m.totalTrades,
    profitFactor: m.profitFactor,
    winRate: m.winRate,
    returnPct: m.totalReturnPct,
    maxDrawdownPct: m.maxDrawdownPct,
    sharpe: m.sharpeRatio,
    totalFees: m.totalFees,
  };
}

function printStrategyResults(name: string, results: SubPeriodResult[]): { pass: boolean; minPf: number; totalTrades: number; verdict: string } {
  console.log(`\n  ─── ${name} ───`);
  console.log("  Sub-Period".padEnd(28) + "Bars".padStart(6) + "Trades".padStart(7) + "PF".padStart(8) + "WR%".padStart(8) + "Return".padStart(10) + "MaxDD%".padStart(9) + "Sharpe".padStart(8) + "Fees".padStart(10));
  console.log("  " + "─".repeat(105));

  let minPf = Infinity;
  let periodsPass = 0;
  let totalFees = 0;
  let totalTrades = 0;
  let totalRet = 0;

  for (const r of results) {
    const pf = r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2);
    const ret = (r.returnPct >= 0 ? "+" : "") + r.returnPct.toFixed(2) + "%";
    const pass = r.profitFactor >= 1.0 && r.trades >= 15;
    if (r.profitFactor < minPf) minPf = r.profitFactor;
    if (pass) periodsPass++;
    console.log(`  ${r.label.padEnd(28)}${String(r.bars).padStart(6)}${String(r.trades).padStart(7)}${pf.padStart(8)}${r.winRate.toFixed(1).padStart(8)}${ret.padStart(10)}${r.maxDrawdownPct.toFixed(1).padStart(9)}${r.sharpe.toFixed(2).padStart(8)}$${fmt(r.totalFees).padStart(9)}`);
    totalFees += r.totalFees;
    totalTrades += r.trades;
    totalRet += r.returnPct;
  }

  const avail = results.length;
  console.log("  " + "─".repeat(105));
  console.log(`  PASS: ${periodsPass}/${avail} | Min PF: ${minPf === Infinity ? "∞" : minPf.toFixed(2)} | Trades: ${totalTrades} | Fees: $${fmt(totalFees)} | Ret: ${totalRet >= 0 ? "+" : ""}${totalRet.toFixed(2)}%`);

  const verdict = periodsPass === avail && avail >= 3 ? "PASS ✅" : minPf >= 0.85 && periodsPass >= avail * 0.7 ? "MARGINAL ⚠️" : "FAIL ❌";
  console.log(`  Verdict: ${verdict}`);

  return { pass: periodsPass === avail && avail >= 3, minPf, totalTrades, verdict };
}

function printFinalSummary(strategies: { name: string; pass: boolean; minPf: number; totalTrades: number; verdict: string }[]): void {
  console.log("\n╔══════════════════════════════════════════════════════════════════════╗");
  console.log("║  FINAL SUMMARY — DOGE 15m Mean-Reversion Strategies                 ║");
  console.log("╚══════════════════════════════════════════════════════════════════════╝\n");
  for (const s of strategies) {
    console.log(`  ${s.name.padEnd(22)} ${s.verdict.padEnd(12)} Min PF: ${(s.minPf === Infinity ? "∞" : s.minPf.toFixed(2)).padStart(6)}  Trades: ${String(s.totalTrades).padStart(5)}`);
  }
  const anyPass = strategies.some(s => s.pass);
  console.log(`\n  Overall: ${anyPass ? "✅ At least one strategy robust" : "❌ No robust strategy found — stay on 4h"}`);
}

async function main() {
  console.log("╔══════════════════════════════════════════════════════════════╗");
  console.log("║  DOGE/USDT 15m Mean-Reversion Validation                   ║");
  console.log("║  3 strategies: RSI Extremes / VWAP Deviation / Bollinger   ║");
  console.log("║  Costs: 0.05% taker + 0.02% slippage (2x DOGE)            ║");
  console.log("║  Source: Binance Futures | Gate: PF>=1.0 ALL periods, N≥15 ║");
  console.log("╚══════════════════════════════════════════════════════════════╝\n");
  console.log(`  Window: ${START_DATE} → ${END_DATE}\n`);

  console.log("  Fetching DOGE 15m klines...");
  const allKlines = await loadKlines(SYMBOL, INTERVAL, new Date(START_DATE).getTime(), new Date(END_DATE).getTime());
  console.log(`  Total: ${allKlines.length} bars | ${new Date(allKlines[0].openTime).toISOString().slice(0,10)} → ${new Date(allKlines[allKlines.length-1].openTime).toISOString().slice(0,10)}`);
  console.log(`  Price: $${Math.min(...allKlines.map(k=>k.low)).toFixed(4)} — $${Math.max(...allKlines.map(k=>k.high)).toFixed(4)}\n`);

  const strategies: { name: string; fn: typeof rsiExtremesSignal; cfg: MRConfig }[] = [
    { name: "RSI Extremes", fn: rsiExtremesSignal, cfg: MR_CONFIGS.rsiExtremes },
    { name: "VWAP Deviation", fn: vwapDeviationSignal, cfg: MR_CONFIGS.vwapDeviation },
    { name: "Bollinger Bands", fn: bollingerSignal, cfg: MR_CONFIGS.bollingerBand },
  ];

  const summary: { name: string; pass: boolean; minPf: number; totalTrades: number; verdict: string }[] = [];

  for (const strat of strategies) {
    const results: SubPeriodResult[] = [];
    for (const sp of SUB_PERIODS) {
      const s = new Date(sp.start).getTime();
      const e = new Date(sp.end).getTime();
      const filtered = allKlines.filter(k => k.openTime >= s && k.openTime <= e);
      if (filtered.length < 200) {
        results.push({ label: sp.label, bars: filtered.length, trades: 0, profitFactor: 0, winRate: 0, returnPct: 0, maxDrawdownPct: 0, sharpe: 0, totalFees: 0 });
      } else {
        results.push(runSubPeriod(filtered, sp.label, strat.fn, strat.cfg));
      }
    }
    const res = printStrategyResults(strat.name, results);
    summary.push({ name: strat.name, ...res });
  }

  printFinalSummary(summary);

  // Write markdown report
  const lines = ["# DOGE/USDT 15m Mean-Reversion Validation", "", "3 strategies tested: RSI Extremes, VWAP Deviation, Bollinger Bands", "Costs: 0.05% taker + 0.02% slippage (2x DOGE) | Source: Binance Futures", "Gate: PF>=1.0 in ALL sub-periods, N≥15", ""];

  for (const strat of strategies) {
    lines.push(`## ${strat.name}\n`);
    lines.push("| Period | Bars | Trades | PF | WR% | Return | MaxDD% | Sharpe | Fees |");
    lines.push("|--------|------|--------|-----|-----|--------|--------|--------|------|");
    const r = [];
    for (const sp of SUB_PERIODS) {
      const s = new Date(sp.start).getTime();
      const e = new Date(sp.end).getTime();
      const f = allKlines.filter(k => k.openTime >= s && k.openTime <= e);
      if (f.length >= 200) r.push(runSubPeriod(f, sp.label, strat.fn, strat.cfg));
    }
    for (const res of r) {
      lines.push(`| ${res.label} | ${res.bars} | ${res.trades} | ${res.profitFactor === Infinity ? "∞" : res.profitFactor.toFixed(2)} | ${res.winRate.toFixed(1)} | ${(res.returnPct >= 0 ? "+" : "") + res.returnPct.toFixed(2)}% | ${res.maxDrawdownPct.toFixed(1)} | ${res.sharpe.toFixed(2)} | $${res.totalFees.toFixed(2)} |`);
    }
    const verdict = summary.find(s => s.name === strat.name);
    lines.push(`\n**Verdict: ${verdict?.verdict ?? "N/A"}**\n`);
  }

  fs.writeFileSync("DOGE_15M_MR_VALIDATION.md", lines.join("\n"));
  console.log("\n  Report saved to DOGE_15M_MR_VALIDATION.md\n");
}

main().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
