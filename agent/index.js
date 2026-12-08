import "dotenv/config";
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { chat, detectProvider } from "./providers.js";

// This is "the Engineer's Agent" box from the architecture diagram: a
// client pointed at the gateway instead of the real provider directly.
// It never holds — and never could reveal — a real provider token, only
// the URL + secret issued to it from poc-web. The wire format (OpenAI's
// SDK, or a plain Gemini-shaped request) is picked automatically based
// on which kind of credential the issued URL belongs to — see
// providers.js.

const baseURL = process.env.GATEWAY_BASE_URL;
const apiKey = process.env.GATEWAY_SECRET;
const model = process.env.GATEWAY_MODEL ?? "gpt-4o-mini";

if (!baseURL || !apiKey || baseURL.includes("REPLACE_WITH")) {
  console.error(
    "Set GATEWAY_BASE_URL and GATEWAY_SECRET in agent/.env first.\n" +
      "Get them from poc-web: Access Keys > issue a key for an OpenAI credential, " +
      "then copy the one-time Base URL and Secret shown there."
  );
  process.exit(1);
}

const history = [{ role: "system", content: "You are a helpful assistant." }];

console.log(`Talking through the gateway at ${baseURL} (provider: ${detectProvider(baseURL)})`);
console.log("Type a message, or 'exit' to quit.\n");

const rl = readline.createInterface({ input: stdin, output: stdout });

try {
  while (true) {
    let userInput;
    try {
      userInput = (await rl.question("you> ")).trim();
    } catch {
      break; // stdin closed (Ctrl+D, or piped input ran out) — exit cleanly
    }
    if (!userInput) continue;
    if (userInput.toLowerCase() === "exit") break;

    history.push({ role: "user", content: userInput });

    try {
      const reply = await chat({ baseURL, apiKey, model, messages: history });
      console.log(`agent> ${reply}\n`);
      history.push({ role: "assistant", content: reply });
    } catch (err) {
      console.error(`Request through the gateway failed: ${err.message ?? err}\n`);
    }
  }
} finally {
  rl.close();
}
