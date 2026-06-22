import { describe, it, expect } from "vitest";
import {
  BinanceError,
  BinanceAuthError,
  BinanceRateLimitError,
  BinanceValidationError,
  BinanceServerError,
  mapBinanceError,
} from "../../src/binance/errors.js";

describe("mapBinanceError", () => {
  it("maps -1021 to BinanceValidationError (timestamp drift)", () => {
    const err = mapBinanceError(-1021, "Timestamp for this request is outside of the recvWindow");
    expect(err).toBeInstanceOf(BinanceValidationError);
    expect(err.code).toBe(-1021);
  });

  it("maps -1000 to BinanceValidationError", () => {
    const err = mapBinanceError(-1000, "Internal error");
    expect(err).toBeInstanceOf(BinanceValidationError);
  });

  it("maps -2010 to BinanceAuthError (order does not exist)", () => {
    const err = mapBinanceError(-2010, "Order does not exist");
    expect(err).toBeInstanceOf(BinanceAuthError);
    expect(err.code).toBe(-2010);
  });

  it("maps 429 to BinanceRateLimitError", () => {
    const err = mapBinanceError(-1, "Rate limited", 429);
    expect(err).toBeInstanceOf(BinanceRateLimitError);
    expect(err.retryAfterMs).toBe(60_000);
  });

  it("maps 418 to BinanceRateLimitError", () => {
    const err = mapBinanceError(-1, "IP banned", 418);
    expect(err).toBeInstanceOf(BinanceRateLimitError);
  });

  it("maps 500+ to BinanceServerError", () => {
    const err = mapBinanceError(-1, "Internal error", 500);
    expect(err).toBeInstanceOf(BinanceServerError);
    expect(err.httpStatus).toBe(500);
  });

  it("maps unknown codes to BinanceError", () => {
    const err = mapBinanceError(-9999, "Unknown error");
    expect(err).toBeInstanceOf(BinanceError);
    expect(err).not.toBeInstanceOf(BinanceAuthError);
    expect(err).not.toBeInstanceOf(BinanceValidationError);
  });
});

describe("BinanceError hierarchy", () => {
  it("BinanceAuthError is instance of BinanceError", () => {
    const err = new BinanceAuthError(-2010, "test");
    expect(err).toBeInstanceOf(BinanceError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("BinanceAuthError");
  });

  it("BinanceRateLimitError includes retryAfterMs", () => {
    const err = new BinanceRateLimitError(-1, "rate limited", 30_000);
    expect(err.retryAfterMs).toBe(30_000);
  });

  it("BinanceServerError includes httpStatus", () => {
    const err = new BinanceServerError(-1, "server error", 503);
    expect(err.httpStatus).toBe(503);
  });
});
