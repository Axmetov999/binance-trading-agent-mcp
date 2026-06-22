import { z } from "zod";
import type { AccountService } from "../services/accountService.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createLogger } from "../logger.js";

const log = createLogger("tool:get_trade_history");

const schema = {
  symbol: z.string().describe("Trading pair, e.g. BTCUSDT"),
  limit: z.number().int().min(1).max(1000).default(500).describe("Number of trades (max 1000)"),
};

export function registerGetTradeHistory(
  server: McpServer,
  account: AccountService
): void {
  server.tool(
    "get_trade_history",
    "Get recent spot trade history",
    schema,
    async ({ symbol, limit }) => {
      const sym = symbol.toUpperCase();
      const start = Date.now();
      try {
        const data = await account.getTradeHistory(sym, limit);
        log.info({ tool: "get_trade_history", params: { symbol: sym, limit }, durationMs: Date.now() - start, ok: true });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
        };
      } catch (err) {
        log.error({ tool: "get_trade_history", params: { symbol: sym, limit }, durationMs: Date.now() - start, ok: false, error: String(err) });
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: { type: "unknown", message: String(err) } }) }],
        };
      }
    }
  );
}
