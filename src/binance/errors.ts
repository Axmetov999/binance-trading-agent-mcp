export class BinanceError extends Error {
  constructor(
    public readonly code: number,
    message: string,
    public readonly httpStatus?: number
  ) {
    super(message);
    this.name = "BinanceError";
  }
}

export class BinanceAuthError extends BinanceError {
  constructor(code: number, message: string) {
    super(code, message);
    this.name = "BinanceAuthError";
  }
}

export class BinanceRateLimitError extends BinanceError {
  constructor(
    code: number,
    message: string,
    public readonly retryAfterMs?: number
  ) {
    super(code, message);
    this.name = "BinanceRateLimitError";
  }
}

export class BinanceValidationError extends BinanceError {
  constructor(code: number, message: string) {
    super(code, message);
    this.name = "BinanceValidationError";
  }
}

export class BinanceServerError extends BinanceError {
  constructor(code: number, message: string, httpStatus: number) {
    super(code, message, httpStatus);
    this.name = "BinanceServerError";
  }
}

const VALIDATION_CODES = [-1000, -1002, -1003, -1006, -1007, -1013, -1015, -1016, -1020, -1021, -1022];
const AUTH_CODES = [-2010, -2011, -2013, -2014, -2015, -2016, -2018, -2019];

export function mapBinanceError(
  code: number,
  msg: string,
  httpStatus?: number
): BinanceError {
  if (VALIDATION_CODES.includes(code)) {
    return new BinanceValidationError(code, msg);
  }
  if (AUTH_CODES.includes(code)) {
    return new BinanceAuthError(code, msg);
  }
  if (httpStatus === 429 || httpStatus === 418) {
    return new BinanceRateLimitError(code, msg, 60_000);
  }
  if (httpStatus && httpStatus >= 500) {
    return new BinanceServerError(code, msg, httpStatus);
  }
  return new BinanceError(code, msg, httpStatus);
}
