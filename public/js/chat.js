/* Markdown rendering, streaming requests, voice helpers. */

const RTL_RE = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0780-\u07BF\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

export function isRTL(text) {
  return RTL_RE.test(text || "");
}

export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderMarkdown(text) {
  const source = String(text || "");
  const marked = window.marked;
  const DOMPurify = window.DOMPurify;
  if (!marked || !DOMPurify) {
    return `<p>${escapeHtml(source).replace(/\n/g, "<br>")}</p>`;
  }
  let html;
  try {
    html = marked.parse(source, { gfm: true, breaks: true });
  } catch {
    return `<p>${escapeHtml(source).replace(/\n/g, "<br>")}</p>`;
  }
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ["target", "rel"],
    FORBID_TAGS: ["style", "form", "input", "iframe"],
    FORBID_ATTR: ["style", "onerror", "onload"],
  });
}

/** Add copy buttons and syntax highlighting to rendered code blocks. */
export function decorateContent(container) {
  container.querySelectorAll("a[href]").forEach((link) => {
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  });

  container.querySelectorAll("pre").forEach((pre) => {
    if (pre.closest(".code-block")) return;
    const code = pre.querySelector("code");
    const wrap = document.createElement("div");
    wrap.className = "code-block";

    const head = document.createElement("div");
    head.className = "code-head";

    const label = document.createElement("span");
    let language = "code";
    if (code) {
      const match = /language-([\w+#-]+)/.exec(code.className || "");
      if (match) language = match[1];
    }
    label.textContent = language;

    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "copy-code";
    copy.textContent = "Copy";

    head.append(label, copy);
    pre.replaceWith(wrap);
    wrap.append(head, pre);

    if (code && window.hljs) {
      try {
        window.hljs.highlightElement(code);
      } catch {
        /* keep the plain code */
      }
    }

    copy.addEventListener("click", async () => {
      const text = code ? code.innerText : pre.innerText;
      const ok = await copyText(text);
      copy.textContent = ok ? "Copied" : "Copy failed";
      setTimeout(() => {
        copy.textContent = "Copy";
      }, 1600);
    });
  });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/* ------------------------------------------------------------------ */
/* Streaming request                                                   */
/* ------------------------------------------------------------------ */

export class ChatError extends Error {
  constructor(message, { code = "unknown", retry = true, partial = "" } = {}) {
    super(message);
    this.name = "ChatError";
    this.code = code;
    this.retry = retry;
    this.partial = partial;
  }
}

/**
 * Ask the server for a streamed reply.
 * @param {{messages: Array, attachments: Array, mode: string, signal: AbortSignal,
 *          onDelta: (text: string) => void, onFirstToken?: () => void}} options
 * @returns {Promise<{text: string, model: string}>}
 */
export async function streamChat({ messages, attachments, mode, signal, onDelta, onFirstToken }) {
  let response;
  try {
    response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages, attachments, mode }),
      signal,
    });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new ChatError("Nutrion could not reach the server. Check your internet, then press Retry.", {
      code: "network",
      retry: true,
    });
  }

  if (!response.ok) {
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    throw new ChatError(data?.message || "Nutrion could not answer. Press Retry.", {
      code: data?.code || "http",
      retry: data?.retry !== false,
    });
  }

  if (!response.body) {
    throw new ChatError("This browser cannot stream the answer. Try a different browser.", {
      code: "no_stream",
      retry: false,
    });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let model = "";
  let failure = null;
  let firstToken = false;

  const handle = (chunk) => {
    const lines = chunk.split("\n");
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw) continue;
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        continue;
      }
      if (payload.type === "delta" && typeof payload.text === "string") {
        if (!firstToken) {
          firstToken = true;
          if (onFirstToken) onFirstToken();
        }
        text += payload.text;
        onDelta(payload.text);
      } else if (payload.type === "error") {
        failure = payload;
      } else if (payload.type === "done") {
        model = payload.model || model;
      }
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf("\n\n");
      while (index !== -1) {
        handle(buffer.slice(0, index));
        buffer = buffer.slice(index + 2);
        index = buffer.indexOf("\n\n");
      }
    }
    if (buffer.trim()) handle(buffer);
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new ChatError(
      text
        ? "The connection dropped. The answer above is not complete."
        : "Nutrion lost the connection. Check your internet, then press Retry.",
      { code: "network", retry: true, partial: text },
    );
  }

  if (failure) {
    throw new ChatError(failure.message || "Nutrion could not finish the answer. Press Retry.", {
      code: failure.code || "unknown",
      retry: failure.retry !== false,
      partial: failure.partial ? text : "",
    });
  }

  return { text, model };
}

/* ------------------------------------------------------------------ */
/* Speech                                                             */
/* ------------------------------------------------------------------ */

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

export const canDictate = Boolean(SpeechRecognition);
export const canSpeak = "speechSynthesis" in window;

let recognition = null;

export function startDictation({ lang, onResult, onEnd, onError }) {
  if (!SpeechRecognition) return null;
  stopDictation();
  const instance = new SpeechRecognition();
  instance.lang = lang || navigator.language || "en-US";
  instance.interimResults = true;
  instance.continuous = false;
  instance.maxAlternatives = 1;

  instance.onresult = (event) => {
    let finalText = "";
    let interim = "";
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      if (result.isFinal) finalText += result[0].transcript;
      else interim += result[0].transcript;
    }
    onResult({ finalText, interim });
  };
  instance.onerror = (event) => {
    if (onError) onError(event.error);
  };
  instance.onend = () => {
    recognition = null;
    if (onEnd) onEnd();
  };

  recognition = instance;
  try {
    instance.start();
  } catch {
    recognition = null;
    if (onError) onError("start_failed");
    return null;
  }
  return instance;
}

export function stopDictation() {
  if (!recognition) return;
  try {
    recognition.stop();
  } catch {
    /* ignore */
  }
  recognition = null;
}

export function isDictating() {
  return Boolean(recognition);
}

let speakingButton = null;

export function speak(text, button) {
  if (!canSpeak) return false;
  window.speechSynthesis.cancel();
  const clean = String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_>#~|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 6000);
  if (!clean) return false;

  const utterance = new SpeechSynthesisUtterance(clean);
  const arabic = isRTL(clean);
  utterance.lang = arabic ? "ar-SA" : navigator.language || "en-US";
  utterance.rate = 1;
  utterance.pitch = 1;

  const reset = () => {
    if (speakingButton === button) speakingButton = null;
    if (button) {
      button.classList.remove("is-speaking");
      button.setAttribute("aria-pressed", "false");
      const label = button.querySelector("span");
      if (label) label.textContent = "Read";
    }
  };

  utterance.onend = reset;
  utterance.onerror = reset;
  speakingButton = button;
  if (button) {
    button.classList.add("is-speaking");
    button.setAttribute("aria-pressed", "true");
    const label = button.querySelector("span");
    if (label) label.textContent = "Stop";
  }
  window.speechSynthesis.speak(utterance);
  return true;
}

export function stopSpeaking() {
  if (!canSpeak) return;
  window.speechSynthesis.cancel();
  if (speakingButton) {
    speakingButton.classList.remove("is-speaking");
    speakingButton.setAttribute("aria-pressed", "false");
    const label = speakingButton.querySelector("span");
    if (label) label.textContent = "Read";
    speakingButton = null;
  }
}

export function isSpeaking() {
  return canSpeak && window.speechSynthesis.speaking;
}
