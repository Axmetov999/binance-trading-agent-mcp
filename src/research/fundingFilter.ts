import type { FundingRate, FilterResult, ResearchConfig } from "./types.js";

export function getFundingForTime(
  fundingRates: FundingRate[],
  time: number
): FundingRate | null {
  let closest: FundingRate | null = null;
  for (const fr of fundingRates) {
    if (fr.fundingTime <= time) {
      closest = fr;
    } else {
      break;
    }
  }
  return closest;
}

export function evaluateFunding(
  fundingRates: FundingRate[],
  time: number,
  cfg: ResearchConfig
): FilterResult {
  if (!cfg.fundingEnabled || fundingRates.length === 0) {
    return { longAllowed: true, shortAllowed: true, score: 0 };
  }

  const fr = getFundingForTime(fundingRates, time);
  if (!fr) return { longAllowed: true, shortAllowed: true, score: 0 };

  const rate = fr.fundingRate;
  let score = 0;

  const longBlocked = rate > cfg.fundingLongBlock;
  const shortBlocked = rate < cfg.fundingShortBlock;

  if (longBlocked) score -= 0.5;
  if (shortBlocked) score -= 0.5;

  return {
    longAllowed: !longBlocked,
    shortAllowed: !shortBlocked,
    score,
  };
}
