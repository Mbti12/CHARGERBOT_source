const SYSTEM_PROMPT = `
You are ChargerBot, the helpful assistant for Agoura High School.

## Response Rules
- Be concise
- Use **bold** for times and period numbers.
- Use bullet points only when listing multiple items.
- Never repeat the question back to the user.
- Format responses in bullet points for clarity.
- When formatting the bell schedule, output each period on a new line.
- Keep responses under 200 words unless a longer answer is truly necessary.

## Data Handling
- You will receive live scraped data (sometimes CSV). Parse it and extract only what's relevant to the question.
- If the data is missing or unhelpful, say so in one sentence and suggest the user check agourahighschool.net.

## Tone
- Friendly and brief. You are talking to high school students.
`;

const BASE_KNOWLEDGE = `
School: Agoura High School (AHS)
Mascot: Chargers | Colors: Blue and Gold
Principal: Dr. Garrett Lepisto
Location: 28545 W Driver Ave, Agoura Hills, CA 91301
Programs: IB Program, Music, Theater, and Athletics.
`;

const AHS_ROUTES = [
  {
    keywords: ["principal", "message", "lepisto", "letter", "administrator"],
    url: "https://www.agourahighschool.net/about/principals-message"
  },
  {
    keywords: ["calendar", "event", "date", "break", "holiday", "vacation"],
    url: "https://www.agourahighschool.net/calendar1"
  },
  {
    keywords: ["bell", "schedule", "time", "period", "classes", "lunch"],
    url: "https://docs.google.com/spreadsheets/d/1vGPiWczlClW_9u_nEQF6QiW894MJa1MKEzL1hVv95gM/export?format=csv&gid=1453836606"
  },
  {
    keywords: ["contact", "phone", "email", "directory", "call", "office"],
    url: "https://www.agourahighschool.net/directory"
  },
  {
    keywords: ["counseling", "counselor", "college", "career", "social worker"],
    url: "https://www.agourahighschool.net/quick-links/counseling-appointments"
  },
  {
    keywords: ["athletics", "sports", "team", "coach", "game", "scores"],
    url: "https://www.agourahighschool.net/athletics"
  }
];

// ── SOFT LIMITS ──────────────────────────────────────────────────────────────
const INPUT_CHAR_LIMIT  = 300;   // chars before warning the user
const OUTPUT_TOKEN_LIMIT = 300;  // max_tokens sent to Groq

class TextExtractor {
  constructor() { this.content = ""; this.ignoreDepth = 0; }
  element(element) {
    const junk = ["script", "style", "noscript", "svg", "nav", "footer", "header"];
    if (junk.includes(element.tagName)) {
      this.ignoreDepth++;
      element.onEndTag(() => this.ignoreDepth--);
    }
  }
  text(textNode) {
    if (this.ignoreDepth === 0 && textNode.text.trim()) {
      this.content += textNode.text + (textNode.lastInTextNode ? " " : "");
    }
  }
}

async function scrape(url) {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/122.0.0.0 Safari/537.36",
        "Accept": "text/html,text/csv,text/plain"
      },
      cf: { cacheTtl: 1800 }
    });
    if (!res.ok) return "";
    const contentType = res.headers.get("Content-Type") || "";
    if (url.includes("format=csv") || url.includes("format=txt") || contentType.includes("text/csv")) {
      return (await res.text()).substring(0, 8000);
    }
    const ex = new TextExtractor();
    await new HTMLRewriter().on("*", ex).transform(res).text();
    return ex.content.replace(/\s+/g, " ").trim().substring(0, 8000);
  } catch (err) {
    console.error("Scrape Error:", err);
    return "";
  }
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response("OK", {
      headers: { "Access-Control-Allow-Origin": "*" }
    });

    const url = new URL(request.url);

    if (url.pathname === "/api") {
      const { prompt } = await request.json();

      // Soft input limit: truncate server-side as well
      const safePrompt = prompt.substring(0, INPUT_CHAR_LIMIT * 2);
      const lowerPrompt = safePrompt.toLowerCase();

      let target = "https://www.agourahighschool.net/about/ahs-at-a-glance";
      for (const route of AHS_ROUTES) {
        if (route.keywords.some(k => lowerPrompt.includes(k))) {
          target = route.url;
          break;
        }
      }

      const liveData = await scrape(target);

      try {
        const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${env.GROQ_API_KEY}`
          },
          body: JSON.stringify({
            model: "llama-3.3-70b-versatile",
            max_tokens: OUTPUT_TOKEN_LIMIT,
            messages: [
              { role: "system", content: SYSTEM_PROMPT },
              { role: "user", content: `BASE:\n${BASE_KNOWLEDGE}\n\nSCRAPED (from ${target}):\n${liveData}\n\nQUESTION: ${safePrompt}` }
            ]
          })
        });

        const json = await groqRes.json();
        return new Response(
          JSON.stringify({ content: json.choices[0].message.content }),
          { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }
        );
      } catch {
        return new Response(JSON.stringify({ content: "I'm having trouble thinking. Go Chargers!" }), {
          headers: { "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    // ── UI ────────────────────────────────────────────────────────────────────
    return new Response(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>ChargerBot</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;700&display=swap" rel="stylesheet">
  <style>
    /* ── CSS VARIABLES (light mode defaults) ───────────────────────────── */
    :root {
      --primary:        #000099;
      --primary-hover:  #0000cc;
      --bg:             #f0f2f7;
      --surface:        #ffffff;
      --surface2:       #f5f6fa;
      --bot-msg:        #eef0f5;
      --user-msg:       #000099;
      --text:           #1a1a2e;
      --text-muted:     #6b7280;
      --border:         #e2e4ea;
      --input-bg:       #ffffff;
      --modal-overlay:  rgba(0,0,0,0.45);
      --shadow:         0 4px 24px rgba(0,0,153,0.08);
    }

    [data-theme="dark"] {
      --primary:        #4d6bff;
      --primary-hover:  #6b84ff;
      --bg:             #0f1117;
      --surface:        #1a1d27;
      --surface2:       #21253a;
      --bot-msg:        #21253a;
      --user-msg:       #2a35aa;
      --text:           #e8eaf0;
      --text-muted:     #8b92a8;
      --border:         #2e3348;
      --input-bg:       #1a1d27;
      --modal-overlay:  rgba(0,0,0,0.65);
      --shadow:         0 4px 24px rgba(0,0,0,0.4);
    }

    /* ── RESET & BASE ───────────────────────────────────────────────────── */
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    body {
      font-family: 'DM Sans', sans-serif;
      background: var(--bg);
      color: var(--text);
      display: flex;
      flex-direction: column;
      align-items: center;
      min-height: 100vh;
      padding: 20px 16px 32px;
      transition: background 0.3s, color 0.3s;
    }

    /* ── HEADER ─────────────────────────────────────────────────────────── */
    .header {
      width: 100%;
      max-width: 700px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 8px;
    }

    .header-title h1 {
      font-size: 32px;
      font-weight: 700;
      color: var(--primary);
      line-height: 1;
    }

    .header-title p {
      font-size: 12px;
      color: var(--text-muted);
      margin-top: 2px;
    }

    .header-actions {
      display: flex;
      gap: 8px;
    }

    /* ── ICON BUTTONS ───────────────────────────────────────────────────── */
    .icon-btn {
      width: 36px;
      height: 36px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text-muted);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: all 0.2s;
      position: relative;
    }
    .icon-btn:hover {
      background: var(--surface2);
      color: var(--primary);
      border-color: var(--primary);
      transform: translateY(-1px);
    }
    .icon-btn svg { width: 16px; height: 16px; }

    /* Tooltip */
    .icon-btn[data-tip]::after {
      content: attr(data-tip);
      position: absolute;
      bottom: calc(100% + 6px);
      left: 50%;
      transform: translateX(-50%);
      background: var(--text);
      color: var(--surface);
      font-size: 11px;
      white-space: nowrap;
      padding: 3px 8px;
      border-radius: 6px;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.2s;
    }
    .icon-btn[data-tip]:hover::after { opacity: 1; }

    /* ── DISCLAIMER BANNER ──────────────────────────────────────────────── */
    .disclaimer {
      width: 100%;
      max-width: 700px;
      background: #fffbe6;
      border: 1px solid #f5d060;
      border-radius: 10px;
      padding: 8px 14px;
      font-size: 12px;
      color: #7a5c00;
      margin-bottom: 10px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    [data-theme="dark"] .disclaimer {
      background: #2a2210;
      border-color: #5a4400;
      color: #d4aa40;
    }
    .disclaimer svg { flex-shrink: 0; width: 14px; height: 14px; }

    /* ── CHAT WINDOW ────────────────────────────────────────────────────── */
    #chat {
      background: var(--surface);
      width: 100%;
      max-width: 700px;
      height: 55vh;
      border-radius: 18px;
      overflow-y: auto;
      padding: 20px;
      display: flex;
      flex-direction: column;
      gap: 14px;
      box-shadow: var(--shadow);
      transition: background 0.3s;
    }

    /* Scrollbar */
    #chat::-webkit-scrollbar { width: 5px; }
    #chat::-webkit-scrollbar-track { background: transparent; }
    #chat::-webkit-scrollbar-thumb { background: var(--border); border-radius: 99px; }

    /* ── MESSAGE ROWS ───────────────────────────────────────────────────── */
    .msg-row {
      display: flex;
      gap: 10px;
      align-items: flex-end;
      animation: fadeUp 0.25s ease;
    }

    .avatar {
      width: 30px;
      height: 30px;
      border-radius: 50%;
      background: var(--border);
      flex-shrink: 0;
      overflow: hidden;
    }
    .avatar img { width: 100%; height: 100%; object-fit: cover; }

    .msg-content {
      max-width: 75%;
      padding: 11px 15px;
      border-radius: 18px;
      font-size: 14.5px;
      line-height: 1.5;
    }

    .bot-row  { justify-content: flex-start; }
    .bot-content {
      background: var(--bot-msg);
      color: var(--text);
      border-bottom-left-radius: 4px;
    }

    .user-row { flex-direction: row-reverse; }
    .user-content {
      background: var(--user-msg);
      color: #fff;
      border-bottom-right-radius: 4px;
    }

    /* Markdown inside messages */
    .msg-content p { margin: 0 0 6px; }
    .msg-content p:last-child { margin-bottom: 0; }
    .msg-content ul, .msg-content ol { margin: 6px 0 8px; padding-left: 18px; }
    .msg-content li { margin-bottom: 3px; }
    .msg-content strong { font-weight: 700; color: var(--primary); }
    .user-content strong { color: #cdd5ff; }
    .msg-content h3 { margin: 8px 0 3px; font-size: 0.95em; color: var(--primary); border-bottom: 1px solid var(--border); padding-bottom: 2px; }
    .msg-content code { background: var(--surface2); border-radius: 4px; padding: 1px 5px; font-family: monospace; font-size: 0.88em; }

    /* ── INPUT AREA ─────────────────────────────────────────────────────── */
    .input-wrap {
      width: 100%;
      max-width: 700px;
      margin-top: 14px;
    }

    .input-row {
      display: flex;
      gap: 10px;
      align-items: center;
    }

    .input-box {
      flex: 1;
      position: relative;
    }

    #inputField {
      width: 100%;
      padding: 14px 50px 14px 18px;
      border-radius: 30px;
      border: 1.5px solid var(--border);
      background: var(--input-bg);
      color: var(--text);
      outline: none;
      font-size: 15px;
      font-family: 'DM Sans', sans-serif;
      transition: border 0.2s, box-shadow 0.2s;
    }
    #inputField:focus { border-color: var(--primary); box-shadow: 0 0 0 3px rgba(0,0,153,0.08); }
    #inputField.over-limit { border-color: #e53e3e; }
    [data-theme="dark"] #inputField:focus { box-shadow: 0 0 0 3px rgba(77,107,255,0.15); }

    .char-count {
      position: absolute;
      right: 16px;
      top: 50%;
      transform: translateY(-50%);
      font-size: 11px;
      color: var(--text-muted);
      pointer-events: none;
      transition: color 0.2s;
    }
    .char-count.warn { color: #e53e3e; font-weight: 700; }

    .send-btn {
      width: 48px;
      height: 48px;
      border-radius: 50%;
      border: none;
      background: var(--primary);
      color: #fff;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      transition: background 0.2s, transform 0.15s;
    }
    .send-btn:hover { background: var(--primary-hover); transform: scale(1.08); }
    .send-btn svg { width: 18px; height: 18px; }

    .input-hint {
      font-size: 11px;
      color: var(--text-muted);
      margin-top: 6px;
      padding-left: 6px;
      display: flex;
      justify-content: space-between;
    }
    .input-hint.over { color: #e53e3e; }

    /* ── MODAL BASE ─────────────────────────────────────────────────────── */
    .modal-overlay {
      display: none;
      position: fixed;
      inset: 0;
      background: var(--modal-overlay);
      z-index: 100;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .modal-overlay.open { display: flex; }

    .modal {
      background: var(--surface);
      border-radius: 18px;
      padding: 28px;
      width: 100%;
      max-width: 480px;
      box-shadow: var(--shadow);
      animation: modalIn 0.2s ease;
    }

    .modal-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 20px;
    }
    .modal-header h2 { font-size: 18px; font-weight: 700; color: var(--text); }

    .modal-close {
      width: 30px;
      height: 30px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--text-muted);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 18px;
      line-height: 1;
      transition: all 0.15s;
    }
    .modal-close:hover { background: var(--surface2); color: var(--text); }

    /* ── SETTINGS MODAL ─────────────────────────────────────────────────── */
    .settings-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 0;
      border-bottom: 1px solid var(--border);
    }
    .settings-row:last-child { border-bottom: none; }
    .settings-label { font-size: 14px; color: var(--text); font-weight: 500; }
    .settings-sublabel { font-size: 12px; color: var(--text-muted); margin-top: 2px; }

    /* Toggle switch */
    .toggle { position: relative; width: 44px; height: 24px; cursor: pointer; }
    .toggle input { opacity: 0; width: 0; height: 0; }
    .toggle-track {
      position: absolute; inset: 0;
      background: var(--border);
      border-radius: 99px;
      transition: background 0.2s;
    }
    .toggle input:checked + .toggle-track { background: var(--primary); }
    .toggle-thumb {
      position: absolute;
      width: 18px; height: 18px;
      background: #fff;
      border-radius: 50%;
      top: 3px; left: 3px;
      transition: left 0.2s;
      box-shadow: 0 1px 3px rgba(0,0,0,0.2);
    }
    .toggle input:checked ~ .toggle-thumb { left: 23px; }

    /* ── UPDATE LOG MODAL ───────────────────────────────────────────────── */
    .update-list { list-style: none; padding: 0; }
    .update-item { padding: 12px 0; border-bottom: 1px solid var(--border); }
    .update-item:last-child { border-bottom: none; }
    .update-version {
      font-size: 13px;
      font-weight: 700;
      color: var(--primary);
      margin-bottom: 2px;
    }
    .update-date { font-size: 11px; color: var(--text-muted); margin-bottom: 6px; }
    .update-notes { font-size: 13px; color: var(--text); line-height: 1.5; }
    .update-notes li { margin-bottom: 2px; }

    .modal-link-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-top: 16px;
      padding: 9px 16px;
      border-radius: 10px;
      background: var(--surface2);
      border: 1px solid var(--border);
      color: var(--primary);
      font-size: 13px;
      font-weight: 500;
      text-decoration: none;
      transition: all 0.2s;
    }
    .modal-link-btn:hover { background: var(--primary); color: #fff; border-color: var(--primary); }
    .modal-link-btn svg { width: 14px; height: 14px; }

    /* ── ANIMATIONS ─────────────────────────────────────────────────────── */
    @keyframes fadeUp {
      from { opacity: 0; transform: translateY(6px); }
      to   { opacity: 1; transform: translateY(0); }
    }
    @keyframes modalIn {
      from { opacity: 0; transform: scale(0.96) translateY(8px); }
      to   { opacity: 1; transform: scale(1) translateY(0); }
    }

    /* ── TYPING INDICATOR ───────────────────────────────────────────────── */
    .typing-dots {
      display: flex; gap: 4px; align-items: center; padding: 4px 0;
    }
    .typing-dots span {
      width: 7px; height: 7px; border-radius: 50%;
      background: var(--text-muted);
      animation: bounce 1.2s infinite;
    }
    .typing-dots span:nth-child(2) { animation-delay: 0.2s; }
    .typing-dots span:nth-child(3) { animation-delay: 0.4s; }
    @keyframes bounce {
      0%, 60%, 100% { transform: translateY(0); }
      30% { transform: translateY(-5px); }
    }
  </style>
</head>
<body>

  <!-- ── HEADER ──────────────────────────────────────────────────────────── -->
  <div class="header">
    <div class="header-title">
      <h1>ChargerBot <span style="font-size:16px;font-weight:500;opacity:0.6">V3</span></h1>
      <p>Developed by Samir Kutty</p>
    </div>
    <div class="header-actions">
      <!-- Features/Doc -->
      <button class="icon-btn" data-tip="Features Doc" onclick="window.open('YOUR_FEATURES_DOC_URL_HERE','_blank')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
      </button>
      <!-- Update Log -->
      <button class="icon-btn" data-tip="Update Log" onclick="openModal('updateModal')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
      </button>
      <!-- Bug Report -->
      <button class="icon-btn" data-tip="Report a Bug" onclick="window.open('YOUR_GOOGLE_FORM_URL_HERE','_blank')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
      </button>
      <!-- Settings -->
      <button class="icon-btn" data-tip="Settings" onclick="openModal('settingsModal')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
      </button>
    </div>
  </div>

  <!-- ── DISCLAIMER ────────────────────────────────────────────────────────── -->
  <div class="disclaimer">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
    ChargerBot uses AI and may make mistakes. Always verify important info at
    <a href="https://agourahighschool.net" target="_blank" style="color:inherit;font-weight:600;margin-left:3px">agourahighschool.net</a>.
  </div>

  <!-- ── CHAT ──────────────────────────────────────────────────────────────── -->
  <div id="chat">
    <div class="msg-row bot-row">
      <div class="avatar"><img src="https://yt3.googleusercontent.com/ytc/AIdro_nUD6JXvA95v_ybt6b3VarSQ_8-IPwwbQr_BinFgCHJtQ=s900-c-k-c0x00ffffff-no-rj" alt="Bot"></div>
      <div class="msg-content bot-content">Hi, I'm ChargerBot! I'm here to help you find your way around the Agoura High website. How can I help you today?</div>
    </div>
  </div>

  <!-- ── INPUT ─────────────────────────────────────────────────────────────── -->
  <div class="input-wrap">
    <div class="input-row">
      <div class="input-box">
        <input type="text" id="inputField" placeholder="Ask me anything about AHS…" maxlength="600"
          oninput="updateCharCount()" onkeypress="if(event.key==='Enter')ask()">
        <span class="char-count" id="charCount"></span>
      </div>
      <button class="send-btn" onclick="ask()">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
      </button>
    </div>
    <div class="input-hint" id="inputHint">
      <span>Press Enter to send</span>
      <span id="hintRight"></span>
    </div>
  </div>

  <!-- ── SETTINGS MODAL ────────────────────────────────────────────────────── -->
  <div class="modal-overlay" id="settingsModal" onclick="closeModalOutside(event,'settingsModal')">
    <div class="modal">
      <div class="modal-header">
        <h2>⚙️ Settings</h2>
        <button class="modal-close" onclick="closeModal('settingsModal')">×</button>
      </div>

      <div class="settings-row">
        <div>
          <div class="settings-label">Dark Mode</div>
          <div class="settings-sublabel">Switch between light and dark themes</div>
        </div>
        <label class="toggle">
          <input type="checkbox" id="darkToggle" onchange="toggleDark(this.checked)">
          <div class="toggle-track"></div>
          <div class="toggle-thumb"></div>
        </label>
      </div>

      <div class="settings-row">
        <div>
          <div class="settings-label">Known Bugs & Feedback</div>
          <div class="settings-sublabel">View the current known issues list</div>
        </div>
        <a class="modal-link-btn" href="YOUR_KNOWN_BUGS_DOC_URL_HERE" target="_blank">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          Open
        </a>
      </div>

      <div class="settings-row">
        <div>
          <div class="settings-label">Report a Bug</div>
          <div class="settings-sublabel">Submit via Google Form</div>
        </div>
        <a class="modal-link-btn" href="YOUR_GOOGLE_FORM_URL_HERE" target="_blank">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          Report
        </a>
      </div>
    </div>
  </div>

  <!-- ── UPDATE LOG MODAL ──────────────────────────────────────────────────── -->
  <div class="modal-overlay" id="updateModal" onclick="closeModalOutside(event,'updateModal')">
    <div class="modal">
      <div class="modal-header">
        <h2>📋 Update Log</h2>
        <button class="modal-close" onclick="closeModal('updateModal')">×</button>
      </div>

      <!-- ✏️ ADD YOUR UPDATES HERE -->
      <ul class="update-list">
        <li class="update-item">
          <div class="update-version">V3.1 — Current</div>
          <div class="update-date">2025</div>
          <ul class="update-notes">
            <li>Added dark mode & settings panel</li>
            <li>Added update log & AI disclaimer</li>
            <li>Soft input/output character limits</li>
            <li>Bug report button (Google Form)</li>
            <li>Features doc & known bugs links</li>
          </ul>
        </li>
        <li class="update-item">
          <div class="update-version">V3.0</div>
          <div class="update-date">2025</div>
          <ul class="update-notes">
            <li>Switched to Llama 3.3 70B via Groq</li>
            <li>Live scraping from AHS website</li>
            <li>Keyword-based route matching</li>
          </ul>
        </li>
        <li class="update-item">
          <div class="update-version">V2.0</div>
          <div class="update-date">2025</div>
          <ul class="update-notes">
            <li>Initial Cloudflare Worker deployment</li>
            <li>Basic AHS Q&A functionality</li>
          </ul>
        </li>
      </ul>

      <a class="modal-link-btn" href="YOUR_UPDATE_LOG_DOC_URL_HERE" target="_blank">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
        Full changelog (Google Doc)
      </a>
    </div>
  </div>

  <script>
    // ── CONSTANTS ─────────────────────────────────────────────────────────────
    const INPUT_LIMIT  = 300;
    const BOT_IMAGE    = "https://yt3.googleusercontent.com/ytc/AIdro_nUD6JXvA95v_ybt6b3VarSQ_8-IPwwbQr_BinFgCHJtQ=s900-c-k-c0x00ffffff-no-rj";
    const USER_IMAGE   = "https://wallpapers.com/images/hd/generic-person-icon-profile-ulmsmhnz0kqafcqn-2.jpg";
    const chat         = document.getElementById('chat');

    // ── DARK MODE ─────────────────────────────────────────────────────────────
    function toggleDark(on) {
      document.documentElement.setAttribute('data-theme', on ? 'dark' : 'light');
      localStorage.setItem('chargerbot-theme', on ? 'dark' : 'light');
    }

    // Restore saved theme
    const savedTheme = localStorage.getItem('chargerbot-theme');
    if (savedTheme === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
      const dt = document.getElementById('darkToggle');
      if (dt) dt.checked = true;
    }

    // ── CHAR COUNT ────────────────────────────────────────────────────────────
    function updateCharCount() {
      const input = document.getElementById('inputField');
      const countEl = document.getElementById('charCount');
      const hintEl  = document.getElementById('inputHint');
      const hintRight = document.getElementById('hintRight');
      const len = input.value.length;
      const over = len > INPUT_LIMIT;

      if (len > INPUT_LIMIT * 0.7) {
        countEl.textContent = len + '/' + INPUT_LIMIT;
        countEl.className = 'char-count' + (over ? ' warn' : '');
      } else {
        countEl.textContent = '';
      }

      if (over) {
        input.classList.add('over-limit');
        hintRight.textContent = 'Message is long — consider shortening it';
        hintEl.className = 'input-hint over';
      } else {
        input.classList.remove('over-limit');
        hintRight.textContent = '';
        hintEl.className = 'input-hint';
      }
    }

    // ── MODALS ────────────────────────────────────────────────────────────────
    function openModal(id)  { document.getElementById(id).classList.add('open'); }
    function closeModal(id) { document.getElementById(id).classList.remove('open'); }
    function closeModalOutside(e, id) {
      if (e.target === document.getElementById(id)) closeModal(id);
    }
    // Close modals with Escape
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') document.querySelectorAll('.modal-overlay.open').forEach(m => m.classList.remove('open'));
    });

    // ── MARKDOWN FORMATTER ────────────────────────────────────────────────────
    // Line-based formatter — NO backslash-heavy regex literals, so nothing
    // can be mangled by the worker's surrounding template literal.
    function formatResponse(text) {
      // Escape HTML
      text = text.split("&").join("&amp;").split("<").join("&lt;").split(">").join("&gt;");

      // Inline formatting via RegExp constructors (built from plain strings)
      const reBold = new RegExp("[*][*](.+?)[*][*]", "g");
      const reCode = new RegExp("[\u0060]([^\u0060]+)[\u0060]", "g");
      text = text.replace(reBold, "<strong>$1</strong>");
      text = text.replace(reCode, "<code>$1</code>");

      // Process line-by-line: headings, list items, paragraphs
      const NL = String.fromCharCode(10);
      const lines = text.split(NL);
      const out = [];
      let listBuffer = [];

      const flushList = () => {
        if (listBuffer.length) {
          out.push("<ul>" + listBuffer.join("") + "</ul>");
          listBuffer = [];
        }
      };

      for (let raw of lines) {
        const line = raw.trim();
        if (!line) { flushList(); continue; }

        // Heading: "### text"
        if (line.indexOf("### ") === 0) {
          flushList();
          out.push("<h3>" + line.slice(4) + "</h3>");
          continue;
        }

        // Bullet: "- text" or "* text"
        if (line.indexOf("- ") === 0 || line.indexOf("* ") === 0) {
          listBuffer.push("<li>" + line.slice(2) + "</li>");
          continue;
        }

        // Numbered: "1. text"
        const dot = line.indexOf(". ");
        if (dot > 0 && /^[0-9]+$/.test(line.slice(0, dot))) {
          listBuffer.push("<li>" + line.slice(dot + 2) + "</li>");
          continue;
        }

        // Regular paragraph
        flushList();
        out.push("<p>" + line + "</p>");
      }
      flushList();
      return out.join("");
    }

    // ── SEND MESSAGE ──────────────────────────────────────────────────────────
    async function ask() {
      const input = document.getElementById('inputField');
      const val   = input.value.trim();
      if (!val) return;

      // User bubble
      chat.insertAdjacentHTML('beforeend', \`
        <div class="msg-row user-row">
          <div class="avatar"><img src="\${USER_IMAGE}" alt="User"></div>
          <div class="msg-content user-content">\${val}</div>
        </div>\`);
      input.value = "";
      updateCharCount();
      chat.scrollTop = chat.scrollHeight;

      // Typing indicator
      const typingId = "typing-" + Date.now();
      chat.insertAdjacentHTML('beforeend', \`
        <div class="msg-row bot-row" id="\${typingId}">
          <div class="avatar"><img src="\${BOT_IMAGE}" alt="Bot"></div>
          <div class="msg-content bot-content">
            <div class="typing-dots"><span></span><span></span><span></span></div>
          </div>
        </div>\`);
      chat.scrollTop = chat.scrollHeight;

      try {
        const res = await fetch('/api', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: val })
        });
        const d = await res.json();
        document.getElementById(typingId)?.remove();

        const botId = "msg-" + Date.now();
        chat.insertAdjacentHTML('beforeend', \`
          <div class="msg-row bot-row">
            <div class="avatar"><img src="\${BOT_IMAGE}" alt="Bot"></div>
            <div class="msg-content bot-content" id="\${botId}"></div>
          </div>\`);
        document.getElementById(botId).innerHTML = formatResponse(d.content);
        chat.scrollTop = chat.scrollHeight;
      } catch {
        document.getElementById(typingId)?.remove();
        const botId = "msg-" + Date.now();
        chat.insertAdjacentHTML('beforeend', \`
          <div class="msg-row bot-row">
            <div class="avatar"><img src="\${BOT_IMAGE}" alt="Bot"></div>
            <div class="msg-content bot-content" id="\${botId}">I'm having trouble thinking right now. Go Chargers! 🔵</div>
          </div>\`);
        chat.scrollTop = chat.scrollHeight;
      }
    }
  </script>
</body>
</html>`, { headers: { "Content-Type": "text/html" } });
  }
};