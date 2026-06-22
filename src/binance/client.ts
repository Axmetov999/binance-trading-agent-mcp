import { hmacSha256 } from "./signing.js";
import {
  BinanceError,
  BinanceAuthError,
  BinanceRateLimitError,
  BinanceValidationError,
  mapBinanceError,
} from "./errors.js";
import { RateLimiter, jitterMs } from "./rateLimiter.js";
import type { BinanceErrorResponse } from "./types.js";
import { createLogger } from "../logger.js";

const logger = createLogger("binance-client");

export interface ClientConfig {
  baseUrl: string;
  apiKey: string;
  apiSecret: string;
  recvWindowMs: number;
  requestTimeoutMs: number;
}

const MAX_RETRIES = 3;
const BASE_BACKOFF_MS = 1000;

export class BinanceClient {
  private timeOffset = 0;
  private rateLimiter = new RateLimiter();

  constructor(private config: ClientConfig) {}

  async init(): Promise<void> {
    await this.syncTime();
  }

  private async syncTime(): Promise<void> {
    try {
      const res = await fetch(`${this.config.baseUrl}/api/v3/time`, {
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
      if (res.ok) {
        const data = (await res.json()) as { serverTime: number };
        this.timeOffset = data.serverTime - Date.now();
        logger.info({ offset: this.timeOffset }, "Time synced");
      }
    } catch {
      logger.warn("Time sync failed, using local time");
    }
  }

  private timestamp(): number {
    return Date.now() + this.timeOffset;
  }

  private sign(query: string): string {
    return hmacSha256(this.config.apiSecret, query);
  }

  private buildQueryString(
    params: Record<string, string | number | undefined>
  ): string {
    return Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== "")
      .map(([k, v]) => `${k}=${v}`)
      .join("&");
  }

  async publicRequest<T>(
    path: string,
    params: Record<string, string | number> = {}
  ): Promise<T> {
    return this.doRequest<T>("GET", path, params, false);
  }

  async signedRequest<T>(
    path: string,
    params: Record<string, string | number> = {}
  ): Promise<T> {
    if (!this.config.apiKey || !this.config.apiSecret) {
      throw new BinanceAuthError(
        -1,
        "API keys not configured. Set BINANCE_API_KEY and BINANCE_API_SECRET."
      );
    }
    return this.doRequest<T>("GET", path, params, true);
  }

  private async doRequest<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    params: Record<string, string | number>,
    signed: boolean
  ): Promise<T> {
    let query = this.buildQueryString(params);

    if (signed) {
      const ts = this.timestamp();
      const sep = query ? "&" : "";
      query += `${sep}timestamp=${ts}&recvWindow=${this.config.recvWindowMs}`;
      const signature = this.sign(query);
      query += `&signature=${signature}`;
    }

    let lastError: Error | null = null;

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      const backoff = this.rateLimiter.backoffMs;
      if (backoff > 0) {
        logger.debug({ backoffMs: backoff }, "Rate limiter backoff");
        await sleep(backoff);
      }

      const url = `${this.config.baseUrl}${path}?${query}`;
      const headers: Record<string, string> = {};
      if (signed) {
        headers["X-MBX-APIKEY"] = this.config.apiKey;
      }

      try {
        const res = await fetch(url, {
          method,
          headers,
          signal: AbortSignal.timeout(this.config.requestTimeoutMs),
        });

        this.rateLimiter.trackWeight(res.headers);

        if (res.status === 429 || res.status === 418) {
          const retryAfterHeader = res.headers.get("Retry-After");
          const retryAfterMs = retryAfterHeader
            ? parseInt(retryAfterHeader, 10) * 1000
            : 60_000;
          this.rateLimiter.markRateLimited(retryAfterMs);
          logger.warn(
            { status: res.status, retryAfterMs, attempt },
            "Rate limited"
          );
          lastError = new BinanceRateLimitError(
            -1,
            `Rate limited (${res.status})`,
            retryAfterMs
          );
          await sleep(retryAfterMs);
          continue;
        }

        if (res.status >= 500) {
          const body = await res.text().catch(() => "");
          logger.warn(
            { status: res.status, attempt, body },
            "Server error, retrying"
          );
          lastError = new BinanceError(
            -1,
            `Server error ${res.status}`,
            res.status
          );
          await sleep(jitterMs(BASE_BACKOFF_MS * 2 ** attempt));
          continue;
        }

        if (!res.ok) {
          const body = await res.json().catch(() => null);
          const errData = body as BinanceErrorResponse | null;
          const err = mapBinanceError(
            errData?.code ?? -1,
            errData?.msg ?? res.statusText,
            res.status
          );

          if (
            err instanceof BinanceValidationError &&
            err.code === -1021 &&
            attempt < MAX_RETRIES - 1
          ) {
            logger.warn(
              { attempt },
              "Timestamp drift detected, resyncing and retrying"
            );
            await this.syncTime();
            const ts = this.timestamp();
            const freshQuery = this.buildQueryString(params);
            const signedQuery = `${freshQuery}${freshQuery ? "&" : ""}timestamp=${ts}&recvWindow=${this.config.recvWindowMs}`;
            const sig = this.sign(signedQuery);
            query = `${signedQuery}&signature=${sig}`;
            continue;
          }

          throw err;
        }

        return (await res.json()) as T;
      } catch (err) {
        if (err instanceof BinanceError) {
          throw err;
        }
        lastError = err instanceof Error ? err : new Error(String(err));
        logger.warn(
          { attempt, error: lastError.message },
          "Network error, retrying"
        );
        await sleep(jitterMs(BASE_BACKOFF_MS * 2 ** attempt));
      }
    }

    throw lastError ?? new Error("Request failed after retries");
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
