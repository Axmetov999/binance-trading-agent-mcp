import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import type { FearGreedIndex } from "./types.js";

const logger = pino({ name: "feargreed-loader" });
const CACHE_DIR = path.resolve("cache");

function ensureCacheDir(): void {
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
}

function cachePath(start: string, end: string): string {
  return path.join(CACHE_DIR, `feargreed_${start}_${end}.json`);
}

interface AlternativeMeResponse {
  data: { value: string; value_classification: string; timestamp: string }[];
}

async function fetchFearGreedBatch(limit: number, start: number): Promise<FearGreedIndex[]> {
  const url = `https://api.alternative.me/fng/?limit=${limit}&start=${start}&format=json`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Fear & Greed API error ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as AlternativeMeResponse;
  return data.data.map((d) => ({
    value: parseInt(d.value, 10),
    classification: d.value_classification,
    timestamp: parseInt(d.timestamp, 10) * 1000,
  }));
}

export async function loadFearGreed(
  startDate: string,
  endDate: string
): Promise<FearGreedIndex[]> {
  ensureCacheDir();
  const cacheFile = cachePath(startDate, endDate);

  if (fs.existsSync(cacheFile)) {
    logger.info({ cacheFile }, "Loading cached Fear & Greed data");
    const raw = JSON.parse(fs.readFileSync(cacheFile, "utf-8")) as FearGreedIndex[];
    logger.info({ count: raw.length }, "Fear & Greed data loaded from cache");
    return raw;
  }

  logger.info({ startDate, endDate }, "Fetching Fear & Greed data from API");

  const startTime = Math.floor(new Date(startDate).getTime() / 1000);
  const endTime = Math.floor(new Date(endDate).getTime() / 1000);
  const allData: FearGreedIndex[] = [];

  try {
    const batch = await fetchFearGreedBatch(0, startTime);
    allData.push(...batch);
  } catch (err) {
    logger.warn({ err }, "Failed to fetch Fear & Greed data");
  }

  const filtered = allData.filter(
    (d) => d.timestamp >= new Date(startDate).getTime() && d.timestamp <= new Date(endDate).getTime()
  );

  const deduped = deduplicateFearGreed(filtered);
  deduped.sort((a, b) => a.timestamp - b.timestamp);

  fs.writeFileSync(cacheFile, JSON.stringify(deduped));
  logger.info({ count: deduped.length, cacheFile }, "Fear & Greed data fetched and cached");
  return deduped;
}

function deduplicateFearGreed(data: FearGreedIndex[]): FearGreedIndex[] {
  const seen = new Set<number>();
  return data.filter((d) => {
    if (seen.has(d.timestamp)) return false;
    seen.add(d.timestamp);
    return true;
  });
}
