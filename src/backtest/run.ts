import fs from "node:fs";
import { DEFAULT_STRATEGY_CONFIG, V2_STRATEGY_CONFIG } from "./config.js";
import { runBacktest } from "./engine.js";
import { loadKlines } from "./klineLoader.js";
import type { BacktestMetrics, OHLCV, StrategyConfig, Trade } from "./types.js";

function formatCurrency(n: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const INTERVALS = ["4h", "1d"] as const;
const SYMBOLS = ["BTCUSDT", "ETHUSDT"] as const;
const WINDOW_START = "2023-06-01";
const WINDOW_END = "2026-06-20";

function intervalToMs(interval: string): number {
  const unit = interval.slice(-1);
  const val = parseInt(interval.slice(0, -1), 10);
  const m: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, D: 86_400_000 };
  return val * (m[unit] ?? 3_600_000);
}

function printMetrics(m: BacktestMetrics): void {
  const bmark = m.benchmarkReturn >= 0 ? `+${(m.benchmarkReturn * 100).toFixed(2)}%` : `${(m.benchmarkReturn * 100).toFixed(2)}%`;
  console.log("\n═══════════════════════════════════════════════════════════════════════════════");
  console.log("  BACKTEST METRICS");
  console.log("═══════════════════════════════════════════════════════════════════════════════");
  console.log(`  Symbol:           ${m.symbol}  |  Interval: ${m.interval}  |  Period: ${m.period}`);
  console.log("───────────────────────────────────────────────────────────────────────────────");
  console.log(`  Initial Equity:   $${formatCurrency(m.initialEquity)}`);
  console.log(`  Final Equity:     $${formatCurrency(m.finalEquity)}`);
  console.log(`  Total Return:     $${formatCurrency(m.totalReturn)}  (${m.totalReturnPercent >= 0 ? "+" : ""}${m.totalReturnPercent.toFixed(2)}%)`);
  console.log(`  CAGR:             ${(m.cagr * 100).toFixed(2)}%`);
  console.log(`  Benchmark (B&H):  ${bmark}  (CAGR ${(m.benchmarkCagr * 100).toFixed(2)}%)`);
  console.log("───────────────────────────────────────────────────────────────────────────────");
  console.log(`  Total Trades:     ${m.totalTrades}  (${m.longTrades} long / ${m.shortTrades} short)`);
  console.log(`  Win Rate:         ${m.winRate.toFixed(1)}%`);
  console.log(`  Profit Factor:    ${m.profitFactor === Infinity ? "∞" : m.profitFactor.toFixed(2)}`);
  console.log(`  Avg Win:          $${formatCurrency(m.avgWin)}`);
  console.log(`  Avg Loss:         $${formatCurrency(m.avgLoss)}`);
  console.log(`  R:R (actual):     ${m.actualRR === Infinity ? "∞" : m.actualRR.toFixed(2)}`);
  console.log(`  Expectancy:       $${formatCurrency(m.expectancyDollars)}  (${m.expectancyPercent >= 0 ? "+" : ""}${m.expectancyPercent.toFixed(4)}%)`);
  console.log("───────────────────────────────────────────────────────────────────────────────");
  console.log(`  Max Drawdown:     ${m.maxDrawdownPercent.toFixed(2)}%`);
  console.log(`  Sharpe (daily):   ${m.sharpeRatio.toFixed(2)}`);
  console.log(`  Sortino (daily):  ${m.sortinoRatio === Infinity ? "∞" : m.sortinoRatio.toFixed(2)}`);
  console.log(`  Exposure:         ${m.exposurePercent.toFixed(1)}%`);
  console.log(`  Max Consec Loss:  ${m.maxConsecLosses}`);
  console.log(`  Total Fees:       $${formatCurrency(m.totalFees)}`);
  console.log("═══════════════════════════════════════════════════════════════════════════════");
}

interface MatrixRow {
  version: string;
  symbol: string;
  interval: string;
  klinesCount: number;
  totalReturnPercent: number;
  cagr: number;
  profitFactor: number;
  winRate: number;
  maxDrawdownPercent: number;
  sharpe: number;
  sortino: number;
  trades: number;
  benchmarkReturnPercent: number;
  exposurePercent: number;
}

async function runSingle(
  symbol: string,
  interval: string,
  startDate: string,
  endDate: string,
  stratCfg: StrategyConfig,
  version: string,
  dailyKlines?: OHLCV[]
): Promise<MatrixRow> {
  const cfg = {
    symbol,
    interval,
    startDate,
    endDate,
    initialEquity: 10000,
    riskPerTrade: 0.01,
    maxLeverage: 3,
    commissionRate: 0.0004,
    slippage: 0.0001,
  };
  const klines = await loadKlines(symbol, interval, startDate, endDate);
  const result = runBacktest(klines, stratCfg, cfg, dailyKlines);
  return {
    version,
    symbol,
    interval,
    klinesCount: klines.length,
    totalReturnPercent: result.metrics.totalReturnPercent,
    cagr: result.metrics.cagr,
    profitFactor: result.metrics.profitFactor,
    winRate: result.metrics.winRate,
    maxDrawdownPercent: result.metrics.maxDrawdownPercent,
    sharpe: result.metrics.sharpeRatio,
    sortino: result.metrics.sortinoRatio,
    trades: result.metrics.totalTrades,
    benchmarkReturnPercent: result.metrics.benchmarkReturn * 100,
    exposurePercent: result.metrics.exposurePercent,
  };
}

function printComparisonTable(rows: MatrixRow[]): void {
  console.log("\n═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════");
  console.log("  v1 vs v2 COMPARISON — equal window 2023-06-01 → 2026-06-20, no optimization");
  console.log("═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════");
  const hdr =
    "Ver".padEnd(4) +
    "Symbol".padEnd(10) +
    "TF".padEnd(5) +
    "Bars".padStart(7) +
    "Return%".padStart(10) +
    "CAGR%".padStart(9) +
    "PF".padStart(7) +
    "WR%".padStart(7) +
    "MaxDD%".padStart(8) +
    "Sharpe".padStart(8) +
    "Sortino".padStart(9) +
    "Trades".padStart(7) +
    "Exp%".padStart(7) +
    "B&H%".padStart(10);
  console.log(hdr);
  console.log("─".repeat(135));
  for (const r of rows) {
    const ret = r.totalReturnPercent >= 0 ? `+${r.totalReturnPercent.toFixed(2)}` : `${r.totalReturnPercent.toFixed(2)}`;
    const bmark = r.benchmarkReturnPercent >= 0 ? `+${r.benchmarkReturnPercent.toFixed(2)}` : `${r.benchmarkReturnPercent.toFixed(2)}`;
    const sortino = r.sortino === Infinity ? "∞" : r.sortino.toFixed(2);
    const pf = r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2);
    console.log(
      r.version.padEnd(4) +
      r.symbol.padEnd(10) +
      r.interval.padEnd(5) +
      `${r.klinesCount}`.padStart(7) +
      ret.padStart(10) +
      `${r.cagr.toFixed(2)}`.padStart(9) +
      pf.padStart(7) +
      `${r.winRate.toFixed(1)}`.padStart(7) +
      `${r.maxDrawdownPercent.toFixed(2)}`.padStart(8) +
      `${r.sharpe.toFixed(2)}`.padStart(8) +
      sortino.padStart(9) +
      `${r.trades}`.padStart(7) +
      `${r.exposurePercent.toFixed(1)}`.padStart(7) +
      bmark.padStart(10)
    );
  }
  console.log("═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════");
}

function writeComparisonMarkdown(rows: MatrixRow[]): void {
  const lines: string[] = [];
  lines.push("# v1 vs v2 Comparison\n");
  lines.push(`Window: **${WINDOW_START} → ${WINDOW_END}** (equal for all TFs)\n`);
  lines.push("v1 = EMA20/50 + RSI + fixed ATR stop/take\n");
  lines.push("v2 = v1 + daily EMA200 regime filter + chandelier trailing stop\n");
  lines.push("| Ver | Symbol | TF | Bars | Return | CAGR | PF | WR% | MaxDD | Sharpe | Sortino | Trades | Exp% | B&H |");
  lines.push("|-----|--------|-----|------|--------|------|-----|-----|-------|--------|---------|--------|------|-----|");
  for (const r of rows) {
    const ret = r.totalReturnPercent >= 0 ? `+${r.totalReturnPercent.toFixed(2)}%` : `${r.totalReturnPercent.toFixed(2)}%`;
    const bmark = r.benchmarkReturnPercent >= 0 ? `+${r.benchmarkReturnPercent.toFixed(2)}%` : `${r.benchmarkReturnPercent.toFixed(2)}%`;
    const pf = r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2);
    const sortino = r.sortino === Infinity ? "∞" : r.sortino.toFixed(2);
    lines.push(`| ${r.version} | ${r.symbol} | ${r.interval} | ${r.klinesCount} | ${ret} | ${r.cagr.toFixed(2)}% | ${pf} | ${r.winRate.toFixed(1)} | ${r.maxDrawdownPercent.toFixed(2)}% | ${r.sharpe.toFixed(2)} | ${sortino} | ${r.trades} | ${r.exposurePercent.toFixed(1)}% | ${bmark} |`);
  }
  fs.writeFileSync("V1_V2_COMPARISON.md", lines.join("\n"));
}

interface SubPeriodResult {
  version: string;
  symbol: string;
  interval: string;
  period: string;
  start: string;
  end: string;
  totalReturnPercent: number;
  profitFactor: number;
  maxDrawdownPercent: number;
  trades: number;
  winRate: number;
  sharpe: number;
}

const SUB_PERIODS = [
  { label: "2021 (bull)", start: "2021-01-01", end: "2021-12-31" },
  { label: "2022 (bear)", start: "2022-01-01", end: "2022-12-31" },
  { label: "2023-2024", start: "2023-01-01", end: "2024-12-31" },
  { label: "2025-2026", start: "2025-01-01", end: "2026-06-20" },
] as const;

const VALIDATED_CONFIGS = [
  { symbol: "BTCUSDT", interval: "4h", version: "v1", label: "BTC 4h v1", stratCfg: DEFAULT_STRATEGY_CONFIG },
  { symbol: "BTCUSDT", interval: "1d", version: "v2", label: "BTC 1d v2", stratCfg: V2_STRATEGY_CONFIG },
  { symbol: "ETHUSDT", interval: "1d", version: "v2", label: "ETH 1d v2", stratCfg: V2_STRATEGY_CONFIG },
] as const;

function printSubPeriodTable(rows: SubPeriodResult[]): void {
  console.log("\n═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════");
  console.log("  SUB-PERIOD VALIDATION — selected configs, max history, no optimization");
  console.log("═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════");
  const hdr =
    "Config".padEnd(15) +
    "Period".padEnd(20) +
    "Return%".padStart(10) +
    "PF".padStart(7) +
    "WR%".padStart(7) +
    "MaxDD%".padStart(9) +
    "Sharpe".padStart(8) +
    "Trades".padStart(7);
  console.log(hdr);
  console.log("─".repeat(100));
  let lastConfig = "";
  for (const r of rows) {
    if (r.version !== lastConfig) {
      if (lastConfig) console.log("─".repeat(100));
      lastConfig = r.version;
    }
    const ret = r.totalReturnPercent >= 0 ? `+${r.totalReturnPercent.toFixed(2)}` : `${r.totalReturnPercent.toFixed(2)}`;
    const pf = r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2);
    console.log(
      r.version.padEnd(15) +
      r.period.padEnd(20) +
      ret.padStart(10) +
      pf.padStart(7) +
      `${r.winRate.toFixed(1)}`.padStart(7) +
      `${r.maxDrawdownPercent.toFixed(2)}`.padStart(9) +
      `${r.sharpe.toFixed(2)}`.padStart(8) +
      `${r.trades}`.padStart(7)
    );
  }
  console.log("═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════");
}

async function runSubPeriodValidation(): Promise<void> {
  const FULL_START = "2021-01-01";
  const FULL_END = "2026-06-20";
  const allRows: SubPeriodResult[] = [];

  for (const cfg of VALIDATED_CONFIGS) {
    console.log(`\n  Loading full klines: ${cfg.symbol} ${cfg.interval} ${FULL_START}→${FULL_END}...`);
    const fullKlines = await loadKlines(cfg.symbol, cfg.interval, FULL_START, FULL_END);
    const dailyKlines = cfg.stratCfg.regimeFilterEmaPeriod > 0
      ? await loadKlines(cfg.symbol, "1d", FULL_START, FULL_END)
      : undefined;
    console.log(`  Loaded ${fullKlines.length} klines`);

    for (const sp of SUB_PERIODS) {
      const startMs = new Date(sp.start).getTime();
      const endMs = new Date(sp.end).getTime();
      const filtered = fullKlines.filter((k) => k.openTime >= startMs && k.openTime <= endMs);
      const filteredDaily = dailyKlines?.filter((k) => k.openTime >= startMs && k.openTime <= endMs);

      if (filtered.length < 100) {
        console.log(`  ${cfg.label} ${sp.label}: skipped (${filtered.length} bars, too few)`);
        continue;
      }

      const btCfg = {
        symbol: cfg.symbol,
        interval: cfg.interval,
        startDate: sp.start,
        endDate: sp.end,
        initialEquity: 10000,
        riskPerTrade: 0.01,
        maxLeverage: 3,
        commissionRate: 0.0004,
        slippage: 0.0001,
      };
      const result = runBacktest(filtered, cfg.stratCfg, btCfg, filteredDaily);
      allRows.push({
        version: cfg.label,
        symbol: cfg.symbol,
        interval: cfg.interval,
        period: sp.label,
        start: sp.start,
        end: sp.end,
        totalReturnPercent: result.metrics.totalReturnPercent,
        profitFactor: result.metrics.profitFactor,
        maxDrawdownPercent: result.metrics.maxDrawdownPercent,
        trades: result.metrics.totalTrades,
        winRate: result.metrics.winRate,
        sharpe: result.metrics.sharpeRatio,
      });
    }
  }
  printSubPeriodTable(allRows);
  writeSubPeriodMarkdown(allRows);
}

function writeSubPeriodMarkdown(rows: SubPeriodResult[]): void {
  const lines: string[] = [];
  lines.push("# Sub-Period Validation\n");
  lines.push("Selected configs tested across market regimes (2021–2026). No parameter optimization.\n");
  lines.push("| Config | Period | Return | PF | WR% | MaxDD | Sharpe | Trades |");
  lines.push("|--------|--------|--------|-----|-----|-------|--------|--------|");
  let lastConfig = "";
  for (const r of rows) {
    if (r.version !== lastConfig) {
      if (lastConfig) lines.push("|---|---|---|---|---|---|---|---|");
      lastConfig = r.version;
    }
    const ret = r.totalReturnPercent >= 0 ? `+${r.totalReturnPercent.toFixed(2)}%` : `${r.totalReturnPercent.toFixed(2)}%`;
    const pf = r.profitFactor === Infinity ? "∞" : r.profitFactor.toFixed(2);
    lines.push(`| ${r.version} | ${r.period} | ${ret} | ${pf} | ${r.winRate.toFixed(1)} | ${r.maxDrawdownPercent.toFixed(2)}% | ${r.sharpe.toFixed(2)} | ${r.trades} |`);
  }
  fs.writeFileSync("SUB_PERIOD_VALIDATION.md", lines.join("\n"));
  console.log("\nSaved to SUB_PERIOD_VALIDATION.md");
}

async function main() {
  const mode = process.argv[2] ?? "single";

  if (mode === "validate") {
    await runSubPeriodValidation();
    return;
  }

  if (mode === "compare") {
    console.log("Running v1 vs v2 comparison on equal windows...\n");
    const allRows: MatrixRow[] = [];
    for (const symbol of SYMBOLS) {
      for (const interval of INTERVALS) {
        const dailyKlines = await loadKlines(symbol, "1d", WINDOW_START, WINDOW_END);
        console.log(`  ${symbol} ${interval}: loading...`);
        const v1 = await runSingle(symbol, interval, WINDOW_START, WINDOW_END, DEFAULT_STRATEGY_CONFIG, "v1");
        const v2 = await runSingle(symbol, interval, WINDOW_START, WINDOW_END, V2_STRATEGY_CONFIG, "v2", dailyKlines);
        allRows.push(v1, v2);
      }
    }
    printComparisonTable(allRows);
    writeComparisonMarkdown(allRows);
    console.log("\nSaved to V1_V2_COMPARISON.md");
    return;
  }

  const stratCfg = DEFAULT_STRATEGY_CONFIG;
  const cfg = {
    symbol: "BTCUSDT",
    interval: "4h",
    startDate: "2025-06-20",
    endDate: "2026-06-20",
    initialEquity: 10000,
    riskPerTrade: 0.01,
    maxLeverage: 3,
    commissionRate: 0.0004,
    slippage: 0.0001,
  };

  console.log(`Loading klines: ${cfg.symbol} ${cfg.interval} from ${cfg.startDate} to ${cfg.endDate}...`);
  const klines = await loadKlines(cfg.symbol, cfg.interval, cfg.startDate, cfg.endDate);
  console.log(`Loaded ${klines.length} klines`);

  console.log("Running backtest...");
  const result = runBacktest(klines, stratCfg, cfg);

  printMetrics(result.metrics);

  const bmark = result.metrics.benchmarkReturn >= 0 ? `+${(result.metrics.benchmarkReturn * 100).toFixed(2)}%` : `${(result.metrics.benchmarkReturn * 100).toFixed(2)}%`;
  const lines: string[] = [];
  lines.push("# Backtest Report\n");
  lines.push(`**Symbol:** ${result.metrics.symbol} | **Interval:** ${result.metrics.interval} | **Period:** ${result.metrics.period}\n`);
  lines.push("## Metrics\n");
  lines.push("| Metric | Value |");
  lines.push("|---|---|");
  lines.push(`| Initial Equity | $${formatCurrency(result.metrics.initialEquity)} |`);
  lines.push(`| Final Equity | $${formatCurrency(result.metrics.finalEquity)} |`);
  lines.push(`| Total Return | ${result.metrics.totalReturnPercent >= 0 ? "+" : ""}${result.metrics.totalReturnPercent.toFixed(2)}% |`);
  lines.push(`| CAGR | ${(result.metrics.cagr * 100).toFixed(2)}% |`);
  lines.push(`| Benchmark (B&H) | ${bmark} |`);
  lines.push(`| Win Rate | ${result.metrics.winRate.toFixed(1)}% |`);
  lines.push(`| Profit Factor | ${result.metrics.profitFactor === Infinity ? "∞" : result.metrics.profitFactor.toFixed(2)} |`);
  lines.push(`| Max Drawdown | ${result.metrics.maxDrawdownPercent.toFixed(2)}% |`);
  lines.push(`| Sharpe (daily) | ${result.metrics.sharpeRatio.toFixed(2)} |`);
  lines.push(`| Sortino (daily) | ${result.metrics.sortinoRatio === Infinity ? "∞" : result.metrics.sortinoRatio.toFixed(2)} |`);
  lines.push(`| Total Trades | ${result.metrics.totalTrades} (${result.metrics.longTrades}L / ${result.metrics.shortTrades}S) |`);
  lines.push(`| Exposure | ${result.metrics.exposurePercent.toFixed(1)}% |`);
  lines.push(`| Total Fees | $${formatCurrency(result.metrics.totalFees)} |`);
  if (result.trades.length > 0) {
    lines.push("\n## Trades\n");
    lines.push("| # | Side | Entry | Exit | PnL | PnL% | Reason | Entry Date | Exit Date |");
    lines.push("|---|------|-------|------|-----|------|--------|------------|-----------|");
    for (const t of result.trades) {
      const entryDate = new Date(t.entryTime).toISOString().slice(0, 16).replace("T", " ");
      const exitDate = new Date(t.exitTime).toISOString().slice(0, 16).replace("T", " ");
      const pnl = t.pnl >= 0 ? `+$${formatCurrency(t.pnl)}` : `-$${formatCurrency(Math.abs(t.pnl))}`;
      const pct = t.pnlPercent >= 0 ? `+${t.pnlPercent.toFixed(2)}%` : `${t.pnlPercent.toFixed(2)}%`;
      lines.push(`| ${t.id} | ${t.side} | ${formatCurrency(t.entryPrice)} | ${formatCurrency(t.exitPrice)} | ${pnl} | ${pct} | ${t.exitReason} | ${entryDate} | ${exitDate} |`);
    }
  }
  fs.writeFileSync("BACKTEST_REPORT.md", lines.join("\n"));
  fs.writeFileSync("BACKTEST_REPORT.json", JSON.stringify({ metrics: result.metrics, trades: result.trades }, null, 2));
  console.log("Reports saved to BACKTEST_REPORT.md and BACKTEST_REPORT.json");
}

main().catch(console.error);
