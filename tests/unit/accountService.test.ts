import { describe, it, expect, vi, beforeEach } from "vitest";
import { AccountService } from "../../src/services/accountService.js";
import type { BinanceClient } from "../../src/binance/client.js";

function mockClient(): BinanceClient {
  return {
    publicRequest: vi.fn(),
    signedRequest: vi.fn(),
    init: vi.fn(),
  } as unknown as BinanceClient;
}

describe("AccountService", () => {
  let client: ReturnType<typeof mockClient>;
  let service: AccountService;

  beforeEach(() => {
    client = mockClient();
    service = new AccountService(client as unknown as BinanceClient);
  });

  describe("getBalances", () => {
    it("normalizes balances and filters zeros by default", async () => {
      vi.mocked(client.signedRequest).mockResolvedValueOnce({
        balances: [
          { asset: "BTC", free: "1.5", locked: "0" },
          { asset: "USDT", free: "0", locked: "0" },
          { asset: "ETH", free: "0.1", locked: "0.2" },
        ],
        canTrade: true,
      });

      const result = await service.getBalances();

      expect(result.canTrade).toBe(true);
      expect(result.balances).toHaveLength(2);
      expect(result.balances[0].asset).toBe("BTC");
      expect(result.balances[0].free).toBe(1.5);
      expect(result.balances[1].asset).toBe("ETH");
      expect(result.balances[1].locked).toBe(0.2);
    });

    it("returns all balances when hideZero=false", async () => {
      vi.mocked(client.signedRequest).mockResolvedValueOnce({
        balances: [
          { asset: "BTC", free: "1.5", locked: "0" },
          { asset: "USDT", free: "0", locked: "0" },
        ],
        canTrade: false,
      });

      const result = await service.getBalances(false);

      expect(result.balances).toHaveLength(2);
      expect(result.canTrade).toBe(false);
    });
  });

  describe("getOpenOrders", () => {
    it("normalizes order fields to numbers", async () => {
      vi.mocked(client.signedRequest).mockResolvedValueOnce([
        {
          symbol: "BTCUSDT",
          orderId: 12345,
          side: "BUY",
          type: "LIMIT",
          price: "65000",
          origQty: "0.1",
          executedQty: "0",
          status: "NEW",
        },
      ]);

      const result = await service.getOpenOrders("BTCUSDT");

      expect(result).toHaveLength(1);
      expect(result[0].orderId).toBe(12345);
      expect(result[0].price).toBe(65000);
      expect(result[0].origQty).toBe(0.1);
      expect(result[0].executedQty).toBe(0);
    });

    it("passes symbol param when provided", async () => {
      vi.mocked(client.signedRequest).mockResolvedValueOnce([]);
      await service.getOpenOrders("ETHUSDT");
      expect(client.signedRequest).toHaveBeenCalledWith("/api/v3/openOrders", { symbol: "ETHUSDT" });
    });

    it("omits symbol param when not provided", async () => {
      vi.mocked(client.signedRequest).mockResolvedValueOnce([]);
      await service.getOpenOrders();
      expect(client.signedRequest).toHaveBeenCalledWith("/api/v3/openOrders", {});
    });
  });

  describe("getTradeHistory", () => {
    it("normalizes trade fields to numbers and booleans", async () => {
      vi.mocked(client.signedRequest).mockResolvedValueOnce([
        {
          price: "65000",
          qty: "0.1",
          commission: "0.0001",
          commissionAsset: "BTC",
          isBuyer: true,
          time: 1700000000000,
        },
      ]);

      const result = await service.getTradeHistory("BTCUSDT", 100);

      expect(result).toHaveLength(1);
      expect(result[0].price).toBe(65000);
      expect(result[0].qty).toBe(0.1);
      expect(result[0].commission).toBe(0.0001);
      expect(result[0].isBuyer).toBe(true);
    });
  });
});
