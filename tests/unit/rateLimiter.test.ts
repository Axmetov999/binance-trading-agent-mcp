import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { RateLimiter, jitterMs } from "../../src/binance/rateLimiter.js";

describe("RateLimiter", () => {
  let limiter: RateLimiter;

  beforeEach(() => {
    limiter = new RateLimiter();
  });

  it("isNearLimit returns false initially", () => {
    expect(limiter.isNearLimit()).toBe(false);
  });

  it("backoffMs returns 0 when under limit", () => {
    expect(limiter.backoffMs).toBe(0);
  });

  it("tracks weight from headers", () => {
    const headers = new Headers({ "X-MBX-USED-WEIGHT-1M": "1000" });
    limiter.trackWeight(headers);
    expect(limiter.isNearLimit()).toBe(true);
  });

  it("markRateLimited sets backoff", () => {
    limiter.markRateLimited(5000);
    expect(limiter.backoffMs).toBeGreaterThan(0);
    expect(limiter.backoffMs).toBeLessThanOrEqual(5000);
  });
});

describe("jitterMs", () => {
  it("returns value in [base/2, base]", () => {
    const base = 1000;
    for (let i = 0; i < 50; i++) {
      const val = jitterMs(base);
      expect(val).toBeGreaterThanOrEqual(base * 0.5);
      expect(val).toBeLessThanOrEqual(base);
    }
  });

  it("is deterministic within range for same input", () => {
    const results = new Set<number>();
    for (let i = 0; i < 20; i++) {
      results.add(jitterMs(100));
    }
    expect(results.size).toBeGreaterThan(1);
  });
});
