import { Router } from "express";
import { requireCustomer } from "../middleware/auth.js";
import { chatWithAssistant } from "../services/aiService.js";
import { ApiError, asyncHandler } from "../utils/http.js";

const router = Router();

router.post(
  "/chat",
  requireCustomer,
  asyncHandler(async (req, res) => {
    const messages = req.body?.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new ApiError(400, "Please include at least one message.");
    }
    if (messages.length > 20) throw new ApiError(400, "Too many messages in one request.");
    const totalLength = messages.reduce((sum, m) => sum + (typeof m?.content === "string" ? m.content.length : 0), 0);
    if (totalLength > 12000) throw new ApiError(400, "Conversation is too long. Please start a new chat.");
    const result = await chatWithAssistant(messages);
    res.json(result);
  })
);

export default router;
