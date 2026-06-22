import type { BacktestConfig, StrategyConfig } from "./types.js";
import { V1_1_STRATEGY_CONFIG } from "./config.js";

export type CoinMode = "trade" | "monitor";

export interface CoinConfig {
  okxInstrument: string;
  bybitSymbol: string;
  label: string;
  slippageMultiplier: number;
  commissionRate: number | null;
  mode: CoinMode;
}

export const BASKET: CoinConfig[] = [
  { okxInstrument: "BTC-USDT-SWAP", bybitSymbol: "BTCUSDT", label: "BTC", slippageMultiplier: 1.0, commissionRate: null, mode: "trade" },
  { okxInstrument: "SOL-USDT-SWAP", bybitSymbol: "SOLUSDT", label: "SOL", slippageMultiplier: 1.0, commissionRate: null, mode: "trade" },
  { okxInstrument: "DOGE-USDT-SWAP", bybitSymbol: "DOGEUSDT", label: "DOGE", slippageMultiplier: 1.5, commissionRate: null, mode: "trade" },
  { okxInstrument: "HYPE-USDT-SWAP", bybitSymbol: "HYPEUSDT", label: "HYPE", slippageMultiplier: 2.0, commissionRate: 0.0006, mode: "monitor" },
];

export const TRADEABLE_COINS = BASKET.filter((c) => c.mode === "trade");
export const MONITOR_COINS = BASKET.filter((c) => c.mode === "monitor");
export const ACTIVE_COINS = BASKET.filter((c) => c.mode !== "skip" as never);

export function getCoinConfig(okxInstrument: string): CoinConfig | undefined {
  return BASKET.find((c) => c.okxInstrument === okxInstrument);
}

export function makeBacktestConfig(
  coin: CoinConfig,
  startDate: string,
  endDate: string,
  overrides: Partial<BacktestConfig> = {}
): BacktestConfig {
  return {
    symbol: coin.bybitSymbol,
    interval: "4h",
    startDate,
    endDate,
    initialEquity: 10000,
    riskPerTrade: 0.01,
    maxLeverage: 3,
    commissionRate: coin.commissionRate ?? 0.0004,
    slippage: 0.0001 * coin.slippageMultiplier,
    ...overrides,
  };
}

export function makeStrategyConfig(): StrategyConfig {
  return { ...V1_1_STRATEGY_CONFIG };
}
