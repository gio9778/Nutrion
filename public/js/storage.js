/* Local chat history with a full-storage fallback. */

const CHATS_KEY = "nutrion.chats.v1";
const PREFS_KEY = "nutrion.prefs.v1";

export function uid() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

export function makeChat() {
  const now = Date.now();
  return {
    id: uid(),
    title: "New chat",
    pinned: false,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
}

export function titleFrom(text) {
  const clean = String(text || "")
    .replace(/\s+/g, " ")
    .replace(/^[#>*\-\s]+/, "")
    .trim();
  if (!clean) return "New chat";
  return clean.length > 46 ? `${clean.slice(0, 46).trimEnd()}…` : clean;
}

export function loadChats() {
  try {
    const raw = localStorage.getItem(CHATS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((chat) => chat && typeof chat === "object" && Array.isArray(chat.messages))
      .map((chat) => ({
        id: typeof chat.id === "string" ? chat.id : uid(),
        title: typeof chat.title === "string" ? chat.title : "New chat",
        pinned: Boolean(chat.pinned),
        createdAt: Number(chat.createdAt) || Date.now(),
        updatedAt: Number(chat.updatedAt) || Date.now(),
        messages: chat.messages
          .filter((m) => m && (m.role === "user" || m.role === "assistant"))
          .map((m) => ({
            id: typeof m.id === "string" ? m.id : uid(),
            role: m.role,
            text: typeof m.text === "string" ? m.text : "",
            mode: typeof m.mode === "string" ? m.mode : "balanced",
            createdAt: Number(m.createdAt) || Date.now(),
            stopped: Boolean(m.stopped),
            error: m.error && typeof m.error === "object" ? m.error : null,
            attachments: Array.isArray(m.attachments)
              ? m.attachments
                  .filter((a) => a && typeof a.mimeType === "string")
                  .map((a) => ({
                    name: typeof a.name === "string" ? a.name : "file",
                    mimeType: a.mimeType,
                    size: Number(a.size) || 0,
                    data: typeof a.data === "string" ? a.data : "",
                  }))
              : [],
          })),
      }));
  } catch (error) {
    console.warn("[Nutrion] Could not read local history:", error);
    return [];
  }
}

function isQuotaError(error) {
  return (
    error &&
    (error.name === "QuotaExceededError" ||
      error.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      error.code === 22 ||
      error.code === 1014)
  );
}

function withData(chats, keepDataFor) {
  return chats.map((chat) => ({
    ...chat,
    messages: chat.messages.map((message) => ({
      ...message,
      attachments: (message.attachments || []).map((file) =>
        file.data && !keepDataFor(chat, message) ? { ...file, data: "" } : file,
      ),
    })),
  }));
}

/**
 * Save the chats. If localStorage is full, drop file data first,
 * then the oldest chats that are not pinned (or open).
 */
export function saveChats(chats, activeId) {
  const write = (payload) => {
    localStorage.setItem(CHATS_KEY, JSON.stringify(payload));
  };

  try {
    write(chats);
    return { ok: true, pruned: false, reason: null };
  } catch (error) {
    if (!isQuotaError(error)) {
      console.warn("[Nutrion] Could not save history:", error);
      return { ok: false, pruned: false, reason: "blocked" };
    }
  }

  // Step 1: keep image data only in the newest messages of the open chat.
  const trimmed = withData(chats, (chat, message) => {
    if (chat.id !== activeId) return false;
    const index = chat.messages.indexOf(message);
    return index >= chat.messages.length - 2;
  });
  try {
    write(trimmed);
    return { ok: true, pruned: true, reason: "previews" };
  } catch (error) {
    if (!isQuotaError(error)) return { ok: false, pruned: false, reason: "blocked" };
  }

  // Step 2: drop every stored file.
  const noFiles = withData(chats, () => false);
  try {
    write(noFiles);
    return { ok: true, pruned: true, reason: "files" };
  } catch (error) {
    if (!isQuotaError(error)) return { ok: false, pruned: false, reason: "blocked" };
  }

  // Step 3: remove the oldest chats that are neither pinned nor open.
  const reduced = [...noFiles];
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const victim = reduced
      .filter((chat) => chat.id !== activeId && !chat.pinned && chat.messages.length > 0)
      .sort((a, b) => a.updatedAt - b.updatedAt)[0];
    if (!victim) break;
    reduced.splice(reduced.indexOf(victim), 1);
    try {
      write(reduced);
      return { ok: true, pruned: true, reason: "old-chats" };
    } catch (error) {
      if (!isQuotaError(error)) return { ok: false, pruned: false, reason: "blocked" };
    }
  }

  return { ok: false, pruned: false, reason: "full" };
}

export function loadPrefs() {
  const fallback = { mode: "balanced", activeId: null };
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return {
      mode: typeof parsed.mode === "string" ? parsed.mode : fallback.mode,
      activeId: typeof parsed.activeId === "string" ? parsed.activeId : null,
    };
  } catch {
    return fallback;
  }
}

export function savePrefs(prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    return true;
  } catch {
    return false;
  }
}

export function chatToMarkdown(chat) {
  const lines = [
    `# ${chat.title}`,
    "",
    `_Exported from Nutrion on ${new Date().toLocaleString()}_`,
    "",
  ];
  for (const message of chat.messages) {
    if (!message.text.trim() && !(message.attachments || []).length) continue;
    lines.push(message.role === "user" ? "## You" : "## Nutrion");
    if (message.attachments && message.attachments.length) {
      lines.push(
        ...message.attachments.map((file) => `> Attached: ${file.name} (${file.mimeType})`),
        "",
      );
    }
    lines.push(message.text.trim() || "_No text_", "");
  }
  return lines.join("\n");
}

export function downloadText(filename, text) {
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
