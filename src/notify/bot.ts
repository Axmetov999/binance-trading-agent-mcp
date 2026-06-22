import pino from "pino";
import { getTelegramConfig, sendMessage } from "./telegram.js";
import { V1_1_STRATEGY_CONFIG } from "../backtest/config.js";
import type { OHLCV, StrategyConfig } from "../backtest/types.js";
import { DEFAULT_RESEARCH_CONFIG } from "../research/types.js";
import type { ResearchConfig } from "../research/types.js";
import { createPriceFeed } from "../paper/priceFeed.js";
import {
  syncServerTime, getBalance, getPositions, getOpenOrders,
  placeOrder, cancelAllOrders, cancelOrder, setLeverage, getExchangeInfo, getStepSize,
  isDryRun,
} from "./binanceFutures.js";
import { startAutoMode, stopAutoMode, isAutoEnabled, getAutoStatus } from "./autoMode.js";

const logger = pino({ name: "telegram-bot" });
const TELEGRAM_API = "https://api.telegram.org";
const VALIDATED_SYMBOLS = ["BTCUSDT", "SOLUSDT", "DOGEUSDT"];
const MAX_LEVERAGE = 3;
const MIN_NOTIONAL = 5;

const priceFeed = createPriceFeed(process.env.PRICE_FEED ?? "binance");

interface TelegramUpdate {
  update_id: number;
  message?: {
    chat: { id: number };
    text?: string;
    message_id: number;
  };
  callback_query?: {
    id: string;
    data: string;
    message?: { chat: { id: number }; message_id: number; text: string };
  };
}

const pendingLimitOrders = new Map<string, { symbol: string; side: string; sl: number; tp: number; qty: number; leverage: number }>();

interface PendingSignal {
  symbol: string;
  side: "LONG" | "SHORT";
  entry: number;
  sl: number;
  tp: number;
  qty: number;
  leverage: number;
  liqPrice: number;
  createdAt: number;
}
const signalStore = new Map<string, PendingSignal>();
const SIGNAL_TTL_MS = 10 * 60 * 1000;

function storeSignal(data: Omit<PendingSignal, "createdAt">): string {
  const id = Math.random().toString(36).slice(2, 8);
  signalStore.set(id, { ...data, createdAt: Date.now() });
  return id;
}

function getSignal(id: string): PendingSignal | undefined {
  const s = signalStore.get(id);
  if (!s) return undefined;
  if (Date.now() - s.createdAt > SIGNAL_TTL_MS) { signalStore.delete(id); return undefined; }
  return s;
}

function cleanupSignalStore(): void {
  const now = Date.now();
  Array.from(signalStore.entries()).forEach(([k, v]) => { if (now - v.createdAt > SIGNAL_TTL_MS) signalStore.delete(k); });
}

let balanceSnapshot = 0;

function isAuthorized(chatId: number): boolean {
  const cfg = getTelegramConfig();
  if (!cfg.chatId) return true;
  return String(chatId) === cfg.chatId;
}

async function fetchKlines(symbol: string, interval: string, limit: number): Promise<OHLCV[]> {
  return priceFeed.getKlines(symbol, interval, limit);
}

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
    if (d > 0) avgGain += d; else avgLoss += Math.abs(d);
  }
  avgGain /= period; avgLoss /= period;
  results.push(100 - 100 / (1 + (avgLoss === 0 ? 100 : avgGain / avgLoss)));
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (d > 0 ? d : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (d < 0 ? Math.abs(d) : 0)) / period;
    results.push(100 - 100 / (1 + (avgLoss === 0 ? 100 : avgGain / avgLoss)));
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

function computeOBV(klines: OHLCV[]): number[] {
  const obv: number[] = [0];
  for (let i = 1; i < klines.length; i++) {
    if (klines[i].close > klines[i - 1].close) obv.push(obv[i - 1] + klines[i].volume);
    else if (klines[i].close < klines[i - 1].close) obv.push(obv[i - 1] - klines[i].volume);
    else obv.push(obv[i - 1]);
  }
  return obv;
}

function computeSMA(data: number[], period: number): number[] {
  const result: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (i < period - 1) result.push(NaN);
    else { let s = 0; for (let j = i - period + 1; j <= i; j++) s += data[j]; result.push(s / period); }
  }
  return result;
}

interface SignalResult {
  hasSignal: boolean;
  side: "LONG" | "SHORT" | null;
  entryPrice: number; stopLoss: number; takeProfit: number;
  atrValue: number; rsiValue: number; reasons: string[];
  emaFast: number; emaSlow: number;
}

function checkSignal(klines: OHLCV[], cfg: StrategyConfig, _volumeCfg: ResearchConfig): SignalResult {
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
    return { hasSignal: false, side: null, entryPrice: 0, stopLoss: 0, takeProfit: 0, atrValue: 0, rsiValue: 0, reasons: [], emaFast: 0, emaSlow: 0 };
  }

  const longCross = prevEmaFast <= prevEmaSlow && lastEmaFast > lastEmaSlow;
  const shortCross = prevEmaFast >= prevEmaSlow && lastEmaFast < lastEmaSlow;
  const inLongRsi = lastRsi >= cfg.rsiLongMin && lastRsi <= cfg.rsiLongMax;
  const inShortRsi = lastRsi >= cfg.rsiShortMin && lastRsi <= cfg.rsiShortMax;

  if (longCross && inLongRsi) {
    return { hasSignal: true, side: "LONG", entryPrice: lastClose, stopLoss: lastClose - lastAtr * cfg.atrStopMultiplier, takeProfit: cfg.trailingStopEnabled ? Infinity : lastClose + lastAtr * cfg.atrTakeMultiplier, atrValue: lastAtr, rsiValue: lastRsi, reasons: ["EMA20/50 crossover ↑", `RSI14=${lastRsi.toFixed(1)} (50-70)`, `ATR14=${lastAtr.toFixed(4)}`], emaFast: lastEmaFast, emaSlow: lastEmaSlow };
  }
  if (shortCross && inShortRsi) {
    return { hasSignal: true, side: "SHORT", entryPrice: lastClose, stopLoss: lastClose + lastAtr * cfg.atrStopMultiplier, takeProfit: cfg.trailingStopEnabled ? -Infinity : lastClose - lastAtr * cfg.atrTakeMultiplier, atrValue: lastAtr, rsiValue: lastRsi, reasons: ["EMA20/50 crossover ↓", `RSI14=${lastRsi.toFixed(1)} (30-50)`, `ATR14=${lastAtr.toFixed(4)}`], emaFast: lastEmaFast, emaSlow: lastEmaSlow };
  }
  return { hasSignal: false, side: null, entryPrice: lastClose, stopLoss: 0, takeProfit: 0, atrValue: lastAtr, rsiValue: lastRsi, reasons: [], emaFast: lastEmaFast, emaSlow: lastEmaSlow };
}

function calcPositionSize(entryPrice: number, stopLoss: number, balance: number, side: "LONG" | "SHORT"): { qty: number; rawQty: number; leverage: number; notional: number; riskPct: number; liqPrice: number; forced: boolean; warn: string | null } {
  const riskUsd = balance * 0.01;
  const stopDist = Math.abs(entryPrice - stopLoss);
  const riskQty = stopDist > 0 ? riskUsd / stopDist : 0;
  let qty = riskQty;
  let notional = qty * entryPrice;
  let forced = false;
  let warn: string | null = null;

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

  if (forced && balance < 5) {
    warn = `⚠️ Баланс $${balance.toFixed(2)} — min-notional $${MIN_NOTIONAL} требует ${leverage}x. Риск >1% — осознанный деген-старт.`;
  } else if (forced) {
    warn = `⚠️ min-notional / max-leverage → позиция ограничена`;
  }

  const riskPct = notional > 0 && stopDist > 0 ? ((qty * stopDist) / balance) * 100 : 0;
  const MMR = 0.004;
  const liqPrice = side === "LONG"
    ? entryPrice * (1 - 1 / leverage + MMR)
    : entryPrice * (1 + 1 / leverage - MMR);

  return { qty, rawQty: qty, leverage, notional, riskPct, liqPrice, forced, warn };
}

function roundQty(qty: number, stepSize: number): number {
  if (stepSize <= 0) return qty;
  return Math.floor(qty / stepSize) * stepSize;
}

async function formatCheckWithButtons(symbol: string, signal: SignalResult, balance: number): Promise<{ text: string; inline_keyboard: Array<Array<{ text: string; callback_data: string }>> }> {
  if (!signal.hasSignal) {
    const emaDir = signal.emaFast > signal.emaSlow ? "выше" : "ниже";
    return {
      text: [
        `📊 <b>${symbol}</b> — сигнала пока нет`,
        `EMA20: $${signal.emaFast.toFixed(4)} | EMA50: $${signal.emaSlow.toFixed(4)} → EMA20 ${emaDir}`,
        `RSI14: ${signal.rsiValue.toFixed(1)}`,
        `ATR14: $${signal.atrValue.toFixed(4)}`,
      ].join("\n"),
      inline_keyboard: [],
    };
  }

  const side = signal.side!;
  const emoji = side === "LONG" ? "🟢" : "🔴";
  const { qty: rawQty, leverage, notional: rawNotional, riskPct, liqPrice, forced, warn } = calcPositionSize(signal.entryPrice, signal.stopLoss, balance, side);
  let info = { filters: [] as Array<{ filterType: string; minQty: string; maxQty: string; stepSize: string; minNotional: string }> };
  try { info = await getExchangeInfo(symbol); } catch {}
  const stepSize = getStepSize(info.filters);
  const qty = roundQty(rawQty, stepSize);
  const notional = qty * signal.entryPrice;
  const tpStr = signal.takeProfit === Infinity ? "∞" : `$${signal.takeProfit.toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

  const lines = [
    `${emoji} <b>${symbol} — ${side}</b>`,
    ``,
    `<b>Заходить</b>: ${side === "LONG" ? "по рынку вверх" : "по рынку вниз"}`,
    `Entry: $${signal.entryPrice.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    `<b>Стоп-лосс ставить сразу при входе</b>: $${signal.stopLoss.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    `<b>Тейк</b>: ${tpStr}`,
    ``,
    `<b>Плечо:</b> ${leverage.toFixed(1)}x`,
    `<b>Размер:</b> ${qty.toFixed(4)} ${symbol.replace("USDT", "")} ($${notional.toFixed(2)} USDT)`,
    `<b>Риск:</b> ${riskPct.toFixed(1)}% от баланса ($${(qty * Math.abs(signal.entryPrice - signal.stopLoss)).toFixed(2)})`,
    `<b>Ликвидация:</b> ~$${liqPrice.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
  ];
  if (forced) {
    lines.push(warn ?? `⚠️ min-notional / max-leverage → позиция ограничена`);
  }
  const emaDir = signal.emaFast > signal.emaSlow ? "выше" : "ниже";
  lines.push(``, `<b>Почему:</b> ${signal.reasons.join(", ")}`);
  lines.push(`<b>EMA20:</b> $${signal.emaFast.toFixed(4)} | <b>EMA50:</b> $${signal.emaSlow.toFixed(4)} → EMA20 ${emaDir}`);

  const id = storeSignal({ symbol, side, entry: signal.entryPrice, sl: signal.stopLoss, tp: signal.takeProfit, qty, leverage, liqPrice });
  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [
    [{ text: "⚡ Войти по рынку", callback_data: `m|${id}` }],
    [{ text: "📝 Войти лимиткой", callback_data: `l|${id}` }],
    [{ text: "❌ Отмена", callback_data: `x|${id}` }],
  ];

  for (const row of keyboard) {
    for (const btn of row) {
      const len = Buffer.byteLength(btn.callback_data, "utf8");
      if (len > 64) logger.error({ data: btn.callback_data, len }, "callback_data exceeds 64 bytes");
    }
  }

  return { text: lines.join("\n"), inline_keyboard: keyboard };
}

async function sendInlineKeyboard(chatId: number, text: string, inlineKeyboard: Array<Array<{ text: string; callback_data: string }>>): Promise<void> {
  const cfg = getTelegramConfig();
  if (!cfg.botToken) return;
  const url = `${TELEGRAM_API}/bot${cfg.botToken}/sendMessage`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", reply_markup: { inline_keyboard: inlineKeyboard } }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    logger.error({ status: res.status, body }, "sendInlineKeyboard failed");
  }
}

async function answerCallback(callbackId: string, text?: string): Promise<void> {
  const cfg = getTelegramConfig();
  if (!cfg.botToken) return;
  const url = `${TELEGRAM_API}/bot${cfg.botToken}/answerCallbackQuery`;
  const body: Record<string, unknown> = { callback_query_id: callbackId };
  if (text) body.text = text;
  await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

async function editMessage(chatId: number, messageId: number, text: string): Promise<void> {
  const cfg = getTelegramConfig();
  if (!cfg.botToken) return;
  const url = `${TELEGRAM_API}/bot${cfg.botToken}/editMessageText`;
  await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, message_id: messageId, text, parse_mode: "HTML" }),
  });
}

async function executeMarketTrade(symbol: string, side: "LONG" | "SHORT", qty: number, sl: number, tp: number, leverage: number): Promise<string> {
  try {
    await syncServerTime();
    const binanceSide = side === "LONG" ? "BUY" : "SELL";
    const closeSide = side === "LONG" ? "SELL" : "BUY";
    const info = await getExchangeInfo(symbol);
    const stepSize = getStepSize(info.filters);
    const roundedQty = roundQty(qty, stepSize);

    if (roundedQty * 0 < 0) throw new Error("qty zero after rounding");

    await setLeverage(symbol, Math.ceil(leverage));

    const entry = await placeOrder({ symbol, side: binanceSide, type: "MARKET", quantity: roundedQty });
    const slOrder = await placeOrder({ symbol, side: closeSide, type: "STOP_MARKET", closePosition: true, stopPrice: sl });
    let tpOrder = null;
    if (tp !== Infinity && tp !== 0) {
      tpOrder = await placeOrder({ symbol, side: closeSide, type: "TAKE_PROFIT_MARKET", closePosition: true, stopPrice: tp });
    }

    const dryTag = isDryRun() ? " [DRY RUN]" : "";
    return [
      `✅ <b>${symbol} ${side} исполнен${dryTag}</b>`,
      `Entry: ордер #${entry.orderId} (${entry.status})`,
      `SL: ордер #${slOrder.orderId}`,
      tpOrder ? `TP: ордер #${tpOrder.orderId}` : `TP: trailing`,
      `Qty: ${roundedQty}, Leverage: ${Math.ceil(leverage)}x`,
    ].join("\n");
  } catch (err) {
    logger.error({ error: (err as Error).message, symbol }, "Market trade failed");
    return `❌ <b>Ошибка исполнения ${symbol}:</b> ${(err as Error).message}`;
  }
}

async function executeLimitTrade(symbol: string, side: "LONG" | "SHORT", price: number, qty: number, sl: number, tp: number, leverage: number): Promise<string> {
  try {
    await syncServerTime();
    const binanceSide = side === "LONG" ? "BUY" : "SELL";
    const info = await getExchangeInfo(symbol);
    const stepSize = getStepSize(info.filters);
    const roundedQty = roundQty(qty, stepSize);

    await setLeverage(symbol, Math.ceil(leverage));
    const order = await placeOrder({ symbol, side: binanceSide, type: "LIMIT", quantity: roundedQty, price });

    const key = `${symbol}_${order.orderId}`;
    pendingLimitOrders.set(key, { symbol, side, sl, tp, qty: roundedQty, leverage });

    return [
      `📝 <b>${symbol} ${side} лимитка выставлена</b>`,
      `Limit: $${price}, Qty: ${roundedQty}`,
      `Ордер #${order.orderId} (${order.status})`,
      `При исполнении → SL + TP выставятся автоматически`,
    ].join("\n");
  } catch (err) {
    return `❌ <b>Ошибка лимитки ${symbol}:</b> ${(err as Error).message}`;
  }
}

async function handleCallbackQuery(query: TelegramUpdate["callback_query"]): Promise<void> {
  if (!query?.data) return;
  const [action, id] = query.data.split("|");

  if (action === "cancel") {
    await answerCallback(query.id, "Отменено");
    if (query.message) await editMessage(query.message.chat.id, query.message.message_id, `❌ — отменено`);
    return;
  }

  if (action === "limit_price") {
    const symbol = id;
    const pendingKey = `awaiting_price_${query.message?.chat.id}`;
    const parsed = query.data.split("|").slice(2).join("|");
    pendingLimitOrders.set(pendingKey, JSON.parse(parsed));
    await answerCallback(query.id, "Введите цену лимитки");
    await sendMessage(`📝 <b>${symbol}</b> — введите цену лимитки (число):`);
    return;
  }

  const signal = id ? getSignal(id) : undefined;

  if (action === "m") {
    if (!signal) { await answerCallback(query.id, "Сигнал истёк"); return; }
    await answerCallback(query.id);
    const result = await executeMarketTrade(signal.symbol, signal.side, signal.qty, signal.sl, signal.tp, signal.leverage);
    await sendMessage(result);
    if (query.message) await editMessage(query.message.chat.id, query.message.message_id, `⚡ ${signal.symbol} ${signal.side} — market исполнен`);
    signalStore.delete(id);
  } else if (action === "l") {
    if (!signal) { await answerCallback(query.id, "Сигнал истёк"); return; }
    await answerCallback(query.id);
    const key = `limit_pending_${query.message?.chat.id}_${signal.symbol}`;
    pendingLimitOrders.set(key, { symbol: signal.symbol, side: signal.side, sl: signal.sl, tp: signal.tp, qty: signal.qty, leverage: signal.leverage });
    await sendMessage(`📝 <b>${signal.symbol}</b> — введите цену лимитки (число):`);
  } else if (action === "x") {
    if (!signal) { await answerCallback(query.id, "Отменено"); return; }
    await answerCallback(query.id, "Отменено");
    if (query.message) await editMessage(query.message.chat.id, query.message.message_id, `❌ ${signal.symbol} ${signal.side} — отменено`);
    signalStore.delete(id);
  } else if (action === "trade") {
    const [symbol, side, entry, sl, tp, qty, leverage, orderType] = [id, ...query.data.split("|").slice(2)];
    await answerCallback(query.id);
    if (orderType === "market") {
      const result = await executeMarketTrade(symbol, side as "LONG" | "SHORT", parseFloat(qty), parseFloat(sl), parseFloat(tp), parseFloat(leverage));
      await sendMessage(result);
      if (query.message) await editMessage(query.message.chat.id, query.message.message_id, `⚡ ${symbol} ${side} — market исполнен`);
    } else if (orderType === "limit") {
      const key = `limit_pending_${query.message?.chat.id}_${symbol}`;
      pendingLimitOrders.set(key, { symbol, side, sl: parseFloat(sl), tp: parseFloat(tp), qty: parseFloat(qty), leverage: parseFloat(leverage) });
      await sendMessage(`📝 <b>${symbol}</b> — введите цену лимитки (число):`);
    }
  }
}

async function handleCheck(chatId: number, ticker?: string): Promise<void> {
  const symbols = ticker ? [ticker.toUpperCase() + "USDT"] : ["BTCUSDT", "SOLUSDT", "DOGEUSDT"];
  const valid = symbols.filter((s) => VALIDATED_SYMBOLS.includes(s));

  if (valid.length === 0) {
    await sendMessage(`❌ <b>${ticker}</b> — эдж не проверен. Доступны: BTC, SOL, DOGE`);
    return;
  }

  const cfg = V1_1_STRATEGY_CONFIG;
  const volumeCfg: ResearchConfig = { ...DEFAULT_RESEARCH_CONFIG, volumeEnabled: true, volumeSpikeMultiplier: cfg.volumeSpikeMultiplier, volumeObvPeriod: cfg.volumeObvPeriod, fundingEnabled: false, openInterestEnabled: false, fearGreedEnabled: false };

  let balance = 0;
  try {
    await syncServerTime();
    const balances = await getBalance(true);
    const usdt = balances.find((b) => b.asset === "USDT");
    balance = usdt ? parseFloat(usdt.availableBalance) : 0;
  } catch {
    balance = parseFloat(process.env.PAPER_BALANCE ?? "0.88");
  }

  for (const sym of valid) {
    try {
      const klines = await fetchKlines(sym, "4h", 200);
      const signal = checkSignal(klines, cfg, volumeCfg);
      const { text, inline_keyboard } = await formatCheckWithButtons(sym, signal, balance);
      if (inline_keyboard.length > 0) {
        await sendInlineKeyboard(chatId, text, inline_keyboard);
      } else {
        await sendMessage(text);
      }
    } catch (err) {
      await sendMessage(`🔴 <b>${sym}</b> — ошибка: ${(err as Error).message}`);
    }
  }
}

async function handleBalance(): Promise<void> {
  try {
    await syncServerTime();
    const balances = await getBalance(true);
    if (balances.length === 0) { await sendMessage("📊 Баланс: $0"); return; }
    const dryTag = isDryRun() ? " [DRY RUN — live balance]" : "";
    const lines = [`<b>📊 Баланс${dryTag}</b>`, ""];
    let totalWallet = 0, totalAvailable = 0, totalUnPnl = 0;
    for (const b of balances) {
      const wallet = parseFloat(b.walletBalance);
      const available = parseFloat(b.availableBalance);
      const unPnl = parseFloat(b.crossUnPnl);
      totalWallet += wallet;
      totalAvailable += available;
      totalUnPnl += unPnl;
      lines.push(`<b>${b.asset}</b>: wallet=${wallet.toFixed(4)} free=${available.toFixed(4)} PnL=${unPnl >= 0 ? "+" : ""}${unPnl.toFixed(4)}`);
    }
    lines.push("", `Итого wallet: $${totalWallet.toFixed(2)}`, `Свободная маржа: $${totalAvailable.toFixed(2)}`, `Нереализованный PnL: ${totalUnPnl >= 0 ? "+" : ""}$${totalUnPnl.toFixed(2)}`);
    await sendMessage(lines.join("\n"));
  } catch (err) {
    await sendMessage(`❌ Ошибка получения баланса: ${(err as Error).message}`);
  }
}

async function handlePositions(): Promise<void> {
  try {
    await syncServerTime();
    const positions = await getPositions();
    const orders = await getOpenOrders();

    if (positions.length === 0 && orders.length === 0) {
      await sendMessage(isDryRun() ? "📊 DRY RUN — нет позиций (все ордера логируются)" : "📊 Нет открытых позиций и ордеров");
      return;
    }

    const dryTag = isDryRun() ? " [DRY RUN]" : "";
    const lines = [`<b>📊 Позиции${dryTag}</b>`, ""];
    if (positions.length === 0) {
      lines.push("Нет открытых позиций");
    } else {
      for (const p of positions) {
        const amt = parseFloat(p.positionAmt);
        const side = amt > 0 ? "LONG" : "SHORT";
        const emoji = amt > 0 ? "🟢" : "🔴";
        const pnl = parseFloat(p.unRealizedProfit);
        lines.push(`${emoji} <b>${p.symbol}</b> ${side} x${p.leverage}`);
        lines.push(`  Entry: $${parseFloat(p.entryPrice).toFixed(2)} | Mark: $${parseFloat(p.markPrice).toFixed(2)}`);
        lines.push(`  Qty: ${Math.abs(amt)} | PnL: ${pnl >= 0 ? "+" : ""}$${pnl.toFixed(2)}`);
        lines.push("");
      }
    }

    if (orders.length > 0) {
      lines.push("<b>Ордера:</b>");
      for (const o of orders) {
        lines.push(`  #${o.orderId} ${o.symbol} ${o.side} ${o.type} qty=${o.origQty} ${o.type.includes("MARKET") ? `stop=$${o.stopPrice}` : `price=$${o.price}`}`);
      }
    }

    await sendMessage(lines.join("\n"));
  } catch (err) {
    await sendMessage(`❌ Ошибка: ${(err as Error).message}`);
  }
}

async function handleKill(): Promise<void> {
  try {
    await syncServerTime();
    const positions = await getPositions();
    const symbols = [...new Set(positions.map((p) => p.symbol))];
    const results: string[] = [];

    for (const sym of symbols) {
      try {
        await cancelAllOrders(sym);
        const pos = positions.find((p) => p.symbol === sym);
        if (pos) {
          const amt = parseFloat(pos.positionAmt);
          const closeSide = amt > 0 ? "SELL" : "BUY";
          await placeOrder({ symbol: sym, side: closeSide as "BUY" | "SELL", type: "MARKET", quantity: Math.abs(amt), reduceOnly: true });
          results.push(`✅ ${sym}: ордера отменены, позиция закрыта`);
        }
      } catch (err) {
        results.push(`❌ ${sym}: ${(err as Error).message}`);
      }
    }

    if (symbols.length === 0) {
      const allOrders = await getOpenOrders();
      for (const o of allOrders) {
        try {
          await cancelOrder(o.symbol, o.orderId);
          results.push(`✅ #${o.orderId} ${o.symbol} отменён`);
        } catch (err) {
          results.push(`❌ #${o.orderId}: ${(err as Error).message}`);
        }
      }
    }

    await sendMessage(["<b>☠️ /kill исполнен</b>", "", ...results].join("\n"));
  } catch (err) {
    await sendMessage(`❌ /kill ошибка: ${(err as Error).message}`);
  }
}

async function handleStart(): Promise<void> {
  await sendMessage([
    "🤖 <b>Trade Bot — команды</b>",
    "",
    "/check — сигнал BTC, SOL, DOGE",
    "/check BTC — только BTC",
    "/balance — баланс + маржа",
    "/positions — позиции + ордера",
    "/kill — закрыть всё + отменить ордера",
    "/testorder — пробный ордер (entry+SL+TP)",
    "/forcesignal BTC — debug: фейковый сигнал с кнопками",
    "/forcelong DOGE — LONG вручную (SL/TP от ATR)",
    "/forceshort DOGE — SHORT вручную (SL/TP от ATR)",
    "/auto on — автоторговля ON",
    "/auto off — автоторговля OFF",
    "/status — статус auto mode",
  ].join("\n"));
}

async function handleTestOrder(): Promise<void> {
  try {
    await syncServerTime();
    const dryTag = isDryRun() ? " [DRY RUN]" : "";
    await sendMessage(`🧪 <b>Пробный ордер BTCUSDT LONG${dryTag}</b> — ставлю...`);

    const klines = await fetchKlines("BTCUSDT", "4h", 200);
    const atrVals = computeATR(klines, 14);
    const lastClose = klines[klines.length - 1].close;
    const lastAtr = atrVals[atrVals.length - 1] ?? 200;

    const entry = lastClose;
    const sl = entry - lastAtr * 1.5;
    const tp = entry + lastAtr * 3;

    const balances = await getBalance();
    const usdt = balances.find((b) => b.asset === "USDT");
    const balance = usdt ? parseFloat(usdt.availableBalance) : 0;

    const { qty, leverage, forced } = calcPositionSize(entry, sl, balance, "LONG");
    const info = await getExchangeInfo("BTCUSDT");
    const stepSize = getStepSize(info.filters);
    const roundedQty = roundQty(qty, stepSize);
    const leverageInt = Math.min(Math.ceil(leverage), MAX_LEVERAGE);

    if (roundedQty <= 0) {
      await sendMessage(`❌ Qty = 0 после округления. Баланс: $${balance.toFixed(2)}`);
      return;
    }

    await setLeverage("BTCUSDT", leverageInt);

    const entryOrder = await placeOrder({ symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: roundedQty });

    const slOrder = await placeOrder({ symbol: "BTCUSDT", side: "SELL", type: "STOP_MARKET", closePosition: true, stopPrice: sl });

    const tpOrder = await placeOrder({ symbol: "BTCUSDT", side: "SELL", type: "TAKE_PROFIT_MARKET", closePosition: true, stopPrice: tp });

    await sendMessage([
      `🧪 <b>Пробный ордер${dryTag}</b>`,
      "",
      `Entry: $${entry.toFixed(2)} (ордер #${entryOrder.orderId} — ${entryOrder.status})`,
      `SL: $${sl.toFixed(2)} (ордер #${slOrder.orderId})`,
      `TP: $${tp.toFixed(2)} (ордер #${tpOrder.orderId})`,
      `Qty: ${roundedQty} | Leverage: ${leverageInt}x | Notional: $${(roundedQty * entry).toFixed(2)}`,
      forced ? "⚠️ min-notional / max-leverage" : "",
      isDryRun() ? "🔒 DRY RUN — ордера залогированы, на биржу не отправлены" : "",
      "",
      isDryRun() ? "" : "Для отмены: /kill",
    ].filter(Boolean).join("\n"));
  } catch (err) {
    logger.error({ error: (err as Error).message }, "Test order failed");
    await sendMessage(`❌ <b>Ошибка пробного ордера:</b> ${(err as Error).message}`);
  }
}

async function handleForceSignal(chatId: number, ticker?: string): Promise<void> {
  logger.info({ ticker, chatId }, "[forcesignal] handler entered");
  try {
    const symbol = ticker ? ticker.toUpperCase() + "USDT" : "BTCUSDT";
    logger.info({ symbol }, "[forcesignal] step1: symbol resolved");
    if (!VALIDATED_SYMBOLS.includes(symbol)) {
      await sendMessage(`❌ ${ticker} — доступны: BTC, SOL, DOGE`);
      return;
    }

    logger.info({ symbol }, "[forcesignal] step2: fetching klines...");
    const klines = await fetchKlines(symbol, "4h", 200);
    logger.info({ count: klines.length, last: klines[klines.length - 1] }, "[forcesignal] step3: klines received");

    const closes = klines.map((k) => k.close);
    const lastClose = closes[closes.length - 1];
    const atrVals = computeATR(klines, 14);
    const lastAtr = atrVals[atrVals.length - 1] ?? 200;
    const emaFast = computeEMA(closes, 20);
    const emaSlow = computeEMA(closes, 50);
    const rsiVals = computeRSI(closes, 14);
    const lastRsi = rsiVals[rsiVals.length - 1] ?? 55;
    logger.info({ lastClose, lastAtr, lastRsi }, "[forcesignal] step4: indicators computed");

    const fakeSignal: SignalResult = {
      hasSignal: true,
      side: "LONG",
      entryPrice: lastClose,
      stopLoss: lastClose - lastAtr * 1.5,
      takeProfit: lastClose + lastAtr * 3,
      atrValue: lastAtr,
      rsiValue: lastRsi,
      reasons: [`EMA20=${emaFast[emaFast.length - 1]?.toFixed(2)} > EMA50=${emaSlow[emaSlow.length - 1]?.toFixed(2)}`, `RSI14=${lastRsi.toFixed(1)} (50-70)`, `ATR14=${lastAtr.toFixed(4)}`, "[FORCE SIGNAL — debug]"],
      emaFast: emaFast[emaFast.length - 1] ?? 0,
      emaSlow: emaSlow[emaSlow.length - 1] ?? 0,
    };

    let balance = 0;
    try {
      await syncServerTime();
      const balances = await getBalance(true);
      const usdt = balances.find((b) => b.asset === "USDT");
      balance = usdt ? parseFloat(usdt.availableBalance) : 0;
    } catch {
      balance = parseFloat(process.env.PAPER_BALANCE ?? "0.88");
    }
    const { text, inline_keyboard } = await formatCheckWithButtons(symbol, fakeSignal, balance);
    logger.info({ chatId, textLen: text.length, buttons: inline_keyboard.length }, "[forcesignal] step5: formatted, sending...");
    const forceText = `🚨 <b>FORCE SIGNAL (debug)</b>\n${text}`;
    await sendInlineKeyboard(chatId, forceText, inline_keyboard);
    logger.info("[forcesignal] step6: sendInlineKeyboard completed");
  } catch (err) {
    const e = err as Error;
    logger.error({ error: e.message, stack: e.stack, ticker, chatId }, "[forcesignal] FAILED");
    try { await sendMessage(`❌ <b>Ошибка /forcesignal:</b> ${e.message}`); } catch (_) {}
  }
}

async function handleForceDirection(chatId: number, side: "LONG" | "SHORT", ticker?: string): Promise<void> {
  try {
    const symbol = ticker ? ticker.toUpperCase() + "USDT" : "BTCUSDT";
    if (!VALIDATED_SYMBOLS.includes(symbol)) {
      await sendMessage(`❌ ${ticker} — доступны: BTC, SOL, DOGE`);
      return;
    }

    const klines = await fetchKlines(symbol, "4h", 200);
    const closes = klines.map((k) => k.close);
    const lastClose = closes[closes.length - 1];
    const atrVals = computeATR(klines, 14);
    const lastAtr = atrVals[atrVals.length - 1] ?? 200;
    const emaFast = computeEMA(closes, 20);
    const emaSlow = computeEMA(closes, 50);
    const rsiVals = computeRSI(closes, 14);
    const lastRsi = rsiVals[rsiVals.length - 1] ?? 55;

    const stopLoss = side === "LONG" ? lastClose - lastAtr * 1.5 : lastClose + lastAtr * 1.5;
    const takeProfit = side === "LONG" ? lastClose + lastAtr * 3 : lastClose - lastAtr * 3;

    const fakeSignal: SignalResult = {
      hasSignal: true,
      side,
      entryPrice: lastClose,
      stopLoss,
      takeProfit,
      atrValue: lastAtr,
      rsiValue: lastRsi,
      reasons: [`ATR14=${lastAtr.toFixed(4)}`, `[FORCE ${side} — manual direction]`],
      emaFast: emaFast[emaFast.length - 1] ?? 0,
      emaSlow: emaSlow[emaSlow.length - 1] ?? 0,
    };

    let balance = 0;
    try {
      await syncServerTime();
      const balances = await getBalance(true);
      const usdt = balances.find((b) => b.asset === "USDT");
      balance = usdt ? parseFloat(usdt.availableBalance) : 0;
    } catch {
      balance = parseFloat(process.env.PAPER_BALANCE ?? "0.88");
    }

    const { text, inline_keyboard } = await formatCheckWithButtons(symbol, fakeSignal, balance);
    const prefix = side === "LONG" ? "🟢" : "🔴";
    await sendInlineKeyboard(chatId, `${prefix} <b>FORCE ${side} (manual)</b>\n${text}`, inline_keyboard);
  } catch (err) {
    try { await sendMessage(`❌ <b>Ошибка /force${side.toLowerCase()}:</b> ${(err as Error).message}`); } catch (_) {}
  }
}

let lastOffset = 0;

async function getUpdates(): Promise<TelegramUpdate[]> {
  const cfg = getTelegramConfig();
  if (!cfg.botToken) return [];
  const params = new URLSearchParams({ timeout: "30" });
  if (lastOffset) params.set("offset", String(lastOffset));
  const res = await fetch(`${TELEGRAM_API}/bot${cfg.botToken}/getUpdates?${params}`);
  if (!res.ok) throw new Error(`getUpdates error ${res.status}`);
  const body = (await res.json()) as { ok: boolean; result: TelegramUpdate[] };
  if (!body.ok) throw new Error("getUpdates failed");
  return body.result;
}

export async function pollOnce(): Promise<boolean> {
  const cfg = getTelegramConfig();
  if (!cfg.enabled || !cfg.botToken) return false;

  try {
    const updates = await getUpdates();
    for (const update of updates) {
      lastOffset = update.update_id + 1;

      if (update.callback_query) {
        const q = update.callback_query;
        const chatId = q.message?.chat.id;
        if (chatId && !isAuthorized(chatId)) { await answerCallback(q.id); continue; }
        await handleCallbackQuery(q);
        continue;
      }

      if (!update.message) continue;
      const chatId = update.message.chat.id;
      const text = update.message.text?.trim() ?? "";

      if (!isAuthorized(chatId)) { logger.warn({ chatId, text }, "Unauthorized"); continue; }

      const limitPriceKey = `limit_pending_${chatId}`;
      const limitPending = pendingLimitOrders.get(limitPriceKey);
      if (limitPending && !text.startsWith("/")) {
        const price = parseFloat(text);
        if (!isNaN(price) && price > 0) {
          const result = await executeLimitTrade(limitPending.symbol, limitPending.side as "LONG" | "SHORT", price, limitPending.qty, limitPending.sl, limitPending.tp, limitPending.leverage);
          await sendMessage(result);
          pendingLimitOrders.delete(limitPriceKey);
          continue;
        } else {
          await sendMessage("❌ Введите корректное число (цена лимитки):");
          continue;
        }
      }

      if (!text.startsWith("/")) continue;
      const parts = text.split(/\s+/);
      const command = parts[0].toLowerCase();
      const arg = parts[1];

      if (command === "/check") await handleCheck(chatId, arg);
      else if (command === "/start" || command === "/help") await handleStart();
      else if (command === "/balance") await handleBalance();
      else if (command === "/positions") await handlePositions();
      else if (command === "/kill") await handleKill();
      else if (command === "/testorder") await handleTestOrder();
      else if (command === "/forcesignal") await handleForceSignal(chatId, arg);
      else if (command === "/forcelong") await handleForceDirection(chatId, "LONG", arg);
      else if (command === "/forceshort") await handleForceDirection(chatId, "SHORT", arg);
      else if (command === "/auto") {
        if (arg === "on") { startAutoMode(); await sendMessage("🤖 Auto mode ON"); }
        else if (arg === "off") { stopAutoMode(); await sendMessage("🤖 Auto mode OFF"); }
        else await sendMessage(isAutoEnabled() ? "🤖 Auto: ON" : "🤖 Auto: OFF");
      }
      else if (command === "/status") await sendMessage(getAutoStatus());
    }
    return updates.length > 0;
  } catch (err) {
    logger.error({ error: (err as Error).message }, "Polling error");
    return false;
  }
}

async function pollBalance(): Promise<void> {
  try {
    await syncServerTime();
    const balances = await getBalance();
    const usdt = balances.find((b) => b.asset === "USDT");
    if (!usdt) return;
    const current = parseFloat(usdt.walletBalance);
    if (balanceSnapshot === 0) { balanceSnapshot = current; return; }
    const delta = current - balanceSnapshot;
    if (Math.abs(delta) > 0.01) {
      const emoji = delta > 0 ? "📈" : "📉";
      await sendMessage(`${emoji} <b>Баланс изменён:</b> ${delta >= 0 ? "+" : ""}$${delta.toFixed(4)} (было $${balanceSnapshot.toFixed(4)}, стало $${current.toFixed(4)})`);
      balanceSnapshot = current;
    }
  } catch (err) {
    logger.debug({ error: (err as Error).message }, "Balance poll error");
  }
}

export async function runBot(): Promise<void> {
  const cfg = getTelegramConfig();
  if (!cfg.enabled || !cfg.botToken) {
    logger.warn("Telegram bot disabled or no token");
    return;
  }

  logger.info("Syncing server time...");
  await syncServerTime();

  try {
    const balances = await getBalance();
    const usdt = balances.find((b) => b.asset === "USDT");
    balanceSnapshot = usdt ? parseFloat(usdt.walletBalance) : 0;
    logger.info({ balance: balanceSnapshot }, "Initial balance snapshot");
  } catch (err) {
    logger.warn({ error: (err as Error).message }, "Could not fetch initial balance");
  }

  logger.info("Starting bot polling loop...");
  let balancePollCounter = 0;
  setInterval(cleanupSignalStore, 60_000);

  while (true) {
    try {
      await pollOnce();
      balancePollCounter++;
      if (balancePollCounter >= 30) { await pollBalance(); balancePollCounter = 0; }
      await new Promise((r) => setTimeout(r, 1000));
    } catch (err) {
      logger.error({ error: (err as Error).message }, "Bot loop error");
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

export async function handleCheckStandalone(ticker?: string): Promise<void> {
  const cfg = getTelegramConfig();
  if (!cfg.enabled || !cfg.botToken) {
    console.log("Telegram not configured. Set TELEGRAM_ENABLED=true, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID");
    return;
  }
  await syncServerTime();
  const chatId = cfg.chatId ? parseInt(cfg.chatId, 10) : 0;
  await handleCheck(chatId, ticker);
}
