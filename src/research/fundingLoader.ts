import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import type { FundingRate } from "./types.js";

const logger = pino({ name: "funding-loader" });
const CACHE_DIR = path.resolve("cache");

function ensureCacheDir(): void {
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
}

function cachePath(symbol: string, start: string, end: string): string {
  return path.join(CACHE_DIR, `funding_${symbol}_${start}_${end}.json`);
}

async function fetchFundingBatch(
  symbol: string,
  startTime: number,
  endTime: number
): Promise<FundingRate[]> {
  const baseUrl = "https://fapi.binance.com";
  const url = `${baseUrl}/fapi/v1/fundingRate?symbol=${symbol}&startTime=${startTime}&endTime=${endTime}&limit=1000`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Binance funding API error ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as { symbol: string; fundingRate: string; fundingTime: number }[];
  return data.map((r) => ({
    symbol: r.symbol,
    fundingRate: parseFloat(r.fundingRate),
    fundingTime: r.fundingTime,
  }));
}

export async function loadFundingRates(
  symbol: string,
  startDate: string,
  endDate: string
): Promise<FundingRate[]> {
  ensureCacheDir();
  const cacheFile = cachePath(symbol, startDate, endDate);

  if (fs.existsSync(cacheFile)) {
    logger.info({ cacheFile }, "Loading cached funding rates");
    const raw = JSON.parse(fs.readFileSync(cacheFile, "utf-8")) as FundingRate[];
    logger.info({ count: raw.length }, "Funding rates loaded from cache");
    return raw;
  }

  logger.info({ symbol, startDate, endDate }, "Fetching funding rates from API");

  const startTime = new Date(startDate).getTime();
  const endTime = new Date(endDate).getTime();
  const allFunding: FundingRate[] = [];
  let cursor = startTime;

  while (cursor < endTime) {
    const batchEnd = Math.min(cursor + 1000 * 8 * 3600000, endTime);
    try {
      const batch = await fetchFundingBatch(symbol, cursor, batchEnd);
      allFunding.push(...batch);
      if (batch.length === 0) break;
      cursor = batch[batch.length - 1].fundingTime + 1;
    } catch (err) {
      logger.warn({ err }, "Failed to fetch funding batch, stopping");
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  const deduped = deduplicateFunding(allFunding);
  fs.writeFileSync(cacheFile, JSON.stringify(deduped));
  logger.info({ count: deduped.length, cacheFile }, "Funding rates fetched and cached");
  return deduped;
}

function deduplicateFunding(funding: FundingRate[]): FundingRate[] {
  const seen = new Set<number>();
  return funding.filter((f) => {
    if (seen.has(f.fundingTime)) return false;
    seen.add(f.fundingTime);
    return true;
  });
}
