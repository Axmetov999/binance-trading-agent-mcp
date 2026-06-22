import fs from "node:fs";
import { DEFAULT_STRATEGY_CONFIG } from "../backtest/config.js";
import { runBacktest } from "../backtest/engine.js";
import { loadKlines } from "../backtest/klineLoader.js";
import type { OHLCV } from "../backtest/types.js";
import { loadFundingRates } from "./fundingLoader.js";
import { loadOpenInterest } from "./oiLoader.js";
import { loadFearGreed } from "./fearGreedLoader.js";
import type { FilterContext, ResearchConfig } from "./types.js";
import { DEFAULT_RESEARCH_CONFIG } from "./types.js";

const FULL_START = "2021-01-01";
const FULL_END = "2026-06-20";
const SYMBOL = "BTCUSDT";
const INTERVAL = "4h";

const SUB_PERIODS = [
  { label: "2021 (bull)", start: "2021-01-01", end: "2021-12-31" },
  { label: "2022 (bear)", start: "2022-01-01", end: "2022-12-31" },
  { label: "2023-2024", start: "2023-01-01", end: "2024-12-31" },
  { label: "2025-2026", start: "2025-01-01", end: "2026-06-20" },
] as const;

interface FilterTestResult {
  filterName: string;
  period: string;
  totalReturnPercent: number;
  profitFactor: number;
  maxDrawdownPercent: number;
  trades: number;
  winRate: number;
  sharpe: number;
  exposurePercent: number;
}

function filterKlines(klines: OHLCV[], start: string, end: string): OHLCV[] {
  const startMs = new Date(start).getTime();
  const endMs = new Date(end).getTime();
  return klines.filter((k) => k.openTime >= startMs && k.openTime <= endMs);
}

async function runFilterTest(
  label: string,
  klines: OHLCV[],
  dailyKlines: OHLCV[],
  filterCtx: FilterContext,
  researchCfg: ResearchConfig,
  period: string
): Promise<FilterTestResult> {
  const cfg = {
    symbol: SYMBOL,
    interval: INTERVAL,
    startDate: period.split(" ")[0],
    endDate: "2026-06-20",
    initialEquity: 10000,
    riskPerTrade: 0.01,
    maxLeverage: 3,
    commissionRate: 0.0004,
    slippage: 0.0001,
  };
  const result = runBacktest(klines, DEFAULT_STRATEGY_CONFIG, cfg, dailyKlines, filterCtx, researchCfg);
  return {
    filterName: label,
    period,
    totalReturnPercent: result.metrics.totalReturnPercent,
    profitFactor: result.metrics.profitFactor,
    maxDrawdownPercent: result.metrics.maxDrawdownPercent,
    trades: result.metrics.totalTrades,
    winRate: result.metrics.winRate,
    sharpe: result.metrics.sharpeRatio,
    exposurePercent: result.metrics.exposurePercent,
  };
}

function printResultsTable(results: FilterTestResult[]): void {
  console.log("\n═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════");
  console.log("  RESEARCH FILTER BACKTEST — BTC 4h v1, 2021-06 → 2026-06");
  console.log("═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════");
  const hdr =
    "Filter".padEnd(14) +
    "Period".padEnd(18) +
    "Return%".padStart(10) +
    "PF".padStart(7) +
    "WR%".padStart(7) +
    "MaxDD%".padStart(9) +
    "Sharpe".padStart(8) +
    "Trades".padStart(7) +
    "Exp%".padStart(7);
  console.log(hdr);
  console.log("─".repeat(105));
  let lastFilter = "";
  for (const r of results) {
    if (r.filterName !== lastFilter) {
      if (lastFilter) console.log("─".repeat(105));
      lastFilter = r.filterName;
    }
    const ret = r.totalReturnPercent >= 0 ? `+${r.totalReturnPercent.toFixed(2)}` : `${r.totalReturnPercent.toFixed(2)}`;
    const pf = r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2);
    console.log(
      r.filterName.padEnd(14) +
      r.period.padEnd(18) +
      ret.padStart(10) +
      pf.padStart(7) +
      `${r.winRate.toFixed(1)}`.padStart(7) +
      `${r.maxDrawdownPercent.toFixed(2)}`.padStart(9) +
      `${r.sharpe.toFixed(2)}`.padStart(8) +
      `${r.trades}`.padStart(7) +
      `${r.exposurePercent.toFixed(1)}`.padStart(7)
    );
  }
  console.log("═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════");
}

function writeMarkdown(results: FilterTestResult[]): void {
  const lines: string[] = [];
  lines.push("# Research Filter Backtest Results\n");
  lines.push("Baseline: BTC 4h v1 (EMA20/50 + RSI14 + ATR14)\n");
  lines.push("| Filter | Period | Return | PF | WR% | MaxDD | Sharpe | Trades | Exp% |");
  lines.push("|--------|--------|--------|-----|-----|-------|--------|--------|------|");
  let lastFilter = "";
  for (const r of results) {
    if (r.filterName !== lastFilter) {
      if (lastFilter) lines.push("|---|---|---|---|---|---|---|---|---|");
      lastFilter = r.filterName;
    }
    const ret = r.totalReturnPercent >= 0 ? `+${r.totalReturnPercent.toFixed(2)}%` : `${r.totalReturnPercent.toFixed(2)}%`;
    const pf = r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2);
    lines.push(`| ${r.filterName} | ${r.period} | ${ret} | ${pf} | ${r.winRate.toFixed(1)} | ${r.maxDrawdownPercent.toFixed(2)}% | ${r.sharpe.toFixed(2)} | ${r.trades} | ${r.exposurePercent.toFixed(1)}% |`);
  }
  fs.writeFileSync("RESEARCH_FILTER_RESULTS.md", lines.join("\n"));
  console.log("\nSaved to RESEARCH_FILTER_RESULTS.md");
}

async function main() {
  console.log(`Loading klines: ${SYMBOL} ${INTERVAL} ${FULL_START}→${FULL_END}...`);
  const fullKlines = await loadKlines(SYMBOL, INTERVAL, FULL_START, FULL_END);
  const dailyKlines = await loadKlines(SYMBOL, "1d", FULL_START, FULL_END);
  console.log(`Loaded ${fullKlines.length} klines, ${dailyKlines.length} daily klines`);

  console.log("Loading research data...");
  const fundingRates = await loadFundingRates(SYMBOL, FULL_START, FULL_END);
  console.log(`  Funding rates: ${fundingRates.length}`);
  const openInterest = await loadOpenInterest(SYMBOL, FULL_START, FULL_END);
  console.log(`  Open Interest: ${openInterest.length}`);
  const fearGreed = await loadFearGreed(FULL_START, FULL_END);
  console.log(`  Fear & Greed: ${fearGreed.length}`);

  const allResults: FilterTestResult[] = [];

  const baseCtx: FilterContext = {
    fundingRates,
    openInterest,
    fearGreed,
  };

  const noFiltersCfg: ResearchConfig = {
    ...DEFAULT_RESEARCH_CONFIG,
    volumeEnabled: false,
    fundingEnabled: false,
    openInterestEnabled: false,
    fearGreedEnabled: false,
  };

  for (const sp of SUB_PERIODS) {
    const filtered = filterKlines(fullKlines, sp.start, sp.end);
    const filteredDaily = filterKlines(dailyKlines, sp.start, sp.end);
    if (filtered.length < 100) {
      console.log(`  ${sp.label}: skipped (${filtered.length} bars)`);
      continue;
    }
    console.log(`  ${sp.label}: ${filtered.length} bars`);

    const baseline = await runFilterTest("baseline", filtered, filteredDaily, baseCtx, noFiltersCfg, sp.label);
    allResults.push(baseline);

    const volOnlyCfg: ResearchConfig = {
      ...noFiltersCfg,
      volumeEnabled: true,
    };
    const volResult = await runFilterTest("+volume", filtered, filteredDaily, baseCtx, volOnlyCfg, sp.label);
    allResults.push(volResult);

    const fundOnlyCfg: ResearchConfig = {
      ...noFiltersCfg,
      fundingEnabled: true,
    };
    const fundResult = await runFilterTest("+funding", filtered, filteredDaily, baseCtx, fundOnlyCfg, sp.label);
    allResults.push(fundResult);

    const oiOnlyCfg: ResearchConfig = {
      ...noFiltersCfg,
      openInterestEnabled: true,
    };
    const oiResult = await runFilterTest("+OI", filtered, filteredDaily, baseCtx, oiOnlyCfg, sp.label);
    allResults.push(oiResult);

    const fgOnlyCfg: ResearchConfig = {
      ...noFiltersCfg,
      fearGreedEnabled: true,
    };
    const fgResult = await runFilterTest("+F&G", filtered, filteredDaily, baseCtx, fgOnlyCfg, sp.label);
    allResults.push(fgResult);

    const bestComboCfg: ResearchConfig = {
      ...DEFAULT_RESEARCH_CONFIG,
      minFiltersRequired: 1,
    };
    const comboResult = await runFilterTest("combo(1+)", filtered, filteredDaily, baseCtx, bestComboCfg, sp.label);
    allResults.push(comboResult);
  }

  printResultsTable(allResults);
  writeMarkdown(allResults);
}

main().catch(console.error);
