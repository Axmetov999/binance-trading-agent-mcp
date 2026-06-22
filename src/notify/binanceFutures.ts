import crypto from "node:crypto";
import pino from "pino";

const logger = pino({ name: "binance-futures" });

export interface BinanceConfig {
  baseUrl: string;
  apiKey: string;
  apiSecret: string;
  recvWindow: number;
}

let serverTimeOffset = 0;
let dryRunOrderId = 900000000;

export function isDryRun(): boolean {
  return (process.env.DRY_RUN ?? "true") === "true";
}

export function getConfig(): BinanceConfig {
  const env = process.env.BINANCE_ENV ?? "testnet";
  const baseUrl = env === "testnet"
    ? "https://testnet.binancefuture.com"
    : "https://fapi.binance.com";
  return {
    baseUrl,
    apiKey: process.env.BINANCE_FUTURES_API_KEY ?? "",
    apiSecret: process.env.BINANCE_FUTURES_API_SECRET ?? "",
    recvWindow: 5000,
  };
}

export async function syncServerTime(): Promise<void> {
  if (isDryRun()) { serverTimeOffset = 0; return; }
  const cfg = getConfig();
  try {
    const res = await fetch(`${cfg.baseUrl}/fapi/v1/time`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { serverTime: number };
    serverTimeOffset = data.serverTime - Date.now();
    logger.info({ offset: serverTimeOffset }, "Server time synced");
  } catch (err) {
    logger.warn({ error: (err as Error).message }, "Failed to sync server time, using local");
    serverTimeOffset = 0;
  }
}

function sign(query: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(query).digest("hex");
}

export async function signedRequest(
  method: "GET" | "POST" | "DELETE",
  path: string,
  params: Record<string, string> = {}
): Promise<unknown> {
  const cfg = getConfig();
  const timestamp = Date.now() + serverTimeOffset;
  const allParams: Record<string, string> = { ...params, timestamp: String(timestamp), recvWindow: String(cfg.recvWindow) };
  const query = new URLSearchParams(allParams).toString();
  const signature = sign(query, cfg.apiSecret);
  const url = `${cfg.baseUrl}${path}?${query}&signature=${signature}`;

  const res = await fetch(url, {
    method,
    headers: { "X-MBX-APIKEY": cfg.apiKey },
  });

  const body = await res.json();
  if (!res.ok) {
    logger.error({ status: res.status, body }, "Binance API error");
    throw new Error(`Binance ${res.status}: ${JSON.stringify(body)}`);
  }
  return body;
}

export interface BalanceInfo {
  asset: string;
  walletBalance: string;
  availableBalance: string;
  crossUnPnl: string;
}

export async function getBalance(forceReal = false): Promise<BalanceInfo[]> {
  if (!forceReal && isDryRun()) return [{ asset: "USDT", walletBalance: "10000.0000", availableBalance: "9950.0000", crossUnPnl: "0.0000" }];
  const data = await signedRequest("GET", "/fapi/v2/balance");
  return (data as Array<Record<string, string>>)
    .filter((b) => parseFloat(b.balance || "0") !== 0)
    .map((b) => ({
      asset: b.asset,
      walletBalance: b.balance,
      availableBalance: b.availableBalance,
      crossUnPnl: b.crossUnPnl,
    }));
}

export interface PositionInfo {
  symbol: string;
  positionAmt: string;
  entryPrice: string;
  markPrice: string;
  unRealizedProfit: string;
  leverage: string;
  positionSide: string;
}

export async function getPositions(): Promise<PositionInfo[]> {
  if (isDryRun()) return [];
  const data = await signedRequest("GET", "/fapi/v2/positionRisk");
  return (data as Array<Record<string, string>>)
    .filter((p) => parseFloat(p.positionAmt || "0") !== 0)
    .map((p) => ({
      symbol: p.symbol,
      positionAmt: p.positionAmt,
      entryPrice: p.entryPrice,
      markPrice: p.markPrice,
      unRealizedProfit: p.unRealizedProfit,
      leverage: p.leverage,
      positionSide: p.positionSide,
    }));
}

export interface OrderInfo {
  orderId: number;
  symbol: string;
  side: string;
  type: string;
  price: string;
  origQty: string;
  executedQty: string;
  status: string;
  stopPrice: string;
  time: number;
}

export async function getOpenOrders(symbol?: string): Promise<OrderInfo[]> {
  if (isDryRun()) return [];
  const params: Record<string, string> = {};
  if (symbol) params.symbol = symbol;
  const data = await signedRequest("GET", "/fapi/v1/openOrders", params);
  return (data as Array<Record<string, unknown>>).map((o) => ({
    orderId: o.orderId as number,
    symbol: o.symbol as string,
    side: o.side as string,
    type: o.type as string,
    price: String(o.price ?? ""),
    origQty: String(o.origQty ?? ""),
    executedQty: String(o.executedQty ?? ""),
    status: o.status as string,
    stopPrice: String(o.stopPrice ?? ""),
    time: o.time as number,
  }));
}

export interface OrderParams {
  symbol: string;
  side: "BUY" | "SELL";
  type: "LIMIT" | "MARKET" | "STOP_MARKET" | "TAKE_PROFIT_MARKET";
  quantity?: number;
  price?: number;
  stopPrice?: number;
  reduceOnly?: boolean;
  closePosition?: boolean;
}

const ALGO_TYPES = new Set(["STOP_MARKET", "TAKE_PROFIT_MARKET"]);

export async function placeOrder(params: OrderParams): Promise<{ orderId: number; symbol: string; status: string; type: string; side: string }> {
  if (isDryRun()) {
    const id = ++dryRunOrderId;
    const notional = params.closePosition ? null : (params.quantity ?? 0) * (params.price ?? 0);
    logger.info({ orderId: id, symbol: params.symbol, side: params.side, type: params.type, qty: params.quantity, price: params.price, stopPrice: params.stopPrice, closePosition: params.closePosition, notional }, "[DRY RUN] Order would be placed");
    return { orderId: id, symbol: params.symbol, status: "DRY_RUN", type: params.type, side: params.side };
  }

  const isAlgo = ALGO_TYPES.has(params.type);

  if (isAlgo) {
    const info = await getExchangeInfo(params.symbol);
    const tickSize = getTickSize(info.filters);
    const stepSize = getStepSize(info.filters);

    const algoParams: Record<string, string> = {
      algoType: "CONDITIONAL",
      symbol: params.symbol,
      side: params.side,
      type: params.type,
      workingType: "MARK_PRICE",
    };
    if (params.closePosition) {
      algoParams.closePosition = "true";
    } else if (params.quantity != null) {
      algoParams.quantity = String(roundToStep(params.quantity, stepSize));
    }
    if (params.stopPrice != null) algoParams.triggerPrice = String(roundToStep(params.stopPrice, tickSize));

    const data = await signedRequest("POST", "/fapi/v1/algoOrder", algoParams) as { algoId: number; symbol: string; algoStatus: string; orderType: string; side: string };
    logger.info({ algoId: data.algoId, symbol: params.symbol, side: params.side, type: params.type }, "Algo order placed");
    return { orderId: data.algoId, symbol: data.symbol, status: data.algoStatus, type: data.orderType, side: data.side };
  }

  const orderParams: Record<string, string> = {
    symbol: params.symbol,
    side: params.side,
    type: params.type,
  };

  if (params.closePosition) {
    orderParams.closePosition = "true";
  } else {
    orderParams.quantity = String(params.quantity);
  }

  if (params.type === "LIMIT") {
    orderParams.price = String(params.price);
    orderParams.timeInForce = "GTC";
  }
  if (params.stopPrice != null) orderParams.stopPrice = String(params.stopPrice);
  if (params.reduceOnly && !params.closePosition) orderParams.reduceOnly = "true";

  const data = await signedRequest("POST", "/fapi/v1/order", orderParams);
  const result = data as { orderId: number; symbol: string; status: string; type: string; side: string };
  logger.info({ orderId: result.orderId, symbol: params.symbol, side: params.side, type: params.type }, "Order placed");
  return result;
}

export async function cancelAllOrders(symbol: string): Promise<void> {
  if (isDryRun()) { logger.info({ symbol }, "[DRY RUN] Would cancel all orders"); return; }
  await signedRequest("DELETE", "/fapi/v1/allOpenOrders", { symbol });
  try {
    await signedRequest("DELETE", "/fapi/v1/algoOpenOrders", { symbol });
  } catch { /* no algo orders is fine */ }
  logger.info({ symbol }, "All orders cancelled");
}

export async function cancelOrder(symbol: string, orderId: number, isAlgo = false): Promise<void> {
  if (isDryRun()) { logger.info({ symbol, orderId }, "[DRY RUN] Would cancel order"); return; }
  if (isAlgo) {
    await signedRequest("DELETE", "/fapi/v1/algoOrder", { algoType: "CONDITIONAL", symbol, algoId: String(orderId) });
  } else {
    await signedRequest("DELETE", "/fapi/v1/order", { symbol, orderId: String(orderId) });
  }
  logger.info({ symbol, orderId, isAlgo }, "Order cancelled");
}

export async function setLeverage(symbol: string, leverage: number): Promise<void> {
  if (isDryRun()) { logger.info({ symbol, leverage }, "[DRY RUN] Would set leverage"); return; }
  await signedRequest("POST", "/fapi/v1/leverage", { symbol, leverage: String(leverage) });
  logger.info({ symbol, leverage }, "Leverage set");
}

export async function getExchangeInfo(symbol: string): Promise<{ filters: Array<{ filterType: string; minQty: string; maxQty: string; stepSize: string; minNotional: string; tickSize?: string }> }> {
  if (isDryRun()) {
    const defaults: Record<string, { stepSize: string; minQty: string; tickSize: string }> = {
      BTCUSDT: { stepSize: "0.001", minQty: "0.001", tickSize: "0.1" },
      ETHUSDT: { stepSize: "0.001", minQty: "0.001", tickSize: "0.01" },
      SOLUSDT: { stepSize: "0.01", minQty: "0.01", tickSize: "0.01" },
      DOGEUSDT: { stepSize: "1", minQty: "1", tickSize: "0.00001" },
    };
    const d = defaults[symbol] ?? { stepSize: "0.001", minQty: "0.001", tickSize: "0.01" };
    return { filters: [
      { filterType: "PRICE_FILTER", tickSize: d.tickSize, minQty: "0", maxQty: "999999", stepSize: d.tickSize, minNotional: "0" },
      { filterType: "LOT_SIZE", minQty: d.minQty, maxQty: "999999", stepSize: d.stepSize, minNotional: "5" },
      { filterType: "MIN_NOTIONAL", minQty: "0.001", maxQty: "999999", stepSize: "0.001", minNotional: "5" },
    ] };
  }
  const data = await signedRequest("GET", "/fapi/v1/exchangeInfo");
  const info = data as { symbols: Array<{ symbol: string; filters: Array<{ filterType: string; minQty: string; maxQty: string; stepSize: string; minNotional: string; tickSize?: string }> }> };
  const sym = info.symbols?.find((s) => s.symbol === symbol);
  return { filters: sym?.filters ?? [] };
}

export function getStepSize(filters: Array<{ filterType: string; stepSize: string }>): number {
  const lotFilter = filters.find((f) => f.filterType === "LOT_SIZE");
  return lotFilter ? parseFloat(lotFilter.stepSize) : 0.001;
}

export function getTickSize(filters: Array<{ filterType: string; tickSize?: string }>): number {
  const priceFilter = filters.find((f) => f.filterType === "PRICE_FILTER");
  return priceFilter?.tickSize ? parseFloat(priceFilter.tickSize) : 0.01;
}

export function roundToStep(value: number, step: number): number {
  if (step <= 0) return value;
  const decimals = String(step).split(".")[1]?.length ?? 0;
  return parseFloat((Math.round(value / step) * step).toFixed(decimals));
}

export function getMinNotional(filters: Array<{ filterType: string; minNotional: string }>): number {
  const filter = filters.find((f) => f.filterType === "MIN_NOTIONAL");
  return filter ? parseFloat(filter.minNotional) : 5;
}
