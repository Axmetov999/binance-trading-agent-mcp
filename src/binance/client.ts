import crypto from "node:crypto";
import pino from "pino";
import type {
  BinanceErrorResponse,
  SpotPrice,
  Kline,
  OrderBook,
  SymbolInfo,
  Balance,
  OpenOrder,
  Trade,
  FuturesPosition,
  FuturesBalance,
  FundingRate,
} from "./types.js";

const logger = pino({ name: "binance-client" });

interface ClientConfig {
  baseUrl: string;
  apiKey: string;
  apiSecret: string;
}

export class BinanceClient {
  private config: ClientConfig;
  private timeOffset = 0;

  constructor(config: ClientConfig) {
    this.config = config;
  }

  async init(): Promise<void> {
    await this.syncTime();
  }

  private async syncTime(): Promise<void> {
    for (const path of ["/fapi/v1/time", "/api/v3/time"]) {
      try {
        const res = await fetch(`${this.config.baseUrl}${path}`);
        if (!res.ok) continue;
        const data = (await res.json()) as { serverTime: number };
        if (data.serverTime) {
          this.timeOffset = data.serverTime - Date.now();
          logger.info({ offset: this.timeOffset, path }, "Time synced");
          return;
        }
      } catch {
        // try next path
      }
    }
    logger.warn("Time sync failed, using local time");
  }

  private timestamp(): number {
    return Date.now() + this.timeOffset;
  }

  private sign(query: string): string {
    return crypto
      .createHmac("sha256", this.config.apiSecret)
      .update(query)
      .digest("hex");
  }

  private buildQuery(params: Record<string, string | number>): string {
    const entries = Object.entries(params).filter(
      ([, v]) => v !== undefined && v !== ""
    );
    return entries.map(([k, v]) => `${k}=${v}`).join("&");
  }

  private async request<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    params: Record<string, string | number> = {},
    signed = false
  ): Promise<T> {
    let query = this.buildQuery(params);

    if (signed) {
      if (!this.config.apiKey) {
        throw new Error("API key required for signed request");
      }
      const ts = this.timestamp();
      const sep = query ? "&" : "";
      query += `${sep}timestamp=${ts}&recvWindow=60000`;
      const signature = this.sign(query);
      query += `&signature=${signature}`;
    }

    const url = `${this.config.baseUrl}${path}?${query}`;
    const headers: Record<string, string> = {};
    if (signed) {
      headers["X-MBX-APIKEY"] = this.config.apiKey;
    }

    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(url, { method, headers });

        if (res.status === 429 || res.status === 418 || res.status >= 500) {
          const body = await res.text();
          const retryAfter = res.headers.get("Retry-After");
          const waitMs = retryAfter
            ? parseInt(retryAfter, 10) * 1000
            : Math.min(1000 * 2 ** attempt, 16000);
          logger.warn(
            { status: res.status, attempt, waitMs },
            "Retrying after error"
          );
          await new Promise((r) => setTimeout(r, waitMs));
          lastError = new Error(`Binance ${res.status}: ${body}`);
          continue;
        }

        if (!res.ok) {
          const body = await res.json().catch(() => null);
          const errData = body as BinanceErrorResponse | null;
          throw new Error(
            `Binance ${res.status}: ${errData?.msg ?? res.statusText}`
          );
        }

        return (await res.json()) as T;
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("Binance ")) {
          throw err;
        }
        lastError = err instanceof Error ? err : new Error(String(err));
        const waitMs = Math.min(1000 * 2 ** attempt, 16000);
        logger.warn({ attempt, waitMs }, "Network error, retrying");
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }

    throw lastError ?? new Error("Request failed after retries");
  }

  // Spot Public
  async spotPrice(symbol: string): Promise<SpotPrice> {
    return this.request("GET", "/api/v3/ticker/price", { symbol });
  }

  async klines(
    symbol: string,
    interval: string,
    limit: number
  ): Promise<Kline[]> {
    const raw = await this.request<[number[], number[]]>(
      "GET",
      "/api/v3/klines",
      { symbol, interval, limit }
    );
    return raw.map((k) => ({
      openTime: k[0],
      open: String(k[1]),
      high: String(k[2]),
      low: String(k[3]),
      close: String(k[4]),
      volume: String(k[5]),
      closeTime: k[6],
      quoteAssetVolume: String(k[7]),
      trades: k[8],
    }));
  }

  async orderBook(symbol: string, limit: number): Promise<OrderBook> {
    return this.request("GET", "/api/v3/depth", { symbol, limit });
  }

  async symbolRules(symbol: string): Promise<SymbolInfo> {
    const info = await this.request<{ symbols: SymbolInfo[] }>(
      "GET",
      "/api/v3/exchangeInfo"
    );
    const found = info.symbols.find((s) => s.symbol === symbol);
    if (!found) throw new Error(`Symbol ${symbol} not found`);
    return found;
  }

  // Spot Signed
  async spotBalances(): Promise<Balance[]> {
    const data = await this.request<{ balances: Balance[] }>(
      "GET",
      "/api/v3/account",
      {},
      true
    );
    return data.balances.filter(
      (b) => parseFloat(b.free) > 0 || parseFloat(b.locked) > 0
    );
  }

  async spotOpenOrders(symbol?: string): Promise<OpenOrder[]> {
    const params: Record<string, string> = {};
    if (symbol) params.symbol = symbol;
    return this.request("GET", "/api/v3/openOrders", params, true);
  }

  async spotTradeHistory(
    symbol: string,
    limit: number
  ): Promise<Trade[]> {
    return this.request(
      "GET",
      "/api/v3/myTrades",
      { symbol, limit },
      true
    );
  }

  // Futures Public
  async futuresPrice(symbol: string): Promise<SpotPrice> {
    return this.request("GET", "/fapi/v1/ticker/price", { symbol });
  }

  async futuresKlines(
    symbol: string,
    interval: string,
    limit: number
  ): Promise<Kline[]> {
    const raw = await this.request<[number[], number[]]>(
      "GET",
      "/fapi/v1/klines",
      { symbol, interval, limit }
    );
    return raw.map((k) => ({
      openTime: k[0],
      open: String(k[1]),
      high: String(k[2]),
      low: String(k[3]),
      close: String(k[4]),
      volume: String(k[5]),
      closeTime: k[6],
      quoteAssetVolume: String(k[7]),
      trades: k[8],
    }));
  }

  async fundingRate(symbol: string, limit: number): Promise<FundingRate[]> {
    const raw = await this.request<{ symbol: string; fundingRate: string; fundingTime: number }[]>(
      "GET",
      "/fapi/v1/fundingRate",
      { symbol, limit }
    );
    return raw.map((r) => ({
      symbol: r.symbol,
      fundingRate: r.fundingRate,
      fundingTime: r.fundingTime,
    }));
  }

  // Futures Signed
  async futuresPositions(): Promise<FuturesPosition[]> {
    const data = await this.request<FuturesPosition[]>(
      "GET",
      "/fapi/v2/positionRisk",
      {},
      true
    );
    return data.filter((p) => parseFloat(p.positionAmt) !== 0);
  }

  async futuresBalance(): Promise<FuturesBalance[]> {
    const data = await this.request<FuturesBalance[]>(
      "GET",
      "/fapi/v2/balance",
      {},
      true
    );
    return data.filter(
      (b) =>
        parseFloat(b.walletBalance) > 0 ||
        parseFloat(b.availableBalance) > 0
    );
  }
}
