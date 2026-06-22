import pino from "pino";

const logger = pino({ name: "telegram-notify" });

const TELEGRAM_API = "https://api.telegram.org";

export interface TelegramConfig {
  enabled: boolean;
  botToken: string;
  chatId: string;
}

export function getTelegramConfig(): TelegramConfig {
  return {
    enabled: process.env.TELEGRAM_ENABLED === "true",
    botToken: process.env.TELEGRAM_BOT_TOKEN ?? "",
    chatId: process.env.TELEGRAM_CHAT_ID ?? "",
  };
}

export async function sendMessage(text: string): Promise<void> {
  const cfg = getTelegramConfig();
  if (!cfg.enabled) {
    logger.debug("Telegram disabled, skipping message");
    return;
  }
  if (!cfg.botToken || !cfg.chatId) {
    logger.warn("Telegram bot token or chat ID not configured");
    return;
  }

  try {
    const url = `${TELEGRAM_API}/bot${cfg.botToken}/sendMessage`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: cfg.chatId,
        text,
        parse_mode: "HTML",
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      logger.error({ status: res.status, body }, "Telegram API error");
    } else {
      logger.info("Telegram message sent");
    }
  } catch (err) {
    logger.error({ error: (err as Error).message }, "Failed to send Telegram message");
  }
}

export function formatOpenNotification(
  symbol: string,
  side: string,
  entryPrice: number,
  quantity: number,
  stopLoss: number,
  takeProfit: number,
  signals: string[]
): string {
  const emoji = side === "LONG" ? "🟢" : "🔴";
  const tpStr = takeProfit === Infinity ? "∞" : `$${takeProfit.toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
  return [
    `${emoji} <b>[OPEN] ${side} ${symbol}</b>`,
    `Entry: $${entryPrice.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    `Qty: ${quantity.toFixed(6)}`,
    `SL: $${stopLoss.toLocaleString("en-US", { minimumFractionDigits: 2 })} | TP: ${tpStr}`,
    `Signals: ${signals.join(", ")}`,
  ].join("\n");
}

export function formatCloseNotification(
  symbol: string,
  side: string,
  exitPrice: number,
  pnl: number,
  equity: number,
  exitReason: string
): string {
  const emoji = pnl >= 0 ? "✅" : "❌";
  const pnlStr = pnl >= 0 ? `+$${pnl.toLocaleString("en-US", { minimumFractionDigits: 2 })}` : `-$${Math.abs(pnl).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
  return [
    `${emoji} <b>[CLOSE] ${side} ${symbol}</b>`,
    `Exit: $${exitPrice.toLocaleString("en-US", { minimumFractionDigits: 2 })} (${exitReason})`,
    `PnL: ${pnlStr}`,
    `Equity: $${equity.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
  ].join("\n");
}

export function formatCircuitBreakerNotification(dailyLoss: number, dailyLossLimit: number): string {
  return [
    `⚠️ <b>[CIRCUIT BREAKER]</b>`,
    `Daily loss limit reached`,
    `Loss: $${dailyLoss.toLocaleString("en-US", { minimumFractionDigits: 2 })} / $${dailyLossLimit.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    `Trading paused for today`,
  ].join("\n");
}

export function formatErrorNotification(error: string): string {
  return [
    `🔴 <b>[ERROR] Paper Trading Cycle</b>`,
    `Error: ${error}`,
    `Time: ${new Date().toISOString()}`,
  ].join("\n");
}

export function formatSummaryNotification(
  equity: number,
  realizedPnl: number,
  tradeCount: number,
  openPositions: number,
  signalsLogged: number
): string {
  return [
    `📊 <b>[SUMMARY] Paper Trading Cycle</b>`,
    `Equity: $${equity.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    `Realized PnL: $${realizedPnl.toLocaleString("en-US", { minimumFractionDigits: 2 })}`,
    `Trades: ${tradeCount} | Open: ${openPositions}`,
    `Monitor signals: ${signalsLogged}`,
    `Time: ${new Date().toISOString()}`,
  ].join("\n");
}
