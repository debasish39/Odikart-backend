
import "dotenv/config";
import OpenAI from "openai";
import dotenv from "dotenv";

dotenv.config({ override: true });

const key = process.env.OPENAI_API_KEY?.trim();

console.log({
  loaded: Boolean(key),
  startsWithSk: key?.startsWith("sk-"),
  endsWithPlaceholder: key?.endsWith("_key"),
  containsPlaceholder: /your_|actual_|secret_key/i.test(key || ""),
  length: key?.length,
});
const apiKey = process.env.OPENAI_API_KEY?.trim();

if (!apiKey) {
  console.log("API key not found");
  process.exit(1);
}

const openai = new OpenAI({ apiKey });

try {
  await openai.models.list();
  console.log("SUCCESS: OpenAI authentication works!");
} catch (error) {
  console.log("Authentication test failed:", {
    status: error.status,
    message: error.message,
  });
}
