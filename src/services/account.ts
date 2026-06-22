import type { BinanceClient } from "../binance/client.js";
import type {
  Balance,
  OpenOrder,
  Trade,
  FuturesPosition,
  FuturesBalance,
} from "../binance/types.js";

export class AccountService {
  constructor(private client: BinanceClient) {}

  async getSpotBalances(): Promise<Balance[]> {
    return this.client.spotBalances();
  }

  async getSpotOpenOrders(symbol?: string): Promise<OpenOrder[]> {
    return this.client.spotOpenOrders(symbol);
  }

  async getSpotTradeHistory(
    symbol: string,
    limit: number
  ): Promise<Trade[]> {
    return this.client.spotTradeHistory(symbol, limit);
  }

  async getFuturesPositions(): Promise<FuturesPosition[]> {
    return this.client.futuresPositions();
  }

  async getFuturesBalance(): Promise<FuturesBalance[]> {
    return this.client.futuresBalance();
  }
}
