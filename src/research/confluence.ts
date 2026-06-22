import type { OHLCV } from "../backtest/types.js";
import type { FilterResult, FundingRate, OpenInterest, FearGreedIndex, ResearchConfig } from "./types.js";
import { evaluateVolume } from "./volume.js";
import { evaluateFunding } from "./fundingFilter.js";
import { evaluateOpenInterest } from "./oiFilter.js";
import { evaluateFearGreed } from "./fearGreedFilter.js";

export interface FilterContext {
  fundingRates: FundingRate[];
  openInterest: OpenInterest[];
  fearGreed: FearGreedIndex[];
}

export function evaluateAllFilters(
  klines: OHLCV[],
  index: number,
  ctx: FilterContext,
  cfg: ResearchConfig
): FilterResult {
  const results: FilterResult[] = [];

  if (cfg.volumeEnabled) {
    results.push(evaluateVolume(klines, index, cfg));
  }
  if (cfg.fundingEnabled) {
    results.push(evaluateFunding(ctx.fundingRates, klines[index].openTime, cfg));
  }
  if (cfg.openInterestEnabled) {
    results.push(evaluateOpenInterest(ctx.openInterest, klines, index, cfg));
  }
  if (cfg.fearGreedEnabled) {
    results.push(evaluateFearGreed(ctx.fearGreed, klines[index].openTime, cfg));
  }

  if (results.length === 0) {
    return { longAllowed: true, shortAllowed: true, score: 0 };
  }

  const longAllowedCount = results.filter((r) => r.longAllowed).length;
  const shortAllowedCount = results.filter((r) => r.shortAllowed).length;
  const totalScore = results.reduce((s, r) => s + r.score, 0);

  const minRequired = cfg.minFiltersRequired > 0 ? cfg.minFiltersRequired : results.length;

  return {
    longAllowed: longAllowedCount >= minRequired,
    shortAllowed: shortAllowedCount >= minRequired,
    score: totalScore,
  };
}

export function isConfluenceSatisfied(
  filterResult: FilterResult,
  signalType: "LONG" | "SHORT"
): boolean {
  if (signalType === "LONG") return filterResult.longAllowed;
  return filterResult.shortAllowed;
}
