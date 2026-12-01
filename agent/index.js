import "dotenv/config";
import OpenAI from "openai";
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";

// This is "the Engineer's Agent" box from the architecture diagram: an
// ordinary OpenAI SDK client, pointed at the gateway instead of OpenAI
// directly. It never holds — and never could reveal — a real provider
// token, only the URL + secret issued to it from poc-web.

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

const client = new OpenAI({ baseURL, apiKey });

const history = [{ role: "system", content: "You are a helpful assistant." }];

console.log(`Talking through the gateway at ${baseURL}`);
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
      const completion = await client.chat.completions.create({
        model,
        messages: history,
        // The gateway buffers full responses today — streaming isn't
        // passed through yet, so this stays off.
        stream: false,
      });
      const reply = completion.choices[0]?.message?.content ?? "(empty response)";
      console.log(`agent> ${reply}\n`);
      history.push({ role: "assistant", content: reply });
    } catch (err) {
      console.error(`Request through the gateway failed: ${err.message ?? err}\n`);
    }
  }
} finally {
  rl.close();
}
