import { z } from "zod";
import type { AccountService } from "../services/accountService.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createLogger } from "../logger.js";

const log = createLogger("tool:get_open_orders");

const schema = {
  symbol: z.string().optional().describe("Optional symbol filter"),
};

export function registerGetOpenOrders(
  server: McpServer,
  account: AccountService
): void {
  server.tool(
    "get_open_orders",
    "Get open spot orders",
    schema,
    async ({ symbol }) => {
      const sym = symbol?.toUpperCase();
      const start = Date.now();
      try {
        const data = await account.getOpenOrders(sym);
        log.info({ tool: "get_open_orders", params: { symbol: sym }, durationMs: Date.now() - start, ok: true });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
        };
      } catch (err) {
        log.error({ tool: "get_open_orders", params: { symbol: sym }, durationMs: Date.now() - start, ok: false, error: String(err) });
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: { type: "unknown", message: String(err) } }) }],
        };
      }
    }
  );
}
