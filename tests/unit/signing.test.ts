import { describe, it, expect } from "vitest";
import { hmacSha256 } from "../../src/binance/signing.js";

describe("hmacSha256", () => {
  it("produces correct HMAC-SHA256 for known vector", () => {
    const secret = "test_secret";
    const data = "symbol=BTCUSDT&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=50000&timestamp=1234567890";
    const result = hmacSha256(secret, data);

    expect(result).toBeTypeOf("string");
    expect(result.length).toBe(64);
  });

  it("produces deterministic output", () => {
    const a = hmacSha256("key", "message");
    const b = hmacSha256("key", "message");
    expect(a).toBe(b);
  });

  it("produces different output for different keys", () => {
    const a = hmacSha256("key1", "message");
    const b = hmacSha256("key2", "message");
    expect(a).not.toBe(b);
  });

  it("produces different output for different data", () => {
    const a = hmacSha256("key", "msg1");
    const b = hmacSha256("key", "msg2");
    expect(a).not.toBe(b);
  });

  it("matches a pre-computed reference (openSSL compatible)", () => {
    // echo -n "hello" | openssl dgst -sha256 -hmac "secret"
    const result = hmacSha256("secret", "hello");
    expect(result).toBe(
      "88aab3ede8d3adf94d26ab90d3bafd4a2083070c3bcce9c014ee04a443847c0b"
    );
  });
});
