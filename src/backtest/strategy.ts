import type { IndicatorResult, OHLCV, Position, StrategyConfig, StrategySignal } from "./types.js";
import { atr, ema, emaAt, rsi } from "./indicators.js";

export interface PrecomputedIndicators {
  emaFast: IndicatorResult[];
  emaSlow: IndicatorResult[];
  rsi: IndicatorResult[];
  atr: IndicatorResult[];
  regimeEma: IndicatorResult[];
  atrByTime: Map<number, number>;
}

export function computeIndicators(klines: OHLCV[], cfg: StrategyConfig, dailyKlines?: OHLCV[]): PrecomputedIndicators {
  const closes = klines.map((k) => k.close);
  const dailyCloses = dailyKlines ? dailyKlines.map((k) => k.close) : [];
  const atrResults = atr(klines, cfg.atrPeriod);
  const atrByTime = new Map<number, number>();
  for (const r of atrResults) {
    if (r.index < klines.length) {
      atrByTime.set(klines[r.index].openTime, r.value);
    }
  }
  return {
    emaFast: ema(closes, cfg.emaFast),
    emaSlow: ema(closes, cfg.emaSlow),
    rsi: rsi(closes, cfg.rsiPeriod),
    atr: atrResults,
    regimeEma: dailyKlines && dailyCloses.length >= cfg.regimeFilterEmaPeriod
      ? ema(dailyCloses, cfg.regimeFilterEmaPeriod)
      : [],
    atrByTime,
  };
}

function getVal(results: IndicatorResult[], index: number): number | undefined {
  const r = results.find((v) => v.index === index);
  return r?.value;
}

function crossoverAbove(fastPrev: number, fastCurr: number, slowPrev: number, slowCurr: number): boolean {
  return fastPrev <= slowPrev && fastCurr > slowCurr;
}

function crossoverBelow(fastPrev: number, fastCurr: number, slowPrev: number, slowCurr: number): boolean {
  return fastPrev >= slowPrev && fastCurr < slowCurr;
}

function getRegimeFilter(
  barTime: number,
  dailyKlines: OHLCV[],
  regimeEma: IndicatorResult[]
): "BULL" | "BEAR" | "NEUTRAL" {
  if (regimeEma.length === 0 || dailyKlines.length === 0) return "NEUTRAL";
  const barDate = new Date(barTime).toISOString().slice(0, 10);
  let dailyIdx = -1;
  for (let i = dailyKlines.length - 1; i >= 0; i--) {
    if (new Date(dailyKlines[i].openTime).toISOString().slice(0, 10) <= barDate) {
      dailyIdx = i;
      break;
    }
  }
  if (dailyIdx < 0) return "NEUTRAL";
  const emaVal = getVal(regimeEma, dailyIdx);
  if (emaVal == null) return "NEUTRAL";
  const close = dailyKlines[dailyIdx].close;
  return close > emaVal ? "BULL" : "BEAR";
}

export function updateTrailingStop(
  position: Position,
  bar: OHLCV,
  atrVal: number,
  cfg: StrategyConfig
): Position {
  if (!cfg.trailingStopEnabled) return position;
  const newHigh = Math.max(position.trailingHigh, bar.high);
  const newLow = Math.min(position.trailingLow, bar.low);
  let newStop = position.stopLoss;
  if (position.side === "LONG") {
    const chandelierStop = newHigh - atrVal * cfg.trailingAtrMultiplier;
    newStop = Math.max(position.stopLoss, chandelierStop);
  } else {
    const chandelierStop = newLow + atrVal * cfg.trailingAtrMultiplier;
    newStop = Math.min(position.stopLoss, chandelierStop);
  }
  return {
    ...position,
    trailingHigh: newHigh,
    trailingLow: newLow,
    stopLoss: newStop,
    takeProfit: cfg.trailingStopEnabled ? (position.side === "LONG" ? Infinity : -Infinity) : position.takeProfit,
  };
}

export function evaluateSignal(
  klines: OHLCV[],
  index: number,
  indicators: PrecomputedIndicators,
  cfg: StrategyConfig,
  position: Position | null,
  dailyKlines?: OHLCV[]
): StrategySignal | null {
  if (index < cfg.emaSlow) return null;
  if (index < 1) return null;

  const emaFastPrev = getVal(indicators.emaFast, index - 1);
  const emaFastCurr = getVal(indicators.emaFast, index);
  const emaSlowPrev = getVal(indicators.emaSlow, index - 1);
  const emaSlowCurr = getVal(indicators.emaSlow, index);
  const rsiVal = getVal(indicators.rsi, index);
  const atrVal = getVal(indicators.atr, index);

  if (emaFastPrev == null || emaFastCurr == null || emaSlowPrev == null || emaSlowCurr == null || rsiVal == null || atrVal == null) {
    return null;
  }

  const close = klines[index].close;
  const time = klines[index].openTime;

  const longCross = crossoverAbove(emaFastPrev, emaFastCurr, emaSlowPrev, emaSlowCurr);
  const shortCross = crossoverBelow(emaFastPrev, emaFastCurr, emaSlowPrev, emaSlowCurr);

  const inLongRsi = rsiVal >= cfg.rsiLongMin && rsiVal <= cfg.rsiLongMax;
  const inShortRsi = rsiVal >= cfg.rsiShortMin && rsiVal <= cfg.rsiShortMax;

  const regime = getRegimeFilter(time, dailyKlines ?? [], indicators.regimeEma);
  const regimeAllowLong = regime === "BULL" || regime === "NEUTRAL";
  const regimeAllowShort = regime === "BEAR" || regime === "NEUTRAL";

  if (longCross && inLongRsi && regimeAllowLong) {
    return {
      type: "LONG",
      entryPrice: close,
      stopLoss: close - atrVal * cfg.atrStopMultiplier,
      takeProfit: cfg.trailingStopEnabled ? Infinity : close + atrVal * cfg.atrTakeMultiplier,
      time,
    };
  }

  if (shortCross && inShortRsi && regimeAllowShort) {
    return {
      type: "SHORT",
      entryPrice: close,
      stopLoss: close + atrVal * cfg.atrStopMultiplier,
      takeProfit: cfg.trailingStopEnabled ? -Infinity : close - atrVal * cfg.atrTakeMultiplier,
      time,
    };
  }

  if (position) {
    if (position.side === "LONG" && shortCross && regimeAllowShort) {
      return {
        type: "SHORT",
        entryPrice: close,
        stopLoss: close + atrVal * cfg.atrStopMultiplier,
        takeProfit: cfg.trailingStopEnabled ? -Infinity : close - atrVal * cfg.atrTakeMultiplier,
        time,
      };
    }
    if (position.side === "SHORT" && longCross && regimeAllowLong) {
      return {
        type: "LONG",
        entryPrice: close,
        stopLoss: close - atrVal * cfg.atrStopMultiplier,
        takeProfit: cfg.trailingStopEnabled ? Infinity : close + atrVal * cfg.atrTakeMultiplier,
        time,
      };
    }
  }

  return null;
}
