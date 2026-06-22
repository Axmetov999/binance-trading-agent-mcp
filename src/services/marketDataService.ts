import type { BinanceClient } from "../binance/client.js";
import type {
  SpotPrice,
  Kline,
  OrderBook,
  OrderBookEntry,
  SymbolRules,
} from "../binance/types.js";

interface RawTicker24h {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  highPrice: string;
  lowPrice: string;
  volume: string;
  quoteVolume: string;
}

interface RawBookTicker {
  symbol: string;
  bidPrice: string;
  askPrice: string;
}

interface RawKline {
  0: number;
  1: string;
  2: string;
  3: string;
  4: string;
  5: string;
  6: number;
  7: string;
  8: number;
}

interface RawOrderBook {
  lastUpdateId: number;
  bids: [string, string][];
  asks: [string, string][];
}

interface RawExchangeInfo {
  symbols: {
    symbol: string;
    baseAsset: string;
    quoteAsset: string;
    filters: {
      filterType: string;
      minQty?: string;
      stepSize?: string;
      tickSize?: string;
      minNotional?: string;
    }[];
  }[];
}

export class MarketDataService {
  constructor(private client: BinanceClient) {}

  async getPrice(symbol: string): Promise<SpotPrice> {
    const [ticker, bookTicker] = await Promise.all([
      this.client.publicRequest<RawTicker24h>("/api/v3/ticker/24hr", {
        symbol,
      }),
      this.client.publicRequest<RawBookTicker>("/api/v3/bookTicker", {
        symbol,
      }),
    ]);

    return {
      symbol: ticker.symbol,
      price: Number(ticker.lastPrice),
      priceChangePercent24h: Number(ticker.priceChangePercent),
      bidPrice: Number(bookTicker.bidPrice),
      askPrice: Number(bookTicker.askPrice),
      highPrice24h: Number(ticker.highPrice),
      lowPrice24h: Number(ticker.lowPrice),
      volume24h: Number(ticker.volume),
      quoteVolume24h: Number(ticker.quoteVolume),
    };
  }

  async getKlines(
    symbol: string,
    interval: string,
    limit: number
  ): Promise<Kline[]> {
    const raw = await this.client.publicRequest<RawKline[]>(
      "/api/v3/klines",
      { symbol, interval, limit }
    );

    return raw.map((k) => ({
      openTime: k[0],
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
      closeTime: k[6],
      quoteAssetVolume: Number(k[7]),
      trades: k[8],
    }));
  }

  async getOrderBook(symbol: string, limit: number): Promise<OrderBook> {
    const raw = await this.client.publicRequest<RawOrderBook>(
      "/api/v3/depth",
      { symbol, limit }
    );

    const mapEntries = (entries: [string, string][]): OrderBookEntry[] =>
      entries.map(([price, quantity]) => ({
        price: Number(price),
        quantity: Number(quantity),
      }));

    return {
      lastUpdateId: raw.lastUpdateId,
      bids: mapEntries(raw.bids),
      asks: mapEntries(raw.asks),
    };
  }

  async getSymbolRules(symbol: string): Promise<SymbolRules> {
    const info = await this.client.publicRequest<RawExchangeInfo>(
      "/api/v3/exchangeInfo"
    );
    const found = info.symbols.find((s) => s.symbol === symbol);
    if (!found) {
      throw new Error(`Symbol ${symbol} not found`);
    }

    let minQty = 0;
    let stepSize = 0;
    let tickSize = 0;
    let minNotional = 0;

    for (const filter of found.filters) {
      if (filter.filterType === "LOT_SIZE") {
        minQty = Number(filter.minQty);
        stepSize = Number(filter.stepSize);
      }
      if (filter.filterType === "PRICE_FILTER") {
        tickSize = Number(filter.tickSize);
      }
      if (filter.filterType === "MIN_NOTIONAL") {
        minNotional = Number(filter.minNotional);
      }
    }

    return {
      symbol: found.symbol,
      baseAsset: found.baseAsset,
      quoteAsset: found.quoteAsset,
      minQty,
      stepSize,
      tickSize,
      minNotional,
    };
  }
}
