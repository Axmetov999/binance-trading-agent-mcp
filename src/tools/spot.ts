import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { MarketDataService } from "../services/marketData.js";

export function registerSpotTools(
  server: McpServer,
  marketData: MarketDataService
): void {
  server.tool(
    "getspotprice",
    "Get current spot price for a symbol",
    { symbol: z.string().describe("Trading pair, e.g. BTCUSDT") },
    async ({ symbol }) => {
      const price = await marketData.getPrice(symbol);
      return { content: [{ type: "text" as const, text: JSON.stringify(price) }] };
    }
  );

  server.tool(
    "getklines",
    "Get kline/candlestick data",
    {
      symbol: z.string().describe("Trading pair"),
      interval: z.string().describe("Interval: 1m, 5m, 15m, 1h, 4h, 1d, etc."),
      limit: z.number().int().min(1).max(1000).default(100).describe("Number of klines"),
    },
    async ({ symbol, interval, limit }) => {
      const klines = await marketData.getKlines(symbol, interval, limit);
      return { content: [{ type: "text" as const, text: JSON.stringify(klines) }] };
    }
  );

  server.tool(
    "getorderbook",
    "Get order book (depth) for a symbol",
    {
      symbol: z.string().describe("Trading pair"),
      limit: z.number().int().min(1).max(5000).default(100).describe("Depth limit"),
    },
    async ({ symbol, limit }) => {
      const book = await marketData.getOrderBook(symbol, limit);
      return { content: [{ type: "text" as const, text: JSON.stringify(book) }] };
    }
  );

  server.tool(
    "getsymbolrules",
    "Get trading rules and filters for a symbol",
    { symbol: z.string().describe("Trading pair, e.g. BTCUSDT") },
    async ({ symbol }) => {
      const rules = await marketData.getSymbolRules(symbol);
      return { content: [{ type: "text" as const, text: JSON.stringify(rules) }] };
    }
  );
}
