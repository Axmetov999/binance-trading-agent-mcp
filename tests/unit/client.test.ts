import { describe, it, expect, vi } from "vitest";
import { BinanceClient } from "../../src/binance/client.js";
import { BinanceAuthError } from "../../src/binance/errors.js";

describe("BinanceClient", () => {
  describe("signedRequest", () => {
    it("throws BinanceAuthError when keys not configured", async () => {
      const client = new BinanceClient({
        baseUrl: "https://testnet.binance.vision",
        apiKey: "",
        apiSecret: "",
        recvWindowMs: 5000,
        requestTimeoutMs: 10000,
      });

      await expect(
        client.signedRequest("/api/v3/account")
      ).rejects.toThrow(BinanceAuthError);
    });

    it("throws with helpful message about keys", async () => {
      const client = new BinanceClient({
        baseUrl: "https://testnet.binance.vision",
        apiKey: "",
        apiSecret: "",
        recvWindowMs: 5000,
        requestTimeoutMs: 10000,
      });

      try {
        await client.signedRequest("/api/v3/account");
        expect.fail("Should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(BinanceAuthError);
        expect((err as BinanceAuthError).message).toContain("API keys not configured");
      }
    });
  });
});
