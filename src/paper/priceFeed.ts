import pino from "pino";
import type { OHLCV } from "../backtest/types.js";

const logger = pino({ name: "price-feed" });

export interface PriceFeed {
  readonly name: string;
  getKlines(symbol: string, interval: string, limit: number): Promise<OHLCV[]>;
}

function intervalToBybit(interval: string): string {
  const map: Record<string, string> = {
    "1m": "1", "5m": "5", "15m": "15", "30m": "30",
    "1h": "60", "2h": "120", "4h": "240",
    "1d": "D", "1w": "W",
  };
  return map[interval] ?? "240";
}

function intervalToOKX(interval: string): string {
  const map: Record<string, string> = {
    "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m",
    "1h": "1H", "2h": "2H", "4h": "4H",
    "1d": "1D", "1w": "1W",
  };
  return map[interval] ?? "4H";
}

export class BybitFeed implements PriceFeed {
  readonly name = "bybit";

  async getKlines(symbol: string, interval: string, limit: number): Promise<OHLCV[]> {
    const category = "linear";
    const bybitInterval = intervalToBybit(interval);
    const url = `https://api.bybit.com/v5/market/kline?category=${category}&symbol=${symbol}&interval=${bybitInterval}&limit=${limit}`;

    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Bybit API error ${res.status}: ${await res.text()}`);
    }

    const body = (await res.json()) as {
      retCode: number;
      retMsg: string;
      result: { list: string[][] };
    };

    if (body.retCode !== 0) {
      throw new Error(`Bybit error: ${body.retMsg}`);
    }

    return body.result.list.map((k) => ({
      openTime: Number(k[0]),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
    }));
  }
}

/** Map Bybit symbol → OKX instrument ID for active coins */
const OKX_INSTRUMENT_MAP: Record<string, string> = {
  BTCUSDT: "BTC-USDT-SWAP",
  SOLUSDT: "SOL-USDT-SWAP",
  DOGEUSDT: "DOGE-USDT-SWAP",
  HYPEUSDT: "HYPE-USDT-SWAP",
};

export function toOKXInstrument(symbol: string): string {
  if (OKX_INSTRUMENT_MAP[symbol]) return OKX_INSTRUMENT_MAP[symbol];
  return `${symbol.replace("USDT", "-USDT")}-SWAP`;
}

export class OKXFeed implements PriceFeed {
  readonly name = "okx";

  async getKlines(symbol: string, interval: string, limit: number): Promise<OHLCV[]> {
    const okxInterval = intervalToOKX(interval);
    const instId = toOKXInstrument(symbol);
    const url = `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${okxInterval}&limit=${limit}`;

    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`OKX API error ${res.status}: ${await res.text()}`);
    }

    const body = (await res.json()) as {
      code: string;
      msg: string;
      data: string[][];
    };

    if (body.code !== "0") {
      throw new Error(`OKX error: ${body.msg}`);
    }

    return body.data.map((k) => ({
      openTime: Number(k[0]),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
    }));
  }
}

export class BinanceFeed implements PriceFeed {
  readonly name = "binance";

  async getKlines(symbol: string, interval: string, limit: number): Promise<OHLCV[]> {
    const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;

    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Binance API error ${res.status}: ${await res.text()}`);
    }

    const data = (await res.json()) as unknown[][];
    return data.map((k) => ({
      openTime: Number(k[0]),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
    }));
  }
}

export class PriceFeedWithFallback implements PriceFeed {
  readonly name: string;
  private feeds: PriceFeed[];

  constructor(feeds: PriceFeed[]) {
    this.feeds = feeds;
    this.name = feeds.map((f) => f.name).join("/");
  }

  async getKlines(symbol: string, interval: string, limit: number): Promise<OHLCV[]> {
    let lastError: Error | undefined;
    for (const feed of this.feeds) {
      try {
        const klines = await feed.getKlines(symbol, interval, limit);
        if (klines.length > 0) {
          logger.info({ feed: feed.name, count: klines.length }, "Klines fetched");
          return klines;
        }
        logger.warn({ feed: feed.name }, "Empty response");
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        logger.warn({ feed: feed.name, error: lastError.message }, "Feed failed, trying next");
      }
    }
    throw lastError ?? new Error("All price feeds failed");
  }
}

export function createPriceFeed(feedName?: string): PriceFeed {
  const name = feedName ?? process.env.PRICE_FEED ?? "bybit";

  const feedMap: Record<string, () => PriceFeed> = {
    binance: () => new PriceFeedWithFallback([new BinanceFeed()]),
    bybit: () => new PriceFeedWithFallback([new BybitFeed(), new OKXFeed()]),
    okx: () => new PriceFeedWithFallback([new OKXFeed(), new BybitFeed()]),
  };

  const factory = feedMap[name];
  if (!factory) {
    logger.warn({ name }, "Unknown feed, falling back to bybit");
    return feedMap.bybit!();
  }

  return factory();
}
