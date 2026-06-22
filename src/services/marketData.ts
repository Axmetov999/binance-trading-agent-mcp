import type { BinanceClient } from "../binance/client.js";
import type {
  SpotPrice,
  Kline,
  OrderBook,
  SymbolInfo,
} from "../binance/types.js";

export class MarketDataService {
  constructor(private client: BinanceClient) {}

  async getPrice(symbol: string): Promise<SpotPrice> {
    return this.client.spotPrice(symbol);
  }

  async getKlines(
    symbol: string,
    interval: string,
    limit: number
  ): Promise<Kline[]> {
    return this.client.klines(symbol, interval, limit);
  }

  async getOrderBook(symbol: string, limit: number): Promise<OrderBook> {
    return this.client.orderBook(symbol, limit);
  }

  async getSymbolRules(symbol: string): Promise<SymbolInfo> {
    return this.client.symbolRules(symbol);
  }

  async getFuturesPrice(symbol: string): Promise<SpotPrice> {
    return this.client.futuresPrice(symbol);
  }

  async getFuturesKlines(
    symbol: string,
    interval: string,
    limit: number
  ): Promise<Kline[]> {
    return this.client.futuresKlines(symbol, interval, limit);
  }

  async getFundingRate(symbol: string, limit: number) {
    return this.client.fundingRate(symbol, limit);
  }
}
