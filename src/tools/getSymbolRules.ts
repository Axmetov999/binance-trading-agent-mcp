import { z } from "zod";
import type { MarketDataService } from "../services/marketDataService.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createLogger } from "../logger.js";

const log = createLogger("tool:get_symbol_rules");

const schema = {
  symbol: z.string().describe("Trading pair, e.g. BTCUSDT"),
};

export function registerGetSymbolRules(
  server: McpServer,
  marketData: MarketDataService
): void {
  server.tool(
    "get_symbol_rules",
    "Get trading rules and filters for a symbol",
    schema,
    async ({ symbol }) => {
      const sym = symbol.toUpperCase();
      const start = Date.now();
      try {
        const data = await marketData.getSymbolRules(sym);
        log.info({ tool: "get_symbol_rules", params: { symbol: sym }, durationMs: Date.now() - start, ok: true });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
        };
      } catch (err) {
        log.error({ tool: "get_symbol_rules", params: { symbol: sym }, durationMs: Date.now() - start, ok: false, error: String(err) });
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: { type: "unknown", message: String(err) } }) }],
        };
      }
    }
  );
}
