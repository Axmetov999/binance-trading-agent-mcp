import type { BacktestConfig, StrategyConfig } from "./types.js";

export const DEFAULT_STRATEGY_CONFIG: StrategyConfig = {
  emaFast: 20,
  emaSlow: 50,
  rsiPeriod: 14,
  atrPeriod: 14,
  atrStopMultiplier: 1.5,
  atrTakeMultiplier: 3,
  rsiLongMin: 50,
  rsiLongMax: 70,
  rsiShortMin: 30,
  rsiShortMax: 50,
  regimeFilterEmaPeriod: 200,
  trailingStopEnabled: false,
  trailingAtrMultiplier: 3,
  volumeFilterEnabled: false,
  volumeSpikeMultiplier: 1.5,
  volumeObvPeriod: 20,
  fundingFilterEnabled: false,
};

export const V1_1_STRATEGY_CONFIG: StrategyConfig = {
  ...DEFAULT_STRATEGY_CONFIG,
  volumeFilterEnabled: true,
  volumeSpikeMultiplier: 1.5,
  volumeObvPeriod: 20,
  fundingFilterEnabled: false,
};

export const V2_STRATEGY_CONFIG: StrategyConfig = {
  ...DEFAULT_STRATEGY_CONFIG,
  trailingStopEnabled: true,
  trailingAtrMultiplier: 3,
};

export const DEFAULT_BACKTEST_CONFIG: BacktestConfig = {
  symbol: "BTCUSDT",
  interval: "4h",
  startDate: "2025-06-20",
  endDate: "2026-06-20",
  initialEquity: 10000,
  riskPerTrade: 0.01,
  maxLeverage: 3,
  commissionRate: 0.0004,
  slippage: 0.0001,
};
