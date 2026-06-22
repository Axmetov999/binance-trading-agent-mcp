import type { OHLCV } from "../types.js";

const BINANCE_BASE = "https://fapi.binance.com";
const BATCH_SIZE = 1500;
const BATCH_DELAY_MS = 150;

async function fetchBatch(symbol: string, interval: string, startTime: number, endTime: number): Promise<OHLCV[]> {
  const url = `${BINANCE_BASE}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${startTime}&endTime=${endTime}&limit=${BATCH_SIZE}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
  const data = (await res.json()) as unknown[][];
  return data.map((k) => ({
    openTime: Number(k[0]),
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[5]),
  }));
}

export async function loadKlines(symbol: string, interval: string, startMs: number, endMs: number): Promise<OHLCV[]> {
  const all: OHLCV[] = [];
  let cursor = startMs;
  const step = 1440 * 60_000; // ~1440 bars at 15m
  let batch = 0;

  while (cursor < endMs) {
    const batchEnd = Math.min(cursor + step - 1, endMs);
    process.stdout.write(`\r  Batch ${++batch}... ${all.length} bars`);
    const klines = await fetchBatch(symbol, interval, cursor, batchEnd);
    all.push(...klines);
    if (klines.length === 0) break;
    cursor = all[all.length - 1].openTime + 60_000 * 15;
    await new Promise(r => setTimeout(r, BATCH_DELAY_MS));
  }
  process.stdout.write(`\r  Fetched ${all.length} bars (${batch} batches).     \n`);

  const seen = new Set<number>();
  return all
    .filter(k => { if (seen.has(k.openTime)) return false; seen.add(k.openTime); return true; })
    .sort((a, b) => a.openTime - b.openTime);
}
