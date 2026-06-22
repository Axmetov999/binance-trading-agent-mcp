import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { configEnv } from "./config.js";
import { BinanceClient } from "./binance/client.js";
import { MarketDataService } from "./services/marketDataService.js";
import { AccountService } from "./services/accountService.js";
import { registerGetSpotPrice } from "./tools/getSpotPrice.js";
import { registerGetKlines } from "./tools/getKlines.js";
import { registerGetOrderBook } from "./tools/getOrderBook.js";
import { registerGetSymbolRules } from "./tools/getSymbolRules.js";
import { registerGetAccountBalances } from "./tools/getAccountBalances.js";
import { registerGetOpenOrders } from "./tools/getOpenOrders.js";
import { registerGetTradeHistory } from "./tools/getTradeHistory.js";
import { createLogger } from "./logger.js";

const logger = createLogger("binance-mcp");

async function main(): Promise<void> {
  const client = new BinanceClient({
    baseUrl: configEnv.baseUrl,
    apiKey: configEnv.apiKey,
    apiSecret: configEnv.apiSecret,
    recvWindowMs: configEnv.recvWindowMs,
    requestTimeoutMs: configEnv.requestTimeoutMs,
  });

  await client.init();

  const marketData = new MarketDataService(client);
  const account = new AccountService(client);

  const server = new McpServer({
    name: "binance-testnet",
    version: "1.0.0",
  });

  registerGetSpotPrice(server, marketData);
  registerGetKlines(server, marketData);
  registerGetOrderBook(server, marketData);
  registerGetSymbolRules(server, marketData);
  registerGetAccountBalances(server, account);
  registerGetOpenOrders(server, account);
  registerGetTradeHistory(server, account);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info("MCP server started on stdio (7 tools registered)");
}

main().catch((err) => {
  logger.error(err, "Fatal error");
  process.exit(1);
});
