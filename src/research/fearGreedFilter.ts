import type { FearGreedIndex, FilterResult, ResearchConfig } from "./types.js";

export function getFearGreedForTime(
  fgData: FearGreedIndex[],
  time: number
): FearGreedIndex | null {
  let closest: FearGreedIndex | null = null;
  for (const fg of fgData) {
    if (fg.timestamp <= time) {
      closest = fg;
    } else {
      break;
    }
  }
  return closest;
}

export function evaluateFearGreed(
  fgData: FearGreedIndex[],
  time: number,
  cfg: ResearchConfig
): FilterResult {
  if (!cfg.fearGreedEnabled || fgData.length === 0) {
    return { longAllowed: true, shortAllowed: true, score: 0 };
  }

  const fg = getFearGreedForTime(fgData, time);
  if (!fg) return { longAllowed: true, shortAllowed: true, score: 0 };

  const value = fg.value;
  let score = 0;

  const longBlocked = value >= cfg.fearGreedLongBlock;
  const shortBlocked = value <= cfg.fearGreedShortBlock;

  if (longBlocked) score -= 0.5;
  if (shortBlocked) score -= 0.5;

  return {
    longAllowed: !longBlocked,
    shortAllowed: !shortBlocked,
    score,
  };
}
