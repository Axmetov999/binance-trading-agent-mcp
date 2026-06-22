import type { BinanceClient } from "../binance/client.js";
import type { Balance, AccountInfo, OpenOrder, Trade } from "../binance/types.js";

interface RawBalance {
  asset: string;
  free: string;
  locked: string;
}

interface RawAccount {
  balances: RawBalance[];
  canTrade: boolean;
}

interface RawOpenOrder {
  symbol: string;
  orderId: number;
  side: string;
  type: string;
  price: string;
  origQty: string;
  executedQty: string;
  status: string;
}

interface RawTrade {
  price: string;
  qty: string;
  commission: string;
  commissionAsset: string;
  isBuyer: boolean;
  time: number;
}

export class AccountService {
  constructor(private client: BinanceClient) {}

  async getBalances(hideZero = true): Promise<AccountInfo> {
    const data = await this.client.signedRequest<RawAccount>(
      "/api/v3/account"
    );

    let balances: Balance[] = data.balances.map((b) => ({
      asset: b.asset,
      free: Number(b.free),
      locked: Number(b.locked),
    }));

    if (hideZero) {
      balances = balances.filter((b) => b.free > 0 || b.locked > 0);
    }

    return { balances, canTrade: data.canTrade };
  }

  async getOpenOrders(symbol?: string): Promise<OpenOrder[]> {
    const params: Record<string, string | number> = {};
    if (symbol) params.symbol = symbol;

    const raw = await this.client.signedRequest<RawOpenOrder[]>(
      "/api/v3/openOrders",
      params
    );

    return raw.map((o) => ({
      orderId: o.orderId,
      symbol: o.symbol,
      side: o.side,
      type: o.type,
      price: Number(o.price),
      origQty: Number(o.origQty),
      executedQty: Number(o.executedQty),
      status: o.status,
    }));
  }

  async getTradeHistory(symbol: string, limit: number): Promise<Trade[]> {
    const raw = await this.client.signedRequest<RawTrade[]>(
      "/api/v3/myTrades",
      { symbol, limit }
    );

    return raw.map((t) => ({
      price: Number(t.price),
      qty: Number(t.qty),
      commission: Number(t.commission),
      commissionAsset: t.commissionAsset,
      isBuyer: t.isBuyer,
      time: t.time,
    }));
  }
}
