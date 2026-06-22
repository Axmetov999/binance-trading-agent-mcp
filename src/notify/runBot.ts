import dotenv from "dotenv";
dotenv.config();
import { runBot } from "./bot.js";
runBot().catch(console.error);
