import type { PaperAccount, PaperConfig, PaperPosition, PaperTrade, MarkPrice } from "./types.js";

export function createAccount(initialEquity: number): PaperAccount {
  return {
    equity: initialEquity,
    availableBalance: initialEquity,
    positions: [],
    realizedPnl: 0,
    totalFees: 0,
    tradeCount: 0,
    dailyLoss: 0,
    dailyResetTime: Date.now(),
  };
}

export function resetDailyLossIfNeeded(account: PaperAccount): PaperAccount {
  const now = Date.now();
  const lastDay = new Date(account.dailyResetTime).getUTCDate();
  const currentDay = new Date(now).getUTCDate();
  if (currentDay !== lastDay) {
    return { ...account, dailyLoss: 0, dailyResetTime: now };
  }
  return account;
}

export function canOpenPosition(account: PaperAccount, cfg: PaperConfig): boolean {
  if (account.positions.length >= 5) return false;
  if (account.dailyLoss >= account.equity * cfg.dailyLossLimit) return false;
  if (account.availableBalance <= 0) return false;
  return true;
}

export function calculatePositionSize(
  account: PaperAccount,
  entryPrice: number,
  stopLoss: number,
  cfg: PaperConfig
): number {
  const riskAmount = account.equity * cfg.riskPerTrade;
  const stopDistance = Math.abs(entryPrice - stopLoss);
  if (stopDistance <= 0) return 0;
  const rawQty = riskAmount / stopDistance;
  const maxNotional = (account.availableBalance * cfg.maxLeverage) / entryPrice;
  return Math.min(rawQty, maxNotional);
}

export function openPosition(
  account: PaperAccount,
  symbol: string,
  side: "LONG" | "SHORT",
  entryPrice: number,
  stopLoss: number,
  takeProfit: number,
  quantity: number,
  cfg: PaperConfig
): { account: PaperAccount; position: PaperPosition } {
  const slippageAdj = side === "LONG" ? entryPrice * (1 + cfg.slippage) : entryPrice * (1 - cfg.slippage);
  const notional = quantity * slippageAdj;
  const fee = notional * cfg.commissionRate;
  const margin = notional / cfg.maxLeverage;

  const position: PaperPosition = {
    id: account.tradeCount,
    symbol,
    side,
    entryPrice: slippageAdj,
    quantity,
    stopLoss,
    takeProfit,
    leverage: Math.min(cfg.maxLeverage, notional / account.equity),
    entryTime: Date.now(),
    trailingHigh: slippageAdj,
    trailingLow: slippageAdj,
  };

  return {
    account: {
      ...account,
      availableBalance: account.availableBalance - margin - fee,
      positions: [...account.positions, position],
      totalFees: account.totalFees + fee,
      tradeCount: account.tradeCount + 1,
    },
    position,
  };
}

export function closePosition(
  account: PaperAccount,
  position: PaperPosition,
  exitPrice: number,
  reason: PaperTrade["exitReason"],
  cfg: PaperConfig,
  signals: string[] = []
): { account: PaperAccount; trade: PaperTrade } {
  const slippageAdj = position.side === "LONG"
    ? exitPrice * (1 - cfg.slippage)
    : exitPrice * (1 + cfg.slippage);

  const priceDiff = position.side === "LONG"
    ? slippageAdj - position.entryPrice
    : position.entryPrice - slippageAdj;

  const grossPnl = priceDiff * position.quantity;
  const exitFee = slippageAdj * position.quantity * cfg.commissionRate;
  const pnl = grossPnl - exitFee;
  const margin = (position.quantity * position.entryPrice) / position.leverage;

  const trade: PaperTrade = {
    id: position.id,
    symbol: position.symbol,
    side: position.side,
    entryPrice: position.entryPrice,
    exitPrice: slippageAdj,
    quantity: position.quantity,
    pnl,
    fees: exitFee,
    entryTime: position.entryTime,
    exitTime: Date.now(),
    exitReason: reason,
    leverage: position.leverage,
    signals,
    stopLoss: position.stopLoss,
    takeProfit: position.takeProfit,
  };

  const newDailyLoss = pnl < 0 ? account.dailyLoss + Math.abs(pnl) : account.dailyLoss;

  return {
    account: {
      ...account,
      equity: account.equity + pnl,
      availableBalance: account.availableBalance + margin + pnl,
      positions: account.positions.filter((p) => p.id !== position.id),
      realizedPnl: account.realizedPnl + pnl,
      totalFees: account.totalFees + exitFee,
      dailyLoss: newDailyLoss,
    },
    trade,
  };
}

export function checkLiquidation(position: PaperPosition, markPrice: number): boolean {
  const notional = position.quantity * markPrice;
  const margin = notional / position.leverage;
  const unrealizedPnl = position.side === "LONG"
    ? (markPrice - position.entryPrice) * position.quantity
    : (position.entryPrice - markPrice) * position.quantity;
  return unrealizedPnl < -margin * 0.9;
}

export function getPositionPnL(position: PaperPosition, markPrice: number): number {
  return position.side === "LONG"
    ? (markPrice - position.entryPrice) * position.quantity
    : (position.entryPrice - markPrice) * position.quantity;
}

export function getUnrealizedPnl(account: PaperAccount, prices: Record<string, number>): number {
  return account.positions.reduce((sum, pos) => {
    const price = prices[pos.symbol] ?? pos.entryPrice;
    return sum + getPositionPnL(pos, price);
  }, 0);
}

export function getTotalEquity(account: PaperAccount, prices: Record<string, number>): number {
  return account.equity + getUnrealizedPnl(account, prices);
}
