import pino from "pino";
import { sendMessage } from "./telegram.js";
import { V1_1_STRATEGY_CONFIG } from "../backtest/config.js";
import type { OHLCV, StrategyConfig } from "../backtest/types.js";
import type { ResearchConfig } from "../research/types.js";
import { DEFAULT_RESEARCH_CONFIG } from "../research/types.js";
import { createPriceFeed } from "../paper/priceFeed.js";
import {
  syncServerTime, getBalance, getPositions,
  placeOrder, setLeverage, getExchangeInfo, getStepSize,
  isDryRun,
} from "./binanceFutures.js";

const priceFeed = createPriceFeed(process.env.PRICE_FEED ?? "binance");

const logger = pino({ name: "auto-mode" });

const AUTO_INTERVAL_MS = 15 * 60 * 1000;
const MAX_OPEN_POSITIONS = 4;
const CIRCUIT_BREAKER_LOSSES = 3;
const CIRCUIT_BREAKER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

let autoEnabled = false;
let autoTimer: ReturnType<typeof setInterval> | null = null;
let circuitBreakerUntil = 0;
let dailyLossCount = 0;
let dailyPnl = 0;
let lastDay = "";

const lastProcessedCandle = new Map<string, number>();
const trackedPositions = new Map<string, { entryPrice: number; side: string; qty: number }>();

function computeEMA(data: number[], period: number): number[] {
  if (data.length < period) return [];
  const k = 2 / (period + 1);
  const results: number[] = [];
  let sum = 0;
  for (let i = 0; i < period; i++) sum += data[i];
  let prev = sum / period;
  results.push(prev);
  for (let i = period; i < data.length; i++) { prev = data[i] * k + prev * (1 - k); results.push(prev); }
  return results;
}

function computeRSI(closes: number[], period: number): number[] {
  if (closes.length < period + 1) return [];
  const results: number[] = [];
  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) avgGain += d; else avgLoss -= d;
  }
  avgGain /= period; avgLoss /= period;
  results.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (d > 0 ? d : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (d < 0 ? -d : 0)) / period;
    results.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));
  }
  return results;
}

function computeATR(klines: OHLCV[], period: number): number[] {
  if (klines.length < period + 1) return [];
  const trs: number[] = [];
  for (let i = 1; i < klines.length; i++) {
    const { high, low } = klines[i];
    const pc = klines[i - 1].close;
    trs.push(Math.max(high - low, Math.abs(high - pc), Math.abs(low - pc)));
  }
  let sum = 0;
  for (let i = 0; i < period; i++) sum += trs[i];
  let prev = sum / period;
  const results: number[] = [prev];
  for (let i = period; i < trs.length; i++) { prev = (prev * (period - 1) + trs[i]) / period; results.push(prev); }
  return results;
}

function checkSignal(klines: OHLCV[], cfg: StrategyConfig, _volumeCfg: ResearchConfig): { hasSignal: boolean; side: "LONG" | "SHORT" | null; entryPrice: number; stopLoss: number; takeProfit: number; atrValue: number } {
  const closes = klines.map((k) => k.close);
  const emaFast = computeEMA(closes, cfg.emaFast);
  const emaSlow = computeEMA(closes, cfg.emaSlow);
  const rsiVals = computeRSI(closes, cfg.rsiPeriod);
  const atrVals = computeATR(klines, cfg.atrPeriod);

  const lastClose = closes[closes.length - 1];
  const prevEmaFast = emaFast[emaFast.length - 2];
  const prevEmaSlow = emaSlow[emaSlow.length - 2];
  const lastEmaFast = emaFast[emaFast.length - 1];
  const lastEmaSlow = emaSlow[emaSlow.length - 1];
  const lastRsi = rsiVals[rsiVals.length - 1];
  const lastAtr = atrVals[atrVals.length - 1];

  if (prevEmaFast == null || prevEmaSlow == null || lastEmaFast == null || lastEmaSlow == null || lastRsi == null || lastAtr == null) {
    return { hasSignal: false, side: null, entryPrice: 0, stopLoss: 0, takeProfit: 0, atrValue: 0 };
  }

  const longCross = prevEmaFast <= prevEmaSlow && lastEmaFast > lastEmaSlow;
  const shortCross = prevEmaFast >= prevEmaSlow && lastEmaFast < lastEmaSlow;
  const inLongRsi = lastRsi >= cfg.rsiLongMin && lastRsi <= cfg.rsiLongMax;
  const inShortRsi = lastRsi >= cfg.rsiShortMin && lastRsi <= cfg.rsiShortMax;

  if (longCross && inLongRsi) {
    return { hasSignal: true, side: "LONG", entryPrice: lastClose, stopLoss: lastClose - lastAtr * cfg.atrStopMultiplier, takeProfit: cfg.trailingStopEnabled ? Infinity : lastClose + lastAtr * cfg.atrTakeMultiplier, atrValue: lastAtr };
  }
  if (shortCross && inShortRsi) {
    return { hasSignal: true, side: "SHORT", entryPrice: lastClose, stopLoss: lastClose + lastAtr * cfg.atrStopMultiplier, takeProfit: cfg.trailingStopEnabled ? -Infinity : lastClose - lastAtr * cfg.atrTakeMultiplier, atrValue: lastAtr };
  }
  return { hasSignal: false, side: null, entryPrice: lastClose, stopLoss: 0, takeProfit: 0, atrValue: lastAtr };
}

function calcPositionSize(entryPrice: number, stopLoss: number, balance: number, side: "LONG" | "SHORT") {
  const MIN_NOTIONAL = 5;
  const MAX_LEVERAGE = 3;
  const riskUsd = balance * 0.01;
  const stopDist = Math.abs(entryPrice - stopLoss);
  const riskQty = stopDist > 0 ? riskUsd / stopDist : 0;
  let qty = riskQty;
  let notional = qty * entryPrice;
  let forced = false;

  if (notional < MIN_NOTIONAL) {
    const target = MIN_NOTIONAL * 1.02;
    qty = Math.ceil(target / entryPrice);
    notional = qty * entryPrice;
    forced = true;
  }

  const usable = balance * 0.85;
  let rawLeverage = balance > 0 ? notional / balance : 0;
  let leverage = Math.max(1, Math.ceil(rawLeverage));
  let cap = MAX_LEVERAGE;

  if (leverage > cap || forced) {
    const minNotionalLeverage = Math.ceil(notional / usable);
    if (minNotionalLeverage > cap) cap = minNotionalLeverage;
    leverage = Math.max(leverage, cap);
    if (forced) {
      notional = qty * entryPrice;
      leverage = Math.ceil(notional / usable);
    }
  }

  return { qty, leverage, notional, forced };
}

function roundQty(qty: number, stepSize: number): number {
  if (stepSize <= 0) return qty;
  return Math.floor(qty / stepSize) * stepSize;
}

function resetDaily() {
  const today = new Date().toISOString().slice(0, 10);
  if (lastDay !== today) {
    lastDay = today;
    dailyLossCount = 0;
    dailyPnl = 0;
  }
}

function isCircuitBreaker(): boolean {
  resetDaily();
  if (Date.now() < circuitBreakerUntil) return true;
  if (dailyLossCount >= CIRCUIT_BREAKER_LOSSES) {
    circuitBreakerUntil = Date.now() + CIRCUIT_BREAKER_COOLDOWN_MS;
    return true;
  }
  return false;
}

function recordLoss() {
  dailyLossCount++;
}

function recordPnl(pnl: number) {
  dailyPnl += pnl;
  if (pnl < 0) recordLoss();
}

export function getAutoStatus(): string {
  resetDaily();
  const lines = [
    `<b>🤖 Auto Mode: ${autoEnabled ? "ON" : "OFF"}</b>`,
    `Interval: ${AUTO_INTERVAL_MS / 60000}min | Max positions: ${MAX_OPEN_POSITIONS}`,
    `Tracked: ${trackedPositions.size}`,
    `Daily PnL: ${dailyPnl >= 0 ? "+" : ""}$${dailyPnl.toFixed(2)}`,
    `Daily losses: ${dailyLossCount}/${CIRCUIT_BREAKER_LOSSES}`,
    `Circuit breaker: ${isCircuitBreaker() ? "ACTIVE ⛔" : "OK ✅"}`,
    `Processed candles: ${lastProcessedCandle.size}`,
  ];
  if (trackedPositions.size > 0) {
    lines.push("", "<b>Open:</b>");
    for (const [sym, pos] of trackedPositions) {
      lines.push(`  ${sym} ${pos.side} qty=${pos.qty}`);
    }
  }
  return lines.join("\n");
}

async function autoTick(): Promise<void> {
  if (!autoEnabled) return;

  try {
    await syncServerTime();
    const positions = await getPositions();
    const positionSymbols = new Set(positions.map((p) => p.symbol));

    for (const [sym, pos] of trackedPositions) {
      if (!positionSymbols.has(sym)) {
        const pnl = parseFloat(positions.find((p) => p.symbol === sym)?.unRealizedProfit ?? "0");
        if (pnl === 0 && !positions.find((p) => p.symbol === sym)) {
          const closedPnl = pos.side === "LONG" ? -pos.qty * 0.001 : pos.qty * 0.001;
          recordPnl(closedPnl);
          await sendMessage(`🔴 <b>${sym} ${pos.side} закрыта</b> (SL/TP) | PnL: ~$${closedPnl.toFixed(2)}`);
        } else {
          recordPnl(pnl);
          const emoji = pnl >= 0 ? "🟢" : "🔴";
          await sendMessage(`${emoji} <b>${sym} ${pos.side} закрыта</b> | PnL: ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)}`);
        }
        trackedPositions.delete(sym);
      }
    }

    const openCount = positions.length;
    if (openCount >= MAX_OPEN_POSITIONS) return;
    if (isCircuitBreaker()) return;

    const symbols = ["BTCUSDT", "SOLUSDT", "DOGEUSDT"];
    const cfg = V1_1_STRATEGY_CONFIG;
    const volumeCfg: ResearchConfig = { ...DEFAULT_RESEARCH_CONFIG, volumeEnabled: true, volumeSpikeMultiplier: cfg.volumeSpikeMultiplier, volumeObvPeriod: cfg.volumeObvPeriod, fundingEnabled: false, openInterestEnabled: false, fearGreedEnabled: false };

    let balance = 0;
    try {
      const balances = await getBalance(true);
      const usdt = balances.find((b) => b.asset === "USDT");
      balance = usdt ? parseFloat(usdt.availableBalance) : 0;
    } catch {
      balance = 0;
    }

    for (const sym of symbols) {
      if (positionSymbols.has(sym)) continue;
      if (trackedPositions.has(sym)) continue;
      if (openCount + trackedPositions.size >= MAX_OPEN_POSITIONS) break;

      try {
        const klines = await fetchKlines(sym, "4h", 200);
        const lastKline = klines[klines.length - 1];
        if (!lastKline) continue;

        const lastOpenTime = lastProcessedCandle.get(sym);
        if (lastOpenTime === lastKline.openTime) continue;

        const signal = checkSignal(klines, cfg, volumeCfg);
        lastProcessedCandle.set(sym, lastKline.openTime);

        if (!signal.hasSignal || !signal.side) continue;

        const side = signal.side;
        const binanceSide = side === "LONG" ? "BUY" : "SELL";
        const closeSide = side === "LONG" ? "SELL" : "BUY";

        const { qty: rawQty, leverage, forced } = calcPositionSize(signal.entryPrice, signal.stopLoss, balance, side);
        const info = await getExchangeInfo(sym);
        const stepSize = getStepSize(info.filters);
        const qty = roundQty(rawQty, stepSize);

        if (qty <= 0) {
          logger.warn({ symbol: sym }, "qty=0 after rounding, skipping");
          continue;
        }

        await setLeverage(sym, Math.ceil(leverage));
        const entry = await placeOrder({ symbol: sym, side: binanceSide, type: "MARKET", quantity: qty });
        const slOrder = await placeOrder({ symbol: sym, side: closeSide, type: "STOP_MARKET", closePosition: true, stopPrice: signal.stopLoss });
        let tpOrder = null;
        if (signal.takeProfit !== Infinity && signal.takeProfit !== 0 && signal.takeProfit !== -Infinity) {
          tpOrder = await placeOrder({ symbol: sym, side: closeSide, type: "TAKE_PROFIT_MARKET", closePosition: true, stopPrice: signal.takeProfit });
        }

        trackedPositions.set(sym, { entryPrice: signal.entryPrice, side, qty });

        const dryTag = isDryRun() ? " [DRY RUN]" : "";
        const notional = qty * signal.entryPrice;
        const tpStr = signal.takeProfit === Infinity || signal.takeProfit === -Infinity ? "trailing" : `$${signal.takeProfit.toFixed(4)}`;
        await sendMessage([
          `🤖 <b>AUTO ${side} ${sym}${dryTag}</b>`,
          `Entry: $${signal.entryPrice.toFixed(4)} | Qty: ${qty} | ${Math.ceil(leverage)}x`,
          `Notional: $${notional.toFixed(2)}`,
          `SL: $${signal.stopLoss.toFixed(4)} | TP: ${tpStr}`,
          forced ? "⚠️ min-notional forced" : "",
        ].filter(Boolean).join("\n"));

        logger.info({ symbol: sym, side, qty, leverage: Math.ceil(leverage) }, "Auto entry executed");
      } catch (err) {
        logger.error({ symbol: sym, error: (err as Error).message }, "Auto tick error for symbol");
      }
    }
  } catch (err) {
    logger.error({ error: (err as Error).message }, "Auto tick error");
  }
}

function fetchKlines(symbol: string, interval: string, limit: number) {
  return priceFeed.getKlines(symbol, interval, limit);
}

export function startAutoMode(): void {
  if (autoEnabled) return;
  autoEnabled = true;
  circuitBreakerUntil = 0;
  autoTick();
  autoTimer = setInterval(autoTick, AUTO_INTERVAL_MS);
  logger.info("Auto mode started");
}

export function stopAutoMode(): void {
  autoEnabled = false;
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
  logger.info("Auto mode stopped");
}

export function isAutoEnabled(): boolean {
  return autoEnabled;
}
