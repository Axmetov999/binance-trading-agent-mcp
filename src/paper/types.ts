import type { StrategyConfig } from "../backtest/types.js";

export interface PaperPosition {
  id: number;
  symbol: string;
  side: "LONG" | "SHORT";
  entryPrice: number;
  quantity: number;
  stopLoss: number;
  takeProfit: number;
  leverage: number;
  entryTime: number;
  trailingHigh: number;
  trailingLow: number;
}

export interface PaperAccount {
  equity: number;
  availableBalance: number;
  positions: PaperPosition[];
  realizedPnl: number;
  totalFees: number;
  tradeCount: number;
  dailyLoss: number;
  dailyResetTime: number;
}

export interface PaperTrade {
  id: number;
  symbol: string;
  side: "LONG" | "SHORT";
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  pnl: number;
  fees: number;
  entryTime: number;
  exitTime: number;
  exitReason: "SIGNAL" | "STOP_LOSS" | "TAKE_PROFIT" | "LIQUIDATION";
  leverage: number;
  signals: string[];
  stopLoss: number;
  takeProfit: number;
}

export interface PaperState {
  account: PaperAccount;
  trades: PaperTrade[];
  lastPrice: Record<string, number>;
  lastUpdate: number;
}

export interface PaperConfig {
  symbol: string;
  interval: string;
  strategyVersion: "v1" | "v1.1" | "v2";
  strategyConfig: StrategyConfig;
  initialEquity: number;
  maxLeverage: number;
  riskPerTrade: number;
  commissionRate: number;
  slippage: number;
  dailyLossLimit: number;
  stateFile: string;
}

export interface MarkPrice {
  symbol: string;
  price: number;
  time: number;
}
