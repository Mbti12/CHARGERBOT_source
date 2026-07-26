import HTML_PAGE from "./index.html";

// ══════════════════════════════════════════════════════════════════════════════
// CONFIG
// ══════════════════════════════════════════════════════════════════════════════
const CRAWL_START     = "https://www.agourahighschool.net/";
const CRAWL_DOMAIN    = "agourahighschool.net";  // only follow links on this domain
const MAX_PAGES       = 15;                      // safety cap per crawl
const CHUNK_SIZE      = 1200;                     // ~chars per chunk
const CHUNK_OVERLAP   = 200;                      // chars shared between chunks
const EMBED_MODEL     = "@cf/baai/bge-base-en-v1.5"; // 768-dim, matches the index
const TOP_K           = 6;                        // chunks retrieved per question

const INPUT_CHAR_LIMIT   = 300;
const OUTPUT_TOKEN_LIMIT = 300;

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
- You will receive CONTEXT pulled from the official Agoura High website. Base your answer on it.
- If the context doesn't contain the answer, say so in one sentence and suggest the user check agourahighschool.net.
- Never make up facts that aren't in the context or base knowledge.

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

// ══════════════════════════════════════════════════════════════════════════════
// PIECE 1 — CRAWLER
// Breadth-first walk of the AHS site. Extracts visible text and same-domain links.
// ══════════════════════════════════════════════════════════════════════════════
class PageParser {
  constructor(baseUrl) {
    this.buf = "";
    this.links = new Set();
    this.baseUrl = baseUrl;
    this.ignore = 0;
  }
  element(el) {
    const junk = ["script", "style", "noscript", "svg", "nav", "footer", "header"];
    if (junk.includes(el.tagName)) {
      this.ignore++;
      el.onEndTag(() => this.ignore--);
    }
    if (el.tagName === "a") {
      const href = el.getAttribute("href");
      if (href) {
        try {
          const abs = new URL(href, this.baseUrl);
          abs.hash = "";
          if (abs.hostname.includes(CRAWL_DOMAIN)) this.links.add(abs.toString());
        } catch (_) { /* ignore bad URLs */ }
      }
    }
  }
  text(t) {
    if (this.ignore === 0 && t.text.trim()) {
      this.buf += t.text + (t.lastInTextNode ? " " : "");
    }
  }
}

async function crawlSite() {
  const queue = [CRAWL_START];
  const seen = new Set([CRAWL_START]);
  const pages = [];

  while (queue.length && pages.length < MAX_PAGES) {
    const url = queue.shift();
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "ChargerBot/1.0 (school info crawler)" },
        cf: { cacheTtl: 3600 }
      });
      if (!res.ok) continue;
      const ct = res.headers.get("Content-Type") || "";
      if (!ct.includes("text/html")) continue;

      const parser = new PageParser(url);
      await new HTMLRewriter().on("*", parser).transform(res).text();

      const clean = parser.buf.replace(/\s+/g, " ").trim();
      if (clean.length > 100) pages.push({ url, text: clean });

      for (const link of parser.links) {
        if (!seen.has(link) && seen.size < MAX_PAGES * 3) {
          seen.add(link);
          queue.push(link);
        }
      }
    } catch (err) {
      console.error("Crawl error on", url, err);
    }   
  }
  return pages;
}


// ══════════════════════════════════════════════════════════════════════════════
// PIECE 2 — CHUNKER
// Splits a page into overlapping character windows so retrieval is granular.
// ══════════════════════════════════════════════════════════════════════════════
function chunkText(text) {
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(start + CHUNK_SIZE, text.length);
    chunks.push(text.slice(start, end));
    if (end === text.length) break;
    start = end - CHUNK_OVERLAP;
  }
  return chunks;
}

// Simple deterministic id so re-crawling overwrites the same chunk instead of duplicating.
function chunkId(url, i) {
  let h = 0;
  const s = url + "#" + i;
  for (let j = 0; j < s.length; j++) { h = (h * 31 + s.charCodeAt(j)) | 0; }
  return "c" + (h >>> 0).toString(16);
}

// ══════════════════════════════════════════════════════════════════════════════
// PIECE 3 — INDEXER (crawl -> chunk -> embed -> upsert into Vectorize)
// Called by the cron trigger. Also exposed at /reindex for manual runs.
// ══════════════════════════════════════════════════════════════════════════════
async function reindex(env) {
  console.log("[reindex] starting crawl...");
  const pages = await crawlSite();
  console.log(`[reindex] crawled ${pages.length} pages, now embedding...`);
  let count = 0;

  for (const page of pages) {
    const chunks = chunkText(page.text);

    // Embed chunks in small batches to stay within limits.
    for (let i = 0; i < chunks.length; i += 10) {
      const batch = chunks.slice(i, i + 10);
      const embedRes = await env.AI.run(EMBED_MODEL, { text: batch });
      const vectors = embedRes.data.map((values, j) => ({
        id: chunkId(page.url, i + j),
        values,
        metadata: { url: page.url, text: batch[j] }
      }));
      await env.VECTORIZE.upsert(vectors);
      count += vectors.length;
    }
    console.log(`[reindex] ${count} chunks stored so far`);
  }
  console.log(`[reindex] DONE — ${pages.length} pages, ${count} chunks`);
  return { pages: pages.length, chunks: count };
}

// ══════════════════════════════════════════════════════════════════════════════
// PIECE 4 — RETRIEVAL (embed question -> query Vectorize -> return chunks)
// ══════════════════════════════════════════════════════════════════════════════
async function retrieveContext(env, question) {
  try {
    const qEmbed = await env.AI.run(EMBED_MODEL, { text: question });
    const results = await env.VECTORIZE.query(qEmbed.data[0], {
      topK: TOP_K,
      returnMetadata: true
    });

    if (!results.matches || results.matches.length === 0) {
      return { context: "", sources: [] };
    }

    const pieces = [];
    const sources = new Set();
    for (const m of results.matches) {
      if (m.metadata?.text) pieces.push(m.metadata.text);
      if (m.metadata?.url)  sources.add(m.metadata.url);
    }
    return { context: pieces.join("\n\n").substring(0, 8000), sources: [...sources] };
  } catch (err) {
    console.error("Retrieval error:", err);
    return { context: "", sources: [] };
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// WORKER ENTRYPOINTS
// ══════════════════════════════════════════════════════════════════════════════
export default {
  // Cron trigger -> automatic daily re-index
  async scheduled(event, env, ctx) {
    ctx.waitUntil(reindex(env));
  },

  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response("OK", {
      headers: { "Access-Control-Allow-Origin": "*" }
    });

    const url = new URL(request.url);

    // Manual reindex trigger. Runs in the BACKGROUND (waitUntil) so the request
    // returns instantly instead of blocking until the CPU limit kills it.
    if (url.pathname === "/reindex") {
      ctx.waitUntil(reindex(env));
      return new Response(
        JSON.stringify({ status: "reindex started — check Workers logs for progress" }),
        { headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.pathname === "/api") {
      const { prompt } = await request.json();
      const safePrompt = prompt.substring(0, INPUT_CHAR_LIMIT * 2);

      const { context, sources } = await retrieveContext(env, safePrompt);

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
              { role: "user", content: `BASE:\n${BASE_KNOWLEDGE}\n\nCONTEXT (from the AHS website):\n${context || "No relevant pages found."}\n\nQUESTION: ${safePrompt}` }
            ]
          })
        });

        const json = await groqRes.json();
        return new Response(
          JSON.stringify({ content: json.choices[0].message.content, sources }),
          { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }
        );
      } catch {
        return new Response(JSON.stringify({ content: "I'm having trouble thinking. Go Chargers!" }), {
          headers: { "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    return new Response(HTML_PAGE, { headers: { "Content-Type": "text/html" } });
  }
};