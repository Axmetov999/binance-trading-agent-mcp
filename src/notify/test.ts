import { sendMessage } from "./telegram.js";

async function test() {
  const text = `🧪 <b>Test Notification</b>\n\nTelegram notifications are working!\nTime: ${new Date().toISOString()}`;
  console.log("Sending test message to Telegram...");
  await sendMessage(text);
  console.log("Done.");
}

test().catch(console.error);
