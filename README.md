# Nutrion

Nutrion is a fast, friendly AI assistant with a galaxy theme. It runs on the Google Gemini API
through a small Node.js server. The API key stays on the server, so visitors never need their own key.

## What it does

- Streaming answers with a "thinking" orbit
- Welcome screen with four example prompts
- Stop, regenerate, edit and copy a message
- Image and PDF upload (up to 10 MB each) with previews
- Voice input and read-aloud (hidden if the browser does not support them)
- Four modes: Balanced, Creative, Precise, Code Helper
- Markdown, highlighted code, and a copy button on every code block
- Chats: new, search, rename, pin, delete (with confirmation), export as Markdown
- History in `localStorage`, with a fallback when it is full
- Right-to-left text for Arabic, Darija and other RTL languages
- Enter sends, Shift+Enter adds a line
- Mobile-first layout with a slide-out sidebar

## How it is built

- Front end: HTML, CSS, and plain JavaScript modules in `public/`
- Server: Node.js 20+ and Express in `server.js`, a secure proxy to Gemini
- SDK: the official `@google/genai` package, server side only
- Gemini API: the **Interactions API** (not the old `generateContent`), streaming with `stream: true`
- Models: `gemini-3.5-flash-lite`, with `gemini-3.1-flash-lite` as fallback
- Speed: `thinking_level` is set to `low`, so answers start in about 1–2 seconds

Why Flash-Lite? On the free Gemini plan, `gemini-3.8-flash` gives only 20 requests a day.
Flash-Lite gives 500 a day, so a public site keeps working. If you pay for Gemini, set
`GEMINI_MODEL=gemini-3.8-flash` in `.env` (and on your host) to get the larger model.

```
server.js              Express server, validation, quotas, SSE proxy
public/index.html      The page
public/style.css       Galaxy theme
public/js/app.js       UI and chat flow
public/js/chat.js      Markdown, streaming client, voice
public/js/storage.js   localStorage history
public/js/stars.js     Canvas starfield
render.yaml            Render blueprint
```

## 1. Get a Gemini API key

1. Open <https://aistudio.google.com/apikey>.
2. Sign in with a Google account.
3. Click **Create API key**.
4. Click **Copy**. Do not paste the key into a chat or a public place.

## 2. Set up `.env`

In the project folder, copy the example file:

```bash
cp .env.example .env
```

Open `.env` and paste your key after `GEMINI_API_KEY=`:

```
GEMINI_API_KEY=your-key-here
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_FALLBACK_MODEL=gemini-3.1-flash-lite
GEMINI_THINKING_LEVEL=low
PORT=3000
RATE_LIMIT_PER_MINUTE=10
PER_VISITOR_DAILY_LIMIT=40
SITE_DAILY_LIMIT=600
```

`.env` is in `.gitignore`. It never goes to GitHub.

## 3. Run it locally

```bash
npm install
npm start
```

Open <http://localhost:3000>. The health check is at <http://localhost:3000/health>.

If a model name is not available, or it runs out of free quota, Nutrion tries the fallback model.
A model that failed is skipped for a while, so the next answer stays fast.
If both models fail, you see a friendly message with a **Retry** button.

## Protect your free quota

The server keeps three limits (all in `.env`):

| Setting | What it does |
| --- | --- |
| `RATE_LIMIT_PER_MINUTE` | Messages one visitor can send in one minute |
| `PER_VISITOR_DAILY_LIMIT` | Messages one visitor can send per day |
| `SITE_DAILY_LIMIT` | Messages all visitors together can send per day |

When a limit is reached, the visitor sees "Nutrion is busy right now. Please try again later."
The counters reset at 00:00 UTC. They live in memory, so a server restart resets them.

## 4. Deploy so anyone can use it

### Push the code to GitHub

```bash
git init
git add .
git commit -m "Nutrion"
git branch -M main
git remote add origin https://github.com/YOUR-NAME/nutrion.git
git push -u origin main
```

Check that `.env` is not in the list: `git status --short`.

### Deploy on Render (free plan)

1. Open <https://render.com> and sign in with GitHub.
2. Click **New +** → **Blueprint**.
3. Choose your `nutrion` repository. Render reads `render.yaml`.
4. Click **Apply**. Render asks for `GEMINI_API_KEY` (it is marked `sync: false`).
5. Paste your key in that field. Press **Deploy**.
6. Wait for the green **Live** badge, then open the link.

The server listens on `process.env.PORT`, trusts the Render proxy so the real visitor IP is used
for the limits, and answers the Render health check at `/health`.

Every free host that runs Node.js works the same way: build `npm install`, start `npm start`,
set `GEMINI_API_KEY`, and set `PORT` if the host asks for one.

## Errors you may see

| Message | Cause |
| --- | --- |
| "The server API key is missing or not valid." | Wrong or missing `GEMINI_API_KEY` |
| "Nutrion is very busy right now." | The Gemini free quota is used up (429). Wait for the reset, or use a new key |
| "The answer was blocked by the safety filter." | The reply was blocked |
| "The chosen AI model is not available now." | Model name is wrong or retired |
| "Nutrion lost the network connection." | No internet, or the host slept |

The last four show a **Retry** button.

## Privacy

- The server keeps no conversation database. Chats stay in your browser.
- The API key never reaches the browser.
- The system instruction is set on the server only.
- Rendered Markdown is sanitized with DOMPurify.
