import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { GoogleGenAI } from "@google/genai";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */

const PORT = Number(process.env.PORT) || 3000;
const API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const MODEL = (process.env.GEMINI_MODEL || "gemini-3.8-flash").trim();
const FALLBACK_MODEL = (process.env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite").trim();
// Thinking level: low is much faster for chat. Use medium/high for hard work.
const THINKING_LEVEL = (process.env.GEMINI_THINKING_LEVEL || "low").trim();
function envNumber(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

const RATE_LIMIT_PER_MINUTE = Math.max(1, envNumber("RATE_LIMIT_PER_MINUTE", 10));
const PER_VISITOR_DAILY_LIMIT = envNumber("PER_VISITOR_DAILY_LIMIT", 40);
const SITE_DAILY_LIMIT = envNumber("SITE_DAILY_LIMIT", 600);

const NUTRION_SYSTEM_INSTRUCTION =
  "You are Nutrion, a helpful, clear and friendly AI assistant. Reply in the user's language, including Arabic, Darija, French and English. Be accurate and say when you are unsure. Give the answer first, then details if useful. Use Markdown, lists and code blocks when they help.";

const MODES = {
  balanced: {
    label: "Balanced",
    temperature: 0.7,
    thinking: THINKING_LEVEL,
    addendum: "Keep answers balanced: complete but not long.",
  },
  creative: {
    label: "Creative",
    temperature: 1.1,
    thinking: THINKING_LEVEL,
    addendum:
      "Be more creative and expressive. Use vivid language and fresh ideas, but stay accurate and clear.",
  },
  precise: {
    label: "Precise",
    temperature: 0.2,
    thinking: THINKING_LEVEL,
    addendum:
      "Be precise and direct. Use short answers, exact facts and no filler. When facts are uncertain, say so.",
  },
  code: {
    label: "Code Helper",
    temperature: 0.35,
    thinking: THINKING_LEVEL === "minimal" ? "low" : THINKING_LEVEL,
    addendum:
      "Act as an expert software engineer. Give working code, explain decisions briefly, and point out edge cases and security risks. Use fenced code blocks with a language tag.",
  },
};

const MAX_MESSAGES = 20;
const MAX_MESSAGE_CHARS = 8000;
const MAX_ATTACHMENTS = 3;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_FILE_BYTES = 20 * 1024 * 1024;
const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
]);

if (!API_KEY) {
  console.error(
    "[Nutrion] GEMINI_API_KEY is missing. Copy .env.example to .env and add your key from https://aistudio.google.com/apikey",
  );
}

/* ------------------------------------------------------------------ */
/* App                                                                 */
/* ------------------------------------------------------------------ */

const app = express();

// Render and most hosts put the real visitor IP in X-Forwarded-For.
// Trust exactly one proxy hop so req.ip is the visitor, not the proxy.
app.set("trust proxy", 1);
app.disable("x-powered-by");

app.use(express.json({ limit: "32mb" }));

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  next();
});

app.use(
  express.static(path.join(__dirname, "public"), {
    extensions: ["html"],
    maxAge: process.env.NODE_ENV === "production" ? "1h" : 0,
  }),
);

/* ------------------------------------------------------------------ */
/* Quota protection (in memory, resets every day at 00:00 UTC)          */
/* ------------------------------------------------------------------ */

const stats = {
  day: todayKey(),
  siteCount: 0,
  visitors: new Map(),
};

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

function rollDay() {
  const key = todayKey();
  if (stats.day !== key) {
    stats.day = key;
    stats.siteCount = 0;
    stats.visitors.clear();
    modelSkip.clear();
  }
}

function visitorCount(ip) {
  return stats.visitors.get(ip) || 0;
}

function busyMessage() {
  return "Nutrion is busy right now. Please try again later.";
}

/* ------------------------------------------------------------------ */
/* Rate limiting                                                       */
/* ------------------------------------------------------------------ */

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: RATE_LIMIT_PER_MINUTE,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  // The default key generator uses req.ip and handles IPv6 safely.
  handler: (req, res) => {
    res.status(429).json({
      type: "error",
      code: "rate_limited",
      message:
        "You are sending messages too fast. Wait a few seconds, then try again.",
      retryAfter: 10,
    });
  },
});

/* ------------------------------------------------------------------ */
/* Gemini client                                                       */
/* ------------------------------------------------------------------ */

const ai = API_KEY
  ? new GoogleGenAI({
      apiKey: API_KEY,
      httpOptions: {
        // The SDK retries 429/5xx up to 5 times by default, which can add a minute
        // of waiting before Nutrion can use the backup model. Nutrion retries itself.
        retryOptions: { attempts: 1 },
      },
    })
  : null;

/* A model that runs out of quota is skipped, so the next answer is fast. */
const modelSkip = new Map(); // model -> { until: number, daily: boolean }

function retryInMs(text) {
  const match = /retry in (?:([\d.]+)h)?(?:([\d.]+)m)?(?:([\d.]+)s)?/.exec(text);
  if (!match) return 60000;
  const [, h, m, s] = match;
  const ms =
    (Number(h || 0) * 3600 + Number(m || 0) * 60 + Number(s || 0)) * 1000;
  if (!ms) return 60000;
  return Math.min(Math.max(ms, 30000), 12 * 60 * 60 * 1000);
}

function skipModel(model, error) {
  const status = statusOf(error);
  const text = textOf(error);
  if (status === 404) {
    // The model does not exist for this key: never try it again today.
    modelSkip.set(model, { until: Date.now() + 24 * 60 * 60 * 1000, daily: true });
    return;
  }
  if (status === 429 || text.includes("resource_exhausted") || text.includes("quota")) {
    const daily = text.includes("per day") || text.includes("daily");
    modelSkip.set(model, {
      until: daily ? Date.now() + 60 * 60 * 1000 : Date.now() + retryInMs(text),
      daily,
    });
    console.log(`[Nutrion] ${model} skipped for ${daily ? "an hour" : "a moment"} (quota)`);
  }
}

function modelOnSkip(model) {
  const entry = modelSkip.get(model);
  if (!entry) return false;
  if (entry.until > Date.now()) return true;
  modelSkip.delete(model);
  return false;
}

function usableModels() {
  const all = FALLBACK_MODEL && FALLBACK_MODEL !== MODEL ? [MODEL, FALLBACK_MODEL] : [MODEL];
  return all.filter((model) => !modelOnSkip(model));
}

function buildSystemInstruction(mode) {
  const preset = MODES[mode] || MODES.balanced;
  return `${NUTRION_SYSTEM_INSTRUCTION}\n\nCurrent mode: ${preset.label}. ${preset.addendum}`;
}

/** Convert client messages + attachments into Interactions API steps. */
function buildInput(messages, attachments) {
  const input = [];
  const history = messages.slice(0, -1);
  const last = messages[messages.length - 1];

  for (const message of history) {
    if (message.role === "assistant") {
      input.push({
        type: "model_output",
        content: [{ type: "text", text: message.text }],
      });
    } else {
      input.push({
        type: "user_input",
        content: [{ type: "text", text: message.text }],
      });
    }
  }

  const content = [];
  if (last.text) content.push({ type: "text", text: last.text });
  for (const file of attachments) {
    content.push({
      type: file.mimeType === "application/pdf" ? "document" : "image",
      mime_type: file.mimeType,
      data: file.data,
    });
  }
  if (content.length === 0) content.push({ type: "text", text: "Describe this." });
  input.push({ type: "user_input", content });
  return input;
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

function validateChatBody(body) {
  if (!body || typeof body !== "object") {
    return { error: "The request is not valid." };
  }
  const { messages, mode } = body;
  let { attachments } = body;

  if (!Array.isArray(messages) || messages.length === 0) {
    return { error: "There is no message to send." };
  }
  if (messages.length > MAX_MESSAGES) {
    return { error: "This chat is too long. Start a new chat." };
  }

  const clean = [];
  for (const message of messages) {
    if (!message || typeof message !== "object") {
      return { error: "A message is not valid." };
    }
    if (message.role !== "user" && message.role !== "assistant") {
      return { error: "A message role is not valid." };
    }
    const text = typeof message.text === "string" ? message.text : "";
    if (text.length > MAX_MESSAGE_CHARS) {
      return { error: `A message is too long. Keep it under ${MAX_MESSAGE_CHARS} characters.` };
    }
    if (!text.trim() && message.role === "user" && message !== messages[messages.length - 1]) {
      return { error: "A message is empty." };
    }
    clean.push({ role: message.role, text });
  }

  if (clean[clean.length - 1].role !== "user") {
    return { error: "The last message must come from you." };
  }

  if (attachments === undefined || attachments === null) attachments = [];
  if (!Array.isArray(attachments)) {
    return { error: "The files are not valid." };
  }
  if (attachments.length > MAX_ATTACHMENTS) {
    return { error: `Attach up to ${MAX_ATTACHMENTS} files.` };
  }

  const files = [];
  let totalBytes = 0;
  for (const file of attachments) {
    if (!file || typeof file !== "object") {
      return { error: "A file is not valid." };
    }
    const mimeType = typeof file.mimeType === "string" ? file.mimeType : "";
    if (!ALLOWED_MIME.has(mimeType)) {
      return { error: "Use only images (JPG, PNG, WebP, GIF) or PDF files." };
    }
    if (typeof file.data !== "string" || !file.data) {
      return { error: "A file has no data." };
    }
    if (!/^[A-Za-z0-9+/=\r\n]+$/.test(file.data)) {
      return { error: "A file is not valid base64 data." };
    }
    const size = Math.floor((file.data.replace(/[\r\n]/g, "").length * 3) / 4);
    if (size > MAX_FILE_BYTES) {
      return { error: "Each file must be 10 MB or smaller." };
    }
    totalBytes += size;
    if (totalBytes > MAX_TOTAL_FILE_BYTES) {
      return { error: "The files together are too large. Keep them under 20 MB." };
    }
    files.push({
      mimeType,
      data: file.data.replace(/[\r\n]/g, ""),
      name: typeof file.name === "string" ? file.name.slice(0, 120) : "file",
    });
  }

  const safeMode = typeof mode === "string" && MODES[mode] ? mode : "balanced";
  return { messages: clean, attachments: files, mode: safeMode };
}

/* ------------------------------------------------------------------ */
/* Error mapping                                                       */
/* ------------------------------------------------------------------ */

function statusOf(error) {
  return (
    error?.status ??
    error?.statusCode ??
    error?.error?.code ??
    error?.response?.status ??
    null
  );
}

function textOf(error) {
  // The SDK puts the real API message in `body`, and a short text in `message`.
  const parts = [error?.message, error?.error?.message, error?.details, error?.body, error?.cause?.message];
  return parts
    .filter((part) => typeof part === "string")
    .join(" ")
    .toLowerCase();
}

function mapError(error) {
  const status = statusOf(error);
  const text = textOf(error);

  if (!API_KEY) {
    return {
      code: "no_key",
      retry: false,
      message:
        "Nutrion has no API key yet. The site owner must add GEMINI_API_KEY on the server.",
    };
  }
  if (
    status === 401 ||
    status === 403 ||
    text.includes("api key not valid") ||
    text.includes("api_key_invalid") ||
    text.includes("api key expired") ||
    text.includes("unauthorized") ||
    text.includes("permission denied")
  ) {
    return {
      code: "bad_key",
      retry: false,
      message:
        "Nutrion cannot reach the AI service. The server API key is missing or not valid.",
    };
  }
  if (status === 429 || text.includes("resource_exhausted") || text.includes("rate limit")) {
    return {
      code: "rate_limited",
      retry: true,
      message:
        "Nutrion is very busy right now. Wait about 20 seconds, then press Retry.",
    };
  }
  if (text.includes("safety") || text.includes("blocked") || text.includes("prohibited")) {
    return {
      code: "blocked",
      retry: true,
      message:
        "The answer was blocked by the safety filter. Try to ask in a different way.",
    };
  }
  if (status === 404 || text.includes("not found") || text.includes("not supported")) {
    return {
      code: "model_unavailable",
      retry: true,
      message:
        "The chosen AI model is not available now. Nutrion tried the backup model too. Press Retry in a moment.",
    };
  }
  if (status === 503 || status === 500 || text.includes("overloaded") || text.includes("unavailable")) {
    return {
      code: "unavailable",
      retry: true,
      message: "The AI service is busy right now. Press Retry in a moment.",
    };
  }
  if (
    text.includes("network") ||
    text.includes("fetch failed") ||
    text.includes("econnreset") ||
    text.includes("etimedout") ||
    text.includes("enotfound")
  ) {
    return {
      code: "network",
      retry: true,
      message: "Nutrion lost the network connection. Check your internet, then press Retry.",
    };
  }
  console.error("[Nutrion] Unhandled AI error:", error);
  return {
    code: "unknown",
    retry: true,
    message: "Something went wrong while Nutrion was answering. Press Retry.",
  };
}

function shouldUseFallback(error) {
  const status = statusOf(error);
  const text = textOf(error);
  return (
    status === 404 ||
    status === 503 ||
    text.includes("not found") ||
    text.includes("not supported") ||
    text.includes("unsupported") ||
    text.includes("model")
  );
}

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

app.get("/health", (req, res) => {
  rollDay();
  res.json({
    status: "ok",
    model: MODEL,
    fallback: FALLBACK_MODEL,
    keyConfigured: Boolean(API_KEY),
    today: stats.day,
    messagesToday: stats.siteCount,
    siteDailyLimit: SITE_DAILY_LIMIT,
  });
});

app.get("/api/limits", (req, res) => {
  rollDay();
  res.json({
    perVisitorDailyLimit: PER_VISITOR_DAILY_LIMIT,
    usedToday: visitorCount(req.ip),
    siteBusy: stats.siteCount >= SITE_DAILY_LIMIT,
  });
});

app.post("/api/chat", chatLimiter, async (req, res) => {
  rollDay();

  const valid = validateChatBody(req.body);
  if (valid.error) {
    res.status(400).json({ type: "error", code: "invalid", message: valid.error, retry: false });
    return;
  }

  if (!API_KEY) {
    res.status(503).json({
      type: "error",
      code: "no_key",
      retry: false,
      message:
        "Nutrion has no API key yet. The site owner must add GEMINI_API_KEY on the server.",
    });
    return;
  }

  // Site-wide daily cap protects the free quota.
  if (stats.siteCount >= SITE_DAILY_LIMIT) {
    res.status(503).json({
      type: "error",
      code: "site_busy",
      retry: true,
      message: busyMessage(),
    });
    return;
  }

  // Per-visitor daily cap.
  const ip = req.ip;
  if (visitorCount(ip) >= PER_VISITOR_DAILY_LIMIT) {
    res.status(429).json({
      type: "error",
      code: "visitor_limit",
      retry: false,
      message: `You reached your daily limit of ${PER_VISITOR_DAILY_LIMIT} messages. Come back tomorrow.`,
    });
    return;
  }

  // If every model is out of quota, say so at once instead of waiting.
  const models = usableModels();
  if (!models.length) {
    res.status(503).json({
      type: "error",
      code: "rate_limited",
      retry: true,
      message: "Nutrion is very busy right now. Wait about a minute, then press Retry.",
    });
    return;
  }

  stats.siteCount += 1;
  stats.visitors.set(ip, visitorCount(ip) + 1);

  const { messages, attachments, mode } = valid;
  const preset = MODES[mode];
  const input = buildInput(messages, attachments);

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  let closed = false;
  res.on("close", () => {
    closed = true;
  });

  const send = (payload) => {
    if (closed || res.writableEnded) return false;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
    return true;
  };

  let answer = "";
  let lastError = null;
  let finished = false;

  for (let i = 0; i < models.length; i += 1) {
    const model = models[i];
    let producedText = false;

    try {
      const stream = await ai.interactions.create({
        model,
        input,
        system_instruction: buildSystemInstruction(mode),
        generation_config: {
          temperature: preset.temperature,
          thinking_level: preset.thinking,
        },
        store: false,
        stream: true,
      });

      for await (const event of stream) {
        if (closed) break;
        if (event?.event_type === "step.delta" && event.delta && typeof event.delta.text === "string") {
          producedText = true;
          answer += event.delta.text;
          send({ type: "delta", text: event.delta.text });
        }
        if (event?.event_type === "interaction.failed") {
          lastError = new Error(event?.error?.message || "Interaction failed");
          lastError.status = event?.error?.status;
          lastError.body = event?.error?.message || "";
          break;
        }
      }

      if (lastError && !producedText) throw lastError;
      if (lastError && producedText) {
        // Partial answer: keep it and report the cut.
        send({ type: "error", ...mapError(lastError), partial: true, model });
        finished = true;
        break;
      }

      if (!producedText) {
        send({
          type: "error",
          code: "blocked",
          retry: true,
          message:
            "The answer was blocked by the safety filter. Try to ask in a different way.",
          model,
        });
        finished = true;
        break;
      }

      send({ type: "done", model });
      finished = true;
      break;
    } catch (error) {
      lastError = error;
      skipModel(model, error);
      // Try the fallback model only when the first one failed before any text.
      if (!producedText && i < models.length - 1 && shouldUseFallback(error)) {
        continue;
      }
      if (producedText) {
        send({ type: "error", ...mapError(error), partial: true, model });
      } else {
        send({ type: "error", ...mapError(error), model });
      }
      finished = true;
      break;
    }
  }

  if (!finished) {
    send({
      type: "error",
      code: "unknown",
      retry: true,
      message: "Something went wrong while Nutrion was answering. Press Retry.",
    });
  }

  if (!closed && !res.writableEnded) res.end();
});

app.use("/api", (req, res) => {
  res.status(404).json({ type: "error", code: "not_found", message: "This endpoint does not exist." });
});

app.use((req, res) => {
  res.status(404).sendFile(path.join(__dirname, "public", "index.html"));
});

app.use((error, req, res, next) => {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (error?.type === "entity.too.large") {
    res.status(413).json({
      type: "error",
      code: "too_large",
      message: "This request is too large. Use smaller files.",
    });
    return;
  }
  if (error instanceof SyntaxError) {
    res.status(400).json({ type: "error", code: "invalid", message: "The request is not valid JSON." });
    return;
  }
  console.error("[Nutrion] Server error:", error);
  res.status(500).json({ type: "error", code: "server", message: "Server error. Try again." });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`[Nutrion] Listening on port ${PORT}`);
  console.log(`[Nutrion] Model: ${MODEL} (fallback: ${FALLBACK_MODEL})`);
  console.log(`[Nutrion] Thinking level: ${THINKING_LEVEL}`);
  console.log(`[Nutrion] API key configured: ${API_KEY ? "yes" : "no"}`);
});
