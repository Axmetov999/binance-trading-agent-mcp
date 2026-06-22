import type { OHLCV, Trade } from "../types.js";
import type { MRConfig, PrecomputedData } from "./strategies.js";
import { computeAllIndicators } from "./strategies.js";

export interface MRBacktestResult {
  trades: Trade[];
  equityCurve: { time: number; equity: number }[];
  metrics: MRMetrics;
}

export interface MRMetrics {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  profitFactor: number;
  totalReturnPct: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  totalFees: number;
  avgTrade: number;
}

export interface MRBacktestConfig {
  commissionRate: number;
  slippage: number;
  riskPerTrade: number;
  maxLeverage: number;
  initialEquity: number;
}

type SignalFn = (
  klines: OHLCV[],
  index: number,
  data: PrecomputedData,
  cfg: MRConfig,
  position: { side: "LONG" | "SHORT" } | null,
  lastTradeBar: number
) => { type: "LONG" | "SHORT"; price: number; stopLoss: number; takeProfit: number; time: number; label: string } | null;

export function runMRBacktest(
  klines: OHLCV[],
  strategyFn: SignalFn,
  mrConfig: MRConfig,
  btConfig: MRBacktestConfig,
): MRBacktestResult {
  const data = computeAllIndicators(klines, mrConfig);
  const trades: Trade[] = [];
  const equityCurve: { time: number; equity: number }[] = [];
  let equity = btConfig.initialEquity;
  let position: { side: "LONG" | "SHORT"; entryPrice: number; stopLoss: number; takeProfit: number; entryTime: number; quantity: number; leverage: number } | null = null;
  let tradeId = 0;
  let peakEquity = equity;
  let maxDrawdown = 0;
  let lastTradeBar = -100;

  for (let i = 1; i < klines.length; i++) {
    const bar = klines[i];

    // Check exit first
    if (position) {
      let exitReason: "STOP_LOSS" | "TAKE_PROFIT" | "SIGNAL" | null = null;
      let exitPrice = 0;

      if (position.side === "LONG") {
        if (bar.low <= position.stopLoss) {
          exitReason = "STOP_LOSS";
          exitPrice = position.stopLoss;
        } else if (position.takeProfit < Infinity && bar.high >= position.takeProfit) {
          exitReason = "TAKE_PROFIT";
          exitPrice = position.takeProfit;
        }
      } else {
        if (bar.high >= position.stopLoss) {
          exitReason = "STOP_LOSS";
          exitPrice = position.stopLoss;
        } else if (position.takeProfit > -Infinity && bar.low <= position.takeProfit) {
          exitReason = "TAKE_PROFIT";
          exitPrice = position.takeProfit;
        }
      }

      // Check liquidation (simplified: 95% of margin lost)
      const unrealizedPnl = position.side === "LONG"
        ? (bar.close - position.entryPrice) * position.quantity
        : (position.entryPrice - bar.close) * position.quantity;
      if (unrealizedPnl < -(position.quantity * position.entryPrice * 0.95)) {
        exitReason = "STOP_LOSS";
        exitPrice = bar.close;
      }

      // Check MR exit signal
      if (!exitReason) {
        const exitSignal = strategyFn(klines, i, data, mrConfig, position, lastTradeBar);
        if (exitSignal) {
          exitReason = "SIGNAL";
          exitPrice = exitSignal.price;
        }
      }

      if (exitReason) {
        const trade = closeMRPosition(position, exitPrice, exitReason, btConfig, equity);
        trades.push(trade);
        equity += trade.pnl;
        position = null;
        lastTradeBar = i;
      }
    }

    // Check entry
    if (!position && equity > 0) {
      const signal = strategyFn(klines, i, data, mrConfig, null, lastTradeBar);
      if (signal) {
        const result = openMRPosition(signal, equity, btConfig, tradeId++);
        if (result) {
          position = result;
          equity -= position.quantity * position.entryPrice * btConfig.commissionRate;
        }
      }
    }

    if (equity > peakEquity) peakEquity = equity;
    const dd = peakEquity > 0 ? (peakEquity - equity) / peakEquity : 0;
    if (dd > maxDrawdown) maxDrawdown = dd;
    equityCurve.push({ time: bar.openTime, equity });
  }

  // Close remaining position
  if (position) {
    const lastBar = klines[klines.length - 1];
    const trade = closeMRPosition(position, lastBar.close, "SIGNAL", btConfig, equity);
    trades.push(trade);
    equity += trade.pnl;
  }

  const metrics = computeMRMetrics(trades, btConfig.initialEquity, equity, maxDrawdown, equityCurve);
  return { trades, equityCurve, metrics };
}

function openMRPosition(
  signal: { type: "LONG" | "SHORT"; price: number; stopLoss: number; takeProfit: number; time: number },
  equity: number,
  cfg: MRBacktestConfig,
  id: number
): { side: "LONG" | "SHORT"; entryPrice: number; stopLoss: number; takeProfit: number; entryTime: number; quantity: number; leverage: number } | null {
  const riskAmount = equity * cfg.riskPerTrade;
  const stopDistance = Math.abs(signal.price - signal.stopLoss);
  if (stopDistance <= 0) return null;

  const rawQty = riskAmount / stopDistance;
  const maxNotional = (equity * cfg.maxLeverage) / signal.price;
  const quantity = Math.min(rawQty, maxNotional);

  if (quantity <= 0 || signal.price * quantity < 5) return null; // min notional $5

  const slippageAdj = signal.type === "LONG"
    ? signal.price * (1 + cfg.slippage)
    : signal.price * (1 - cfg.slippage);

  const margin = (quantity * slippageAdj) / cfg.maxLeverage;

  return {
    side: signal.type,
    entryPrice: slippageAdj,
    stopLoss: signal.type === "LONG" ? signal.stopLoss : signal.stopLoss,
    takeProfit: signal.takeProfit,
    entryTime: signal.time,
    quantity,
    leverage: cfg.maxLeverage,
  };
}

function closeMRPosition(
  position: { side: "LONG" | "SHORT"; entryPrice: number; stopLoss: number; takeProfit: number; entryTime: number; quantity: number; leverage: number },
  exitPrice: number,
  reason: "STOP_LOSS" | "TAKE_PROFIT" | "SIGNAL",
  cfg: MRBacktestConfig,
  equity: number
): Trade {
  const slippageAdj = position.side === "LONG"
    ? exitPrice * (1 - cfg.slippage)
    : exitPrice * (1 + cfg.slippage);

  const priceDiff = position.side === "LONG"
    ? slippageAdj - position.entryPrice
    : position.entryPrice - slippageAdj;

  const grossPnl = priceDiff * position.quantity;
  const entryFee = position.entryPrice * position.quantity * cfg.commissionRate;
  const exitFee = slippageAdj * position.quantity * cfg.commissionRate;
  const fees = entryFee + exitFee;
  const pnl = grossPnl - fees;
  const pnlPercent = equity > 0 ? (pnl / equity) * 100 : 0;

  return {
    id: 0,
    side: position.side,
    entryTime: position.entryTime,
    entryPrice: position.entryPrice,
    exitTime: Date.now(),
    exitPrice: slippageAdj,
    exitReason: reason,
    quantity: position.quantity,
    pnl,
    pnlPercent,
    leverage: position.leverage,
    fees,
  };
}

function computeMRMetrics(
  trades: Trade[],
  initialEquity: number,
  finalEquity: number,
  maxDrawdown: number,
  equityCurve: { time: number; equity: number }[]
): MRMetrics {
  const winners = trades.filter(t => t.pnl > 0);
  const losers = trades.filter(t => t.pnl <= 0);
  const grossProfit = winners.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = Math.abs(losers.reduce((s, t) => s + t.pnl, 0));
  const totalFees = trades.reduce((s, t) => s + t.fees, 0);

  // Sharpe approximation
  let sharpe = 0;
  if (equityCurve.length > 1) {
    const dailyReturns: number[] = [];
    let prevEquity = equityCurve[0].equity;
    for (let i = 1; i < equityCurve.length; i++) {
      if (prevEquity > 0) dailyReturns.push((equityCurve[i].equity - prevEquity) / prevEquity);
      prevEquity = equityCurve[i].equity;
    }
    if (dailyReturns.length > 1) {
      const mean = dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length;
      const variance = dailyReturns.reduce((s, r) => s + (r - mean) ** 2, 0) / (dailyReturns.length - 1);
      const std = Math.sqrt(variance);
      sharpe = std > 0 ? (mean / std) * Math.sqrt(365) : 0;
    }
  }

  return {
    totalTrades: trades.length,
    winningTrades: winners.length,
    losingTrades: losers.length,
    winRate: trades.length > 0 ? (winners.length / trades.length) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0,
    totalReturnPct: initialEquity > 0 ? ((finalEquity - initialEquity) / initialEquity) * 100 : 0,
    maxDrawdownPct: maxDrawdown * 100,
    sharpeRatio: sharpe,
    totalFees,
    avgTrade: trades.length > 0 ? (finalEquity - initialEquity) / trades.length : 0,
  };
}

function getValFromResults(results: { value: number; index: number }[], index: number): number | undefined {
  return results.find(v => v.index === index)?.value;
}
