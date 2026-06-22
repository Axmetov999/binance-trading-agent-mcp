import fs from "node:fs";
import { V1_1_STRATEGY_CONFIG } from "./config.js";
import { computeIndicators, evaluateSignal, updateTrailingStop } from "./strategy.js";
import { evaluateVolume } from "../research/volume.js";
import { DEFAULT_RESEARCH_CONFIG } from "../research/types.js";
import type { OHLCV, StrategyConfig } from "./types.js";
import type { ResearchConfig } from "../research/types.js";
import { loadKlines } from "./klineLoader.js";

// --- Binance USDⓈ-M Futures DOGEUSDT Constraints ---
const DOGE_SYMBOL = "DOGEUSDT";
const INTERVAL = "4h";
const START_DATE = "2024-01-01";
const END_DATE = "2026-06-20";

// Realistic Binance USDⓈ-M futures constraints for DOGEUSDT
const INITIAL_BALANCE = 0.88;
const MIN_NOTIONAL_USDT = 5;          // Min order notional for DOGEUSDT
const MAX_LEVERAGE = 10;              // Cap at 10x
const COMMISSION_RATE = 0.0004;       // 0.04% taker (Binance standard)
const SLIPPAGE = 0.0001;              // 0.01% base slippage
const MAINTENANCE_MARGIN_RATE = 0.04; // 4% maintenance margin (tier 1)
const LIQUIDATION_PENALTY = 0.005;    // 0.5% liquidation penalty

// Strategy config (v1.1)
const stratCfg: StrategyConfig = {
  ...V1_1_STRATEGY_CONFIG,
  regimeFilterEmaPeriod: 0,  // disable regime filter for sim
};

interface SimPosition {
  side: "LONG" | "SHORT";
  entryPrice: number;
  quantity: number;
  stopLoss: number;
  takeProfit: number;
  leverage: number;
  entryTime: number;
  margin: number;
  notional: number;
  trailingHigh: number;
  trailingLow: number;
}

interface SimTrade {
  id: number;
  side: "LONG" | "SHORT";
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  fees: number;
  leverage: number;
  exitReason: "SIGNAL" | "STOP_LOSS" | "TAKE_PROFIT" | "LIQUIDATION" | "MIN_NOTIONAL";
  entryTime: number;
  exitTime: number;
}

interface SimState {
  balance: number;
  peakBalance: number;
  maxDrawdown: number;
  trades: SimTrade[];
  liquidations: number;
  skippedSignals: number;
  equityCurve: { time: number; balance: number }[];
}

function getVolumeFilter(): ResearchConfig {
  return {
    ...DEFAULT_RESEARCH_CONFIG,
    volumeEnabled: stratCfg.volumeFilterEnabled,
    volumeSpikeMultiplier: stratCfg.volumeSpikeMultiplier,
    volumeObvPeriod: stratCfg.volumeObvPeriod,
    fundingEnabled: false,
    openInterestEnabled: false,
    fearGreedEnabled: false,
  };
}

function computeRequiredLeverage(
  balance: number,
  price: number,
  stopLoss: number,
  riskPerTrade: number
): number {
  const stopDistance = Math.abs(price - stopLoss);
  if (stopDistance <= 0) return 1;
  const riskAmount = balance * riskPerTrade;
  const notionalFromRisk = (riskAmount / stopDistance) * price;
  return notionalFromRisk / balance;
}

function getMaintenanceMargin(leverage: number): number {
  // Binance tiered maintenance margin for DOGEUSDT
  // Simplified: assume 4% base, increases with leverage
  return Math.min(0.05, MAINTENANCE_MARGIN_RATE + (leverage - 1) * 0.005);
}

function checkLiquidation(
  position: SimPosition,
  currentPrice: number,
  balance: number
): boolean {
  const maintenanceMargin = getMaintenanceMargin(position.leverage);
  const margin = position.margin;
  let unrealizedPnl: number;
  if (position.side === "LONG") {
    unrealizedPnl = (currentPrice - position.entryPrice) * position.quantity;
  } else {
    unrealizedPnl = (position.entryPrice - currentPrice) * position.quantity;
  }
  const equity = margin + unrealizedPnl;
  return equity <= margin * maintenanceMargin;
}

function formatCurrency(n: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
}

function formatPct(n: number): string {
  return (n >= 0 ? "+" : "") + n.toFixed(2) + "%";
}

function formatPrice(n: number): string {
  return n.toFixed(5);
}

async function main() {
  console.log("╔══════════════════════════════════════════════════════════════╗");
  console.log("║  Micro-Account Simulation: DOGE 4h v1.1 (0.88 USDT)       ║");
  console.log("╚══════════════════════════════════════════════════════════════╝");
  console.log("");

  // Load klines
  console.log(`Loading DOGE/USDT ${INTERVAL} klines from ${START_DATE} to ${END_DATE}...`);
  const klines = await loadKlines(DOGE_SYMBOL, INTERVAL, START_DATE, END_DATE);
  console.log(`Loaded ${klines.length} klines`);
  console.log(`Price range: $${formatPrice(Math.min(...klines.map(k => k.low)))} — $${formatPrice(Math.max(...klines.map(k => k.high)))}`);
  console.log("");

  // Compute indicators
  const indicators = computeIndicators(klines, stratCfg);

  // Run simulation
  let balance = INITIAL_BALANCE;
  let position: SimPosition | null = null;
  const trades: SimTrade[] = [];
  let liquidations = 0;
  let skippedSignals = 0;
  let tradeId = 0;
  let peakBalance = balance;
  let maxDrawdown = 0;
  const equityCurve: { time: number; balance: number }[] = [];
  const volumeFilterCfg = getVolumeFilter();

  console.log(`Starting simulation with $${formatCurrency(INITIAL_BALANCE)} balance...`);
  console.log(`Constraints: min notional $${MIN_NOTIONAL_USDT}, max leverage ${MAX_LEVERAGE}x, commission ${COMMISSION_RATE * 100}%`);
  console.log("");

  for (let i = 1; i < klines.length; i++) {
    const bar = klines[i];

    // Update trailing stop if in position
    if (position) {
      const atrVal = indicators.atrByTime.get(bar.openTime) ?? 0;
      const newHigh = Math.max(position.trailingHigh, bar.high);
      const newLow = Math.min(position.trailingLow, bar.low);
      let newStop = position.stopLoss;
      if (position.side === "LONG") {
        const chandelierStop = newHigh - atrVal * stratCfg.trailingAtrMultiplier;
        newStop = Math.max(position.stopLoss, chandelierStop);
      } else {
        const chandelierStop = newLow + atrVal * stratCfg.trailingAtrMultiplier;
        newStop = Math.min(position.stopLoss, chandelierStop);
      }
      position = { ...position, trailingHigh: newHigh, trailingLow: newLow, stopLoss: newStop };
    }

    // Check exit conditions
    if (position) {
      let exitPrice = 0;
      let exitReason: SimTrade["exitReason"] | null = null;

      if (position.side === "LONG") {
        if (bar.low <= position.stopLoss) {
          exitPrice = position.stopLoss;
          exitReason = "STOP_LOSS";
        } else if (position.takeProfit !== Infinity && bar.high >= position.takeProfit) {
          exitPrice = position.takeProfit;
          exitReason = "TAKE_PROFIT";
        }
      } else {
        if (bar.high >= position.stopLoss) {
          exitPrice = position.stopLoss;
          exitReason = "STOP_LOSS";
        } else if (position.takeProfit !== -Infinity && bar.low <= position.takeProfit) {
          exitPrice = position.takeProfit;
          exitReason = "TAKE_PROFIT";
        }
      }

      // Check liquidation
      if (checkLiquidation(position, bar.close, balance)) {
        exitPrice = bar.close;
        exitReason = "LIQUIDATION";
      }

      if (exitReason) {
        const slippageAdj = position.side === "LONG"
          ? exitPrice * (1 - SLIPPAGE)
          : exitPrice * (1 + SLIPPAGE);

        const priceDiff = position.side === "LONG"
          ? slippageAdj - position.entryPrice
          : position.entryPrice - slippageAdj;

        const grossPnl = priceDiff * position.quantity;
        const exitFee = slippageAdj * position.quantity * COMMISSION_RATE;
        const entryFee = position.entryPrice * position.quantity * COMMISSION_RATE;
        const totalFees = entryFee + exitFee;

        let pnl = grossPnl - totalFees;
        if (exitReason === "LIQUIDATION") {
          pnl = -(position.margin * (1 - MAINTENANCE_MARGIN_RATE + LIQUIDATION_PENALTY));
        }

        const newBalance = balance + pnl;

        trades.push({
          id: tradeId++,
          side: position.side,
          entryPrice: position.entryPrice,
          exitPrice: slippageAdj,
          pnl,
          fees: totalFees,
          leverage: position.leverage,
          exitReason,
          entryTime: position.entryTime,
          exitTime: bar.openTime,
        });

        if (exitReason === "LIQUIDATION") liquidations++;
        balance = newBalance;
        position = null;
      }
    }

    // Check for new signals
    if (!position && balance > 0) {
      const signal = evaluateSignal(klines, i, indicators, stratCfg, null);

      if (signal && signal.type !== "FLAT") {
        // Volume filter
        let signalAllowed = true;
        if (stratCfg.volumeFilterEnabled) {
          const volResult = evaluateVolume(klines, i, volumeFilterCfg);
          signalAllowed = signal.type === "LONG" ? volResult.longAllowed : volResult.shortAllowed;
        }

        if (signalAllowed) {
          const riskPerTrade = 0.02; // 2% risk per trade
          const riskBasedLeverage = computeRequiredLeverage(
            balance, signal.entryPrice, signal.stopLoss, riskPerTrade
          );
          const stopDistance = Math.abs(signal.entryPrice - signal.stopLoss);

          // Calculate quantity from risk sizing
          const riskAmount = balance * riskPerTrade;
          let quantity = stopDistance > 0 ? riskAmount / stopDistance : 0;
          let notional = quantity * signal.entryPrice;
          let requiredLeverage = riskBasedLeverage;

          // If min notional not met, try to increase to meet it
          if (notional < MIN_NOTIONAL_USDT && stopDistance > 0) {
            const minQty = MIN_NOTIONAL_USDT / signal.entryPrice;
            const leverageForMin = (minQty * signal.entryPrice) / balance;
            if (leverageForMin <= MAX_LEVERAGE) {
              quantity = minQty;
              notional = MIN_NOTIONAL_USDT;
              requiredLeverage = leverageForMin;
            }
          }

          // Check constraints
          if (requiredLeverage <= MAX_LEVERAGE && notional >= MIN_NOTIONAL_USDT) {
            const entryFee = signal.entryPrice * quantity * COMMISSION_RATE;
            if (entryFee < balance * 0.5) { // Sanity check: fees < 50% of balance
              const slippageAdj = signal.type === "LONG"
                ? signal.entryPrice * (1 + SLIPPAGE)
                : signal.entryPrice * (1 - SLIPPAGE);
              const margin = notional / requiredLeverage;

              position = {
                side: signal.type,
                entryPrice: slippageAdj,
                quantity,
                stopLoss: signal.stopLoss,
                takeProfit: signal.takeProfit,
                leverage: requiredLeverage,
                entryTime: bar.openTime,
                margin,
                notional,
                trailingHigh: slippageAdj,
                trailingLow: slippageAdj,
              };

              balance -= entryFee;
            } else {
              skippedSignals++;
            }
          } else {
            skippedSignals++;
          }
        }
      }
    }

    // Update metrics
    const currentEquity = balance;
    if (position) {
      const unrealizedPnl = position.side === "LONG"
        ? (bar.close - position.entryPrice) * position.quantity
        : (position.entryPrice - bar.close) * position.quantity;
      // Equity = balance + unrealized PnL (unrealized is paper)
    }

    if (currentEquity > peakBalance) peakBalance = currentEquity;
    const dd = peakBalance > 0 ? (peakBalance - currentEquity) / peakBalance : 0;
    if (dd > maxDrawdown) maxDrawdown = dd;

    equityCurve.push({ time: bar.openTime, balance: currentEquity });
  }

  // Close any remaining position
  if (position && balance > 0) {
    const lastBar = klines[klines.length - 1];
    const slippageAdj = position.side === "LONG"
      ? lastBar.close * (1 - SLIPPAGE)
      : lastBar.close * (1 + SLIPPAGE);
    const priceDiff = position.side === "LONG"
      ? slippageAdj - position.entryPrice
      : position.entryPrice - slippageAdj;
    const grossPnl = priceDiff * position.quantity;
    const exitFee = slippageAdj * position.quantity * COMMISSION_RATE;
    const entryFee = position.entryPrice * position.quantity * COMMISSION_RATE;
    const pnl = grossPnl - entryFee - exitFee;

    trades.push({
      id: tradeId++,
      side: position.side,
      entryPrice: position.entryPrice,
      exitPrice: slippageAdj,
      pnl,
      fees: entryFee + exitFee,
      leverage: position.leverage,
      exitReason: "SIGNAL",
      entryTime: position.entryTime,
      exitTime: lastBar.openTime,
    });
    balance += pnl;
  }

  // Generate report
  console.log("═══════════════════════════════════════════════════════════════");
  console.log("  SIMULATION RESULTS");
  console.log("═══════════════════════════════════════════════════════════════");
  console.log(`  Initial Balance:   $${formatCurrency(INITIAL_BALANCE)}`);
  console.log(`  Final Balance:     $${formatCurrency(balance)}`);
  console.log(`  Total PnL:         $${formatCurrency(balance - INITIAL_BALANCE)} (${formatPct((balance - INITIAL_BALANCE) / INITIAL_BALANCE * 100)})`);
  console.log(`  Peak Balance:      $${formatCurrency(peakBalance)}`);
  console.log(`  Max Drawdown:      ${formatPct(maxDrawdown * 100)}`);
  console.log(`  ─────────────────────────────────────────────────────`);
  console.log(`  Total Trades:      ${trades.length}`);
  console.log(`  Winning Trades:    ${trades.filter(t => t.pnl > 0).length}`);
  console.log(`  Losing Trades:     ${trades.filter(t => t.pnl < 0).length}`);
  console.log(`  Liquidations:      ${liquidations}`);
  console.log(`  Skipped Signals:   ${skippedSignals}`);
  console.log(`  ─────────────────────────────────────────────────────`);
  const minLev = trades.length > 0 ? Math.min(...trades.map(t => t.leverage)).toFixed(1) : "0";
  const maxLev = trades.length > 0 ? Math.max(...trades.map(t => t.leverage)).toFixed(1) : "0";
  console.log(`  Leverage Range:    ${minLev}x - ${maxLev}x`);
  console.log(`  Avg Trade Size:    $${trades.length > 0 ? (trades.reduce((s, t) => s + t.entryPrice * Math.abs(t.pnl / t.entryPrice), 0) / trades.length).toFixed(4) : "N/A"} notional`);
  console.log("═══════════════════════════════════════════════════════════════");

  // Trade log
  if (trades.length > 0) {
    console.log("\nTrade Log (last 20):");
    console.log("─".repeat(120));
    console.log("ID".padEnd(5) + "Side".padEnd(6) + "Entry".padStart(10) + "Exit".padStart(10) + "PnL".padStart(10) + "Fees".padStart(8) + "Lev".padStart(5) + "Reason".padEnd(12) + "Date".padEnd(20));
    console.log("─".repeat(120));
    const showTrades = trades.slice(-20);
    for (const t of showTrades) {
      const date = new Date(t.entryTime).toISOString().slice(0, 16);
      console.log(
        String(t.id).padEnd(5) +
        t.side.padEnd(6) +
        formatPrice(t.entryPrice).padStart(10) +
        formatPrice(t.exitPrice).padStart(10) +
        formatCurrency(t.pnl).padStart(10) +
        formatCurrency(t.fees).padStart(8) +
        (t.leverage.toFixed(1) + "x").padStart(5) +
        t.exitReason.padEnd(12) +
        date
      );
    }
  }

  // Save equity curve
  const csvLines = ["time,balance"];
  for (const pt of equityCurve) {
    csvLines.push(`${new Date(pt.time).toISOString()},${pt.balance.toFixed(6)}`);
  }
  fs.writeFileSync("DOGE_MICRO_EQUITY.csv", csvLines.join("\n"));
  console.log(`\nEquity curve saved to DOGE_MICRO_EQUITY.csv (${equityCurve.length} points)`);

  // Verdict
  console.log("\n═══════════════════════════════════════════════════════════════");
  if (balance <= 0) {
    console.log("  VERDICT: 💀 ACCOUNT BLOWN — 0.88 USDT cannot survive");
    console.log("  Reasons: min notional constraint + fees + liquidation");
  } else if (balance < INITIAL_BALANCE * 0.5) {
    console.log("  VERDICT: ❌ LOSING — micro-account loses capital");
    console.log("  Reasons: too small for strategy to generate meaningful returns");
  } else if (balance > INITIAL_BALANCE * 1.2) {
    console.log("  VERDICT: ✅ SURVIVING — micro-account is profitable");
  } else {
    console.log("  VERDICT: ⚠️  MARGINAL — micro-account barely survives");
  }
  console.log("═══════════════════════════════════════════════════════════════\n");
}

main().catch(console.error);
