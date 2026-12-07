import express from "express";
import cors from "cors";
import { rateLimit } from "express-rate-limit";

/* TTS Studio backend: one /api/speech route, four voice engines.
   - openai           gpt-4o-mini-tts on /v1/audio/speech. OpenAI removes it on January 6, 2027.
   - openai-realtime  gpt-realtime-2.1-mini, OpenAI's named replacement, over the Realtime API (a WebSocket).
   - gemini           Google Gemini 3.8 Flash-Lite TTS (or Flash TTS): style directions per line, reads text verbatim.
   - google           Google Cloud Chirp 3 HD voices: the first 1 million characters each month are free.
   Each engine needs only its own key in Render. The app picks the engine per request (Settings, or the project's
   voices.json); without one the server uses TTS_PROVIDER, else the first engine that is set up. API keys never leave
   the server. Every reply carries headers with the engine, voice and an estimated cost, so the app can keep a tally. */

const env = process.env;
const PORT = env.PORT || 10000;
const APP_ACCESS_CODE = env.APP_ACCESS_CODE;
const OPENAI_API_KEY = env.OPENAI_API_KEY;
const GEMINI_API_KEY = env.GEMINI_API_KEY;
const GOOGLE_TTS_API_KEY = env.GOOGLE_TTS_API_KEY;

const MODEL = env.TTS_MODEL || "gpt-4o-mini-tts-2025-12-15";
const REALTIME_MODEL = env.REALTIME_MODEL || "gpt-realtime-2.1-mini";
const GEMINI_TTS_MODEL = env.GEMINI_TTS_MODEL || "gemini-3.8-flash-lite-tts";
// OpenAI removes tts-1, tts-1-hd and gpt-4o-mini-tts on this day; after it, "openai" requests go to the Realtime model.
const OPENAI_SPEECH_END = Date.parse(env.OPENAI_SPEECH_END || "2027-01-06T00:00:00Z");

// Addresses can be pointed elsewhere for testing.
const OPENAI_BASE = env.OPENAI_BASE_URL || "https://api.openai.com";
const OPENAI_REALTIME_URL = env.OPENAI_REALTIME_URL || "wss://api.openai.com/v1/realtime";
const GEMINI_BASE = env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com";
const GOOGLE_TTS_BASE = env.GOOGLE_TTS_BASE_URL || "https://texttospeech.googleapis.com";

// Built-in voices. OpenAI recommends cedar and marin for the best quality.
const VOICES = ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse", "marin", "cedar"];
const REALTIME_VOICES = ["alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse", "marin", "cedar"];
const REALTIME_STAND_IN = { fable: "verse", nova: "marin", onyx: "cedar" };
// Gemini's prebuilt voices; Chirp 3 HD uses the same 30 names.
const GOOGLE_VOICES = ["Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede", "Callirrhoe", "Autonoe", "Enceladus", "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar", "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi", "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat"];
// The closest Google voice to each OpenAI voice, so a voices.json written for OpenAI works unchanged.
const FROM_OPENAI = { cedar: "Charon", marin: "Sulafat", verse: "Schedar", ash: "Achird", coral: "Leda", alloy: "Zephyr", echo: "Puck", fable: "Fenrir", nova: "Autonoe", onyx: "Algenib", sage: "Vindemiatrix", shimmer: "Aoede", ballad: "Umbriel" };

const LANGS = {
  en: { name: "English", locale: env.ENGLISH_LOCALE || "en-US" },
  es: { name: "Spanish", locale: env.SPANISH_LOCALE || "es-US" },
  it: { name: "Italian", locale: "it-IT" },
  pt: { name: "Portuguese", locale: "pt-BR" },
  fr: { name: "French", locale: "fr-FR" }
};

// Prices in US dollars per 1 million tokens (or characters for Chirp), used only for the cost estimate.
const PRICE = {
  openai: { perMinute: 0.015 },                                   // OpenAI's own estimate for gpt-4o-mini-tts
  "openai-realtime": { textIn: 0.6, textOut: 2.4, audioOut: 20 },
  google: { perMillionChars: 30, freeChars: 1000000 },
  gemini: {
    "gemini-3.8-flash-lite-tts": [[0.5, 6], [1, 12]],             // [before 2027, from Jan 1, 2027]: [text in, audio out]
    "gemini-3.8-flash-tts": [[0.5, 9], [1, 18]],
    "gemini-2.5-flash-preview-tts": [[0.5, 10], [0.5, 10]],
    "gemini-3.1-flash-tts-preview": [[1, 20], [1, 20]]
  }
};
const geminiPrice = (model) => {
  const row = PRICE.gemini[model] || PRICE.gemini["gemini-3.8-flash-lite-tts"];
  return row[Date.now() < Date.parse("2027-01-01T00:00:00Z") ? 0 : 1];
};

// Default cast. A game can override voice, speed and direction per line (The Way ships dub/en/voices.json).
// Directions follow OpenAI's recommended order: affect, tone, pacing, emotion, delivery.
const CAST = {
  N: { voice: "cedar", speed: 1.0, instructions: "Voice Affect: A young man in first-century Judea telling what he saw with his own eyes; present, engaged, alive to the moment.\nTone: Warm and sincere, with quiet wonder.\nPacing: Natural storytelling; quicken slightly in tense moments and slow down for important ones.\nEmotion: Let the feeling of each moment come through: curiosity, fear, awe, grief, joy. Never flat or monotone.\nDelivery: Vary pitch and emphasis as a good storyteller does; brief pauses before turning points." },
  W: { voice: "marin", speed: 1.0, instructions: "Voice Affect: A young woman in first-century Judea telling what she saw with her own eyes; bright, observant, alive to the moment.\nTone: Warm and sincere, with quiet wonder.\nPacing: Natural storytelling; quicken slightly in tense moments and slow down for important ones.\nEmotion: Let the feeling of each moment come through: curiosity, fear, awe, grief, joy. Never flat or monotone.\nDelivery: Clear, full and well projected; vary pitch and emphasis; brief pauses before turning points." },
  S: { voice: "verse", speed: 0.95, instructions: "Voice Affect: A reader of Scripture before a gathering; resonant and assured.\nTone: Reverent but alive, never sing-song or droning.\nPacing: Measured, unhurried; rest at commas and between sentences.\nEmotion: Let the words carry their own weight: tender where they are tender, urgent where they are urgent.\nDelivery: Clear and well projected; give quoted speech a slightly different color from the narration." },
  M: { voice: "ash", speed: 1.0, instructions: "Voice Affect: A man speaking in the moment, in his own voice.\nTone: Natural and conversational, matching what he says: wry, frightened, angry, kind or joyful.\nPacing: The rhythm of real speech, with small hesitations where they fit.\nEmotion: Genuine and specific; never flat, never overacted.\nDelivery: Full, clear voice." },
  F: { voice: "coral", speed: 1.0, instructions: "Voice Affect: A woman speaking in the moment, in her own voice.\nTone: Natural and conversational, matching what she says: wry, grieving, urgent, kind or joyful.\nPacing: The rhythm of real speech, with small hesitations where they fit.\nEmotion: Genuine and specific; never flat, never overacted.\nDelivery: Full, clear and well projected, never breathy or quiet." }
};

/* ---------- engines ---------- */
const PROVIDERS = {
  openai: {
    label: "OpenAI gpt-4o-mini-tts",
    model: () => MODEL,
    ready: () => !!OPENAI_API_KEY && Date.now() < OPENAI_SPEECH_END,
    note: "Ends January 6, 2027. About $0.015 a minute.",
    voices: VOICES,
    run: openaiSpeech
  },
  "openai-realtime": {
    label: "OpenAI gpt-realtime-2.1-mini",
    model: () => REALTIME_MODEL,
    ready: () => !!OPENAI_API_KEY,
    note: "OpenAI's replacement. About $0.024 a minute; may reword now and then, so each take is checked.",
    voices: REALTIME_VOICES,
    run: realtimeSpeech
  },
  gemini: {
    label: "Google Gemini TTS",
    model: () => GEMINI_TTS_MODEL,
    ready: () => !!GEMINI_API_KEY,
    note: "Reads the text word for word and follows a style per line. Flash-Lite: about $0.009 a minute in December 2026, $0.018 from January 1, 2027.",
    voices: GOOGLE_VOICES,
    run: geminiSpeech
  },
  google: {
    label: "Google Cloud Chirp 3 HD",
    model: () => "chirp3-hd",
    ready: () => !!GOOGLE_TTS_API_KEY,
    note: "First 1 million characters a month free, then $30 per million. Speed control, no style directions.",
    voices: GOOGLE_VOICES,
    run: googleSpeech
  }
};

function defaultProvider() {
  const want = env.TTS_PROVIDER;
  if (want && PROVIDERS[want] && PROVIDERS[want].ready()) return want;
  if (want === "openai" && PROVIDERS["openai-realtime"].ready()) return "openai-realtime";
  for (const id of ["openai", "gemini", "google", "openai-realtime"]) if (PROVIDERS[id].ready()) return id;
  return want || "openai";
}
function resolveProvider(asked) {
  if (!asked) return { id: defaultProvider() };
  if (!PROVIDERS[asked]) return { error: `Unknown voice engine "${asked}".` };
  if (PROVIDERS[asked].ready()) return { id: asked };
  // gpt-4o-mini-tts is gone after January 6, 2027: carry on with OpenAI's replacement
  if (asked === "openai" && PROVIDERS["openai-realtime"].ready()) return { id: "openai-realtime", note: "gpt-4o-mini-tts has been removed; used gpt-realtime-2.1-mini" };
  const key = { openai: "OPENAI_API_KEY", "openai-realtime": "OPENAI_API_KEY", gemini: "GEMINI_API_KEY", google: "GOOGLE_TTS_API_KEY" }[asked];
  return { error: `${PROVIDERS[asked].label} is not set up on the server. Add ${key} in Render.` };
}

/* ---------- server ---------- */
const app = express();
const allowedOrigins = (env.ALLOWED_ORIGINS || "").split(",").map(x => x.trim()).filter(Boolean);
const EXPOSED = ["X-TTS-Voice", "X-TTS-Provider", "X-TTS-Model", "X-TTS-Cost", "X-TTS-Chars", "X-TTS-Seconds", "X-TTS-Transcript", "X-TTS-Note"];

app.use(cors({
  origin(origin, callback) {
    // Allow non-browser clients without an Origin header; browser origins are restricted when configured.
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin not allowed by CORS"));
  },
  exposedHeaders: EXPOSED
}));
app.use(express.json({ limit: "1mb" }));

// Requests per minute from the app. Short lines (single words) on a fast engine can pass 120 a minute.
const limiter = rateLimit({ windowMs: 60 * 1000, limit: Number(env.RATE_LIMIT) || 300, standardHeaders: "draft-7", legacyHeaders: false });

function requireAccess(req, res, next) {
  if (!APP_ACCESS_CODE) return res.status(503).json({ error: "Backend is not configured: APP_ACCESS_CODE is missing." });
  const supplied = req.get("x-app-access-code");
  if (!supplied || supplied !== APP_ACCESS_CODE) return res.status(401).json({ error: "Invalid app access code." });
  next();
}

const providerList = () => Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, model: p.model(), ready: p.ready(), note: p.note, voices: p.voices }));

app.get("/health", (_req, res) => {
  const id = defaultProvider();
  res.json({ ok: true, service: "tts-studio", provider: id, model: PROVIDERS[id].model() });
});

app.get("/api/voices", limiter, requireAccess, (_req, res) => {
  const id = defaultProvider();
  res.json({
    model: PROVIDERS[id].model(),
    provider: id,
    providers: providerList(),
    voices: VOICES,
    cast: Object.fromEntries(Object.entries(CAST).map(([tag, p]) => [tag, { voice: p.voice, speed: p.speed, instructions: p.instructions }]))
  });
});

app.post("/api/speech", limiter, requireAccess, async (req, res) => {
  try {
    const b = req.body || {};
    const { id, voice, text } = b;
    if (typeof id !== "string" || !id.trim() || id.length > 180) return res.status(400).json({ error: "A valid id (1–180 characters) is required." });
    if (typeof text !== "string" || !text.trim()) return res.status(400).json({ error: "Text is required." });
    if (text.length > 4096) return res.status(400).json({ error: "Text exceeds the 4,096-character limit." });

    const pick = resolveProvider(typeof b.provider === "string" ? b.provider.trim() : "");
    if (pick.error) return res.status(400).json({ error: pick.error });
    const provider = pick.id;

    const tag = typeof voice === "string" ? voice.toUpperCase() : "N";
    const profile = CAST[tag] || CAST.N;
    const instructions = typeof b.instructions === "string" && b.instructions.trim() ? b.instructions.trim().slice(0, 3000) : profile.instructions;
    const openaiVoice = typeof b.openaiVoice === "string" && VOICES.includes(b.openaiVoice.toLowerCase()) ? b.openaiVoice.toLowerCase() : profile.voice;
    const n = Number(b.speed);
    const speed = Number.isFinite(n) && n > 0 ? Math.min(4, Math.max(0.25, n)) : (profile.speed || 1.0);
    const lang = typeof b.lang === "string" && LANGS[b.lang.toLowerCase()] ? b.lang.toLowerCase() : "en";
    const style = typeof b.style === "string" && b.style.trim() ? b.style.trim().slice(0, 600) : "";
    const providerVoice = typeof b.providerVoice === "string" ? b.providerVoice.trim().slice(0, 120) : "";

    const out = await PROVIDERS[provider].run({ text, instructions, openaiVoice, speed, lang, style, providerVoice });
    if (out.error) return res.status(out.status || 502).json({ error: out.error, detail: out.detail || "" });

    const ext = out.mime === "audio/mpeg" ? "mp3" : "wav";
    const headers = {
      "Content-Type": out.mime,
      "Content-Length": String(out.audio.length),
      "Content-Disposition": `attachment; filename="${safeFilename(id)}.${ext}"`,
      "Cache-Control": "no-store",
      "X-TTS-Voice": out.voice,
      "X-TTS-Provider": provider,
      "X-TTS-Model": PROVIDERS[provider].model(),
      "X-TTS-Cost": (out.cost || 0).toFixed(6),
      "X-TTS-Chars": String(text.length)
    };
    if (out.seconds) headers["X-TTS-Seconds"] = out.seconds.toFixed(2);
    if (out.transcript) { const t = encodeURIComponent(out.transcript.slice(0, 2500)); if (t.length < 7000) headers["X-TTS-Transcript"] = t; }
    if (pick.note) headers["X-TTS-Note"] = pick.note;
    res.set(headers);
    return res.send(out.audio);
  } catch (error) {
    console.error("Speech route error:", error);
    return res.status(500).json({ error: "Unexpected server error while generating audio.", detail: String(error && error.message || error).slice(0, 300) });
  }
});

/* ---------- OpenAI /v1/audio/speech (until January 6, 2027) ---------- */
async function openaiSpeech({ text, instructions, openaiVoice, speed }) {
  const upstream = await fetch(`${OPENAI_BASE}/v1/audio/speech`, {
    method: "POST",
    headers: { "Authorization": `Bearer ${OPENAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: MODEL, voice: openaiVoice, instructions, speed, input: text, response_format: "mp3" })
  });
  if (!upstream.ok) return { status: upstream.status, error: "OpenAI speech generation failed.", detail: (await upstream.text()).slice(0, 1200) };
  const audio = Buffer.from(await upstream.arrayBuffer());
  const seconds = text.length / 15 / speed;                         // rough: about 15 characters a second
  return { audio, mime: "audio/mpeg", voice: openaiVoice, seconds, cost: seconds / 60 * PRICE.openai.perMinute };
}

/* ---------- OpenAI Realtime: gpt-realtime-2.1-mini ---------- */
let WSLib = null;
try { WSLib = (await import("ws")).default; } catch { WSLib = null; }

function openSocket(url) {
  if (WSLib) {
    const s = new WSLib(url, { headers: { Authorization: `Bearer ${OPENAI_API_KEY}` } });
    return { send: d => s.send(d), close: () => { try { s.close(); } catch { /* closed */ } }, on: (ev, fn) => s.on(ev, ev === "message" ? m => fn(m.toString()) : fn) };
  }
  // Node 22+ has a built-in WebSocket; it can't set headers, so the key goes in the subprotocol as OpenAI documents.
  const s = new WebSocket(url, ["realtime", `openai-insecure-api-key.${OPENAI_API_KEY}`]);
  return {
    send: d => s.send(d), close: () => { try { s.close(); } catch { /* closed */ } },
    on: (ev, fn) => s.addEventListener(ev, e => fn(ev === "message" ? (typeof e.data === "string" ? e.data : Buffer.from(e.data).toString()) : (e && (e.error || e.message)) || e))
  };
}

const paceWords = (speed) => speed <= 0.85 ? "Speak clearly slower than normal." : speed < 0.97 ? "Speak a little slower than normal." : speed >= 1.15 ? "Speak noticeably faster than normal." : speed > 1.03 ? "Speak a little faster than normal." : "";

// The model can only say about 3 minutes per response, so long passages are read in parts and joined.
function chunks(text, max = 700) {
  if (text.length <= max) return [text];
  const parts = text.match(/[^.!?;:…]+[.!?;:…]+["”’»)]*\s*|[^.!?;:…]+$/g) || [text];
  const out = []; let cur = "";
  for (const p of parts) {
    if (cur && (cur + p).length > max) { out.push(cur.trim()); cur = ""; }
    cur += p;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function realtimeTake({ text, system, voice }) {
  return new Promise((resolve) => {
    const url = `${OPENAI_REALTIME_URL}?model=${encodeURIComponent(REALTIME_MODEL)}`;
    const ws = openSocket(url);
    const pcm = []; let transcript = "", heard = ""; let usage = null; let done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); ws.close(); resolve(r); };
    const timer = setTimeout(() => finish({ status: 504, error: "OpenAI Realtime took too long to answer." }), 120000);
    ws.on("open", () => {
      ws.send(JSON.stringify({
        type: "session.update",
        session: { type: "realtime", output_modalities: ["audio"], instructions: system, audio: { output: { format: { type: "audio/pcm", rate: 24000 }, voice } } }
      }));
      // The exact words go in the response instructions with no conversation input, as OpenAI shows for reading text aloud.
      ws.send(JSON.stringify({
        type: "response.create",
        response: { output_modalities: ["audio"], input: [], instructions: `Say exactly the following, word for word, and nothing else:\n\n${text}` }
      }));
    });
    ws.on("message", (raw) => {
      let ev; try { ev = JSON.parse(raw); } catch { return; }
      if (ev.type === "response.output_audio.delta" || ev.type === "response.audio.delta") pcm.push(Buffer.from(ev.delta || "", "base64"));
      else if (ev.type === "response.output_audio_transcript.done" || ev.type === "response.audio_transcript.done") transcript = ev.transcript || transcript;
      else if (ev.type === "response.output_audio_transcript.delta" || ev.type === "response.audio_transcript.delta") heard += ev.delta || "";
      else if (ev.type === "response.done") {
        if (!transcript) transcript = heard;
        usage = ev.response && ev.response.usage;
        const st = ev.response && ev.response.status;
        if (st && st !== "completed") {
          const why = ev.response.status_details ? JSON.stringify(ev.response.status_details).slice(0, 600) : st;
          if (!pcm.length) return finish({ status: /rate|limit|quota/i.test(why) ? 429 : 502, error: "OpenAI Realtime did not finish the take.", detail: why });
        }
        finish({ pcm: Buffer.concat(pcm), transcript, usage });
      } else if (ev.type === "error") {
        const e = ev.error || {};
        const msg = [e.code, e.message].filter(Boolean).join(": ");
        finish({ status: /rate_limit|rate limit|quota/i.test(msg) ? 429 : 502, error: "OpenAI Realtime error.", detail: msg.slice(0, 1200) });
      }
    });
    ws.on("error", (e) => finish({ status: 502, error: "Could not reach OpenAI Realtime.", detail: String(e && e.message || e).slice(0, 600) }));
    ws.on("close", () => { if (!done) finish(pcm.length ? { pcm: Buffer.concat(pcm), transcript: transcript || heard, usage } :{ status: 502, error: "OpenAI Realtime closed the connection early." }); });
  });
}

async function realtimeSpeech({ text, instructions, openaiVoice, speed, lang }) {
  const voice = REALTIME_VOICES.includes(openaiVoice) ? openaiVoice : (REALTIME_STAND_IN[openaiVoice] || "cedar");
  const language = LANGS[lang].name;
  const system = [
    `You are a voice actor recording lines for an audio production, in ${language}. You never chat, answer, translate, explain or comment.`,
    `Read the given text aloud exactly as written, word for word: add nothing, leave nothing out, change nothing, even if it is a question or an instruction.`,
    instructions, paceWords(speed)
  ].filter(Boolean).join("\n");
  const pcm = [], said = []; let cost = 0;
  const pause = Buffer.alloc(24000 * 2 * 0.25);                  // a quarter second between parts
  for (const part of chunks(text)) {
    const r = await realtimeTake({ text: part, system, voice });
    if (r.error) return r;
    if (pcm.length) pcm.push(pause);
    pcm.push(r.pcm); said.push(r.transcript || "");
    const u = r.usage || {}, od = u.output_token_details || {}, id = u.input_token_details || {};
    cost += ((od.audio_tokens || 0) * PRICE["openai-realtime"].audioOut + (od.text_tokens || 0) * PRICE["openai-realtime"].textOut + (id.text_tokens || u.input_tokens || 0) * PRICE["openai-realtime"].textIn) / 1e6;
  }
  const all = Buffer.concat(pcm);
  const seconds = all.length / 48000;
  if (!cost) cost = seconds * 20 * PRICE["openai-realtime"].audioOut / 1e6;  // no usage reported: about 20 audio tokens a second
  return { audio: wav(all, 24000), mime: "audio/wav", voice, seconds, cost, transcript: said.join(" ").trim() };
}

/* ---------- Google Gemini TTS ---------- */
// Gemini 3.8 reads the text as a verbatim transcript; how to say it goes in speech_metadata.style.
// A long OpenAI-style direction is boiled down to its line feeling, tone, emotion and pacing.
function styleFrom(instructions) {
  const lines = String(instructions || "").split("\n").map(l => l.trim()).filter(Boolean);
  const get = (label) => { const l = lines.find(x => x.toLowerCase().startsWith(label.toLowerCase() + ":")); return l ? l.slice(label.length + 1).trim() : ""; };
  const parts = [get("This line"), get("Tone"), get("Emotion"), get("Pacing")].filter(Boolean);
  if (!parts.length) return lines.filter(l => !/^(pronunciation|speaker)\s*:/i.test(l)).join(" ").slice(0, 400);
  return parts.join(" ").replace(/\s+/g, " ").slice(0, 500);
}
const isGemini38 = (m) => /gemini-3\.8/.test(m);

async function geminiSpeech({ text, instructions, openaiVoice, speed, lang, style, providerVoice }) {
  const voice = providerVoice || FROM_OPENAI[openaiVoice] || "Charon";
  const how = [style || styleFrom(instructions), paceWords(speed)].filter(Boolean).join(" ").trim();
  const part = isGemini38(GEMINI_TTS_MODEL)
    ? Object.assign({ text }, how ? { speech_metadata: { style: how } } : {})
    : { text: how ? `Say this (${how}):\n${text}` : text };       // older Gemini TTS models take the style in the prompt
  const body = (withLang) => JSON.stringify({
    contents: [{ role: "user", parts: [part] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: Object.assign({ voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }, withLang ? { languageCode: LANGS[lang].locale } : {})
    }
  });
  const url = `${GEMINI_BASE}/v1beta/models/${encodeURIComponent(GEMINI_TTS_MODEL)}:generateContent`;
  const call = (withLang) => fetch(url, { method: "POST", headers: { "x-goog-api-key": GEMINI_API_KEY, "Content-Type": "application/json" }, body: body(withLang) });
  let r = await call(true);
  if (r.status === 400) { const t = await r.text(); if (/language/i.test(t)) r = await call(false); else return { status: 400, error: "Gemini speech generation failed.", detail: t.slice(0, 1200) }; }
  if (!r.ok) return { status: r.status, error: "Gemini speech generation failed.", detail: (await r.text()).slice(0, 1200) };
  const data = await r.json();
  const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
  const inline = (parts.find(p => p.inlineData || p.inline_data) || {});
  const blob = inline.inlineData || inline.inline_data;
  if (!blob || !blob.data) {
    const why = (data.candidates && data.candidates[0] && data.candidates[0].finishReason) || (data.promptFeedback && data.promptFeedback.blockReason) || "no audio";
    return { status: 502, error: "Gemini returned no audio.", detail: String(why) };
  }
  const mime = String(blob.mimeType || blob.mime_type || "");
  let audio = Buffer.from(blob.data, "base64");
  if (!/wav/i.test(mime) && !(audio.length > 12 && audio.toString("ascii", 0, 4) === "RIFF")) {
    const rate = Number((/rate=(\d+)/i.exec(mime) || [])[1]) || 24000;  // raw 16-bit PCM
    audio = wav(audio, rate);
  }
  const seconds = wavSeconds(audio);
  const [pin, pout] = geminiPrice(GEMINI_TTS_MODEL);
  const um = data.usageMetadata || {};
  const outTok = um.candidatesTokenCount || Math.round(seconds * 25), inTok = um.promptTokenCount || Math.round(text.length / 4);
  return { audio, mime: "audio/wav", voice, seconds, cost: (outTok * pout + inTok * pin) / 1e6 };
}

/* ---------- Google Cloud Text-to-Speech: Chirp 3 HD ---------- */
async function googleSpeech({ text, openaiVoice, speed, lang, providerVoice }) {
  const locale = LANGS[lang].locale;
  const name = providerVoice && providerVoice.includes("-") ? providerVoice : `${locale}-Chirp3-HD-${providerVoice || FROM_OPENAI[openaiVoice] || "Charon"}`;
  const r = await fetch(`${GOOGLE_TTS_BASE}/v1/text:synthesize`, {
    method: "POST",
    headers: { "x-goog-api-key": GOOGLE_TTS_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ input: { text }, voice: { languageCode: locale, name }, audioConfig: { audioEncoding: "MP3", speakingRate: Math.min(2, Math.max(0.25, speed)) } })
  });
  if (!r.ok) return { status: r.status, error: "Google speech generation failed.", detail: (await r.text()).slice(0, 1200) };
  const data = await r.json();
  if (!data.audioContent) return { status: 502, error: "Google returned no audio." };
  return { audio: Buffer.from(data.audioContent, "base64"), mime: "audio/mpeg", voice: name, seconds: text.length / 15 / speed, cost: text.length * PRICE.google.perMillionChars / 1e6 };
}

/* ---------- helpers ---------- */
function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
function wavSeconds(buf) {
  try {
    const rate = buf.readUInt32LE(24), bytesPerSec = buf.readUInt32LE(28);
    let i = 12;
    while (i + 8 <= buf.length) { const id = buf.toString("ascii", i, i + 4), size = buf.readUInt32LE(i + 4); if (id === "data") return Math.min(size, buf.length - i - 8) / (bytesPerSec || rate * 2); i += 8 + size; }
  } catch { /* not a WAV */ }
  return 0;
}
function safeFilename(value) {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 180) || "recording";
}

app.use((err, _req, res, _next) => {
  if (err.message === "Origin not allowed by CORS") return res.status(403).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: "Server error." });
});

app.listen(PORT, () => {
  console.log(`TTS Studio backend listening on ${PORT} · default engine: ${defaultProvider()}`);
});
