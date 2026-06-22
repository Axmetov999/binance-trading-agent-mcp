export interface OHLCV {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface IndicatorResult {
  value: number;
  index: number;
}

export type SignalType = "LONG" | "SHORT" | "FLAT";

export interface StrategySignal {
  type: SignalType;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  time: number;
}

export interface Trade {
  id: number;
  side: "LONG" | "SHORT";
  entryTime: number;
  entryPrice: number;
  exitTime: number;
  exitPrice: number;
  exitReason: "SIGNAL" | "STOP_LOSS" | "TAKE_PROFIT";
  quantity: number;
  pnl: number;
  pnlPercent: number;
  leverage: number;
  fees: number;
}

export interface BacktestConfig {
  symbol: string;
  interval: string;
  startDate: string;
  endDate: string;
  initialEquity: number;
  riskPerTrade: number;
  maxLeverage: number;
  commissionRate: number;
  slippage: number;
}

export interface StrategyConfig {
  emaFast: number;
  emaSlow: number;
  rsiPeriod: number;
  atrPeriod: number;
  atrStopMultiplier: number;
  atrTakeMultiplier: number;
  rsiLongMin: number;
  rsiLongMax: number;
  rsiShortMin: number;
  rsiShortMax: number;
  regimeFilterEmaPeriod: number;
  trailingStopEnabled: boolean;
  trailingAtrMultiplier: number;
  volumeFilterEnabled: boolean;
  volumeSpikeMultiplier: number;
  volumeObvPeriod: number;
  fundingFilterEnabled: boolean;
}

export interface BacktestMetrics {
  symbol: string;
  interval: string;
  period: string;
  initialEquity: number;
  finalEquity: number;
  totalReturn: number;
  totalReturnPercent: number;
  winRate: number;
  profitFactor: number;
  maxDrawdown: number;
  maxDrawdownPercent: number;
  sharpeRatio: number;
  sortinoRatio: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  avgWin: number;
  avgLoss: number;
  avgTrade: number;
  expectancyDollars: number;
  expectancyPercent: number;
  actualRR: number;
  exposurePercent: number;
  maxConsecLosses: number;
  totalFees: number;
  longTrades: number;
  shortTrades: number;
  cagr: number;
  benchmarkReturn: number;
  benchmarkCagr: number;
}

export interface Position {
  id: number;
  side: "LONG" | "SHORT";
  entryPrice: number;
  entryTime: number;
  quantity: number;
  stopLoss: number;
  takeProfit: number;
  leverage: number;
  trailingHigh: number;
  trailingLow: number;
}
