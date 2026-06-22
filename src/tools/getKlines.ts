import { z } from "zod";
import type { MarketDataService } from "../services/marketDataService.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createLogger } from "../logger.js";

const log = createLogger("tool:get_klines");

const schema = {
  symbol: z.string().describe("Trading pair, e.g. BTCUSDT"),
  interval: z.string().describe("Interval: 1m, 5m, 15m, 1h, 4h, 1d"),
  limit: z.number().int().min(1).max(1000).default(100).describe("Number of klines (max 1000)"),
};

export function registerGetKlines(
  server: McpServer,
  marketData: MarketDataService
): void {
  server.tool(
    "get_klines",
    "Get kline/candlestick data",
    schema,
    async ({ symbol, interval, limit }) => {
      const sym = symbol.toUpperCase();
      const start = Date.now();
      try {
        const data = await marketData.getKlines(sym, interval, limit);
        log.info({ tool: "get_klines", params: { symbol: sym, interval, limit }, durationMs: Date.now() - start, ok: true });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
        };
      } catch (err) {
        log.error({ tool: "get_klines", params: { symbol: sym, interval, limit }, durationMs: Date.now() - start, ok: false, error: String(err) });
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: { type: "unknown", message: String(err) } }) }],
        };
      }
    }
  );
}
