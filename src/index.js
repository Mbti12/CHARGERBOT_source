import HTML_PAGE from "./index.html";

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
    return new Response(HTML_PAGE, {
      headers: { "Content-Type": "text/html" }
    });
  }
};
