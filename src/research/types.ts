import type { OHLCV } from "../backtest/types.js";

export type { OHLCV };

export interface FilterResult {
  longAllowed: boolean;
  shortAllowed: boolean;
  score: number;
}

export interface FundingRate {
  symbol: string;
  fundingRate: number;
  fundingTime: number;
}

export interface OpenInterest {
  symbol: string;
  openInterest: number;
  timestamp: number;
}

export interface FearGreedIndex {
  value: number;
  classification: string;
  timestamp: number;
}

export interface ResearchConfig {
  volumeEnabled: boolean;
  volumeSpikeMultiplier: number;
  volumeObvPeriod: number;
  fundingEnabled: boolean;
  fundingLongBlock: number;
  fundingShortBlock: number;
  openInterestEnabled: boolean;
  openInterestLookback: number;
  fearGreedEnabled: boolean;
  fearGreedLongBlock: number;
  fearGreedShortBlock: number;
  minFiltersRequired: number;
}

export const DEFAULT_RESEARCH_CONFIG: ResearchConfig = {
  volumeEnabled: true,
  volumeSpikeMultiplier: 1.5,
  volumeObvPeriod: 20,
  fundingEnabled: true,
  fundingLongBlock: 0.0005,
  fundingShortBlock: -0.0005,
  openInterestEnabled: true,
  openInterestLookback: 20,
  fearGreedEnabled: true,
  fearGreedLongBlock: 75,
  fearGreedShortBlock: 25,
  minFiltersRequired: 0,
};

export interface FilterContext {
  fundingRates: FundingRate[];
  openInterest: OpenInterest[];
  fearGreed: FearGreedIndex[];
}
