import { describe, it, expect } from "vitest";
import {
  formatOpenNotification,
  formatCloseNotification,
  formatCircuitBreakerNotification,
  formatErrorNotification,
  formatSummaryNotification,
} from "./telegram.js";

describe("formatOpenNotification", () => {
  it("formats LONG signal correctly", () => {
    const result = formatOpenNotification("BTCUSDT", "LONG", 42000, 0.5, 41500, 43000, ["EMA_crossover_LONG", "RSI_in_range"]);
    expect(result).toContain("🟢");
    expect(result).toContain("[OPEN] LONG BTCUSDT");
    expect(result).toContain("Entry: $42,000.00");
    expect(result).toContain("Qty: 0.500000");
    expect(result).toContain("SL: $41,500.00");
    expect(result).toContain("TP: $43,000.00");
    expect(result).toContain("EMA_crossover_LONG, RSI_in_range");
  });

  it("formats SHORT signal correctly", () => {
    const result = formatOpenNotification("ETHUSDT", "SHORT", 2200, 1.0, 2300, 2100, ["EMA_crossover_SHORT"]);
    expect(result).toContain("🔴");
    expect(result).toContain("[OPEN] SHORT ETHUSDT");
    expect(result).toContain("Entry: $2,200.00");
    expect(result).toContain("SL: $2,300.00");
    expect(result).toContain("TP: $2,100.00");
  });

  it("formats infinity take profit", () => {
    const result = formatOpenNotification("BTCUSDT", "LONG", 42000, 0.5, 41500, Infinity, []);
    expect(result).toContain("TP: ∞");
  });
});

describe("formatCloseNotification", () => {
  it("formats profitable close", () => {
    const result = formatCloseNotification("BTCUSDT", "LONG", 43000, 500, 10500, "TAKE_PROFIT");
    expect(result).toContain("✅");
    expect(result).toContain("[CLOSE] LONG BTCUSDT");
    expect(result).toContain("Exit: $43,000.00 (TAKE_PROFIT)");
    expect(result).toContain("PnL: +$500.00");
    expect(result).toContain("Equity: $10,500.00");
  });

  it("formats losing close", () => {
    const result = formatCloseNotification("ETHUSDT", "SHORT", 2300, -200, 9800, "STOP_LOSS");
    expect(result).toContain("❌");
    expect(result).toContain("[CLOSE] SHORT ETHUSDT");
    expect(result).toContain("PnL: -$200.00");
  });
});

describe("formatCircuitBreakerNotification", () => {
  it("formats correctly", () => {
    const result = formatCircuitBreakerNotification(500, 1000);
    expect(result).toContain("⚠️");
    expect(result).toContain("[CIRCUIT BREAKER]");
    expect(result).toContain("$500.00 / $1,000.00");
    expect(result).toContain("Trading paused for today");
  });
});

describe("formatErrorNotification", () => {
  it("formats correctly", () => {
    const result = formatErrorNotification("Connection timeout");
    expect(result).toContain("🔴");
    expect(result).toContain("[ERROR]");
    expect(result).toContain("Connection timeout");
  });
});

describe("formatSummaryNotification", () => {
  it("formats correctly", () => {
    const result = formatSummaryNotification(10000, 500, 10, 2, 3);
    expect(result).toContain("📊");
    expect(result).toContain("[SUMMARY]");
    expect(result).toContain("Equity: $10,000.00");
    expect(result).toContain("Realized PnL: $500.00");
    expect(result).toContain("Trades: 10 | Open: 2");
    expect(result).toContain("Monitor signals: 3");
  });
});
