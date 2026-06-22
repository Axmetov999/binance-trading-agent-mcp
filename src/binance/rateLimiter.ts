const WEIGHT_PER_MINUTE = 1200;
const WEIGHT_THRESHOLD = 0.8;

export class RateLimiter {
  private usedWeight = 0;
  private lastResetTime = Date.now();
  private retryAfterUntil = 0;

  trackWeight(headers: Headers): void {
    const val = headers.get("X-MBX-USED-WEIGHT-1M");
    if (val) {
      this.usedWeight = parseInt(val, 10);
      this.lastResetTime = Date.now();
    }
  }

  isNearLimit(): boolean {
    this.maybeReset();
    return this.usedWeight >= WEIGHT_PER_MINUTE * WEIGHT_THRESHOLD;
  }

  get backoffMs(): number {
    this.maybeReset();
    if (Date.now() < this.retryAfterUntil) {
      return this.retryAfterUntil - Date.now();
    }
    if (this.isNearLimit()) {
      return 60_000 - (Date.now() - this.lastResetTime);
    }
    return 0;
  }

  markRateLimited(retryAfterMs: number): void {
    this.retryAfterUntil = Date.now() + retryAfterMs;
  }

  private maybeReset(): void {
    if (Date.now() - this.lastResetTime > 60_000) {
      this.usedWeight = 0;
      this.lastResetTime = Date.now();
    }
  }
}

export function jitterMs(baseMs: number): number {
  return Math.floor(baseMs * (0.5 + Math.random() * 0.5));
}
