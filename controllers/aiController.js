
import OpenAI from "openai";

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

export const chatWithAI = async (req, res) => {
  try {
    const { message } = req.body;

    if (
      typeof message !== "string" ||
      !message.trim() ||
      message.length > 1000
    ) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid message.",
      });
    }

    const response = await openai.responses.create({
      model: process.env.OPENAI_MODEL || "gpt-5.4-mini",

      instructions: `
        You are OdiKart's friendly shopping assistant.

        Help customers with shopping questions.
        Be friendly, concise and helpful.

        Never invent product prices,
        discounts or stock availability.
      `,

      input: message.trim(),
      max_output_tokens: 300,
    });

    return res.status(200).json({
      success: true,
      reply: response.output_text,
    });

} catch (error) {
  console.error("========== OdiKart AI ERROR ==========");
  console.error("Status:", error.status);
  console.error("Code:", error.code);
  console.error("Type:", error.type);
  console.error("Message:", error.message);
  console.error("======================================");

  return res.status(500).json({
    success: false,
    message: "AI assistant is temporarily unavailable.",
    error: error.message,
  });
}
};
