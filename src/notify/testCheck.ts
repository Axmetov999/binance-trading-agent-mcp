import { handleCheckStandalone } from "./bot.js";

async function test() {
  console.log("Testing /check command (standalone)...");
  const ticker = process.argv[2];
  await handleCheckStandalone(ticker);
  console.log("Done.");
}

test().catch(console.error);
