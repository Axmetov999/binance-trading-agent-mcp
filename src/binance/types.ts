export interface BinanceErrorResponse {
  code: number;
  msg: string;
}

export interface SpotPrice {
  symbol: string;
  price: number;
  priceChangePercent24h: number;
  bidPrice: number;
  askPrice: number;
  highPrice24h: number;
  lowPrice24h: number;
  volume24h: number;
  quoteVolume24h: number;
}

export interface Kline {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
  quoteAssetVolume: number;
  trades: number;
}

export interface OrderBookEntry {
  price: number;
  quantity: number;
}

export interface OrderBook {
  lastUpdateId: number;
  bids: OrderBookEntry[];
  asks: OrderBookEntry[];
}

export interface SymbolRules {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  minQty: number;
  stepSize: number;
  tickSize: number;
  minNotional: number;
}

export interface Balance {
  asset: string;
  free: number;
  locked: number;
}

export interface AccountInfo {
  balances: Balance[];
  canTrade: boolean;
}

export interface OpenOrder {
  orderId: number;
  symbol: string;
  side: string;
  type: string;
  price: number;
  origQty: number;
  executedQty: number;
  status: string;
}

export interface Trade {
  price: number;
  qty: number;
  commission: number;
  commissionAsset: string;
  isBuyer: boolean;
  time: number;
}
