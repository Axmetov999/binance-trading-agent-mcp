import pino from "pino";
import type { BacktestConfig, BacktestMetrics, OHLCV, Position, StrategyConfig, Trade } from "./types.js";
import { computeIndicators, evaluateSignal, updateTrailingStop } from "./strategy.js";
import { calculateMetrics } from "./metrics.js";
import type { FilterContext, ResearchConfig } from "../research/types.js";
import { evaluateAllFilters, isConfluenceSatisfied } from "../research/confluence.js";
import { evaluateVolume } from "../research/volume.js";
import { DEFAULT_RESEARCH_CONFIG } from "../research/types.js";

const logger = pino({ name: "backtest-engine" });

export interface BacktestResult {
  trades: Trade[];
  metrics: BacktestMetrics;
  equityCurve: { time: number; equity: number }[];
}

export function runBacktest(
  klines: OHLCV[],
  strategyCfg: StrategyConfig,
  backtestCfg: BacktestConfig,
  dailyKlines?: OHLCV[],
  filterCtx?: FilterContext,
  researchCfg?: ResearchConfig
): BacktestResult {
  const indicators = computeIndicators(klines, strategyCfg, dailyKlines);
  const trades: Trade[] = [];
  const equityCurve: { time: number; equity: number }[] = [];
  let equity = backtestCfg.initialEquity;
  let position: Position | null = null;
  let tradeId = 0;
  let peakEquity = equity;
  let maxDrawdown = 0;

  const volumeFilterCfg: ResearchConfig = {
    ...DEFAULT_RESEARCH_CONFIG,
    volumeEnabled: strategyCfg.volumeFilterEnabled,
    volumeSpikeMultiplier: strategyCfg.volumeSpikeMultiplier,
    volumeObvPeriod: strategyCfg.volumeObvPeriod,
    fundingEnabled: false,
    openInterestEnabled: false,
    fearGreedEnabled: false,
  };

  for (let i = 1; i < klines.length; i++) {
    const bar = klines[i];

    if (position) {
      const atrVal = indicators.atrByTime.get(bar.openTime) ?? 0;
      position = updateTrailingStop(position, bar, atrVal, strategyCfg);

      const exitResult = checkExit(position, bar);
      if (exitResult) {
        const trade = closePosition(position, exitResult.price, exitResult.time, exitResult.reason, backtestCfg, equity);
        trades.push(trade);
        equity += trade.pnl;
        position = null;
      }
    }

    const signal = evaluateSignal(klines, i, indicators, strategyCfg, position, dailyKlines);

    let signalAllowed = true;
    if (signal && signal.type !== "FLAT") {
      if (strategyCfg.volumeFilterEnabled) {
        const volResult = evaluateVolume(klines, i, volumeFilterCfg);
        signalAllowed = signal.type === "LONG" ? volResult.longAllowed : volResult.shortAllowed;
      }
      if (signalAllowed && filterCtx && researchCfg) {
        const filterResult = evaluateAllFilters(klines, i, filterCtx, researchCfg);
        signalAllowed = isConfluenceSatisfied(filterResult, signal.type);
      }
    }

    if (signal && signalAllowed && !position && signal.type !== "FLAT") {
      position = openPosition(signal.type, signal.entryPrice, signal.stopLoss, signal.takeProfit, signal.time, equity, backtestCfg, tradeId++);
    } else if (signal && signalAllowed && position && signal.type !== position.side) {
      if (position) {
        const closeResult = closePosition(position, bar.close, bar.openTime, "SIGNAL", backtestCfg, equity);
        trades.push(closeResult);
        equity += closeResult.pnl;
        position = null;
      }
      if (signal.type !== "FLAT") {
        position = openPosition(signal.type, signal.entryPrice, signal.stopLoss, signal.takeProfit, signal.time, equity, backtestCfg, tradeId++);
      }
    }

    if (equity > peakEquity) peakEquity = equity;
    const dd = (peakEquity - equity) / peakEquity;
    if (dd > maxDrawdown) maxDrawdown = dd;

    equityCurve.push({ time: bar.openTime, equity });
  }

  if (position) {
    const lastBar = klines[klines.length - 1];
    const trade = closePosition(position, lastBar.close, lastBar.openTime, "SIGNAL", backtestCfg, equity);
    trades.push(trade);
    equity += trade.pnl;
    position = null;
  }

  const barMs = klines.length > 1 ? klines[1].openTime - klines[0].openTime : 3_600_000;
  const metrics = calculateMetrics(trades, backtestCfg, equity, maxDrawdown, klines, equityCurve, barMs);
  return { trades, metrics, equityCurve };
}

interface ExitResult {
  price: number;
  time: number;
  reason: "SIGNAL" | "STOP_LOSS" | "TAKE_PROFIT";
}

function checkExit(position: Position, bar: OHLCV): ExitResult | null {
  if (position.side === "LONG") {
    if (bar.low <= position.stopLoss) {
      return { price: position.stopLoss, time: bar.openTime, reason: "STOP_LOSS" };
    }
    if (position.takeProfit !== Infinity && bar.high >= position.takeProfit) {
      return { price: position.takeProfit, time: bar.openTime, reason: "TAKE_PROFIT" };
    }
  } else {
    if (bar.high >= position.stopLoss) {
      return { price: position.stopLoss, time: bar.openTime, reason: "STOP_LOSS" };
    }
    if (position.takeProfit !== -Infinity && bar.low <= position.takeProfit) {
      return { price: position.takeProfit, time: bar.openTime, reason: "TAKE_PROFIT" };
    }
  }
  return null;
}

function openPosition(
  side: "LONG" | "SHORT",
  price: number,
  stopLoss: number,
  takeProfit: number,
  time: number,
  equity: number,
  cfg: BacktestConfig,
  id: number
): Position {
  const riskAmount = equity * cfg.riskPerTrade;
  const stopDistance = Math.abs(price - stopLoss);
  const rawQty = riskAmount / stopDistance;
  const maxNotional = (equity * cfg.maxLeverage) / price;
  const quantity = Math.min(rawQty, maxNotional);
  const slippageAdj = side === "LONG" ? price * (1 + cfg.slippage) : price * (1 - cfg.slippage);

  return {
    id,
    side,
    entryPrice: slippageAdj,
    entryTime: time,
    quantity,
    stopLoss,
    takeProfit,
    leverage: Math.min(cfg.maxLeverage, (quantity * slippageAdj) / equity),
    trailingHigh: slippageAdj,
    trailingLow: slippageAdj,
  };
}

function closePosition(
  position: Position,
  exitPrice: number,
  exitTime: number,
  reason: "SIGNAL" | "STOP_LOSS" | "TAKE_PROFIT",
  cfg: BacktestConfig,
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
    id: position.id,
    side: position.side,
    entryTime: position.entryTime,
    entryPrice: position.entryPrice,
    exitTime,
    exitPrice: slippageAdj,
    exitReason: reason,
    quantity: position.quantity,
    pnl,
    pnlPercent,
    leverage: position.leverage,
    fees,
  };
}
