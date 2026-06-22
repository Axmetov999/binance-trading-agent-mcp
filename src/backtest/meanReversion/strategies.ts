import type { OHLCV } from "../types.js";
import { atr, ema, rsi, vwap } from "./indicators.js";

export interface Signal {
  type: "LONG" | "SHORT";
  price: number;
  stopLoss: number;
  takeProfit: number;
  time: number;
  label: string;
}

export interface MRConfig {
  atrPeriod: number;
  atrStopMult: number;
  atrTargetMult: number;
  rsiEntryThreshold: number;
  rsiExitMid: number;
  bbPeriod: number;
  bbStdDev: number;
  bbExitMid: boolean;
  zscoreEntry: number;
  zscoreLookback: number;
  zscoreExit: number;
  minBarsBetween: number;
}

export const MR_CONFIGS: Record<string, MRConfig> = {
  rsiExtremes: {
    atrPeriod: 14, atrStopMult: 1.5, atrTargetMult: 2.0,
    rsiEntryThreshold: 25, rsiExitMid: 50,
    bbPeriod: 20, bbStdDev: 2, bbExitMid: true,
    zscoreEntry: 2.0, zscoreLookback: 20, zscoreExit: 0,
    minBarsBetween: 6,
  },
  vwapDeviation: {
    atrPeriod: 14, atrStopMult: 1.5, atrTargetMult: 1.5,
    rsiEntryThreshold: 30, rsiExitMid: 50,
    bbPeriod: 20, bbStdDev: 2, bbExitMid: true,
    zscoreEntry: 2.0, zscoreLookback: 20, zscoreExit: 0,
    minBarsBetween: 4,
  },
  bollingerBand: {
    atrPeriod: 14, atrStopMult: 1.5, atrTargetMult: 1.5,
    rsiEntryThreshold: 30, rsiExitMid: 50,
    bbPeriod: 20, bbStdDev: 2, bbExitMid: true,
    zscoreEntry: 2.0, zscoreLookback: 20, zscoreExit: 0,
    minBarsBetween: 6,
  },
};

export interface PrecomputedData {
  atrByTime: Map<number, number>;
  rsiResults: { value: number; index: number }[];
  vwapResults: { value: number; index: number }[];
  bbUpper: { value: number; index: number }[];
  bbMiddle: { value: number; index: number }[];
  bbLower: { value: number; index: number }[];
  emaMid: { value: number; index: number }[];
  emaFast: { value: number; index: number }[];
}

function getVal(results: { value: number; index: number }[], index: number): number | undefined {
  return results.find(v => v.index === index)?.value;
}

export function computeAllIndicators(klines: OHLCV[], cfg: MRConfig): PrecomputedData {
  const closes = klines.map(k => k.close);

  const atrResults = atr(klines, cfg.atrPeriod);
  const atrByTimeMap = new Map<number, number>();
  for (const r of atrResults) {
    if (r.index < klines.length) atrByTimeMap.set(klines[r.index].openTime, r.value);
  }

  const rsiResults = rsi(closes, cfg.rsiPeriod);
  const vwapResults = vwap(klines);

  const bb = (() => {
    const period = Math.max(cfg.bbPeriod, 20);
    const middle: { value: number; index: number }[] = [];
    const upper: { value: number; index: number }[] = [];
    const lower: { value: number; index: number }[] = [];
    let sum = 0;
    for (let i = 0; i < period; i++) sum += closes[i];
    let prev = sum / period;
    middle.push({ value: prev, index: period - 1 });
    for (let i = period; i < closes.length; i++) {
      prev = (prev * (period - 1) + closes[i]) / period;
      middle.push({ value: prev, index: i });
    }
    for (const m of middle) {
      const idx = m.index;
      let variance = 0;
      for (let j = idx - period + 1; j <= idx; j++) {
        variance += (closes[j] - m.value) ** 2;
      }
      const std = Math.sqrt(variance / period);
      upper.push({ value: m.value + cfg.bbStdDev * std, index: idx });
      lower.push({ value: m.value - cfg.bbStdDev * std, index: idx });
    }
    return { upper, middle, lower };
  })();

  const emaMidResults = ema(closes, 50);
  const emaFastResults = ema(closes, 9);

  return {
    atrByTime: atrByTimeMap,
    rsiResults,
    vwapResults: vwapResults,
    bbUpper: bb.upper,
    bbMiddle: bb.middle,
    bbLower: bb.lower,
    emaMid: emaMidResults,
    emaFast: emaFastResults,
  };
}

function getValFromResults(results: { value: number; index: number }[], index: number): number | undefined {
  return results.find(v => v.index === index)?.value;
}

function findLatestBefore(results: { value: number; index: number }[], index: number): number | undefined {
  let best: { value: number; index: number } | undefined;
  for (const r of results) {
    if (r.index <= index && (!best || r.index > best.index)) best = r;
  }
  return best?.value;
}

function rsiVal(results: { value: number; index: number }[], index: number): number | undefined {
  return results.find(v => v.index === index)?.value;
}

// Strategy 1: RSI Extremes - enter contrarian at RSI < 25 / > 75, exit to mean
export function rsiExtremesSignal(
  klines: OHLCV[],
  index: number,
  data: PrecomputedData,
  cfg: MRConfig,
  position: { side: "LONG" | "SHORT" } | null,
  lastTradeBar: number
): Signal | null {
  const bar = klines[index];
  if (!bar) return null;
  if (index < cfg.atrPeriod + 1) return null;
  if (index - lastTradeBar < cfg.minBarsBetween) return null;

  const atrVal = getValFromResults(data.atrByTime.size > 0 ? [...data.atrByTime.entries()].map(([k, v]) => ({ value: v, index: k })) : [], index) ?? findAtrForBar(data.atrByTime, index);
  if (!atrVal || atrVal <= 0) return null;

  const rsiVal2 = rsiVal(data.rsiResults, index);
  if (rsiVal2 == null) return null;

  if (!position) {
    // Long entry: RSI oversold
    if (rsiVal2 < cfg.rsiEntryThreshold) {
      return {
        type: "LONG",
        price: bar.close,
        stopLoss: bar.close - atrVal * cfg.atrStopMult,
        takeProfit: bar.close + atrVal * cfg.atrTargetMult,
        time: bar.openTime,
        label: `RSI_EXT_LONG(${rsiVal2.toFixed(1)})`,
      };
    }
    // Short entry: RSI overbought
    if (rsiVal2 > 100 - cfg.rsiEntryThreshold) {
      return {
        type: "SHORT",
        price: bar.close,
        stopLoss: bar.close + atrVal * cfg.atrStopMult,
        takeProfit: bar.close - atrVal * cfg.atrTargetMult,
        time: bar.openTime,
        label: `RSI_EXT_SHORT(${rsiVal2.toFixed(1)})`,
      };
    }
  }

  // Exit: RSI reverts to midpoint
  if (position?.side === "LONG" && rsiVal2 >= cfg.rsiExitMid) {
    return { type: "SHORT", price: bar.close, stopLoss: 0, takeProfit: 0, time: bar.openTime, label: "RSI_EXIT_MID" };
  }
  if (position?.side === "SHORT" && rsiVal2 <= 100 - cfg.rsiExitMid) {
    return { type: "LONG", price: bar.close, stopLoss: 0, takeProfit: 0, time: bar.openTime, label: "RSI_EXIT_MID" };
  }

  return null;
}

// Strategy 2: VWAP Deviation - enter when price deviates significantly from VWAP
export function vwapDeviationSignal(
  klines: OHLCV[],
  index: number,
  data: PrecomputedData,
  cfg: MRConfig,
  position: { side: "LONG" | "SHORT" } | null,
  lastTradeBar: number
): Signal | null {
  const bar = klines[index];
  if (!bar) return null;
  if (index < cfg.atrPeriod + 1) return null;
  if (index - lastTradeBar < cfg.minBarsBetween) return null;

  const atrVal = findAtrForBar(data.atrByTime, index);
  if (!atrVal || atrVal <= 0) return null;

  const vwapVal = findLatestBefore(data.vwapResults, index);
  if (vwapVal == null || vwapVal <= 0) return null;

  const deviation = (bar.close - vwapVal) / vwapVal;
  const bbMiddleVal = findLatestBefore(data.bbMiddle, index);
  if (!bbMiddleVal) return null;

  const ema9 = getValFromResults(data.emaFast, index);
  const ema50 = findLatestBefore(data.emaMid, index);
  const emaAligned = ema9 != null && ema50 != null && ((ema9 > ema50) || (ema9 < ema50));

  if (!position) {
    const deviationThreshold = atrVal / bar.close;

    // Long entry: price below VWAP significantly, mean reversion expected
    if (deviation < -deviationThreshold && bar.close < vwapVal * 0.998) {
      if (emaAligned) {
        return {
          type: "LONG",
          price: bar.close,
          stopLoss: bar.close - atrVal * cfg.atrStopMult,
          takeProfit: vwapVal,
          time: bar.openTime,
          label: `VWAP_LONG(dev=${(deviation * 100).toFixed(2)}%)`,
        };
      }
    }
    // Short entry: price above VWAP significantly
    if (deviation > deviationThreshold && bar.close > vwapVal * 1.002) {
      if (emaAligned) {
        return {
          type: "SHORT",
          price: bar.close,
          stopLoss: bar.close + atrVal * cfg.atrStopMult,
          takeProfit: vwapVal,
          time: bar.openTime,
          label: `VWAP_SHORT(dev=${(deviation * 100).toFixed(2)}%)`,
        };
      }
    }
  }

  // Exit when price returns to VWAP or EMA midpoint
  if (position?.side === "LONG" && bar.close >= vwapVal * 0.999) {
    return { type: "SHORT", price: bar.close, stopLoss: 0, takeProfit: 0, time: bar.openTime, label: "VWAP_EXIT" };
  }
  if (position?.side === "SHORT" && bar.close <= vwapVal * 1.001) {
    return { type: "LONG", price: bar.close, stopLoss: 0, takeProfit: 0, time: bar.openTime, label: "VWAP_EXIT" };
  }

  return null;
}

// Strategy 3: Bollinger Bands - enter at band extremes, exit at middle
export function bollingerSignal(
  klines: OHLCV[],
  index: number,
  data: PrecomputedData,
  cfg: MRConfig,
  position: { side: "LONG" | "SHORT" } | null,
  lastTradeBar: number
): Signal | null {
  const bar = klines[index];
  if (!bar) return null;
  if (index < cfg.bbPeriod + 1) return null;
  if (index - lastTradeBar < cfg.minBarsBetween) return null;

  const atrVal = findAtrForBar(data.atrByTime, index);
  if (!atrVal || atrVal <= 0) return null;

  const upper = getValFromResults(data.bbUpper, index);
  const lower = getValFromResults(data.bbLower, index);
  const middle = getValFromResults(data.bbMiddle, index);

  if (upper == null || lower == null || middle == null) return null;

  if (!position) {
    // Long entry: price touches or goes below lower band
    if (bar.close <= lower) {
      return {
        type: "LONG",
        price: bar.close,
        stopLoss: bar.close - atrVal * cfg.atrStopMult,
        takeProfit: middle,
        time: bar.openTime,
        label: `BB_LONG(lower=${lower.toFixed(4)})`,
      };
    }
    // Short entry: price touches or goes above upper band
    if (bar.close >= upper) {
      return {
        type: "SHORT",
        price: bar.close,
        stopLoss: bar.close + atrVal * cfg.atrStopMult,
        takeProfit: middle,
        time: bar.openTime,
        label: `BB_SHORT(upper=${upper.toFixed(4)})`,
      };
    }
  }

  // Exit at middle band
  if (position?.side === "LONG" && bar.close >= middle) {
    return { type: "SHORT", price: bar.close, stopLoss: 0, takeProfit: 0, time: bar.openTime, label: "BB_EXIT_MID" };
  }
  if (position?.side === "SHORT" && bar.close <= middle) {
    return { type: "LONG", price: bar.close, stopLoss: 0, takeProfit: 0, time: bar.openTime, label: "BB_EXIT_MID" };
  }

  return null;
}

function findAtrForBar(atrByTime: Map<number, number>, time: number): number | undefined {
  // Find closest ATR value
  let best: number | undefined;
  let bestDiff = Infinity;
  for (const [t, v] of atrByTime) {
    const diff = Math.abs(t - time);
    if (diff < bestDiff) { bestDiff = diff; best = v; }
  }
  return best;
}
