import { describe, it, expect, vi, beforeEach } from "vitest";
import { MarketDataService } from "../../src/services/marketDataService.js";
import type { BinanceClient } from "../../src/binance/client.js";

function mockClient(): BinanceClient {
  return {
    publicRequest: vi.fn(),
    signedRequest: vi.fn(),
    init: vi.fn(),
  } as unknown as BinanceClient;
}

describe("MarketDataService", () => {
  let client: ReturnType<typeof mockClient>;
  let service: MarketDataService;

  beforeEach(() => {
    client = mockClient();
    service = new MarketDataService(client as unknown as BinanceClient);
  });

  describe("getPrice", () => {
    it("normalizes 24hr ticker + bookTicker into camelCase numbers", async () => {
      vi.mocked(client.publicRequest)
        .mockResolvedValueOnce({
          symbol: "BTCUSDT",
          lastPrice: "65000.50",
          priceChangePercent: "2.5",
          highPrice: "66000",
          lowPrice: "64000",
          volume: "1000",
          quoteVolume: "65000000",
        })
        .mockResolvedValueOnce({
          symbol: "BTCUSDT",
          bidPrice: "64999",
          askPrice: "65001",
        });

      const result = await service.getPrice("BTCUSDT");

      expect(result.symbol).toBe("BTCUSDT");
      expect(result.price).toBe(65000.5);
      expect(result.priceChangePercent24h).toBe(2.5);
      expect(result.bidPrice).toBe(64999);
      expect(result.askPrice).toBe(65001);
      expect(result.highPrice24h).toBe(66000);
      expect(result.lowPrice24h).toBe(64000);
      expect(result.volume24h).toBe(1000);
      expect(result.quoteVolume24h).toBe(65000000);
    });
  });

  describe("getKlines", () => {
    it("normalizes raw kline arrays into objects with numbers", async () => {
      vi.mocked(client.publicRequest).mockResolvedValueOnce([
        [1700000000000, "65000", "66000", "64000", "65500", "100", 1700003599999, "6500000", 500],
      ]);

      const result = await service.getKlines("BTCUSDT", "1h", 1);

      expect(result).toHaveLength(1);
      expect(result[0].openTime).toBe(1700000000000);
      expect(result[0].open).toBe(65000);
      expect(result[0].high).toBe(66000);
      expect(result[0].low).toBe(64000);
      expect(result[0].close).toBe(65500);
      expect(result[0].volume).toBe(100);
      expect(typeof result[0].open).toBe("number");
    });
  });

  describe("getOrderBook", () => {
    it("normalizes order book entries to numbers", async () => {
      vi.mocked(client.publicRequest).mockResolvedValueOnce({
        lastUpdateId: 12345,
        bids: [["65000", "1.5"], ["64999", "2.0"]],
        asks: [["65001", "1.0"], ["65002", "0.5"]],
      });

      const result = await service.getOrderBook("BTCUSDT", 100);

      expect(result.lastUpdateId).toBe(12345);
      expect(result.bids).toHaveLength(2);
      expect(result.bids[0].price).toBe(65000);
      expect(result.bids[0].quantity).toBe(1.5);
      expect(result.asks[0].price).toBe(65001);
    });
  });

  describe("getSymbolRules", () => {
    it("extracts filter values for the given symbol", async () => {
      vi.mocked(client.publicRequest).mockResolvedValueOnce({
        symbols: [
          {
            symbol: "BTCUSDT",
            baseAsset: "BTC",
            quoteAsset: "USDT",
            filters: [
              { filterType: "LOT_SIZE", minQty: "0.00001", stepSize: "0.00001" },
              { filterType: "PRICE_FILTER", tickSize: "0.01" },
              { filterType: "MIN_NOTIONAL", minNotional: "5" },
            ],
          },
        ],
      });

      const result = await service.getSymbolRules("BTCUSDT");

      expect(result.symbol).toBe("BTCUSDT");
      expect(result.baseAsset).toBe("BTC");
      expect(result.quoteAsset).toBe("USDT");
      expect(result.minQty).toBe(0.00001);
      expect(result.stepSize).toBe(0.00001);
      expect(result.tickSize).toBe(0.01);
      expect(result.minNotional).toBe(5);
    });

    it("throws for unknown symbol", async () => {
      vi.mocked(client.publicRequest).mockResolvedValueOnce({
        symbols: [{ symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", filters: [] }],
      });

      await expect(service.getSymbolRules("DOGEUSDT")).rejects.toThrow("Symbol DOGEUSDT not found");
    });
  });
});
