/* Nutrion front end: UI, state, chat flow. */

import { initStarfield } from "./stars.js";
import {
  uid,
  makeChat,
  titleFrom,
  loadChats,
  saveChats,
  loadPrefs,
  savePrefs,
  chatToMarkdown,
  downloadText,
} from "./storage.js";
import {
  renderMarkdown,
  decorateContent,
  copyText,
  streamChat,
  ChatError,
  canDictate,
  canSpeak,
  startDictation,
  stopDictation,
  isDictating,
  speak,
  stopSpeaking,
  isSpeaking,
} from "./chat.js";

const $ = (id) => document.getElementById(id);

const dom = {
  starfield: $("starfield"),
  sidebar: $("sidebar"),
  scrim: $("scrim"),
  menuBtn: $("menu-btn"),
  closeSidebar: $("close-sidebar"),
  newChat: $("new-chat"),
  search: $("search"),
  chatList: $("chat-list"),
  chatTitle: $("chat-title"),
  chatMeta: $("chat-meta"),
  mode: $("mode"),
  exportBtn: $("export-btn"),
  messages: $("messages"),
  welcome: $("welcome"),
  examples: $("examples"),
  attachments: $("attachments"),
  composer: $("composer"),
  fileInput: $("file-input"),
  attachBtn: $("attach-btn"),
  input: $("input"),
  micBtn: $("mic-btn"),
  sendBtn: $("send-btn"),
  stopBtn: $("stop-btn"),
  modal: $("modal"),
  modalTitle: $("modal-title"),
  modalText: $("modal-text"),
  modalInput: $("modal-input"),
  modalCancel: $("modal-cancel"),
  modalConfirm: $("modal-confirm"),
  toast: $("toast"),
};

const MODE_LABELS = {
  balanced: "Balanced",
  creative: "Creative",
  precise: "Precise",
  code: "Code Helper",
};

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_FILES = 3;
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"];
const HISTORY_LIMIT = 12;

const prefs = loadPrefs();
const state = {
  chats: loadChats(),
  activeId: null,
  mode: MODE_LABELS[prefs.mode] ? prefs.mode : "balanced",
  query: "",
  attachments: [],
  sending: false,
  controller: null,
  editing: null,
  stream: { messageId: null, buffer: "", lastPaint: 0, timer: 0, visible: false },
};

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

let toastTimer = 0;

function showToast(message, ms = 3200) {
  dom.toast.textContent = message;
  dom.toast.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dom.toast.classList.remove("is-visible"), ms);
}

function activeChat() {
  return state.chats.find((chat) => chat.id === state.activeId) || null;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function icon(paths, extra = "") {
  return `<svg viewBox="0 0 24 24" aria-hidden="true" ${extra}>${paths}</svg>`;
}

const ICONS = {
  pin: icon('<path d="M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6-5.3-3-5.3 3 1.1-6L3.4 9.4l6-.8z"/>'),
  unpin: icon('<path d="M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6-5.3-3-5.3 3 1.1-6L3.4 9.4l6-.8z" fill="currentColor" stroke="none"/>'),
  rename: icon('<path d="M4 20h4l10-10a2.8 2.8 0 10-4-4L4 16z"/><path d="M13.5 6.5L17.5 10.5"/>'),
  trash: icon('<path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/><path d="M10 11v5M14 11v5"/>'),
  copy: icon('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 012-2h8"/>'),
  edit: icon('<path d="M4 20h4l10-10a2.8 2.8 0 10-4-4L4 16z"/><path d="M13.5 6.5L17.5 10.5"/>'),
  retry: icon('<path d="M20 12a8 8 0 11-2.3-5.6"/><path d="M20 4v5h-5"/>'),
  read: icon('<path d="M5 10v4h3l4 3.5v-11L8 10z"/><path d="M16 9a4 4 0 010 6"/><path d="M18.5 6.5a7.5 7.5 0 010 11"/>'),
  warn: icon('<path d="M12 3l9 16H3z"/><path d="M12 9v5M12 17h.01"/>', 'class="warn-icon"'),
  image: icon('<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4 4 3 3-2 4 3"/>'),
  pdf: icon('<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>', ""),
  close: icon('<path d="M6 6l12 12M18 6L6 18"/>'),
};

/* ------------------------------------------------------------------ */
/* Persistence                                                         */
/* ------------------------------------------------------------------ */

function save({ quiet = false } = {}) {
  const result = saveChats(state.chats, state.activeId);
  savePrefs({ mode: state.mode, activeId: state.activeId });
  if (quiet) return result;

  if (!result.ok) {
    showToast(
      result.reason === "blocked"
        ? "This browser does not let Nutrion save history. Chats will be lost when you close the tab."
        : "Storage is full. Nutrion could not save this chat.",
      5200,
    );
  } else if (result.pruned) {
    const messages = {
      previews: "Storage is nearly full, so file previews are not saved.",
      files: "Storage is full, so attached files are not kept in history.",
      "old-chats": "Storage was full, so your oldest chats were removed.",
    };
    showToast(messages[result.reason] || "History was trimmed to fit the browser storage.", 5200);
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Sidebar                                                             */
/* ------------------------------------------------------------------ */

function chatMatches(chat) {
  if (!state.query) return true;
  const query = state.query.toLowerCase();
  if (chat.title.toLowerCase().includes(query)) return true;
  return chat.messages.some((message) => message.text.toLowerCase().includes(query));
}

function chatItemNode(chat) {
  const item = document.createElement("div");
  item.className = `chat-item${chat.id === state.activeId ? " is-active" : ""}`;
  item.dataset.id = chat.id;

  const open = document.createElement("button");
  open.type = "button";
  open.className = "chat-open";
  open.dataset.act = "open";
  open.setAttribute("aria-current", chat.id === state.activeId ? "true" : "false");
  if (chat.pinned) {
    const pin = document.createElement("span");
    pin.className = "pin-mark";
    pin.textContent = "★";
    pin.setAttribute("aria-label", "Pinned");
    open.append(pin);
  }
  const title = document.createElement("span");
  title.className = "chat-title-text";
  title.textContent = chat.title;
  open.append(title);
  open.title = chat.title;

  const actions = document.createElement("div");
  actions.className = "chat-actions";
  actions.innerHTML = `
    <button class="chat-action" type="button" data-act="pin" aria-label="${chat.pinned ? "Unpin chat" : "Pin chat"}" title="${chat.pinned ? "Unpin" : "Pin"}">${chat.pinned ? ICONS.unpin : ICONS.pin}</button>
    <button class="chat-action" type="button" data-act="rename" aria-label="Rename chat" title="Rename">${ICONS.rename}</button>
    <button class="chat-action" type="button" data-act="delete" aria-label="Delete chat" title="Delete">${ICONS.trash}</button>`;

  item.append(open, actions);
  return item;
}

function renderChatList() {
  dom.chatList.textContent = "";
  const visible = state.chats.filter(chatMatches);

  if (!visible.length) {
    const empty = document.createElement("p");
    empty.className = "chat-empty";
    empty.textContent = state.query ? "No chat matches your search." : "No chats yet. Say hello!";
    dom.chatList.append(empty);
    return;
  }

  const pinned = visible.filter((chat) => chat.pinned).sort((a, b) => b.updatedAt - a.updatedAt);
  const rest = visible.filter((chat) => !chat.pinned).sort((a, b) => b.updatedAt - a.updatedAt);

  if (pinned.length) {
    const label = document.createElement("p");
    label.className = "chat-group-label";
    label.textContent = "Pinned";
    dom.chatList.append(label, ...pinned.map(chatItemNode));
  }
  if (rest.length) {
    if (pinned.length) {
      const label = document.createElement("p");
      label.className = "chat-group-label";
      label.textContent = "Recent";
      dom.chatList.append(label);
    }
    dom.chatList.append(...rest.map(chatItemNode));
  }
}

/* ------------------------------------------------------------------ */
/* Messages                                                            */
/* ------------------------------------------------------------------ */

function attachmentChips(files) {
  const wrap = document.createElement("div");
  wrap.className = "attach-chips";
  for (const file of files || []) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.title = `${file.name} (${file.mimeType})`;
    if (file.mimeType.startsWith("image/") && file.data) {
      const img = document.createElement("img");
      img.alt = "";
      img.src = `data:${file.mimeType};base64,${file.data}`;
      chip.append(img);
    } else {
      const svg = document.createElement("span");
      svg.innerHTML = file.mimeType === "application/pdf" ? ICONS.pdf : ICONS.image;
      chip.append(svg.firstElementChild);
    }
    const name = document.createElement("span");
    name.textContent = file.name;
    chip.append(name);
    wrap.append(chip);
  }
  return wrap;
}

function actionButton(act, messageId, label, iconMarkup) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.act = act;
  button.dataset.id = messageId;
  button.setAttribute("aria-label", label);
  button.innerHTML = `${iconMarkup}<span>${label}</span>`;
  return button;
}

function messageNode(message) {
  const wrap = document.createElement("div");
  wrap.className = `msg ${message.role === "user" ? "msg-user" : "msg-ai"}`;
  wrap.dataset.id = message.id;

  const body = document.createElement("div");
  body.className = "msg-body";

  if (message.role === "user") {
    if (message.attachments && message.attachments.length) {
      body.append(attachmentChips(message.attachments));
    }
  }

  const bubble = document.createElement("div");
  bubble.className = "bubble";
  // The wrapper stays LTR so user bubbles stay on the right.
  // The bubble itself follows the text direction.
  bubble.dir = "auto";

  if (message.role === "assistant" && message.pending) {
    const thinking = document.createElement("div");
    thinking.className = "thinking";
    thinking.innerHTML = '<div class="orbit" aria-hidden="true"></div><span class="thinking-text">Nutrion is thinking…</span>';
    bubble.append(thinking);
  } else if (message.text) {
    const content = document.createElement("div");
    content.className = "msg-content";
    content.innerHTML = renderMarkdown(message.text);
    if (message.role === "assistant") decorateContent(content);
    bubble.append(content);
  } else if (message.role === "assistant" && !message.error) {
    const content = document.createElement("div");
    content.className = "msg-content";
    content.textContent = "";
    bubble.append(content);
  }

  body.append(bubble);

  if (message.error) {
    const card = document.createElement("div");
    card.className = "error-card";
    const head = document.createElement("div");
    head.className = "error-head";
    head.innerHTML = `${ICONS.warn}<span>${escapeHtml(message.error.message || "Something went wrong.")}</span>`;
    card.append(head);

    const actions = document.createElement("div");
    actions.className = "error-actions";
    if (message.error.retry !== false) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn-retry";
      retry.dataset.act = "retry";
      retry.dataset.id = message.id;
      retry.textContent = "Retry";
      actions.append(retry);
    }
    if (actions.childElementCount) card.append(actions);
    body.append(card);
  }

  if (message.stopped) {
    const note = document.createElement("p");
    note.className = "msg-note";
    note.textContent = "Stopped";
    body.append(note);
  }

  const actions = document.createElement("div");
  actions.className = "msg-actions";
  if (message.role === "user") {
    actions.append(
      actionButton("copy", message.id, "Copy", ICONS.copy),
      actionButton("edit", message.id, "Edit", ICONS.edit),
    );
  } else if (!message.pending) {
    if (message.text) {
      actions.append(actionButton("copy", message.id, "Copy", ICONS.copy));
      if (canSpeak) actions.append(actionButton("read", message.id, "Read", ICONS.read));
    }
    if (!message.error) actions.append(actionButton("retry", message.id, "Regenerate", ICONS.retry));
  }
  body.append(actions);

  if (message.role === "assistant") {
    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.innerHTML = '<svg aria-hidden="true"><use href="#nutrion-logo" /></svg>';
    wrap.append(avatar);
  }
  wrap.append(body);
  return wrap;
}

function renderMessages({ scroll = true } = {}) {
  [...dom.messages.children].forEach((node) => {
    if (node !== dom.welcome) node.remove();
  });

  const chat = activeChat();
  const hasMessages = Boolean(chat && chat.messages.length);
  dom.welcome.hidden = hasMessages;

  if (hasMessages) {
    const fragment = document.createDocumentFragment();
    for (const message of chat.messages) fragment.append(messageNode(message));
    dom.messages.append(fragment);
  }

  if (scroll) scrollToBottom(true);
}

function renderHeader() {
  const chat = activeChat();
  dom.chatTitle.textContent = chat ? chat.title : "New chat";
  const count = chat ? chat.messages.filter((m) => m.role === "user").length : 0;
  dom.chatMeta.textContent = `${MODE_LABELS[state.mode]}${count ? ` · ${count} message${count > 1 ? "s" : ""}` : ""}`;
  document.title = chat && chat.title !== "New chat" ? `${chat.title} · Nutrion` : "Nutrion — AI assistant";
}

function renderAll({ scroll = true } = {}) {
  renderChatList();
  renderHeader();
  renderMessages({ scroll });
}

/* ------------------------------------------------------------------ */
/* Scrolling                                                           */
/* ------------------------------------------------------------------ */

function nearBottom() {
  const box = dom.messages;
  return box.scrollHeight - box.scrollTop - box.clientHeight < 140;
}

function scrollToBottom(force = false) {
  if (!force && !nearBottom()) return;
  dom.messages.scrollTop = dom.messages.scrollHeight;
}

function scrollMessageIntoView(id) {
  const node = dom.messages.querySelector(`.msg[data-id="${id}"]`);
  if (!node) return;
  const box = dom.messages;
  const top = node.offsetTop - 16;
  if (box.scrollTop > top || box.scrollTop + box.clientHeight < node.offsetTop + node.offsetHeight) {
    box.scrollTop = Math.max(0, top);
  }
}

/* ------------------------------------------------------------------ */
/* Composer                                                            */
/* ------------------------------------------------------------------ */

function autosize() {
  dom.input.style.height = "auto";
  const height = Math.min(dom.input.scrollHeight, 200);
  dom.input.style.height = `${height}px`;
}

function updateComposer() {
  const busy = state.sending;
  dom.sendBtn.disabled = busy;
  dom.stopBtn.hidden = !busy;
  dom.attachBtn.disabled = busy;
  dom.input.placeholder = busy ? "Nutrion is answering…" : "Ask Nutrion anything…";
  dom.sendBtn.setAttribute("aria-label", busy ? "Nutrion is answering" : "Send message");
}

function renderAttachments() {
  dom.attachments.textContent = "";
  if (!state.attachments.length) {
    dom.attachments.hidden = true;
    return;
  }
  dom.attachments.hidden = false;
  for (const file of state.attachments) {
    const tile = document.createElement("div");
    tile.className = "attachment-tile";

    if (file.mimeType.startsWith("image/")) {
      const img = document.createElement("img");
      img.alt = file.name;
      img.src = `data:${file.mimeType};base64,${file.data}`;
      tile.append(img);
    } else {
      const badge = document.createElement("span");
      badge.className = "file-badge";
      badge.textContent = "PDF";
      tile.append(badge);
    }

    const name = document.createElement("span");
    name.className = "file-name";
    name.textContent = file.name;
    tile.append(name);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove-attach";
    remove.setAttribute("aria-label", `Remove ${file.name}`);
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      state.attachments = state.attachments.filter((item) => item.id !== file.id);
      renderAttachments();
    });
    tile.append(remove);
    dom.attachments.append(tile);
  }
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("read-failed"));
    reader.readAsDataURL(file);
  });
}

async function addFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  for (const file of files) {
    if (state.attachments.length >= MAX_FILES) {
      showToast(`You can attach up to ${MAX_FILES} files.`);
      break;
    }
    const type = file.type;
    const looksPdf = /\.pdf$/i.test(file.name);
    const mimeType = ALLOWED_TYPES.includes(type) ? type : looksPdf ? "application/pdf" : type;
    if (!ALLOWED_TYPES.includes(mimeType)) {
      showToast("Use only images (JPG, PNG, WebP, GIF) or PDF files.");
      continue;
    }
    if (file.size > MAX_FILE_BYTES) {
      showToast(`${file.name} is larger than 10 MB.`);
      continue;
    }
    const total = state.attachments.reduce((sum, item) => sum + item.size, 0) + file.size;
    if (total > MAX_TOTAL_BYTES) {
      showToast("The files together are too large. Keep them under 20 MB.");
      break;
    }

    try {
      const dataUrl = await readFile(file);
      const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
      state.attachments.push({
        id: uid(),
        name: file.name || "file",
        mimeType,
        size: file.size,
        data: base64,
      });
      renderAttachments();
    } catch {
      showToast(`Could not read ${file.name}.`);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Streaming                                                           */
/* ------------------------------------------------------------------ */

function buildHistory(chat, endIndex) {
  const slice = chat.messages.slice(0, endIndex).slice(-HISTORY_LIMIT);
  while (slice.length && slice[0].role === "assistant") slice.shift();
  return slice.map((message) => ({ role: message.role, text: message.text }));
}

function updateStreamingBubble(messageId, text, showCursor) {
  const node = dom.messages.querySelector(`.msg[data-id="${messageId}"]`);
  if (!node) return;
  const bubble = node.querySelector(".bubble");
  if (!bubble) return;
  const thinking = bubble.querySelector(".thinking");
  if (thinking) thinking.remove();
  let content = bubble.querySelector(".msg-content");
  if (!content) {
    content = document.createElement("div");
    content.className = "msg-content";
    bubble.append(content);
  }
  content.innerHTML = renderMarkdown(text);
  if (showCursor) {
    const cursor = document.createElement("span");
    cursor.className = "cursor";
    content.append(cursor);
  }
  scrollToBottom();
}

function paintStream(force = false) {
  const { messageId, buffer } = state.stream;
  if (!messageId) return;
  const now = performance.now();
  if (!force && now - state.stream.lastPaint < 60) {
    if (!state.stream.timer) {
      state.stream.timer = setTimeout(() => {
        state.stream.timer = 0;
        paintStream(true);
      }, 80);
    }
    return;
  }
  state.stream.lastPaint = now;
  updateStreamingBubble(messageId, buffer, true);
}

async function ask({ chat, assistantIndex }) {
  const message = chat.messages[assistantIndex];
  if (!message) return;

  const history = buildHistory(chat, assistantIndex);
  const lastUser = [...chat.messages.slice(0, assistantIndex)].reverse().find((m) => m.role === "user");
  if (!lastUser) return;

  const attachments = (lastUser.attachments || []).map((file) => ({
    name: file.name,
    mimeType: file.mimeType,
    data: file.data,
  }));
  if ((lastUser.attachments || []).length && !attachments.every((file) => file.data)) {
    showToast("The attached file was removed from history to save space. Attach it again for a full answer.", 5200);
  }
  const usable = attachments.filter((file) => file.data);

  message.pending = true;
  message.text = "";
  message.error = null;
  message.stopped = false;

  state.sending = true;
  state.controller = new AbortController();
  state.stream = { messageId: message.id, buffer: "", lastPaint: 0, timer: 0, visible: false };

  updateComposer();
  renderMessages();
  scrollToBottom(true);
  updateStreamingBubble(message.id, "", false);
  const bubble = dom.messages.querySelector(`.msg[data-id="${message.id}"] .bubble`);
  if (bubble && !bubble.querySelector(".thinking")) {
    const thinking = document.createElement("div");
    thinking.className = "thinking";
    thinking.innerHTML = '<div class="orbit" aria-hidden="true"></div><span class="thinking-text">Nutrion is thinking…</span>';
    bubble.prepend(thinking);
  }

  try {
    const result = await streamChat({
      messages: history,
      attachments: usable,
      mode: message.mode || state.mode,
      signal: state.controller.signal,
      onDelta: (delta) => {
        state.stream.buffer += delta;
        paintStream();
      },
    });

    if (state.stream.timer) {
      clearTimeout(state.stream.timer);
      state.stream.timer = 0;
    }
    message.text = result.text.trim() ? result.text : state.stream.buffer;
    message.model = result.model || "";
    message.pending = false;
    delete message.pending;
  } catch (error) {
    if (error?.name === "AbortError") {
      message.text = state.stream.buffer;
      message.stopped = true;
      message.pending = false;
      delete message.pending;
      // Nothing arrived yet: do not leave an empty "Stopped" bubble.
      if (!message.text.trim()) {
        const index = chat.messages.findIndex((entry) => entry.id === message.id);
        if (index >= 0) chat.messages.splice(index, 1);
      }
    } else {
      const info =
        error instanceof ChatError
          ? error
          : new ChatError("Something went wrong while Nutrion was answering. Press Retry.", {
              code: "unknown",
              retry: true,
            });
      message.text = info.partial || state.stream.buffer || message.text || "";
      message.error = { message: info.message, code: info.code, retry: info.retry };
      message.pending = false;
      delete message.pending;
    }
  } finally {
    if (state.stream.timer) {
      clearTimeout(state.stream.timer);
      state.stream.timer = 0;
    }
    state.stream = { messageId: state.stream.messageId, buffer: "", lastPaint: 0, timer: 0, visible: false };
    state.sending = false;
    state.controller = null;
    chat.updatedAt = Date.now();
    updateComposer();
    renderMessages({ scroll: false });
    scrollToBottom(true);
    save();
    dom.input.focus({ preventScroll: true });
  }
}

function stopStream() {
  if (state.controller) {
    try {
      state.controller.abort();
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ */
/* Chat actions                                                        */
/* ------------------------------------------------------------------ */

function setActiveChat(id, { closeMenu = true } = {}) {
  if (state.sending) {
    showToast("Wait for Nutrion to finish, or press Stop.");
    return;
  }
  state.activeId = id;
  state.editing = null;
  state.attachments = [];
  renderAttachments();
  if (closeMenu) closeSidebar();
  renderAll();
  save({ quiet: true });
}

function ensureChat() {
  let chat = activeChat();
  if (chat) return chat;
  chat = makeChat();
  state.chats.unshift(chat);
  state.activeId = chat.id;
  return chat;
}

function send() {
  if (state.sending) return;
  const text = dom.input.value.trim();
  if (!text && !state.attachments.length) {
    dom.input.focus();
    return;
  }

  const chat = ensureChat();

  if (state.editing && state.editing.chatId === chat.id) {
    chat.messages = chat.messages.slice(0, state.editing.index);
    state.editing = null;
  } else if (state.editing) {
    state.editing = null;
  }

  const attachments = state.attachments.map((file) => ({
    name: file.name,
    mimeType: file.mimeType,
    size: file.size,
    data: file.data,
  }));

  const userMessage = {
    id: uid(),
    role: "user",
    text,
    attachments,
    mode: state.mode,
    createdAt: Date.now(),
  };
  chat.messages.push(userMessage);
  if (chat.title === "New chat") chat.title = titleFrom(text || attachments[0]?.name || "");

  const assistantMessage = {
    id: uid(),
    role: "assistant",
    text: "",
    attachments: [],
    mode: state.mode,
    createdAt: Date.now(),
  };
  chat.messages.push(assistantMessage);
  chat.updatedAt = Date.now();

  dom.input.value = "";
  autosize();
  state.attachments = [];
  renderAttachments();
  stopSpeaking();
  renderAll();
  save({ quiet: true });
  ask({ chat, assistantIndex: chat.messages.length - 1 });
}

function regenerate(messageId) {
  if (state.sending) return;
  const chat = activeChat();
  if (!chat) return;
  const index = chat.messages.findIndex((message) => message.id === messageId);
  if (index < 1) return;
  if (chat.messages[index - 1].role !== "user") return;
  if (chat.messages[index - 1].attachments?.length) {
    const missing = chat.messages[index - 1].attachments.some((file) => !file.data);
    if (missing) showToast("The file from this message is not in history anymore. Attach it again.");
  }

  chat.messages = chat.messages.slice(0, index);
  chat.messages.push({
    id: uid(),
    role: "assistant",
    text: "",
    attachments: [],
    mode: state.mode,
    createdAt: Date.now(),
  });
  chat.updatedAt = Date.now();
  stopSpeaking();
  renderAll();
  save({ quiet: true });
  ask({ chat, assistantIndex: chat.messages.length - 1 });
}

function editMessage(messageId) {
  if (state.sending) return;
  const chat = activeChat();
  if (!chat) return;
  const index = chat.messages.findIndex((message) => message.id === messageId);
  if (index < 0) return;
  const message = chat.messages[index];
  dom.input.value = message.text;
  autosize();
  state.editing = { chatId: chat.id, index };
  dom.input.focus();
  dom.input.setSelectionRange(message.text.length, message.text.length);
  showToast("Change the text, then press Send to get a new answer.");
}

function retryMessage(messageId) {
  if (state.sending) return;
  const chat = activeChat();
  if (!chat) return;
  const index = chat.messages.findIndex((message) => message.id === messageId);
  if (index < 0) return;

  if (chat.messages[index].role === "user") {
    editMessage(messageId);
    return;
  }
  if (index > 0 && chat.messages[index - 1].role === "user") {
    regenerate(messageId);
    return;
  }
  chat.messages = chat.messages.slice(0, index + 1);
  renderAll();
  ask({ chat, assistantIndex: index });
}

/* ------------------------------------------------------------------ */
/* Sidebar actions                                                     */
/* ------------------------------------------------------------------ */

function openSidebar() {
  dom.sidebar.classList.add("is-open");
  dom.scrim.hidden = false;
  dom.menuBtn.setAttribute("aria-expanded", "true");
  dom.closeSidebar.focus({ preventScroll: true });
}

function closeSidebar() {
  dom.sidebar.classList.remove("is-open");
  dom.scrim.hidden = true;
  dom.menuBtn.setAttribute("aria-expanded", "false");
}

function newChat() {
  if (state.sending) stopStream();
  const empty = state.chats.find((chat) => chat.messages.length === 0);
  if (empty) {
    state.activeId = empty.id;
  } else {
    const chat = makeChat();
    state.chats.unshift(chat);
    state.activeId = chat.id;
  }
  state.editing = null;
  state.attachments = [];
  renderAttachments();
  dom.input.value = "";
  autosize();
  closeSidebar();
  renderAll();
  save({ quiet: true });
  dom.input.focus();
}

function togglePin(chat) {
  chat.pinned = !chat.pinned;
  chat.updatedAt = Date.now();
  renderChatList();
  save({ quiet: true });
  showToast(chat.pinned ? "Chat pinned." : "Chat unpinned.");
}

/* ------------------------------------------------------------------ */
/* Modal                                                               */
/* ------------------------------------------------------------------ */

function openModal({ title, text, confirmLabel = "Confirm", danger = true, inputValue = null }) {
  return new Promise((resolve) => {
    dom.modalTitle.textContent = title;
    dom.modalText.textContent = text;
    dom.modalConfirm.textContent = confirmLabel;
    dom.modalConfirm.className = danger ? "btn-danger" : "btn-primary";
    dom.modalInput.hidden = inputValue === null;
    dom.modalInput.value = inputValue === null ? "" : inputValue;
    dom.modal.hidden = false;

    const finish = (value) => {
      dom.modal.hidden = true;
      dom.modalConfirm.removeEventListener("click", onConfirm);
      dom.modalCancel.removeEventListener("click", onCancel);
      dom.modal.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKey);
      resolve(value);
    };
    const onConfirm = () => finish(inputValue === null ? true : dom.modalInput.value.trim());
    const onCancel = () => finish(inputValue === null ? false : null);
    const onBackdrop = (event) => {
      if (event.target === dom.modal) onCancel();
    };
    const onKey = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      } else if (event.key === "Enter" && inputValue !== null) {
        event.preventDefault();
        onConfirm();
      }
    };

    dom.modalConfirm.addEventListener("click", onConfirm);
    dom.modalCancel.addEventListener("click", onCancel);
    dom.modal.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKey);
    if (inputValue !== null) {
      dom.modalInput.focus();
      dom.modalInput.select();
    } else {
      dom.modalConfirm.focus();
    }
  });
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

dom.chatList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-act]");
  const item = event.target.closest(".chat-item");
  if (!item) return;
  const chat = state.chats.find((entry) => entry.id === item.dataset.id);
  if (!chat) return;
  const act = button ? button.dataset.act : "open";

  if (act === "open") {
    if (chat.id === state.activeId && !dom.sidebar.classList.contains("is-open")) return;
    setActiveChat(chat.id);
    return;
  }
  if (act === "pin") {
    togglePin(chat);
    return;
  }
  if (act === "rename") {
    const name = await openModal({
      title: "Rename chat",
      text: "Give this chat a short name.",
      confirmLabel: "Save",
      danger: false,
      inputValue: chat.title,
    });
    if (name) {
      chat.title = name.slice(0, 80);
      renderChatList();
      renderHeader();
      save({ quiet: true });
    }
    return;
  }
  if (act === "delete") {
    const ok = await openModal({
      title: "Delete this chat?",
      text: `"${chat.title}" and its messages will be removed from this browser.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    if (chat.id === state.activeId && state.sending) stopStream();
    state.chats = state.chats.filter((entry) => entry.id !== chat.id);
    if (state.activeId === chat.id) {
      const next = state.chats.find((entry) => entry.messages.length) || null;
      state.activeId = next ? next.id : null;
      state.editing = null;
    }
    renderAll();
    save();
  }
});

dom.messages.addEventListener("click", (event) => {
  const button = event.target.closest("[data-act]");
  if (!button) return;
  const chat = activeChat();
  if (!chat) return;
  const message = chat.messages.find((entry) => entry.id === button.dataset.id);
  if (!message) return;
  const act = button.dataset.act;

  if (act === "copy") {
    copyText(message.text).then((ok) => showToast(ok ? "Copied to clipboard." : "Copy failed. Select the text instead."));
  } else if (act === "edit") {
    editMessage(message.id);
  } else if (act === "read") {
    if (isSpeaking()) {
      stopSpeaking();
    } else {
      const ok = speak(message.text, button);
      if (!ok) showToast("This browser cannot read text aloud.");
    }
  } else if (act === "retry") {
    retryMessage(message.id);
  }
});

dom.composer.addEventListener("submit", (event) => {
  event.preventDefault();
  send();
});

dom.input.addEventListener("input", autosize);
dom.input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    send();
  }
});

dom.input.addEventListener("paste", (event) => {
  const files = Array.from(event.clipboardData?.files || []);
  if (files.length) {
    event.preventDefault();
    addFiles(files);
  }
});

dom.attachBtn.addEventListener("click", () => dom.fileInput.click());
dom.fileInput.addEventListener("change", () => {
  addFiles(dom.fileInput.files);
  dom.fileInput.value = "";
});

dom.stopBtn.addEventListener("click", () => {
  stopStream();
});

dom.sendBtn.addEventListener("click", (event) => {
  event.preventDefault();
  send();
});

dom.newChat.addEventListener("click", newChat);
dom.scrim.addEventListener("click", closeSidebar);
dom.menuBtn.addEventListener("click", openSidebar);
dom.closeSidebar.addEventListener("click", closeSidebar);

dom.search.addEventListener("input", () => {
  state.query = dom.search.value.trim();
  renderChatList();
});

dom.mode.addEventListener("change", () => {
  state.mode = MODE_LABELS[dom.mode.value] ? dom.mode.value : "balanced";
  savePrefs({ mode: state.mode, activeId: state.activeId });
  renderHeader();
});

dom.exportBtn.addEventListener("click", () => {
  const chat = activeChat();
  if (!chat || !chat.messages.length) {
    showToast("There is nothing to export yet.");
    return;
  }
  const slug =
    chat.title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50) || "nutrion-chat";
  downloadText(`${slug}.md`, chatToMarkdown(chat));
  showToast("Chat exported as Markdown.");
});

dom.micBtn.hidden = !canDictate;
if (canDictate) {
  let dictationBase = "";
  dom.micBtn.addEventListener("click", () => {
    if (isDictating()) {
      stopDictation();
      dom.micBtn.classList.remove("is-on");
      return;
    }
    dictationBase = dom.input.value;
    dom.micBtn.classList.add("is-on");
    const started = startDictation({
      lang: document.documentElement.lang || "en-US",
      onResult: ({ finalText, interim }) => {
        dom.input.value = `${dictationBase}${finalText}${interim}`;
        autosize();
        if (finalText) dictationBase = `${dictationBase}${finalText}`;
      },
      onEnd: () => {
        dom.micBtn.classList.remove("is-on");
        dom.input.focus();
      },
      onError: (code) => {
        dom.micBtn.classList.remove("is-on");
        showToast(
          code === "not-allowed"
            ? "The microphone is blocked. Allow microphone access in your browser."
            : "Voice input stopped. Try again.",
        );
      },
    });
    if (!started) {
      dom.micBtn.classList.remove("is-on");
      showToast("This browser cannot record voice input.");
    }
  });
}

dom.examples.addEventListener("click", (event) => {
  const button = event.target.closest(".example");
  if (!button) return;
  dom.input.value = button.dataset.prompt || "";
  autosize();
  send();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (!dom.modal.hidden) return;
    if (dom.sidebar.classList.contains("is-open")) closeSidebar();
    if (isSpeaking()) stopSpeaking();
  }
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "o") {
    event.preventDefault();
    newChat();
  }
});

window.addEventListener("beforeunload", () => {
  if (state.controller) state.controller.abort();
});

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

function boot() {
  initStarfield(dom.starfield);

  dom.mode.value = state.mode;

  if (prefs.activeId && state.chats.some((chat) => chat.id === prefs.activeId)) {
    state.activeId = prefs.activeId;
  } else {
    const newest = [...state.chats].sort((a, b) => b.updatedAt - a.updatedAt).find((chat) => chat.messages.length);
    state.activeId = newest ? newest.id : null;
  }

  renderAll();
  updateComposer();
  renderAttachments();
  autosize();

  if (window.matchMedia("(min-width: 861px)").matches) {
    dom.input.focus({ preventScroll: true });
  }
}

boot();
