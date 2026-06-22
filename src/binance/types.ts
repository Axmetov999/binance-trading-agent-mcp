export interface BinanceErrorResponse {
  code: number;
  msg: string;
}

export interface SpotPrice {
  symbol: string;
  price: string;
}

export interface Kline {
  openTime: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  closeTime: number;
  quoteAssetVolume: string;
  trades: number;
}

export interface OrderBookEntry {
  price: string;
  quantity: string;
}

export interface OrderBook {
  lastUpdateId: number;
  bids: OrderBookEntry[];
  asks: OrderBookEntry[];
}

export interface SymbolInfo {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  filters: Record<string, unknown>[];
}

export interface Balance {
  asset: string;
  free: string;
  locked: string;
}

export interface OpenOrder {
  symbol: string;
  orderId: number;
  side: string;
  type: string;
  price: string;
  origQty: string;
  executedQty: string;
  status: string;
  time: number;
}

export interface Trade {
  symbol: string;
  id: number;
  orderId: number;
  price: string;
  qty: string;
  quoteQty: string;
  commission: string;
  commissionAsset: string;
  time: number;
}

export interface FuturesPosition {
  symbol: string;
  positionAmt: string;
  entryPrice: string;
  markPrice: string;
  unRealizedProfit: string;
  leverage: string;
  positionSide: string;
}

export interface FuturesBalance {
  asset: string;
  walletBalance: string;
  availableBalance: string;
  unrealizedProfit: string;
}

export interface FundingRate {
  symbol: string;
  fundingRate: string;
  fundingTime: number;
}
