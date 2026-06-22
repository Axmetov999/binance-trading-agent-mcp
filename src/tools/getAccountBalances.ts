import { z } from "zod";
import type { AccountService } from "../services/accountService.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createLogger } from "../logger.js";

const log = createLogger("tool:get_account_balances");

const schema = {
  hideZero: z.boolean().default(true).describe("Hide zero balances"),
};

export function registerGetAccountBalances(
  server: McpServer,
  account: AccountService
): void {
  server.tool(
    "get_account_balances",
    "Get spot account balances",
    schema,
    async ({ hideZero }) => {
      const start = Date.now();
      try {
        const data = await account.getBalances(hideZero);
        log.info({ tool: "get_account_balances", params: { hideZero }, durationMs: Date.now() - start, ok: true });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
        };
      } catch (err) {
        log.error({ tool: "get_account_balances", params: { hideZero }, durationMs: Date.now() - start, ok: false, error: String(err) });
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: { type: "unknown", message: String(err) } }) }],
        };
      }
    }
  );
}
