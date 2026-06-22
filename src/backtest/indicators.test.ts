import { describe, it, expect } from "vitest";
import { ema, rsi, atr, emaAt } from "./indicators.js";
import { updateTrailingStop } from "./strategy.js";
import {
  dailyResample,
  computeSharpe,
  computeSortino,
  computeCagr,
  computeBuyAndHold,
  computeMaxConsecLosses,
  computeExposurePercent,
  computePeriodDays,
} from "./metrics.js";
import type { OHLCV, Position, StrategyConfig, Trade } from "./types.js";

describe("EMA", () => {
  it("returns empty for insufficient data", () => {
    expect(ema([1, 2], 5)).toEqual([]);
  });

  it("computes EMA(3) on simple data", () => {
    const data = [10, 11, 12, 13, 14];
    const result = ema(data, 3);
    expect(result.length).toBe(3);
    const sma = (10 + 11 + 12) / 3;
    expect(result[0].value).toBeCloseTo(sma, 6);
    expect(result[0].index).toBe(2);
  });

  it("EMA approaches price in flat series", () => {
    const data = Array(20).fill(100);
    const result = ema(data, 10);
    expect(result.length).toBe(11);
    for (const r of result) {
      expect(r.value).toBeCloseTo(100, 6);
    }
  });

  it("EMA responds faster than SMA to price changes", () => {
    const data = Array(30).fill(100);
    data.push(200);
    const result = ema(data, 10);
    const last = result[result.length - 1];
    expect(last.value).toBeGreaterThan(100);
    expect(last.value).toBeLessThan(200);
  });
});

describe("RSI", () => {
  it("returns empty for insufficient data", () => {
    expect(rsi([1, 2], 14)).toEqual([]);
  });

  it("returns ~100 for all-up series", () => {
    const data = Array.from({ length: 20 }, (_, i) => 100 + i);
    const result = rsi(data, 14);
    expect(result.length).toBeGreaterThan(0);
    for (const r of result) {
      expect(r.value).toBeGreaterThan(95);
      expect(r.value).toBeLessThanOrEqual(100);
    }
  });

  it("returns ~0 for all-down series", () => {
    const data = Array.from({ length: 20 }, (_, i) => 200 - i);
    const result = rsi(data, 14);
    expect(result.length).toBeGreaterThan(0);
    for (const r of result) {
      expect(r.value).toBeCloseTo(0, 1);
    }
  });

  it("stays between 0 and 100", () => {
    const data = [44, 44.34, 44.09, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.0, 46.03, 46.41, 46.22, 45.64];
    const result = rsi(data, 14);
    for (const r of result) {
      expect(r.value).toBeGreaterThanOrEqual(0);
      expect(r.value).toBeLessThanOrEqual(100);
    }
  });
});

describe("ATR", () => {
  const makeKlines = (highs: number[], lows: number[], closes: number[]): OHLCV[] =>
    highs.map((h, i) => ({
      openTime: i * 3600000,
      open: closes[i],
      high: h,
      low: lows[i],
      close: closes[i],
      volume: 1000,
    }));

  it("returns empty for insufficient data", () => {
    expect(atr(makeKlines([10, 11], [9, 10], [10, 11]), 14)).toEqual([]);
  });

  it("ATR is positive for valid klines", () => {
    const klines = makeKlines(
      [110, 115, 112, 118, 120, 117, 125, 130, 128, 135, 140, 138, 145, 150, 148],
      [100, 105, 102, 108, 110, 107, 115, 120, 118, 125, 130, 128, 135, 140, 138],
      [105, 110, 108, 115, 118, 113, 120, 125, 123, 130, 135, 133, 140, 145, 143],
    );
    const result = atr(klines, 14);
    expect(result.length).toBeGreaterThan(0);
    for (const r of result) {
      expect(r.value).toBeGreaterThan(0);
    }
  });

  it("ATR is constant when all ranges are equal", () => {
    const highs = [110, 110, 110, 110, 110, 110, 110, 110, 110, 110, 110, 110, 110, 110, 110];
    const lows = [100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100];
    const closes = [105, 105, 105, 105, 105, 105, 105, 105, 105, 105, 105, 105, 105, 105, 105];
    const result = atr(makeKlines(highs, lows, closes), 5);
    expect(result.length).toBeGreaterThan(0);
    for (const r of result) {
      expect(r.value).toBeCloseTo(10, 6);
    }
  });
});

describe("emaAt", () => {
  it("returns value at exact index", () => {
    const data = [{ value: 1.5, index: 5 }];
    expect(emaAt(5, data)).toBe(1.5);
  });

  it("returns undefined for missing index", () => {
    const data = [{ value: 1.5, index: 5 }];
    expect(emaAt(6, data)).toBeUndefined();
  });
});

describe("metrics", () => {
  it("dailyResample collapses to one entry per day, keeping last", () => {
    const curve = [
      { time: new Date("2025-01-01T00:00:00Z").getTime(), equity: 100 },
      { time: new Date("2025-01-01T12:00:00Z").getTime(), equity: 110 },
      { time: new Date("2025-01-02T00:00:00Z").getTime(), equity: 105 },
    ];
    const result = dailyResample(curve);
    expect(result).toEqual([
      { day: "2025-01-01", equity: 110 },
      { day: "2025-01-02", equity: 105 },
    ]);
  });

  it("dailyResample returns empty for empty input", () => {
    expect(dailyResample([])).toEqual([]);
  });

  it("computeSharpe returns 0 for flat equity", () => {
    const eq = Array.from({ length: 30 }, (_, i) => ({
      day: `2025-01-${String(i + 1).padStart(2, "0")}`,
      equity: 10000,
    }));
    expect(computeSharpe(eq)).toBe(0);
  });

  it("computeSharpe is positive for steadily rising equity", () => {
    const eq = Array.from({ length: 60 }, (_, i) => ({
      day: `2025-0${Math.floor(i / 30) + 1}-${String((i % 30) + 1).padStart(2, "0")}`,
      equity: 10000 + i * 10,
    }));
    expect(computeSharpe(eq)).toBeGreaterThan(0);
  });

  it("computeSortino returns 0 for flat equity", () => {
    const eq = Array.from({ length: 30 }, (_, i) => ({
      day: `2025-01-${String(i + 1).padStart(2, "0")}`,
      equity: 10000,
    }));
    expect(computeSortino(eq)).toBe(0);
  });

  it("computeSortino is higher than Sharpe for upside-skewed returns", () => {
    const eq = [
      { day: "2025-01-01", equity: 10000 },
      { day: "2025-01-02", equity: 10100 },
      { day: "2025-01-03", equity: 10050 },
      { day: "2025-01-04", equity: 10150 },
      { day: "2025-01-05", equity: 10100 },
      { day: "2025-01-06", equity: 10200 },
    ];
    expect(computeSortino(eq)).toBeGreaterThanOrEqual(computeSharpe(eq));
  });

  it("computeCagr is correct for known values", () => {
    expect(computeCagr(10000, 20000, 365)).toBeCloseTo(1, 4);
    expect(computeCagr(10000, 10000, 365)).toBeCloseTo(0, 6);
    expect(computeCagr(0, 10000, 365)).toBe(0);
  });

  it("computeBuyAndHold returns correct %", () => {
    const klines = [
      { openTime: 0, open: 100, high: 110, low: 90, close: 100, volume: 1000 },
      { openTime: 3600000, open: 100, high: 120, low: 95, close: 150, volume: 1000 },
    ];
    expect(computeBuyAndHold(klines)).toBeCloseTo(0.5, 6);
  });

  it("computeMaxConsecLosses counts correctly", () => {
    const makeTrade = (pnl: number): Trade => ({
      id: 0, side: "LONG", entryTime: 0, entryPrice: 100,
      exitTime: 0, exitPrice: 100, exitReason: "SIGNAL",
      quantity: 1, pnl, pnlPercent: 0, leverage: 1, fees: 0,
    });
    expect(computeMaxConsecLosses([makeTrade(10), makeTrade(-5), makeTrade(-3), makeTrade(20), makeTrade(-1), makeTrade(-4), makeTrade(-7)])).toBe(3);
    expect(computeMaxConsecLosses([makeTrade(10), makeTrade(20), makeTrade(30)])).toBe(0);
    expect(computeMaxConsecLosses([])).toBe(0);
  });

  it("computeExposurePercent calculates correctly", () => {
    const trades: Trade[] = [
      { id: 0, side: "LONG", entryTime: 0, entryPrice: 100, exitTime: 1000, exitPrice: 110, exitReason: "SIGNAL", quantity: 1, pnl: 10, pnlPercent: 1, leverage: 1, fees: 0 },
      { id: 1, side: "SHORT", entryTime: 2000, entryPrice: 110, exitTime: 3000, exitPrice: 100, exitReason: "SIGNAL", quantity: 1, pnl: 10, pnlPercent: 1, leverage: 1, fees: 0 },
    ];
    expect(computeExposurePercent(trades, 10, 1000)).toBeCloseTo(20, 1);
  });

  it("computeExposurePercent returns 0 for no trades", () => {
    expect(computeExposurePercent([], 100, 1000)).toBe(0);
  });

  it("computePeriodDays calculates correctly", () => {
    const klines = [
      { openTime: new Date("2025-01-01").getTime(), open: 0, high: 0, low: 0, close: 0, volume: 0 },
      { openTime: new Date("2025-01-31").getTime(), open: 0, high: 0, low: 0, close: 0, volume: 0 },
    ];
    expect(computePeriodDays(klines)).toBeCloseTo(30, 0);
  });
});

describe("trailing stop", () => {
  const v2Cfg: StrategyConfig = {
    emaFast: 20, emaSlow: 50, rsiPeriod: 14, atrPeriod: 14,
    atrStopMultiplier: 1.5, atrTakeMultiplier: 3,
    rsiLongMin: 50, rsiLongMax: 70, rsiShortMin: 30, rsiShortMax: 50,
    regimeFilterEmaPeriod: 200, trailingStopEnabled: true, trailingAtrMultiplier: 3,
    volumeFilterEnabled: false, volumeSpikeMultiplier: 1.5, volumeObvPeriod: 20,
    fundingFilterEnabled: false,
  };
  const v1Cfg: StrategyConfig = {
    ...v2Cfg, trailingStopEnabled: false,
  };

  const makePos = (overrides: Partial<Position>): Position => ({
    id: 0, side: "LONG", entryPrice: 100, entryTime: 0, quantity: 1,
    stopLoss: 90, takeProfit: 120, leverage: 1,
    trailingHigh: 100, trailingLow: 100, ...overrides,
  });

  it("trailing stop only moves stop in favorable direction for LONG", () => {
    const pos = makePos({ side: "LONG", stopLoss: 95, trailingHigh: 100 });
    const bar: OHLCV = { openTime: 0, open: 110, high: 112, low: 108, close: 111, volume: 1000 };
    const updated = updateTrailingStop(pos, bar, 5, v2Cfg);
    expect(updated.trailingHigh).toBe(112);
    expect(updated.stopLoss).toBeGreaterThan(95);
  });

  it("trailing stop only moves stop in favorable direction for SHORT", () => {
    const pos = makePos({ side: "SHORT", stopLoss: 105, trailingLow: 100 });
    const bar: OHLCV = { openTime: 0, open: 90, high: 92, low: 88, close: 89, volume: 1000 };
    const updated = updateTrailingStop(pos, bar, 5, v2Cfg);
    expect(updated.trailingLow).toBe(88);
    expect(updated.stopLoss).toBeLessThan(105);
  });

  it("v1 config does not modify trailing stop", () => {
    const pos = makePos({ stopLoss: 95, trailingHigh: 100 });
    const bar: OHLCV = { openTime: 0, open: 110, high: 112, low: 108, close: 111, volume: 1000 };
    const updated = updateTrailingStop(pos, bar, 5, v1Cfg);
    expect(updated.stopLoss).toBe(95);
    expect(updated.trailingHigh).toBe(100);
  });

  it("trailing stop with Infinity takeProfit disables fixed TP", () => {
    const pos = makePos({ side: "LONG", takeProfit: 120 });
    const bar: OHLCV = { openTime: 0, open: 105, high: 106, low: 104, close: 105, volume: 1000 };
    const updated = updateTrailingStop(pos, bar, 5, v2Cfg);
    expect(updated.takeProfit).toBe(Infinity);
  });
});
