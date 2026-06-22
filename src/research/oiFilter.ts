import type { OpenInterest, FilterResult, ResearchConfig } from "./types.js";
import type { OHLCV } from "../backtest/types.js";

export function getOIForTime(
  oiData: OpenInterest[],
  time: number
): OpenInterest | null {
  let closest: OpenInterest | null = null;
  for (const oi of oiData) {
    if (oi.timestamp <= time) {
      closest = oi;
    } else {
      break;
    }
  }
  return closest;
}

export function evaluateOpenInterest(
  oiData: OpenInterest[],
  klines: OHLCV[],
  index: number,
  cfg: ResearchConfig
): FilterResult {
  if (!cfg.openInterestEnabled || oiData.length === 0 || index < cfg.openInterestLookback) {
    return { longAllowed: true, shortAllowed: true, score: 0 };
  }

  const time = klines[index].openTime;
  const currentOI = getOIForTime(oiData, time);
  if (!currentOI) return { longAllowed: true, shortAllowed: true, score: 0 };

  const lookbackTime = time - cfg.openInterestLookback * 4 * 3600000;
  const pastOI = getOIForTime(oiData, lookbackTime);
  if (!pastOI) return { longAllowed: true, shortAllowed: true, score: 0 };

  const oiChange = currentOI.openInterest - pastOI.openInterest;
  const oiRising = oiChange > 0;

  const priceChange = klines[index].close - klines[Math.max(0, index - cfg.openInterestLookback)].close;
  const priceRising = priceChange > 0;

  let score = 0;
  if (oiRising && priceRising) score += 0.5;
  if (!oiRising && !priceRising) score += 0.5;

  return {
    longAllowed: oiRising || priceRising,
    shortAllowed: !oiRising || !priceRising,
    score,
  };
}
