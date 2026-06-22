import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import type { OHLCV } from "./types.js";

const logger = pino({ name: "kline-loader" });

const CACHE_DIR = path.resolve("cache");

function ensureCacheDir(): void {
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
}

function cachePath(symbol: string, interval: string, start: string, end: string): string {
  return path.join(CACHE_DIR, `${symbol}_${interval}_${start}_${end}.json`);
}

function parseKlines(raw: unknown[][]): OHLCV[] {
  return raw.map((k) => ({
    openTime: Number(k[0]),
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[5]),
  }));
}

const MAX_LIMIT = 1500;

async function fetchKlinesBatch(
  symbol: string,
  interval: string,
  startTime: number,
  endTime: number
): Promise<OHLCV[]> {
  const baseUrl = "https://fapi.binance.com";
  const url = `${baseUrl}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&startTime=${startTime}&endTime=${endTime}&limit=${MAX_LIMIT}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Binance API error ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as unknown[][];
  return parseKlines(data);
}

function intervalToMs(interval: string): number {
  const unit = interval.slice(-1);
  const val = parseInt(interval.slice(0, -1), 10);
  const multipliers: Record<string, number> = {
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
    D: 86_400_000,
    w: 604_800_000,
    M: 2_592_000_000,
  };
  return val * (multipliers[unit] ?? 3_600_000);
}

export async function loadKlines(
  symbol: string,
  interval: string,
  startDate: string,
  endDate: string
): Promise<OHLCV[]> {
  ensureCacheDir();
  const cacheFile = cachePath(symbol, interval, startDate, endDate);

  if (fs.existsSync(cacheFile)) {
    logger.info({ cacheFile }, "Loading cached klines");
    const raw = JSON.parse(fs.readFileSync(cacheFile, "utf-8")) as OHLCV[];
    logger.info({ count: raw.length }, "Klines loaded from cache");
    return raw;
  }

  logger.info({ symbol, interval, startDate, endDate }, "Fetching klines from API");

  const startTime = new Date(startDate).getTime();
  const endTime = new Date(endDate).getTime();
  const step = intervalToMs(interval) * MAX_LIMIT;
  const allKlines: OHLCV[] = [];
  let cursor = startTime;

  while (cursor < endTime) {
    const batchEnd = Math.min(cursor + step - 1, endTime);
    logger.info(
      { from: new Date(cursor).toISOString(), to: new Date(batchEnd).toISOString() },
      "Fetching batch"
    );
    const batch = await fetchKlinesBatch(symbol, interval, cursor, batchEnd);
    allKlines.push(...batch);
    if (batch.length === 0) break;
    cursor = batch[batch.length - 1].openTime + intervalToMs(interval);
    await new Promise((r) => setTimeout(r, 200));
  }

  const deduped = deduplicate(allKlines);

  fs.writeFileSync(cacheFile, JSON.stringify(deduped));
  logger.info({ count: deduped.length, cacheFile }, "Klines fetched and cached");
  return deduped;
}

function deduplicate(klines: OHLCV[]): OHLCV[] {
  const seen = new Set<number>();
  return klines.filter((k) => {
    if (seen.has(k.openTime)) return false;
    seen.add(k.openTime);
    return true;
  });
}
