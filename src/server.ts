import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import pino from "pino";
import { configEnv } from "./config.js";
import { BinanceClient } from "./binance/client.js";
import { MarketDataService } from "./services/marketData.js";
import { AccountService } from "./services/account.js";
import { registerSpotTools } from "./tools/spot.js";
import { registerFuturesTools } from "./tools/futures.js";
import {
  registerSpotAccountTools,
  registerFuturesAccountTools,
} from "./tools/account.js";

const logger = pino({ name: "binance-mcp" });

async function main(): Promise<void> {
  const spotClient = new BinanceClient(configEnv.spot);
  const futuresClient = new BinanceClient(configEnv.futures);

  await Promise.all([spotClient.init(), futuresClient.init()]);

  const marketData = new MarketDataService(spotClient);
  const account = new AccountService(spotClient);
  const futuresMarketData = new MarketDataService(futuresClient);
  const futuresAccount = new AccountService(futuresClient);

  const server = new McpServer({
    name: "binance-testnet",
    version: "1.0.0",
  });

  registerSpotTools(server, marketData);
  registerFuturesTools(server, futuresMarketData);
  registerSpotAccountTools(server, account);
  registerFuturesAccountTools(server, futuresAccount);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info("MCP server started on stdio");
}

main().catch((err) => {
  logger.error(err, "Fatal error");
  process.exit(1);
});
