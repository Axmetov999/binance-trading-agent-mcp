import { config } from "dotenv";
import { z } from "zod";

config();

const EnvSchema = z.object({
  BINANCE_API_KEY: z.string().default(""),
  BINANCE_API_SECRET: z.string().default(""),
  BINANCE_BASE_URL: z
    .string()
    .url()
    .default("https://testnet.binance.vision"),
  RECV_WINDOW_MS: z.coerce.number().int().positive().default(5000),
  REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((i) => `${i.path.join(".")}: ${i.message}`)
    .join("; ");
  throw new Error(`Invalid configuration: ${issues}`);
}

export const configEnv = {
  apiKey: parsed.data.BINANCE_API_KEY,
  apiSecret: parsed.data.BINANCE_API_SECRET,
  baseUrl: parsed.data.BINANCE_BASE_URL,
  recvWindowMs: parsed.data.RECV_WINDOW_MS,
  requestTimeoutMs: parsed.data.REQUEST_TIMEOUT_MS,
  logLevel: parsed.data.LOG_LEVEL,
} as const;
