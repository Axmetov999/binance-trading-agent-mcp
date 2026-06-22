import type { OHLCV } from "../backtest/types.js";
import type { FilterResult, ResearchConfig } from "./types.js";

export function computeOBV(klines: OHLCV[]): number[] {
  const obv: number[] = [0];
  for (let i = 1; i < klines.length; i++) {
    if (klines[i].close > klines[i - 1].close) {
      obv.push(obv[i - 1] + klines[i].volume);
    } else if (klines[i].close < klines[i - 1].close) {
      obv.push(obv[i - 1] - klines[i].volume);
    } else {
      obv.push(obv[i - 1]);
    }
  }
  return obv;
}

export function computeSMA(data: number[], period: number): number[] {
  const result: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (i < period - 1) {
      result.push(NaN);
    } else {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += data[j];
      result.push(sum / period);
    }
  }
  return result;
}

export function evaluateVolume(
  klines: OHLCV[],
  index: number,
  cfg: ResearchConfig
): FilterResult {
  if (!cfg.volumeEnabled) return { longAllowed: true, shortAllowed: true, score: 0 };
  if (index < cfg.volumeObvPeriod) return { longAllowed: true, shortAllowed: true, score: 0 };

  const volumes = klines.map((k) => k.volume);
  const volumeSMA = computeSMA(volumes, cfg.volumeObvPeriod);
  const currentVolume = klines[index].volume;
  const smaVolume = volumeSMA[index];
  const isSpike = !isNaN(smaVolume) && currentVolume > smaVolume * cfg.volumeSpikeMultiplier;

  const obv = computeOBV(klines.slice(0, index + 1));
  const obvSMA = computeSMA(obv, cfg.volumeObvPeriod);
  const currentOBV = obv[obv.length - 1];
  const smaOBV = obvSMA[obvSMA.length - 1];
  const obvTrending = !isNaN(smaOBV) ? currentOBV > smaOBV : true;

  let score = 0;
  if (isSpike) score += 0.5;
  if (obvTrending) score += 0.5;

  return {
    longAllowed: obvTrending || isSpike,
    shortAllowed: !obvTrending || isSpike,
    score,
  };
}
