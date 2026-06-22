import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import { V1_1_STRATEGY_CONFIG, V2_STRATEGY_CONFIG } from "../backtest/config.js";
import { loadKlines } from "../backtest/klineLoader.js";
import { computeIndicators, evaluateSignal, updateTrailingStop } from "../backtest/strategy.js";
import { evaluateVolume } from "../research/volume.js";
import type { OHLCV, StrategyConfig } from "../backtest/types.js";
import type { ResearchConfig } from "../research/types.js";
import { DEFAULT_RESEARCH_CONFIG } from "../research/types.js";
import {
  createAccount,
  openPosition,
  closePosition,
  canOpenPosition,
  calculatePositionSize,
  checkLiquidation,
  getPositionPnL,
  getUnrealizedPnl,
  getTotalEquity,
  resetDailyLossIfNeeded,
} from "./account.js";
import { loadState, saveState } from "./state.js";
import type { PaperAccount, PaperConfig, PaperPosition, PaperState, PaperTrade } from "./types.js";
import { createPriceFeed, type PriceFeed } from "./priceFeed.js";
import { ACTIVE_COINS, TRADEABLE_COINS, MONITOR_COINS, type CoinConfig, type CoinMode } from "../backtest/basket.js";
import {
  sendMessage,
  formatOpenNotification,
  formatCloseNotification,
  formatCircuitBreakerNotification,
  formatErrorNotification,
  formatSummaryNotification,
  getTelegramConfig,
} from "../notify/telegram.js";

const logger = pino({ name: "paper-runtime" });

const MAX_CONCURRENT_POSITIONS = 4;

const BASE_PAPER_CONFIG: PaperConfig = {
  symbol: "",
  interval: "4h",
  strategyVersion: "v1.1",
  strategyConfig: V1_1_STRATEGY_CONFIG,
  initialEquity: 10000,
  maxLeverage: 3,
  riskPerTrade: 0.01,
  commissionRate: 0.0004,
  slippage: 0.0001,
  dailyLossLimit: 0.05,
  stateFile: "",
};

function formatCurrency(n: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function intervalToMs(interval: string): number {
  const unit = interval.slice(-1);
  const val = parseInt(interval.slice(0, -1), 10);
  const m: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, D: 86_400_000 };
  return val * (m[unit] ?? 3_600_000);
}

function loadSharedAccount(): PaperAccount {
  const filePath = path.resolve("state/paper_shared_account.json");
  if (fs.existsSync(filePath)) {
    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      return JSON.parse(raw) as PaperAccount;
    } catch {
      logger.warn("Corrupt shared account, creating new");
    }
  }
  return createAccount(10000);
}

function saveSharedAccount(account: PaperAccount): void {
  const filePath = path.resolve("state/paper_shared_account.json");
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(account, null, 2));
}

function logTrade(trade: PaperTrade, label: string): void {
  const entryDate = new Date(trade.entryTime).toISOString().slice(0, 16).replace("T", " ");
  const exitDate = trade.exitTime ? new Date(trade.exitTime).toISOString().slice(0, 16).replace("T", " ") : "open";
  const pnl = trade.pnl >= 0 ? `+$${formatCurrency(trade.pnl)}` : `-$${formatCurrency(Math.abs(trade.pnl))}`;
  console.log(`  [TRADE ${label}] ${trade.symbol} ${trade.side} ${trade.quantity.toFixed(6)} @ $${formatCurrency(trade.entryPrice)} → ${exitDate} (${trade.exitReason}) PnL: ${pnl}`);
}

function logMonitorSignal(symbol: string, side: string, price: number, entry: number, sl: number, tp: number): void {
  console.log(`  [MONITOR] ${symbol} ${side} signal @ $${formatCurrency(price)} | Entry: $${formatCurrency(entry)} SL: $${formatCurrency(sl)} TP: ${tp === Infinity ? "∞" : "$" + formatCurrency(tp)}`);
}

function getSignalLabels(emaCross: boolean, rsiOk: boolean, volumeOk: boolean, side: "LONG" | "SHORT"): string[] {
  const labels: string[] = [];
  if (emaCross) labels.push(`EMA_crossover_${side}`);
  if (rsiOk) labels.push("RSI_in_range");
  if (volumeOk) labels.push("Volume_confirmed");
  return labels;
}

async function fetchFreshKlines(feed: PriceFeed, symbol: string, interval: string, count: number): Promise<OHLCV[]> {
  return feed.getKlines(symbol, interval, count);
}

interface CycleResult {
  account: PaperAccount;
  trades: PaperTrade[];
  signalsLogged: number;
}

async function runLiveCycle(
  coin: CoinConfig,
  cfg: PaperConfig,
  feed: PriceFeed,
  sharedAccount: PaperAccount,
  allTrades: PaperTrade[]
): Promise<CycleResult> {
  let account = sharedAccount;
  let signalsLogged = 0;

  account = resetDailyLossIfNeeded(account);

  let klines: OHLCV[];
  try {
    klines = await fetchFreshKlines(feed, cfg.symbol, cfg.interval, 200);
  } catch (err) {
    logger.warn({ symbol: cfg.symbol, error: (err as Error).message }, "Failed to fetch klines");
    return { account, trades: allTrades, signalsLogged };
  }

  const prices: Record<string, number> = {};
  prices[cfg.symbol] = klines[klines.length - 1]?.close ?? 0;

  const lastBar = klines[klines.length - 1];
  if (!lastBar) {
    logger.warn({ symbol: cfg.symbol }, "No klines received");
    return { account, trades: allTrades, signalsLogged };
  }

  // Check stop/take for existing positions (only for tradeable coins)
  if (coin.mode === "trade") {
    for (const pos of [...account.positions]) {
      if (pos.symbol !== cfg.symbol) continue;

      let exitReason: PaperTrade["exitReason"] | null = null;
      let exitPrice = 0;

      if (pos.side === "LONG") {
        if (lastBar.low <= pos.stopLoss) { exitReason = "STOP_LOSS"; exitPrice = pos.stopLoss; }
        else if (pos.takeProfit !== Infinity && lastBar.high >= pos.takeProfit) { exitReason = "TAKE_PROFIT"; exitPrice = pos.takeProfit; }
      } else {
        if (lastBar.high >= pos.stopLoss) { exitReason = "STOP_LOSS"; exitPrice = pos.stopLoss; }
        else if (pos.takeProfit !== -Infinity && lastBar.low <= pos.takeProfit) { exitReason = "TAKE_PROFIT"; exitPrice = pos.takeProfit; }
      }
      if (checkLiquidation(pos, lastBar.close)) { exitReason = "LIQUIDATION"; exitPrice = lastBar.close; }

      if (exitReason) {
        const result = closePosition(account, pos, exitPrice, exitReason, cfg, [exitReason]);
        account = result.account;
        allTrades.push(result.trade);
        logTrade(result.trade, "CLOSED");
        const equity = getTotalEquity(account, prices);
        sendMessage(formatCloseNotification(pos.symbol, pos.side, exitPrice, result.trade.pnl, equity, exitReason));
      }
    }
  }

  // Evaluate signals (for all active coins)
  const indicators = computeIndicators(klines, cfg.strategyConfig);
  const position = coin.mode === "trade" ? (account.positions.find((p) => p.symbol === cfg.symbol) ?? null) : null;
  const signal = evaluateSignal(klines, klines.length - 1, indicators, cfg.strategyConfig, position);

  if (signal && signal.type !== "FLAT") {
    let volumeAllowed = true;
    if (cfg.strategyConfig.volumeFilterEnabled) {
      const volResult = evaluateVolume(klines, klines.length - 1, {
        ...DEFAULT_RESEARCH_CONFIG,
        volumeEnabled: true,
        volumeSpikeMultiplier: cfg.strategyConfig.volumeSpikeMultiplier,
        volumeObvPeriod: cfg.strategyConfig.volumeObvPeriod,
        fundingEnabled: false,
        openInterestEnabled: false,
        fearGreedEnabled: false,
      });
      volumeAllowed = signal.type === "LONG" ? volResult.longAllowed : volResult.shortAllowed;
    }

    const openSymbols = new Set(account.positions.map((p) => p.symbol));
    const alreadyHasPosition = openSymbols.has(cfg.symbol);
    const longCount = account.positions.filter((p) => p.side === "LONG").length;

    if (volumeAllowed && !alreadyHasPosition) {
      if (coin.mode === "monitor") {
        // Monitor mode: log signal, don't trade
        logMonitorSignal(cfg.symbol, signal.type, signal.entryPrice, signal.entryPrice, signal.stopLoss, signal.takeProfit);
        signalsLogged++;
      } else if (coin.mode === "trade") {
        // Trade mode: open position if allowed
        if (signal.type === "LONG" && longCount >= MAX_CONCURRENT_POSITIONS) {
          logger.debug({ symbol: cfg.symbol }, "Long limit reached, skipping");
        } else {
          const quantity = calculatePositionSize(account, signal.entryPrice, signal.stopLoss, cfg);
          if (quantity > 0) {
            const labels = getSignalLabels(true, true, volumeAllowed, signal.type);
            const openResult = openPosition(account, cfg.symbol, signal.type, signal.entryPrice, signal.stopLoss, signal.takeProfit, quantity, cfg);
            account = openResult.account;
            const trade: PaperTrade = {
              id: openResult.position.id,
              symbol: cfg.symbol,
              side: signal.type,
              entryPrice: openResult.position.entryPrice,
              exitPrice: 0,
              quantity,
              pnl: 0,
              fees: 0,
              entryTime: openResult.position.entryTime,
              exitTime: 0,
              exitReason: "SIGNAL",
              leverage: openResult.position.leverage,
              signals: labels,
              stopLoss: signal.stopLoss,
              takeProfit: signal.takeProfit,
            };
            allTrades.push(trade);
            logTrade(trade, "OPEN");
            sendMessage(formatOpenNotification(cfg.symbol, signal.type, openResult.position.entryPrice, quantity, signal.stopLoss, signal.takeProfit, labels));
          }
        }
      }
    } else if (volumeAllowed && position && signal.type !== position.side) {
      // Reverse signal — close existing and note (monitor mode just logs)
      if (coin.mode === "trade") {
        const exitSignals = [...getSignalLabels(true, true, volumeAllowed, signal.type), "REVERSE"];
        const result = closePosition(account, position, lastBar.close, "SIGNAL", cfg, exitSignals);
        account = result.account;
        allTrades.push(result.trade);
        logTrade(result.trade, "REVERSE");
        const equity = getTotalEquity(account, prices);
        sendMessage(formatCloseNotification(position.symbol, position.side, lastBar.close, result.trade.pnl, equity, "REVERSE"));
      } else if (coin.mode === "monitor") {
        logMonitorSignal(cfg.symbol, signal.type, signal.entryPrice, signal.entryPrice, signal.stopLoss, signal.takeProfit);
        signalsLogged++;
      }
    }
  }

  return { account, trades: allTrades, signalsLogged };
}

function printSummary(account: PaperAccount, prices: Record<string, number>): void {
  const totalEq = getTotalEquity(account, prices);
  console.log("\n═══════════════════════════════════════════════════════════════");
  console.log("  PAPER TRADING SUMMARY (Multi-Asset)");
  console.log("═══════════════════════════════════════════════════════════════");
  console.log(`  Equity: $${formatCurrency(totalEq)}  |  Realized PnL: $${formatCurrency(account.realizedPnl)}`);
  console.log(`  Available: $${formatCurrency(account.availableBalance)}  |  Fees: $${formatCurrency(account.totalFees)}`);
  console.log(`  Total Trades: ${account.tradeCount}  |  Open Positions: ${account.positions.length}`);
  if (account.positions.length > 0) {
    console.log("  Positions:");
    for (const pos of account.positions) {
      const price = prices[pos.symbol] ?? pos.entryPrice;
      const pnl = getPositionPnL(pos, price);
      const pnlStr = pnl >= 0 ? `+$${formatCurrency(pnl)}` : `-$${formatCurrency(Math.abs(pnl))}`;
      console.log(`    ${pos.symbol} ${pos.side} ${pos.quantity.toFixed(6)} @ $${formatCurrency(pos.entryPrice)} → SL: $${formatCurrency(pos.stopLoss)} PnL: ${pnlStr}`);
    }
  }
  console.log("═══════════════════════════════════════════════════════════════");
}

async function main() {
  const mode = process.argv[2] ?? "live";

  if (mode === "status") {
    const account = loadSharedAccount();
    const prices: Record<string, number> = {};
    printSummary(account, prices);
    return;
  }

  if (mode === "reset") {
    const files = [
      "state/paper_shared_account.json",
      ...ACTIVE_COINS.map((c) => `state/paper_live_${c.bybitSymbol}_4h_v1.1.json`),
    ];
    for (const f of files) {
      const p = path.resolve(f);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
    console.log("  All paper states reset.");
    return;
  }

  const account = loadSharedAccount();
  const allTrades: PaperTrade[] = [];
  const prices: Record<string, number> = {};
  const feed = createPriceFeed("okx");

  const tradable = TRADEABLE_COINS.length;
  const monitor = MONITOR_COINS.length;
  console.log(`\n  Paper trading ${tradable} coins + monitoring ${monitor} coins...`);
  console.log(`  Equity: $${formatCurrency(account.equity)} | Open positions: ${account.positions.length}`);
  console.log(`  Tradeable: ${TRADEABLE_COINS.map((c) => c.label).join(", ")}`);
  console.log(`  Monitor: ${MONITOR_COINS.map((c) => c.label).join(", ")}`);

  let totalSignals = 0;

  for (const coin of ACTIVE_COINS) {
    const cfg: PaperConfig = {
      ...BASE_PAPER_CONFIG,
      symbol: coin.bybitSymbol,
      slippage: 0.0001 * coin.slippageMultiplier,
      commissionRate: coin.commissionRate ?? BASE_PAPER_CONFIG.commissionRate,
      stateFile: `state/paper_live_${coin.bybitSymbol}_4h_v1.1.json`,
    };

    try {
      const result = await runLiveCycle(coin, cfg, feed, account, allTrades);
      totalSignals += result.signalsLogged;
      
      // Check circuit breaker
      if (account.dailyLoss >= account.equity * cfg.dailyLossLimit) {
        sendMessage(formatCircuitBreakerNotification(account.dailyLoss, account.equity * cfg.dailyLossLimit));
      }
    } catch (err) {
      logger.warn({ symbol: coin.bybitSymbol, error: (err as Error).message }, "Cycle failed");
      sendMessage(formatErrorNotification(`Cycle failed for ${coin.bybitSymbol}: ${(err as Error).message}`));
    }
  }

  saveSharedAccount(account);
  printSummary(account, prices);
  console.log(`  Signals logged (monitor): ${totalSignals}`);
  console.log("  State saved to state/paper_shared_account.json");
  
  // Send summary notification
  const equity = getTotalEquity(account, prices);
  sendMessage(formatSummaryNotification(equity, account.realizedPnl, account.tradeCount, account.positions.length, totalSignals));
}

main().catch(console.error);
