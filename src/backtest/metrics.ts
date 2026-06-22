import type { BacktestMetrics, OHLCV, Trade } from "./types.js";

const MS_PER_DAY = 86_400_000;

export function dailyResample(equityCurve: { time: number; equity: number }[]): { day: string; equity: number }[] {
  if (equityCurve.length === 0) return [];
  const buckets = new Map<string, { time: number; equity: number }>();
  for (const pt of equityCurve) {
    const day = new Date(pt.time).toISOString().slice(0, 10);
    const existing = buckets.get(day);
    if (!existing || pt.time > existing.time) {
      buckets.set(day, { time: pt.time, equity: pt.equity });
    }
  }
  return Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, v]) => ({ day: new Date(v.time).toISOString().slice(0, 10), equity: v.equity }));
}

export function computeSharpe(dailyEquity: { day: string; equity: number }[]): number {
  if (dailyEquity.length < 2) return 0;
  const returns: number[] = [];
  for (let i = 1; i < dailyEquity.length; i++) {
    const prev = dailyEquity[i - 1].equity;
    if (prev > 0) returns.push((dailyEquity[i].equity - prev) / prev);
  }
  if (returns.length < 2) return 0;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance = returns.reduce((s, r) => s + (r - mean) ** 2, 0) / (returns.length - 1);
  const std = Math.sqrt(variance);
  return std > 0 ? (mean / std) * Math.sqrt(365) : 0;
}

export function computeSortino(dailyEquity: { day: string; equity: number }[]): number {
  if (dailyEquity.length < 2) return 0;
  const returns: number[] = [];
  for (let i = 1; i < dailyEquity.length; i++) {
    const prev = dailyEquity[i - 1].equity;
    if (prev > 0) returns.push((dailyEquity[i].equity - prev) / prev);
  }
  if (returns.length < 2) return 0;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const downsideReturns = returns.filter((r) => r < 0);
  if (downsideReturns.length === 0) return mean > 0 ? Infinity : 0;
  const downsideVariance = downsideReturns.reduce((s, r) => s + r ** 2, 0) / downsideReturns.length;
  const downsideStd = Math.sqrt(downsideVariance);
  return downsideStd > 0 ? (mean / downsideStd) * Math.sqrt(365) : 0;
}

export function computeCagr(initialEquity: number, finalEquity: number, days: number): number {
  if (days <= 0 || initialEquity <= 0) return 0;
  return (finalEquity / initialEquity) ** (365 / days) - 1;
}

export function computeBuyAndHold(klines: OHLCV[]): number {
  if (klines.length < 2) return 0;
  return (klines[klines.length - 1].close - klines[0].close) / klines[0].close;
}

export function computeMaxConsecLosses(trades: Trade[]): number {
  let max = 0;
  let current = 0;
  for (const t of trades) {
    if (t.pnl <= 0) {
      current++;
      if (current > max) max = current;
    } else {
      current = 0;
    }
  }
  return max;
}

export function computeExposurePercent(trades: Trade[], totalBars: number, barMs: number): number {
  if (totalBars <= 0 || trades.length === 0) return 0;
  const totalMs = totalBars * barMs;
  let inPositionMs = 0;
  for (const t of trades) {
    inPositionMs += t.exitTime - t.entryTime;
  }
  return Math.min((inPositionMs / totalMs) * 100, 100);
}

export function computePeriodDays(klines: OHLCV[]): number {
  if (klines.length < 2) return 0;
  return (klines[klines.length - 1].openTime - klines[0].openTime) / MS_PER_DAY;
}

export function calculateMetrics(
  trades: Trade[],
  cfg: { symbol: string; interval: string; initialEquity: number },
  finalEquity: number,
  maxDrawdown: number,
  klines: OHLCV[],
  equityCurve: { time: number; equity: number }[],
  barMs: number
): BacktestMetrics {
  const winners = trades.filter((t) => t.pnl > 0);
  const losers = trades.filter((t) => t.pnl <= 0);
  const totalReturn = finalEquity - cfg.initialEquity;
  const grossProfit = winners.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = Math.abs(losers.reduce((s, t) => s + t.pnl, 0));
  const avgWin = winners.length > 0 ? grossProfit / winners.length : 0;
  const avgLoss = losers.length > 0 ? grossLoss / losers.length : 0;

  const dailyEq = dailyResample(equityCurve);
  const sharpe = computeSharpe(dailyEq);
  const sortino = computeSortino(dailyEq);

  const periodDays = computePeriodDays(klines);
  const cagr = computeCagr(cfg.initialEquity, finalEquity, periodDays);
  const benchmarkReturn = computeBuyAndHold(klines);
  const benchmarkCagr = computeCagr(cfg.initialEquity, cfg.initialEquity * (1 + benchmarkReturn), periodDays);

  const longs = trades.filter((t) => t.side === "LONG");
  const shorts = trades.filter((t) => t.side === "SHORT");

  const expectancyDollars = trades.length > 0 ? totalReturn / trades.length : 0;
  const expectancyPercent = cfg.initialEquity > 0 ? (expectancyDollars / cfg.initialEquity) * 100 : 0;
  const actualRR = avgLoss > 0 ? avgWin / avgLoss : avgWin > 0 ? Infinity : 0;
  const exposurePercent = computeExposurePercent(trades, klines.length, barMs);
  const maxConsecLosses = computeMaxConsecLosses(trades);

  const startStr = klines[0] ? new Date(klines[0].openTime).toISOString().slice(0, 10) : "";
  const endStr = klines.length > 0 ? new Date(klines[klines.length - 1].openTime).toISOString().slice(0, 10) : "";

  return {
    symbol: cfg.symbol,
    interval: cfg.interval,
    period: `${startStr} → ${endStr}`,
    initialEquity: cfg.initialEquity,
    finalEquity,
    totalReturn,
    totalReturnPercent: (totalReturn / cfg.initialEquity) * 100,
    winRate: trades.length > 0 ? (winners.length / trades.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0,
    maxDrawdown,
    maxDrawdownPercent: maxDrawdown * 100,
    sharpeRatio: sharpe,
    sortinoRatio: sortino,
    totalTrades: trades.length,
    winningTrades: winners.length,
    losingTrades: losers.length,
    avgWin,
    avgLoss,
    avgTrade: trades.length > 0 ? totalReturn / trades.length : 0,
    expectancyDollars,
    expectancyPercent,
    actualRR,
    exposurePercent,
    maxConsecLosses,
    totalFees: trades.reduce((s, t) => s + t.fees, 0),
    longTrades: longs.length,
    shortTrades: shorts.length,
    cagr,
    benchmarkReturn,
    benchmarkCagr,
  };
}
