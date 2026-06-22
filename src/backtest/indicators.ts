import type { IndicatorResult, OHLCV } from "./types.js";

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

export function emaAt(index: number, results: IndicatorResult[]): number | undefined {
  const r = results.find((v) => v.index === index);
  return r?.value;
}
