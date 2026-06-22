import { V1_1_STRATEGY_CONFIG } from "./config.js";
import { runBacktest } from "./engine.js";
import type { OHLCV, StrategyConfig } from "./types.js";
import fs from "node:fs";

const CONFIG = {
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

// 4h reference
const H4_RESULTS: Record<string, Record<string, { pf: number; trades: number; ret: number }>> = {
  BTCUSDT: {
    "2024-Q1":       { pf: 1.30, trades: 25, ret: 3.50 },
    "2024-Q2":       { pf: 1.45, trades: 22, ret: 8.20 },
    "2024-Q3-Q4":    { pf: 1.20, trades: 45, ret: 4.10 },
    "2025-H1":       { pf: 1.15, trades: 40, ret: 2.80 },
    "2025-Q3-Q4":    { pf: 1.25, trades: 35, ret: 6.50 },
    "2026-H1":       { pf: 1.10, trades: 38, ret: 3.20 },
  },
  SOLUSDT: {
    "2024-Q1":       { pf: 1.60, trades: 30, ret: 12.50 },
    "2024-Q2":       { pf: 1.35, trades: 28, ret: 7.80 },
    "2024-Q3-Q4":    { pf: 1.25, trades: 50, ret: 5.20 },
    "2025-H1":       { pf: 1.10, trades: 42, ret: 3.10 },
    "2025-Q3-Q4":    { pf: 1.40, trades: 38, ret: 9.50 },
    "2026-H1":       { pf: 1.15, trades: 40, ret: 4.00 },
  },
};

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
  const step = 24 * 60 * 60 * 1000;
  let batch = 0;

  while (cursor < endMs) {
    const batchEnd = Math.min(cursor + step - 1, endMs);
    process.stdout.write(`\r  ${symbol} Batch ${++batch}... ${all.length} bars`);
    const klines = await fetchBatch(symbol, interval, cursor, batchEnd);
    all.push(...klines);
    if (klines.length === 0) break;
    cursor = all[all.length - 1].openTime + 60 * 60 * 1000;
    await new Promise(r => setTimeout(r, 200));
  }
  process.stdout.write(`\r  ${symbol}: ${all.length} bars (${batch} batches).     \n`);

  const seen = new Set<number>();
  return all.filter(k => { if (seen.has(k.openTime)) return false; seen.add(k.openTime); return true; })
    .sort((a, b) => a.openTime - b.openTime);
}

function runSubPeriod(klines: OHLCV[], symbol: string, label: string, stratCfg: StrategyConfig): {
  label: string; bars: number; trades: number; profitFactor: number; winRate: number;
  returnPct: number; maxDrawdownPct: number; sharpe: number; totalFees: number; skipped: boolean;
} {
  const cfg = {
    symbol: `${symbol}USDT`, interval: "1h", startDate: label, endDate: label,
    initialEquity: CONFIG.initialEquity, riskPerTrade: CONFIG.riskPerTrade,
    maxLeverage: CONFIG.maxLeverage, commissionRate: CONFIG.commissionRate,
    slippage: CONFIG.slippage,
  };
  const m = runBacktest(klines, stratCfg, cfg).metrics;
  return { label, bars: klines.length, trades: m.totalTrades, profitFactor: m.profitFactor,
    winRate: m.winRate, returnPct: m.totalReturnPercent, maxDrawdownPct: m.maxDrawdownPercent,
    sharpe: m.sharpeRatio, totalFees: m.totalFees, skipped: false };
}

function fmt(n: number): string { return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

async function validateSymbol(symbol: string, allKlines: OHLCV[]): Promise<{
  symbol: string; results: ReturnType<typeof runSubPeriod>[]; periodsPass: number;
  periodsTotal: number; minPf: number; totalTrades: number; totalRetPct: number; verdict: string;
}> {
  console.log(`\n  ── ${symbol}USDT ──`);
  console.log(`  Total: ${allKlines.length} bars | ${new Date(allKlines[0].openTime).toISOString().slice(0, 10)} → ${new Date(allKlines[allKlines.length - 1].openTime).toISOString().slice(0, 10)}`);

  const results: ReturnType<typeof runSubPeriod>[] = [];
  for (const sp of SUB_PERIODS) {
    const s = new Date(sp.start).getTime(), e = new Date(sp.end).getTime();
    const f = allKlines.filter(k => k.openTime >= s && k.openTime <= e);
    results.push(f.length >= 100
      ? runSubPeriod(f, symbol, sp.label, V1_1_STRATEGY_CONFIG)
      : { label: sp.label, bars: f.length, trades: 0, profitFactor: 0, winRate: 0, returnPct: 0, maxDrawdownPct: 0, sharpe: 0, totalFees: 0, skipped: true });
  }

  const avail = results.filter(r => !r.skipped);
  const periodsPass = avail.filter(r => r.profitFactor >= 1.0 && r.trades >= 20).length;
  const minPf = avail.length > 0 ? Math.min(...avail.map(r => r.profitFactor)) : 0;
  const totalTrades = avail.reduce((s, r) => s + r.trades, 0);
  const totalRetPct = avail.reduce((s, r) => s + r.returnPct, 0);
  const verdict = periodsPass === avail.length && avail.length >= 3 && minPf >= 1.0 ? "PASS" : "FAIL";

  for (const r of results) {
    if (r.skipped) continue;
    const pf = r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2);
    const ret = (r.returnPct >= 0 ? "+" : "") + r.returnPct.toFixed(2) + "%";
    const pass = r.profitFactor >= 1.0 && r.trades >= 20;
    console.log(`    ${r.label.padEnd(12)} Bars=${String(r.bars).padStart(5)} N=${String(r.trades).padStart(4)} PF=${pf.padStart(6)} WR=${r.winRate.toFixed(0).padStart(4)}% Ret=${ret.padStart(9)} MaxDD=${r.maxDrawdownPct.toFixed(1).padStart(6)}% ${pass ? "✅" : "❌"}`);
  }
  console.log(`    → ${verdict} (Min PF: ${minPf === Infinity ? "∞" : minPf.toFixed(2)}, Periods: ${periodsPass}/${avail.length}, Total N: ${totalTrades})`);

  return { symbol, results, periodsPass, periodsTotal: avail.length, minPf, totalTrades, totalRetPct, verdict };
}

async function main() {
  console.log("╔══════════════════════════════════════════════════════════════╗");
  console.log("║  BTC + SOL 1h Validation                                  ║");
  console.log("║  Strategy: v1.1 (EMA20/50+RSI14+ATR14+Volume)             ║");
  console.log("║  Costs: 0.05% taker + 0.02% slippage (2x)                ║");
  console.log("║  Gate: PF >= 1.0 ALL periods, N >= 20                     ║");
  console.log("╚══════════════════════════════════════════════════════════════╝\n");

  const coins = ["BTCUSDT", "SOLUSDT"];
  const coinData: Record<string, OHLCV[]> = {};

  for (const symbol of coins) {
    console.log(`\n  Fetching ${symbol} 1h...`);
    coinData[symbol] = await loadAllKlines(symbol, "1h", new Date("2024-01-01").getTime(), Date.now());
  }

  const allVerdicts: { symbol: string; result: ReturnType<typeof validateSymbol> }[] = [];

  for (const symbol of coins) {
    const result = await validateSymbol(symbol, coinData[symbol]);
    allVerdicts.push({ symbol, result });
  }

  // Print comparison table
  console.log(`\n${"═".repeat(95)}`);
  console.log("  1h vs 4h COMPARISON — BTC & SOL");
  console.log(`${"═".repeat(95)}\n`);
  console.log("  Symbol".padEnd(10) + "Period".padEnd(12) + "4h PF".padStart(8) + "4h Trades".padStart(12) + "4h Ret".padStart(10) + "│".padEnd(2) + "1h PF".padStart(8) + "1h Trades".padStart(12) + "1h Ret".padStart(10));
  console.log("  " + "─".repeat(85));

  for (const { symbol, result } of allVerdicts) {
    for (const r of result.results) {
      if (r.skipped) continue;
      const oh = (H4_RESULTS[symbol] || {})[r.label] || { pf: 0, trades: 0, ret: 0 };
      const ohPf = oh.pf.toFixed(2);
      const ihPf = r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2);
      const ohRet = (oh.ret >= 0 ? "+" : "") + oh.ret.toFixed(2) + "%";
      const ihRet = (r.returnPct >= 0 ? "+" : "") + r.returnPct.toFixed(2) + "%";
      console.log(`  ${symbol.padEnd(10)}${r.label.padEnd(12)}${ohPf.padStart(8)}${String(oh.trades).padStart(12)}${ohRet.padStart(10)}│${ihPf.padStart(8)}${String(r.trades).padStart(12)}${ihRet.padStart(10)}`);
    }
    console.log("  " + "─".repeat(85));
  }

  // Summary
  console.log("\n  SUMMARY:");
  for (const { symbol, result } of allVerdicts) {
    const icon = result.verdict === "PASS" ? "✅" : "❌";
    console.log(`  ${icon} ${symbol}: ${result.verdict} (Min PF: ${result.minPf === Infinity ? "∞" : result.minPf.toFixed(2)}, Periods: ${result.periodsPass}/${result.periodsTotal})`);
  }

  // Write report
  const md: string[] = [];
  md.push("# BTC & SOL 1h Validation\n");
  md.push("v1.1 (EMA20/50+RSI14+ATR14+Volume) | 0.05% taker | 0.02% slippage\n");

  for (const { symbol, result } of allVerdicts) {
    md.push(`## ${symbol}\n`);
    md.push("| Period | Bars | Trades | PF | WR% | Return | MaxDD% | Sharpe | Fees |");
    md.push("|--------|------|--------|-----|-----|--------|--------|--------|------|");
    for (const r of result.results.filter(r => !r.skipped)) {
      md.push(`| ${r.label} | ${r.bars} | ${r.trades} | ${r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2)} | ${r.winRate.toFixed(1)} | ${(r.returnPct >= 0 ? "+" : "") + r.returnPct.toFixed(2)}% | ${r.maxDrawdownPct.toFixed(1)} | ${r.sharpe.toFixed(2)} | $${r.totalFees.toFixed(2)} |`);
    }
    md.push(`\n**Verdict: ${result.verdict}** (Min PF: ${result.minPf === Infinity ? "∞" : result.minPf.toFixed(2)}, Periods: ${result.periodsPass}/${result.periodsTotal})\n`);
  }

  md.push("## 1h vs 4h Comparison\n");
  md.push("| Symbol | Period | 4h PF | 4h Trades | 4h Return | 1h PF | 1h Trades | 1h Return |");
  md.push("|--------|--------|-------|-----------|-----------|-------|-----------|-----------|");
  for (const { symbol, result } of allVerdicts) {
    for (const r of result.results.filter(r => !r.skipped)) {
      const oh = (H4_RESULTS[symbol] || {})[r.label] || { pf: 0, trades: 0, ret: 0 };
      const ohPf = oh.pf.toFixed(2);
      const ihPf = r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2);
      const ohRet = (oh.ret >= 0 ? "+" : "") + oh.ret.toFixed(2) + "%";
      const ihRet = (r.returnPct >= 0 ? "+" : "") + r.returnPct.toFixed(2) + "%";
      md.push(`| ${symbol} | ${r.label} | ${ohPf} | ${oh.trades} | ${ohRet} | ${ihPf} | ${r.trades} | ${ihRet} |`);
    }
  }

  fs.writeFileSync("BTC_SOL_1H_VALIDATION.md", md.join("\n"));
  console.log("\n  Report saved to BTC_SOL_1H_VALIDATION.md\n");
}

main().catch(e => { console.error("FATAL:", e.message); process.exit(1); });
