import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MarketDataService } from "../services/marketData.js";

export function registerFuturesTools(
  server: McpServer,
  marketData: MarketDataService
): void {
  server.tool(
    "getfuturesprice",
    "Get current futures price for a symbol",
    { symbol: z.string().describe("Futures pair, e.g. BTCUSDT") },
    async ({ symbol }) => {
      const price = await marketData.getFuturesPrice(symbol);
      return { content: [{ type: "text" as const, text: JSON.stringify(price) }] };
    }
  );

  server.tool(
    "getfuturesklines",
    "Get futures kline/candlestick data",
    {
      symbol: z.string().describe("Futures pair"),
      interval: z.string().describe("Interval: 1m, 5m, 15m, 1h, 4h, 1d, etc."),
      limit: z.number().int().min(1).max(1000).default(100).describe("Number of klines"),
    },
    async ({ symbol, interval, limit }) => {
      const klines = await marketData.getFuturesKlines(symbol, interval, limit);
      return { content: [{ type: "text" as const, text: JSON.stringify(klines) }] };
    }
  );

  server.tool(
    "getfundingrate",
    "Get funding rate history for a symbol",
    {
      symbol: z.string().describe("Futures pair"),
      limit: z.number().int().min(1).max(1000).default(100).describe("Number of records"),
    },
    async ({ symbol, limit }) => {
      const rates = await marketData.getFundingRate(symbol, limit);
      return { content: [{ type: "text" as const, text: JSON.stringify(rates) }] };
    }
  );
}
