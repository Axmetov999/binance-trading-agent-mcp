import { describe, it, expect } from "vitest";
import { BybitFeed, OKXFeed, BinanceFeed, PriceFeedWithFallback, createPriceFeed } from "./priceFeed.js";

function mockFetch(response: unknown) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve(response),
    } as Response)) as typeof fetch;
  return () => {
    globalThis.fetch = originalFetch;
  };
}

describe("BybitFeed normalization", () => {
  it("normalizes Bybit kline format to OHLCV", async () => {
    const bybitResponse = {
      retCode: 0,
      retMsg: "OK",
      result: {
        list: [
          ["1700000000000", "42000.5", "42500.0", "41500.0", "42300.0", "123.456"],
          ["1700001440000", "42300.0", "43000.0", "42000.0", "42800.0", "98.765"],
        ],
      },
    };

    const restore = mockFetch(bybitResponse);
    try {
      const feed = new BybitFeed();
      const klines = await feed.getKlines("BTCUSDT", "4h", 2);

      expect(klines).toHaveLength(2);
      expect(klines[0]).toEqual({
        openTime: 1700000000000,
        open: 42000.5,
        high: 42500.0,
        low: 41500.0,
        close: 42300.0,
        volume: 123.456,
      });
      expect(klines[1]).toEqual({
        openTime: 1700001440000,
        open: 42300.0,
        high: 43000.0,
        low: 42000.0,
        close: 42800.0,
        volume: 98.765,
      });
    } finally {
      restore();
    }
  });

  it("throws on Bybit error response", async () => {
    const restore = mockFetch({ retCode: 10001, retMsg: "Invalid symbol" });
    try {
      const feed = new BybitFeed();
      await expect(feed.getKlines("INVALID", "4h", 10)).rejects.toThrow("Bybit error");
    } finally {
      restore();
    }
  });
});

describe("OKXFeed normalization", () => {
  it("normalizes OKX kline format to OHLCV", async () => {
    const okxResponse = {
      code: "0",
      msg: "",
      data: [
        ["1700000000000", "42000.5", "42500.0", "41500.0", "42300.0", "123.456", "1", "1"],
        ["1700001440000", "42300.0", "43000.0", "42000.0", "42800.0", "98.765", "1", "1"],
      ],
    };

    const restore = mockFetch(okxResponse);
    try {
      const feed = new OKXFeed();
      const klines = await feed.getKlines("BTCUSDT", "4h", 2);

      expect(klines).toHaveLength(2);
      expect(klines[0]).toEqual({
        openTime: 1700000000000,
        open: 42000.5,
        high: 42500.0,
        low: 41500.0,
        close: 42300.0,
        volume: 123.456,
      });
      expect(klines[1]).toEqual({
        openTime: 1700001440000,
        open: 42300.0,
        high: 43000.0,
        low: 42000.0,
        close: 42800.0,
        volume: 98.765,
      });
    } finally {
      restore();
    }
  });

  it("throws on OKX error response", async () => {
    const restore = mockFetch({ code: "51001", msg: "Invalid instrument" });
    try {
      const feed = new OKXFeed();
      await expect(feed.getKlines("INVALID", "4h", 10)).rejects.toThrow("OKX error");
    } finally {
      restore();
    }
  });
});

describe("BinanceFeed normalization", () => {
  it("normalizes Binance kline format to OHLCV", async () => {
    const binanceResponse = [
      [1700000000000, "42000.5", "42500.0", "41500.0", "42300.0", "123.456", 1700001439999, "0", 0, "0", "0", "0"],
      [1700001440000, "42300.0", "43000.0", "42000.0", "42800.0", "98.765", 1700002879999, "0", 0, "0", "0", "0"],
    ];

    const restore = mockFetch(binanceResponse);
    try {
      const feed = new BinanceFeed();
      const klines = await feed.getKlines("BTCUSDT", "4h", 2);

      expect(klines).toHaveLength(2);
      expect(klines[0]).toEqual({
        openTime: 1700000000000,
        open: 42000.5,
        high: 42500.0,
        low: 41500.0,
        close: 42300.0,
        volume: 123.456,
      });
      expect(klines[1]).toEqual({
        openTime: 1700001440000,
        open: 42300.0,
        high: 43000.0,
        low: 42000.0,
        close: 42800.0,
        volume: 98.765,
      });
    } finally {
      restore();
    }
  });

  it("throws on Binance HTTP error", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (() =>
      Promise.resolve({
        ok: false,
        status: 451,
        text: () => Promise.resolve("Unavailable"),
      } as Response)) as typeof fetch;
    try {
      const feed = new BinanceFeed();
      await expect(feed.getKlines("BTCUSDT", "4h", 10)).rejects.toThrow("Binance API error 451");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("PriceFeedWithFallback", () => {
  it("uses first feed when available", async () => {
    const restore = mockFetch({
      retCode: 0,
      retMsg: "OK",
      result: { list: [["1700000000000", "42000", "43000", "41000", "42500", "100"]] },
    });
    try {
      const feed = new PriceFeedWithFallback([new BybitFeed(), new OKXFeed()]);
      const klines = await feed.getKlines("BTCUSDT", "4h", 1);
      expect(klines).toHaveLength(1);
      expect(klines[0].close).toBe(42500);
    } finally {
      restore();
    }
  });

  it("falls back to second feed on first failure", async () => {
    let callCount = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = ((..._args: unknown[]) => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve({
          ok: false,
          status: 500,
          text: () => Promise.resolve("Server error"),
        } as Response);
      }
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            code: "0",
            msg: "",
            data: [["1700000000000", "42000", "43000", "41000", "42500", "100", "1", "1"]],
          }),
      } as Response);
    }) as typeof globalThis.fetch;
    try {
      const feed = new PriceFeedWithFallback([new BinanceFeed(), new OKXFeed()]);
      const klines = await feed.getKlines("BTCUSDT", "4h", 1);
      expect(klines).toHaveLength(1);
      expect(callCount).toBe(2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("throws when all feeds fail", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (() =>
      Promise.resolve({
        ok: false,
        status: 500,
        text: () => Promise.resolve("Error"),
      } as Response)) as typeof globalThis.fetch;
    try {
      const feed = new PriceFeedWithFallback([new BinanceFeed(), new OKXFeed()]);
      await expect(feed.getKlines("BTCUSDT", "4h", 10)).rejects.toThrow();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("createPriceFeed", () => {
  it("creates bybit feed by default", () => {
    const feed = createPriceFeed();
    expect(feed.name).toContain("bybit");
  });

  it("creates binance feed when specified", () => {
    const feed = createPriceFeed("binance");
    expect(feed.name).toContain("binance");
  });

  it("creates okx feed when specified", () => {
    const feed = createPriceFeed("okx");
    expect(feed.name).toContain("okx");
  });
});
