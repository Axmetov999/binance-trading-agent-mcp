import { describe, it, expect } from "vitest";
import { computeOBV, computeSMA, evaluateVolume } from "./volume.js";
import { getFundingForTime, evaluateFunding } from "./fundingFilter.js";
import { getOIForTime, evaluateOpenInterest } from "./oiFilter.js";
import { getFearGreedForTime, evaluateFearGreed } from "./fearGreedFilter.js";
import { evaluateAllFilters, isConfluenceSatisfied } from "./confluence.js";
import { DEFAULT_RESEARCH_CONFIG } from "./types.js";
import type { OHLCV } from "../backtest/types.js";
import type { FundingRate, OpenInterest, FearGreedIndex, ResearchConfig } from "./types.js";

function makeKlines(n: number, basePrice: number, baseVolume: number): OHLCV[] {
  return Array.from({ length: n }, (_, i) => ({
    openTime: i * 4 * 3600000,
    open: basePrice + i * 0.5,
    high: basePrice + i * 0.5 + 5,
    low: basePrice + i * 0.5 - 5,
    close: basePrice + i * 0.5 + 1,
    volume: baseVolume + (i % 5 === 0 ? baseVolume * 3 : 0),
  }));
}

describe("computeOBV", () => {
  it("starts at 0", () => {
    const klines = makeKlines(5, 100, 1000);
    const obv = computeOBV(klines);
    expect(obv[0]).toBe(0);
  });

  it("increases on up closes", () => {
    const klines: OHLCV[] = [
      { openTime: 0, open: 100, high: 110, low: 90, close: 100, volume: 1000 },
      { openTime: 1, open: 100, high: 110, low: 90, close: 110, volume: 500 },
    ];
    const obv = computeOBV(klines);
    expect(obv[1]).toBe(500);
  });

  it("decreases on down closes", () => {
    const klines: OHLCV[] = [
      { openTime: 0, open: 100, high: 110, low: 90, close: 100, volume: 1000 },
      { openTime: 1, open: 100, high: 110, low: 90, close: 90, volume: 500 },
    ];
    const obv = computeOBV(klines);
    expect(obv[1]).toBe(-500);
  });
});

describe("computeSMA", () => {
  it("returns NaN for period-1 elements", () => {
    const sma = computeSMA([1, 2, 3, 4, 5], 3);
    expect(sma[0]).toBeNaN();
    expect(sma[1]).toBeNaN();
    expect(sma[2]).toBeCloseTo(2, 6);
  });

  it("computes correct SMA", () => {
    const sma = computeSMA([10, 20, 30, 40, 50], 3);
    expect(sma[2]).toBeCloseTo(20, 6);
    expect(sma[3]).toBeCloseTo(30, 6);
    expect(sma[4]).toBeCloseTo(40, 6);
  });
});

describe("evaluateVolume", () => {
  it("allows both directions when disabled", () => {
    const cfg: ResearchConfig = { ...DEFAULT_RESEARCH_CONFIG, volumeEnabled: false };
    const klines = makeKlines(30, 100, 1000);
    const result = evaluateVolume(klines, 25, cfg);
    expect(result.longAllowed).toBe(true);
    expect(result.shortAllowed).toBe(true);
  });

  it("allows both directions with insufficient data", () => {
    const klines = makeKlines(5, 100, 1000);
    const result = evaluateVolume(klines, 3, DEFAULT_RESEARCH_CONFIG);
    expect(result.longAllowed).toBe(true);
    expect(result.shortAllowed).toBe(true);
  });

  it("detects volume spike", () => {
    const klines = makeKlines(30, 100, 1000);
    klines[25] = { ...klines[25], volume: 10000 };
    const result = evaluateVolume(klines, 25, DEFAULT_RESEARCH_CONFIG);
    expect(result.score).toBeGreaterThan(0);
  });
});

describe("evaluateFunding", () => {
  it("allows both directions when disabled", () => {
    const cfg: ResearchConfig = { ...DEFAULT_RESEARCH_CONFIG, fundingEnabled: false };
    const result = evaluateFunding([], 0, cfg);
    expect(result.longAllowed).toBe(true);
    expect(result.shortAllowed).toBe(true);
  });

  it("blocks longs at high funding", () => {
    const fundingRates: FundingRate[] = [
      { symbol: "BTCUSDT", fundingRate: 0.001, fundingTime: 0 },
    ];
    const cfg: ResearchConfig = { ...DEFAULT_RESEARCH_CONFIG, fundingLongBlock: 0.0005 };
    const result = evaluateFunding(fundingRates, 0, cfg);
    expect(result.longAllowed).toBe(false);
    expect(result.shortAllowed).toBe(true);
  });

  it("blocks shorts at negative funding", () => {
    const fundingRates: FundingRate[] = [
      { symbol: "BTCUSDT", fundingRate: -0.001, fundingTime: 0 },
    ];
    const cfg: ResearchConfig = { ...DEFAULT_RESEARCH_CONFIG, fundingShortBlock: -0.0005 };
    const result = evaluateFunding(fundingRates, 0, cfg);
    expect(result.longAllowed).toBe(true);
    expect(result.shortAllowed).toBe(false);
  });
});

describe("evaluateOpenInterest", () => {
  it("allows both directions when disabled", () => {
    const cfg: ResearchConfig = { ...DEFAULT_RESEARCH_CONFIG, openInterestEnabled: false };
    const klines = makeKlines(30, 100, 1000);
    const result = evaluateOpenInterest([], klines, 25, cfg);
    expect(result.longAllowed).toBe(true);
    expect(result.shortAllowed).toBe(true);
  });

  it("allows both directions with insufficient data", () => {
    const klines = makeKlines(5, 100, 1000);
    const result = evaluateOpenInterest([], klines, 3, DEFAULT_RESEARCH_CONFIG);
    expect(result.longAllowed).toBe(true);
    expect(result.shortAllowed).toBe(true);
  });
});

describe("evaluateFearGreed", () => {
  it("allows both directions when disabled", () => {
    const cfg: ResearchConfig = { ...DEFAULT_RESEARCH_CONFIG, fearGreedEnabled: false };
    const result = evaluateFearGreed([], 0, cfg);
    expect(result.longAllowed).toBe(true);
    expect(result.shortAllowed).toBe(true);
  });

  it("blocks longs at extreme greed", () => {
    const fgData: FearGreedIndex[] = [
      { value: 80, classification: "Extreme Greed", timestamp: 0 },
    ];
    const cfg: ResearchConfig = { ...DEFAULT_RESEARCH_CONFIG, fearGreedLongBlock: 75 };
    const result = evaluateFearGreed(fgData, 0, cfg);
    expect(result.longAllowed).toBe(false);
  });

  it("blocks shorts at extreme fear", () => {
    const fgData: FearGreedIndex[] = [
      { value: 20, classification: "Extreme Fear", timestamp: 0 },
    ];
    const cfg: ResearchConfig = { ...DEFAULT_RESEARCH_CONFIG, fearGreedShortBlock: 25 };
    const result = evaluateFearGreed(fgData, 0, cfg);
    expect(result.shortAllowed).toBe(false);
  });
});

describe("confluence", () => {
  it("allows both directions with no filters enabled", () => {
    const cfg: ResearchConfig = {
      ...DEFAULT_RESEARCH_CONFIG,
      volumeEnabled: false,
      fundingEnabled: false,
      openInterestEnabled: false,
      fearGreedEnabled: false,
    };
    const klines = makeKlines(30, 100, 1000);
    const result = evaluateAllFilters(klines, 25, {
      fundingRates: [],
      openInterest: [],
      fearGreed: [],
    }, cfg);
    expect(result.longAllowed).toBe(true);
    expect(result.shortAllowed).toBe(true);
  });

  it("isConfluenceSatisfied checks correct direction", () => {
    expect(isConfluenceSatisfied({ longAllowed: true, shortAllowed: false, score: 0 }, "LONG")).toBe(true);
    expect(isConfluenceSatisfied({ longAllowed: true, shortAllowed: false, score: 0 }, "SHORT")).toBe(false);
  });

  it("respects minFiltersRequired", () => {
    const cfg: ResearchConfig = {
      ...DEFAULT_RESEARCH_CONFIG,
      minFiltersRequired: 2,
      volumeEnabled: true,
      fundingEnabled: true,
      openInterestEnabled: false,
      fearGreedEnabled: false,
    };
    const klines = makeKlines(30, 100, 1000);
    const result = evaluateAllFilters(klines, 25, {
      fundingRates: [],
      openInterest: [],
      fearGreed: [],
    }, cfg);
    expect(result.longAllowed).toBe(true);
  });

  it("blocks when not enough filters agree", () => {
    const cfg: ResearchConfig = {
      ...DEFAULT_RESEARCH_CONFIG,
      minFiltersRequired: 3,
      volumeEnabled: true,
      fundingEnabled: true,
      openInterestEnabled: false,
      fearGreedEnabled: false,
    };
    const klines = makeKlines(30, 100, 1000);
    const result = evaluateAllFilters(klines, 25, {
      fundingRates: [],
      openInterest: [],
      fearGreed: [],
    }, cfg);
    expect(result.longAllowed).toBe(false);
    expect(result.shortAllowed).toBe(false);
  });
});
