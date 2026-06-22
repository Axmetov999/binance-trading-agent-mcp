import { config } from "dotenv";
import { z } from "zod";

config();

const EnvSchema = z.object({
  BINANCE_ENV: z.enum(["testnet", "mainnet"]).default("testnet"),
  BINANCE_SPOT_API_KEY: z.string().default(""),
  BINANCE_SPOT_API_SECRET: z.string().default(""),
  BINANCE_FUTURES_API_KEY: z.string().default(""),
  BINANCE_FUTURES_API_SECRET: z.string().default(""),
});

const env = EnvSchema.parse(process.env);

export const configEnv = {
  mode: env.BINANCE_ENV as "testnet" | "mainnet",
  spot: {
    baseUrl:
      env.BINANCE_ENV === "testnet"
        ? "https://testnet.binance.vision"
        : "https://api.binance.com",
    apiKey: env.BINANCE_SPOT_API_KEY,
    apiSecret: env.BINANCE_SPOT_API_SECRET,
  },
  futures: {
    baseUrl:
      env.BINANCE_ENV === "testnet"
        ? "https://demo-fapi.binance.com"
        : "https://fapi.binance.com",
    apiKey: env.BINANCE_FUTURES_API_KEY,
    apiSecret: env.BINANCE_FUTURES_API_SECRET,
  },
} as const;
