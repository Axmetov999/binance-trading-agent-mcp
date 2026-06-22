import fs from "node:fs";
import { V1_1_STRATEGY_CONFIG } from "../backtest/config.js";
import { runBacktest } from "../backtest/engine.js";
import { loadKlines } from "../backtest/klineLoader.js";
import type { BacktestMetrics, OHLCV, StrategyConfig } from "../backtest/types.js";
import type { CoinConfig } from "../backtest/basket.js";
import { BASKET, makeBacktestConfig, makeStrategyConfig } from "../backtest/basket.js";
import { createPriceFeed, type PriceFeed } from "../paper/priceFeed.js";

const FULL_START = "2021-01-01";
const FULL_END = "2026-06-20";

const SUB_PERIODS = [
  { label: "2021 (bull)", start: "2021-01-01", end: "2021-12-31" },
  { label: "2022 (bear)", start: "2022-01-01", end: "2022-12-31" },
  { label: "2023-2024", start: "2023-01-01", end: "2024-12-31" },
  { label: "2025-2026", start: "2025-01-01", end: "2026-06-20" },
] as const;

interface SubPeriodResult {
  symbol: string;
  label: string;
  period: string;
  totalReturnPercent: number;
  profitFactor: number;
  maxDrawdownPercent: number;
  trades: number;
  winRate: number;
  sharpe: number;
  available: boolean;
}

interface ValidationVerdict {
  symbol: string;
  label: string;
  shortHistory: boolean;
  periodsPass: number;
  periodsTotal: number;
  minPf: number;
  minTrades: number;
  verdict: "PASS" | "FAIL" | "SHORT_SAMPLE";
}

function formatPct(n: number): string {
  return (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
}

function formatPf(n: number): string {
  return n === Infinity ? "∞" : n.toFixed(2);
}

function fetchKlinesViaFeed(feed: PriceFeed, symbol: string, interval: string, count: number): Promise<OHLCV[]> {
  return feed.getKlines(symbol, interval, count);
}

function fetchKlinesBatch(
  symbol: string,
  interval: string,
  startTime: number,
  endTime: number
): Promise<OHLCV[]> {
  const baseUrl = "https://fapi.binance.com";
  const intervalMs = intervalToMs(interval);
  const url = `${baseUrl}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${startTime}&endTime=${endTime}&limit=1500`;
  return fetch(url).then((r) => r.json()).then((data: unknown) =>
    (data as unknown[][]).map((k) => ({
      openTime: Number(k[0]),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
    }))
  );
}

function intervalToMs(interval: string): number {
  const unit = interval.slice(-1);
  const val = parseInt(interval.slice(0, -1), 10);
  const m: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, D: 86_400_000 };
  return val * (m[unit] ?? 3_600_000);
}

async function loadKlinesWithFallback(
  feed: PriceFeed,
  coin: CoinConfig,
  startDate: string,
  endDate: string
): Promise<OHLCV[]> {
  const actualStart = startDate;

  try {
    const klines = await loadKlines(coin.bybitSymbol, "4h", actualStart, endDate);
    if (klines.length > 0) return klines;
  } catch {}

  try {
    const klines = await fetchKlinesBatch(coin.bybitSymbol, "4h", new Date(actualStart).getTime(), new Date(endDate).getTime());
    if (klines.length > 0) return klines;
  } catch {}

  try {
    const klines = await fetchKlinesViaFeed(feed, coin.bybitSymbol, "4h", 1500);
    return klines;
  } catch (err) {
    console.log(`    [WARN] Could not fetch klines for ${coin.label}: ${err}`);
    return [];
  }
}

async function validateSingle(
  coin: CoinConfig,
  feed: PriceFeed
): Promise<{ results: SubPeriodResult[]; verdict: ValidationVerdict }> {
  console.log(`\n  ── ${coin.label} (${coin.bybitSymbol}) ──`);

  const fullKlines = await loadKlinesWithFallback(feed, coin, FULL_START, FULL_END);
  console.log(`    Loaded ${fullKlines.length} total bars`);

  if (fullKlines.length < 200) {
    console.log(`    SKIP — insufficient data (${fullKlines.length} bars)`);
    return {
      results: [],
      verdict: { symbol: coin.bybitSymbol, label: coin.label, shortHistory: false, periodsPass: 0, periodsTotal: 0, minPf: 0, minTrades: 0, verdict: "FAIL" },
    };
  }

  const stratCfg = makeStrategyConfig();
  const results: SubPeriodResult[] = [];
  let minPf = Infinity;
  let minTrades = Infinity;
  let periodsPass = 0;

  for (const sp of SUB_PERIODS) {
    const startMs = new Date(sp.start).getTime();
    const endMs = new Date(sp.end).getTime();
    const filtered = fullKlines.filter((k) => k.openTime >= startMs && k.openTime <= endMs);

    if (filtered.length < 100) {
      console.log(`    ${sp.label.padEnd(15)} SKIP (${filtered.length} bars)`);
      results.push({
        symbol: coin.bybitSymbol,
        label: coin.label,
        period: sp.label,
        totalReturnPercent: 0,
        profitFactor: 0,
        maxDrawdownPercent: 0,
        trades: 0,
        winRate: 0,
        sharpe: 0,
        available: false,
      });
      continue;
    }

    const btCfg = makeBacktestConfig(coin, sp.start, sp.end);
    const result = runBacktest(filtered, stratCfg, btCfg);

    const pf = result.metrics.profitFactor;
    const trades = result.metrics.totalTrades;
    const passed = pf >= 1.0 && trades >= 20;

    if (pf < minPf) minPf = pf;
    if (trades < minTrades) minTrades = trades;
    if (passed) periodsPass++;

    const ret = formatPct(result.metrics.totalReturnPercent);
    const pfStr = formatPf(pf);
    const wr = result.metrics.winRate.toFixed(1);
    const dd = result.metrics.maxDrawdownPercent.toFixed(2);
    const sh = result.metrics.sharpeRatio.toFixed(2);
    const status = passed ? "✓" : "✗";
    console.log(`    ${sp.label.padEnd(15)} ${ret.padStart(9)} PF=${pfStr.padStart(6)} WR=${wr.padStart(5)}% DD=${dd.padStart(6)}% N=${String(trades).padStart(4)} Sh=${sh.padStart(5)} ${status}`);

    results.push({
      symbol: coin.bybitSymbol,
      label: coin.label,
      period: sp.label,
      totalReturnPercent: result.metrics.totalReturnPercent,
      profitFactor: pf,
      maxDrawdownPercent: result.metrics.maxDrawdownPercent,
      trades,
      winRate: result.metrics.winRate,
      sharpe: result.metrics.sharpeRatio,
      available: true,
    });
  }

  const periodsAvailable = results.filter((r) => r.available).length;
  let verdict: ValidationVerdict["verdict"];
  if (periodsPass === periodsAvailable && periodsAvailable >= 2) {
    verdict = "PASS";
  } else {
    verdict = "FAIL";
  }

  const verdictIcon = verdict === "PASS" ? "PASS" : "FAIL";
  console.log(`    → ${verdictIcon} (PF min=${formatPf(minPf)}, trades min=${minTrades}, passed ${periodsPass}/${periodsAvailable})`);

  return {
    results,
    verdict: {
      symbol: coin.bybitSymbol,
      label: coin.label,
      shortHistory: false,
      periodsPass,
      periodsTotal: periodsAvailable,
      minPf,
      minTrades,
      verdict,
    },
  };
}

function printSummaryTable(verdicts: ValidationVerdict[]): void {
  console.log("\n═══════════════════════════════════════════════════════════════════════════════════════════════");
  console.log("  MULTI-ASSET VALIDATION — v1.1 (EMA+RSI+ATR+Volume, 4h)");
  console.log("═══════════════════════════════════════════════════════════════════════════════════════════════");
  console.log("  Gate: PF >= 1.0 in ALL sub-periods, N >= 20 per period");
  console.log("───────────────────────────────────────────────────────────────────────────────────────────────");
  const hdr =
    "Symbol".padEnd(10) +
    "Label".padEnd(10) +
    "Periods".padStart(10) +
    "Min PF".padStart(9) +
    "Min N".padStart(7) +
    "Verdict".padEnd(16) +
    "Note".padEnd(15);
  console.log(hdr);
  console.log("─".repeat(85));
  for (const v of verdicts) {
    const note = v.shortHistory ? "short sample" : "";
    console.log(
      v.symbol.padEnd(10) +
      v.label.padEnd(10) +
      `${v.periodsPass}/${v.periodsTotal}`.padStart(10) +
      formatPf(v.minPf).padStart(9) +
      `${v.minTrades}`.padStart(7) +
      v.verdict.padEnd(16) +
      note.padEnd(15)
    );
  }
  console.log("═══════════════════════════════════════════════════════════════════════════════════════════════");

  const passed = verdicts.filter((v) => v.verdict === "PASS");
  const short = verdicts.filter((v) => v.verdict === "SHORT_SAMPLE");
  const failed = verdicts.filter((v) => v.verdict === "FAIL");
  console.log(`  PASS: ${passed.map((v) => v.label).join(", ") || "none"}`);
  console.log(`  SHORT_SAMPLE: ${short.map((v) => v.label).join(", ") || "none"}`);
  console.log(`  FAIL: ${failed.map((v) => v.label).join(", ") || "none"}`);
  console.log("═══════════════════════════════════════════════════════════════════════════════════════════════");
}

function writeMarkdownReport(allResults: SubPeriodResult[], verdicts: ValidationVerdict[]): void {
  const lines: string[] = [];
  lines.push("# Multi-Asset Validation Report");
  lines.push("");
  lines.push("**Strategy:** v1.1 (EMA20/50 + RSI14 + ATR14 + Volume, 4h)");
  lines.push("**Period:** " + FULL_START + " to " + FULL_END);
  lines.push("**Gate:** PF >= 1.0 in ALL sub-periods, N >= 20");
  lines.push("");
  lines.push("## Per-Coin Sub-Period Results");
  lines.push("");
  lines.push("| Symbol | Period | Return | PF | WR% | MaxDD | Sharpe | Trades | Status |");
  lines.push("|--------|--------|--------|-----|-----|-------|--------|--------|--------|");
  for (const r of allResults) {
    const ret = r.available ? formatPct(r.totalReturnPercent) : "N/A";
    const pf = r.available ? formatPf(r.profitFactor) : "N/A";
    const wr = r.available ? r.winRate.toFixed(1) : "N/A";
    const dd = r.available ? r.maxDrawdownPercent.toFixed(2) : "N/A";
    const sh = r.available ? r.sharpe.toFixed(2) : "N/A";
    const n = r.available ? "" + r.trades : "N/A";
    const status = r.available ? (r.profitFactor >= 1.0 && r.trades >= 20 ? "PASS" : "FAIL") : "SKIP";
    lines.push("| " + r.label + " | " + r.period + " | " + ret + " | " + pf + " | " + wr + " | " + dd + " | " + sh + " | " + n + " | " + status + " |");
  }
  lines.push("");
  lines.push("## Verdicts");
  lines.push("");
  lines.push("| Symbol | Label | Periods Pass | Min PF | Min Trades | Verdict | Note |");
  lines.push("|--------|-------|-------------|--------|------------|---------|------|");
  for (const v of verdicts) {
    const note = v.shortHistory ? "short sample" : "";
    lines.push("| " + v.symbol + " | " + v.label + " | " + v.periodsPass + "/" + v.periodsTotal + " | " + formatPf(v.minPf) + " | " + v.minTrades + " | " + v.verdict + " | " + note + " |");
  }
  const passed = verdicts.filter((v) => v.verdict === "PASS");
  const short = verdicts.filter((v) => v.verdict === "SHORT_SAMPLE");
  const failed = verdicts.filter((v) => v.verdict === "FAIL");
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push("**PASS:** " + (passed.map((v) => v.label).join(", ") || "none"));
  lines.push("**SHORT_SAMPLE:** " + (short.map((v) => v.label).join(", ") || "none"));
  lines.push("**FAIL:** " + (failed.map((v) => v.label).join(", ") || "none"));
  fs.writeFileSync("MULTI_ASSET_VALIDATION.md", lines.join("\n"));
  console.log("\nSaved to MULTI_ASSET_VALIDATION.md");
}

async function main() {
  const feed = createPriceFeed("okx");
  const allResults: SubPeriodResult[] = [];
  const verdicts: ValidationVerdict[] = [];

  for (const coin of BASKET) {
    const { results, verdict } = await validateSingle(coin, feed);
    allResults.push(...results);
    verdicts.push(verdict);
  }

  printSummaryTable(verdicts);
  writeMarkdownReport(allResults, verdicts);
}

main().catch(console.error);
