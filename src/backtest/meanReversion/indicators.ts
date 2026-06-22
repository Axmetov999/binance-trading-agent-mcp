import type { IndicatorResult, OHLCV } from "../types.js";

export function sma(data: number[], period: number): IndicatorResult[] {
  if (data.length < period) return [];
  const results: IndicatorResult[] = [];
  let sum = 0;
  for (let i = 0; i < period; i++) sum += data[i];
  results.push({ value: sum / period, index: period - 1 });
  for (let i = period; i < data.length; i++) {
    sum += data[i] - data[i - period];
    results.push({ value: sum / period, index: i });
  }
  return results;
}

export function ema(data: number[], period: number): IndicatorResult[] {
  if (data.length < period) return [];
  const k = 2 / (period + 1);
  const results: IndicatorResult[] = [];
  let sum = 0;
  for (let i = 0; i < period; i++) sum += data[i];
  let prev = sum / period;
  results.push({ value: prev, index: period - 1 });
  for (let i = period; i < data.length; i++) {
    prev = data[i] * k + prev * (1 - k);
    results.push({ value: prev, index: i });
  }
  return results;
}

export function rsi(closes: number[], period: number): IndicatorResult[] {
  if (closes.length < period + 1) return [];
  const results: IndicatorResult[] = [];
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss += Math.abs(diff);
  }
  avgGain /= period;
  avgLoss /= period;
  const rs0 = avgLoss === 0 ? 100 : avgGain / avgLoss;
  results.push({ value: 100 - 100 / (1 + rs0), index: period });
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
    results.push({ value: 100 - 100 / (1 + rs), index: i });
  }
  return results;
}

export function atr(klines: OHLCV[], period: number): IndicatorResult[] {
  if (klines.length < period + 1) return [];
  const trs: number[] = [];
  for (let i = 1; i < klines.length; i++) {
    const high = klines[i].high;
    const low = klines[i].low;
    const prevClose = klines[i - 1].close;
    trs.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
  }
  let sum = 0;
  for (let i = 0; i < period; i++) sum += trs[i];
  let prev = sum / period;
  const results: IndicatorResult[] = [{ value: prev, index: period }];
  for (let i = period; i < trs.length; i++) {
    prev = (prev * (period - 1) + trs[i]) / period;
    results.push({ value: prev, index: i + 1 });
  }
  return results;
}

export function atrByTime(klines: OHLCV[], period: number): Map<number, number> {
  const results = atr(klines, period);
  const map = new Map<number, number>();
  for (const r of results) {
    if (r.index < klines.length) {
      map.set(klines[r.index].openTime, r.value);
    }
  }
  return map;
}

export function vwap(klines: OHLCV[]): { value: number; index: number }[] {
  const results: { value: number; index: number }[] = [];
  let cumVol = 0;
  let cumTP = 0;
  for (let i = 0; i < klines.length; i++) {
    const tp = (klines[i].high + klines[i].low + klines[i].close) / 3;
    cumVol += klines[i].volume;
    cumTP += tp * klines[i].volume;
    results.push({ value: cumVol > 0 ? cumTP / cumVol : klines[i].close, index: i });
  }
  return results;
}

export function bollingerBands(
  closes: number[],
  period: number,
  stdDevMultiplier: number
): { upper: IndicatorResult[]; middle: IndicatorResult[]; lower: IndicatorResult[] } {
  const middle = sma(closes, period);
  const upper: IndicatorResult[] = [];
  const lower: IndicatorResult[] = [];

  for (const m of middle) {
    const idx = m.index;
    let variance = 0;
    for (let i = idx - period + 1; i <= idx; i++) {
      variance += (closes[i] - m.value) ** 2;
    }
    const std = Math.sqrt(variance / period);
    upper.push({ value: m.value + stdDevMultiplier * std, index: idx });
    lower.push({ value: m.value - stdDevMultiplier * std, index: idx });
  }

  return { upper, middle, lower };
}

export function stdev(data: number[], period: number): IndicatorResult[] {
  if (data.length < period) return [];
  const results: IndicatorResult[] = [];
  for (let i = period - 1; i < data.length; i++) {
    let sum = 0;
    let sumSq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sum += data[j];
      sumSq += data[j] ** 2;
    }
    const mean = sum / period;
    const variance = (sumSq / period) - mean ** 2;
    results.push({ value: Math.sqrt(Math.max(0, variance)), index: i });
  }
  return results;
}

export function zscore(closes: number[], lookback: number, index: number): number | null {
  if (index < lookback) return null;
  let sum = 0;
  for (let i = index - lookback + 1; i <= index; i++) sum += closes[i];
  const mean = sum / lookback;
  let variance = 0;
  for (let i = index - lookback + 1; i <= index; i++) {
    variance += (closes[i] - mean) ** 2;
  }
  const std = Math.sqrt(variance / lookback);
  if (std === 0) return null;
  return (closes[index] - mean) / std;
}
