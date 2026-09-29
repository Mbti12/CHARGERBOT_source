import HTML_PAGE from "./index.html";
import URL_LIST from "./urls.json";

// ── CONFIG ────────────────────────────────────────────────────────────────────
const EMBED_MODEL   = "@cf/baai/bge-base-en-v1.5"; // 768-dim, matches the index
const TOP_K          = 6;
const CHUNK_SIZE     = 1200;
const CHUNK_OVERLAP  = 200;

const INPUT_CHAR_LIMIT   = 300;
const OUTPUT_TOKEN_LIMIT = 800; // gpt-oss-120b is a reasoning model — it "thinks"
                                  // before answering, so 300 wasn't enough room for
                                  // both the thinking and the actual visible reply.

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
- You will receive CONTEXT pulled from a curated list of official AHS pages/documents.
  Base your answer on it.
- If the context doesn't contain the answer, say so in one sentence and suggest
  the user check agourahighschool.net.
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
// FETCH + EXTRACT — reads exactly the URLs in urls.json, nothing else.
// Handles both normal HTML pages and CSV exports (like the bell schedule sheet).
// ══════════════════════════════════════════════════════════════════════════════
class TextExtractor {
  constructor() { this.buf = ""; this.ignore = 0; }
  element(el) {
    const junk = ["script", "style", "noscript", "svg", "nav", "footer", "header"];
    if (junk.includes(el.tagName)) {
      this.ignore++;
      el.onEndTag(() => this.ignore--);
    }
  }
  text(t) {
    if (this.ignore === 0 && t.text.trim()) {
      this.buf += t.text + (t.lastInTextNode ? " " : "");
    }
  }
}

async function fetchOne(entry) {
  try {
    const res = await fetch(entry.url, {
      headers: {
        "User-Agent": "ChargerBot/1.0 (school info fetcher)",
        "Accept": "text/html,text/csv,text/plain"
      },
      cf: { cacheTtl: 1800 }
    });
    if (!res.ok) { console.log(`  skip (${res.status}): ${entry.label}`); return null; }

    const ct = res.headers.get("Content-Type") || "";
    let text;

    if (entry.url.includes("format=csv") || ct.includes("text/csv")) {
      text = (await res.text()).substring(0, 8000);
    } else {
      const ex = new TextExtractor();
      await new HTMLRewriter().on("*", ex).transform(res).text();
      text = ex.buf.replace(/\s+/g, " ").trim();
    }

    if (text.length < 20) { console.log(`  empty: ${entry.label}`); return null; }
    console.log(`  fetched: ${entry.label} (${text.length} chars)`);
    return { url: entry.url, label: entry.label, text };
  } catch (err) {
    console.log(`  error (${entry.label}): ${err.message}`);
    return null;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// CHUNKER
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

function chunkId(url, i) {
  let h = 0;
  const s = url + "#" + i;
  for (let j = 0; j < s.length; j++) { h = (h * 31 + s.charCodeAt(j)) | 0; }
  return "c" + (h >>> 0).toString(16);
}

// ══════════════════════════════════════════════════════════════════════════════
// INDEXER — fetch every URL in urls.json (in parallel), chunk everything into
// one pile, then embed + upsert in bigger batches. Fewer round trips = faster,
// which keeps the whole run comfortably under the time limit.
// Triggered manually at /reindex.
// ══════════════════════════════════════════════════════════════════════════════
async function reindex(env) {
  console.log(`[reindex] starting — ${URL_LIST.length} URLs configured`);

  // Fetch all pages at once instead of one-by-one — this is the biggest time saver.
  const results = await Promise.all(URL_LIST.map(fetchOne));
  const pages = results.filter(Boolean);
  console.log(`[reindex] fetched ${pages.length}/${URL_LIST.length} pages, now chunking + embedding...`);

  // Flatten every page's chunks into one list, tagged with their source.
  const allChunks = [];
  for (const page of pages) {
    const chunks = chunkText(page.text);
    chunks.forEach((text, i) => {
      allChunks.push({ id: chunkId(page.url, i), url: page.url, label: page.label, text });
    });
  }

  let count = 0;
  const EMBED_BATCH = 20; // bigger batches = fewer round trips to Workers AI
  for (let i = 0; i < allChunks.length; i += EMBED_BATCH) {
    const batch = allChunks.slice(i, i + EMBED_BATCH);
    const embedRes = await env.AI.run(EMBED_MODEL, { text: batch.map(c => c.text) });
    const vectors = embedRes.data.map((values, j) => ({
      id: batch[j].id,
      values,
      metadata: { url: batch[j].url, label: batch[j].label, text: batch[j].text }
    }));
    await env.VECTORIZE.upsert(vectors);
    count += vectors.length;
  }

  console.log(`[reindex] DONE — ${pages.length} pages, ${count} chunks stored`);
  return { urls: pages.length, chunks: count };
}

// ══════════════════════════════════════════════════════════════════════════════
// RETRIEVAL (embed question -> query Vectorize -> return chunks)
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
      if (m.metadata?.label) sources.add(m.metadata.label);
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
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response("OK", {
      headers: { "Access-Control-Allow-Origin": "*" }
    });

    const url = new URL(request.url);

    // Manual reindex trigger. Runs in the background so the request returns
    // instantly. Fetching is parallelized and embedding is batched to keep
    // the whole run well under the time limit.
    if (url.pathname === "/reindex") {
      ctx.waitUntil(reindex(env));
      return new Response(
        JSON.stringify({ status: "reindex started — check Workers logs for progress", urlCount: URL_LIST.length }),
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
              { role: "user", content: `BASE:\n${BASE_KNOWLEDGE}\n\nCONTEXT (from curated AHS sources):\n${context || "No relevant content found."}\n\nQUESTION: ${safePrompt}` }
            ]
          })
        });

        const json = await groqRes.json();
        let answer = json.choices?.[0]?.message?.content;

        if (!answer || !answer.trim()) {
          // Empty content usually means the reasoning model ran out of
          // tokens before writing a visible answer, or finish_reason will
          // say "length". Log the whole thing so we can see exactly why.
          console.error("Empty Groq content. finish_reason:", json.choices?.[0]?.finish_reason, "full response:", JSON.stringify(json));
          answer = "I couldn't quite finish that thought — try asking again, maybe a bit more specifically!";
        }

        return new Response(
          JSON.stringify({ content: answer, sources }),
          { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }
        );
      } catch (err) {
        console.error("Groq call failed:", err.message, err.stack);
        return new Response(JSON.stringify({ content: "I'm having trouble thinking. Go Chargers!" }), {
          headers: { "Access-Control-Allow-Origin": "*" }
        });
      }
    }

    return new Response(HTML_PAGE, { headers: { "Content-Type": "text/html" } });
  }
};