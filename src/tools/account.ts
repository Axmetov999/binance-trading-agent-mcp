import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AccountService } from "../services/account.js";

export function registerSpotAccountTools(
  server: McpServer,
  account: AccountService
): void {
  server.tool(
    "getaccountbalances",
    "Get spot account balances (non-zero)",
    {},
    async () => {
      const balances = await account.getSpotBalances();
      return { content: [{ type: "text" as const, text: JSON.stringify(balances) }] };
    }
  );

  server.tool(
    "getopenorders",
    "Get open spot orders",
    {
      symbol: z.string().optional().describe("Optional symbol filter"),
    },
    async ({ symbol }) => {
      const orders = await account.getSpotOpenOrders(symbol);
      return { content: [{ type: "text" as const, text: JSON.stringify(orders) }] };
    }
  );

  server.tool(
    "gettradehistory",
    "Get recent spot trade history",
    {
      symbol: z.string().describe("Trading pair"),
      limit: z.number().int().min(1).max(1000).default(500).describe("Number of trades"),
    },
    async ({ symbol, limit }) => {
      const trades = await account.getSpotTradeHistory(symbol, limit);
      return { content: [{ type: "text" as const, text: JSON.stringify(trades) }] };
    }
  );
}

export function registerFuturesAccountTools(
  server: McpServer,
  account: AccountService
): void {
  server.tool(
    "getfuturespositions",
    "Get open futures positions (non-zero)",
    {},
    async () => {
      const positions = await account.getFuturesPositions();
      return { content: [{ type: "text" as const, text: JSON.stringify(positions) }] };
    }
  );

  server.tool(
    "getfuturesbalance",
    "Get futures account balance",
    {},
    async () => {
      const balance = await account.getFuturesBalance();
      return { content: [{ type: "text" as const, text: JSON.stringify(balance) }] };
    }
  );
}
