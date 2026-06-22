import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import type { OpenInterest } from "./types.js";

const logger = pino({ name: "oi-loader" });
const CACHE_DIR = path.resolve("cache");

function ensureCacheDir(): void {
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
}

function cachePath(symbol: string, start: string, end: string): string {
  return path.join(CACHE_DIR, `oi_${symbol}_${start}_${end}.json`);
}

async function fetchOIBatch(
  symbol: string,
  period: string,
  startTime: number,
  endTime: number,
  limit: number
): Promise<OpenInterest[]> {
  const baseUrl = "https://fapi.binance.com";
  const url = `${baseUrl}/futures/data/openInterestHist?symbol=${symbol}&period=${period}&startTime=${startTime}&endTime=${endTime}&limit=${limit}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Binance OI API error ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as { symbol: string; sumOpenInterest: string; timestamp: number }[];
  return data.map((r) => ({
    symbol: r.symbol,
    openInterest: parseFloat(r.sumOpenInterest),
    timestamp: r.timestamp,
  }));
}

export async function loadOpenInterest(
  symbol: string,
  startDate: string,
  endDate: string
): Promise<OpenInterest[]> {
  ensureCacheDir();
  const cacheFile = cachePath(symbol, startDate, endDate);

  if (fs.existsSync(cacheFile)) {
    logger.info({ cacheFile }, "Loading cached OI data");
    const raw = JSON.parse(fs.readFileSync(cacheFile, "utf-8")) as OpenInterest[];
    logger.info({ count: raw.length }, "OI data loaded from cache");
    return raw;
  }

  logger.info({ symbol, startDate, endDate }, "Fetching OI data from API");

  const startTime = new Date(startDate).getTime();
  const endTime = new Date(endDate).getTime();
  const allOI: OpenInterest[] = [];
  let cursor = startTime;

  while (cursor < endTime) {
    const batchEnd = Math.min(cursor + 500 * 3600000, endTime);
    try {
      const batch = await fetchOIBatch(symbol, "4h", cursor, batchEnd, 500);
      allOI.push(...batch);
      if (batch.length === 0) break;
      cursor = batch[batch.length - 1].timestamp + 1;
    } catch (err) {
      logger.warn({ err }, "Failed to fetch OI batch, stopping");
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  const deduped = deduplicateOI(allOI);
  fs.writeFileSync(cacheFile, JSON.stringify(deduped));
  logger.info({ count: deduped.length, cacheFile }, "OI data fetched and cached");
  return deduped;
}

function deduplicateOI(oi: OpenInterest[]): OpenInterest[] {
  const seen = new Set<number>();
  return oi.filter((o) => {
    if (seen.has(o.timestamp)) return false;
    seen.add(o.timestamp);
    return true;
  });
}
