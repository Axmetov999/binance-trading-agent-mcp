import { z } from "zod";
import type { MarketDataService } from "../services/marketDataService.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createLogger } from "../logger.js";

const log = createLogger("tool:get_order_book");

const schema = {
  symbol: z.string().describe("Trading pair, e.g. BTCUSDT"),
  limit: z.number().int().min(5).max(100).default(100).describe("Depth limit (5-100)"),
};

export function registerGetOrderBook(
  server: McpServer,
  marketData: MarketDataService
): void {
  server.tool(
    "get_order_book",
    "Get order book (depth) for a symbol",
    schema,
    async ({ symbol, limit }) => {
      const sym = symbol.toUpperCase();
      const start = Date.now();
      try {
        const data = await marketData.getOrderBook(sym, limit);
        log.info({ tool: "get_order_book", params: { symbol: sym, limit }, durationMs: Date.now() - start, ok: true });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
        };
      } catch (err) {
        log.error({ tool: "get_order_book", params: { symbol: sym, limit }, durationMs: Date.now() - start, ok: false, error: String(err) });
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: { type: "unknown", message: String(err) } }) }],
        };
      }
    }
  );
}
