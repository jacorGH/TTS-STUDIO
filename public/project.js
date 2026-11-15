/* TTS Studio — whole-project queue, English and Spanish together.
   Paste the address of either language's index (e.g. https://YOU.github.io/the-way/dub/en/index.json). The queue
   loads every language next to it (dub/en, dub/es), pairs batches by file name, and records them one line at a time.
   Each language has its own voices (voices.json), pronunciation guide (pronounce.json) and, optionally, a Scripture
   batch (scripture.json) saved from the game. Recordings are stored in this browser: English by line id (as before),
   other languages as "<lang>:<id>". Exports are one ZIP per batch, with audio/en/ and audio/es/ inside.
   Uses settings(), headers(), dbGet(), dbPut(), dbDeletePrefix(), safeFilename(), showToast(), testConnection() and
   parseBatch() from app.js. */
(function () {
  const LANGS = ['en', 'es'];
  const NAMES = { en: 'English', es: 'Español' };
  const P = { url: '', root: '', L: {}, rows: [], running: false, stop: false, pace: 250, zipBytes: 150 * 1024 * 1024 };
  const LS_URL = 'tts_index_url', LS_EXPORTED = 'tts_exported_ids', LS_SKIP = 'tts_skip_live', LS_REDO = 'tts_redo_ids', LS_LANGS = 'tts_langs';
  const el = (id) => document.getElementById(id);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const getSet = (k) => { try { return new Set(JSON.parse(localStorage.getItem(k) || '[]')); } catch { return new Set(); } };
  const putSet = (k, s) => localStorage.setItem(k, JSON.stringify(Array.from(s)));
  const keyOf = (lang, id) => (lang === 'en' ? id : lang + ':' + id);
  const useLang = (lang) => { try { const on = JSON.parse(localStorage.getItem(LS_LANGS) || '{}'); return on[lang] !== false; } catch { return true; } };

  // ---------- voices and pronunciation, per language ----------
  let SERVER_CAST = null;
  async function loadServerCast() {
    try { const r = await fetch(settings().base + '/api/voices', { headers: headers() }); if (r.ok) SERVER_CAST = (await r.json()).cast || null; } catch { SERVER_CAST = null; }
  }
  async function getJSON(url) { try { const r = await fetch(url, { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; } }
  function guideRegex(names) {
    const keys = Object.keys(names || {}).sort((a, b) => b.length - a.length).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return keys.length ? new RegExp('\\b(' + keys.join('|') + ')(?![a-z])', 'g') : null;
  }
  const roleOf = (item) => String((item && item.voice) || 'N').toUpperCase();
  const langOf = (item) => String((item && item.lang) || 'en').toLowerCase();
  // Direction for one line: the role's direction, context for this kind of line and its speaker, and any names in it.
  window.ttsInstructions = function (item) {
    if (!item || !item.text) return '';
    const L = P.L[langOf(item)] || P.L.en || {};
    const tag = roleOf(item);
    const g = L.cast && L.cast.cast && (L.cast.cast[tag] || L.cast.cast.N);
    const s = SERVER_CAST && (SERVER_CAST[tag] || SERVER_CAST.N);
    const parts = [];
    const base = (g && g.instructions) || (s && s.instructions) || '';
    if (base) parts.push(base);
    const kind = L.cast && L.cast.kinds && item.kind && L.cast.kinds[item.kind];
    if (kind) parts.push(kind);
    if (item.speaker) parts.push('Speaker: ' + item.speaker + '.');
    const found = L.re ? [...new Set((item.text.match(L.re) || []))] : [];
    if (found.length) parts.push('Pronunciation: say ' + found.map((n) => n + ' as ' + L.names[n]).join('; ') + '. Capitals mark the stressed syllable; say the names naturally, never spelled out.');
    if (!g && !kind && !item.speaker && !found.length) return '';
    return parts.join('\n').slice(0, 3000);
  };
  window.ttsVoiceFor = function (item) {
    const L = P.L[langOf(item)] || P.L.en || {};
    const g = L.cast && L.cast.cast && (L.cast.cast[roleOf(item)] || L.cast.cast.N);
    const mult = Number(localStorage.getItem('tts_speed') || 1) || 1;
    const out = {};
    if (g && g.voice) out.openaiVoice = g.voice;
    const sp = ((g && g.speed) || 1) * mult;
    if (Math.abs(sp - 1) > 0.001) out.speed = Math.round(sp * 100) / 100;
    return out;
  };

  // ---------- loading ----------
  async function lines(lang, file) {
    const L = P.L[lang];
    if (L.cache.has(file)) return L.cache.get(file);
    const r = await fetch(L.base + file, { cache: 'no-store' });
    if (!r.ok) throw new Error('Could not load ' + lang + '/' + file + ' (HTTP ' + r.status + ')');
    const list = (await r.json()).map((it) => Object.assign({}, it, { lang }));
    L.cache.set(file, list);
    return list;
  }
  async function loadIndex() {
    const url = el('indexUrl').value.trim();
    if (!/^https?:\/\//.test(url)) { showToast('Paste the full address of index.json.'); return; }
    localStorage.setItem(LS_URL, url);
    el('projectStatus').textContent = 'Loading…';
    P.url = url; P.L = {}; P.rows = []; live.clear();
    // the game's root is two folders above dub/<lang>/index.json
    P.root = new URL('../../', url).href;
    await loadServerCast();
    const notes = [];
    for (const lang of LANGS) {
      const base = P.root + 'dub/' + lang + '/';
      const idx = await getJSON(base + 'index.json');
      if (!idx || !Array.isArray(idx.batches)) continue;
      const cast = await getJSON(base + (idx.cast || 'voices.json'));
      const guide = await getJSON(base + (idx.pronunciation || 'pronounce.json'));
      const names = guide ? guide.names || guide : {};
      // Batches the index lists as coming from the game (Scripture in the installed Bible) are used once the file is there.
      const batches = [], waiting = [];
      for (const b of idx.batches) {
        if (b.fromGame) {
          const f = await getJSON(base + b.file);
          if (Array.isArray(f) && f.length) batches.push({ file: b.file, title: b.title || b.file }); else waiting.push(b.file);
        } else batches.push({ file: b.file, title: b.title || b.file });
      }
      if (waiting.length) notes.push(NAMES[lang] + ': add ' + waiting.join(', ') + ' from the game (?dev → Recorded voices → Scripture batch) into dub/' + lang + '/');
      // Other Scripture batches saved from the game, even if the index does not list them
      const VERSIONS = { en: ['WEB', 'ASV', 'KJV'], es: ['RV1909', 'RV1858', 'RVR1960'] };
      for (const name of ['scripture.json'].concat((VERSIONS[lang] || []).map((v) => 'scripture-' + lang + '-' + v + '.json'))) {
        if (idx.batches.some((b) => b.file === name)) continue;
        const scr = await getJSON(base + name);
        if (Array.isArray(scr) && scr.length) {
          const ver = (/scripture-[a-z]+-([A-Za-z0-9]+)\.json/.exec(name) || [])[1];
          batches.push({ file: name, title: (lang === 'es' ? 'Escritura' : 'Scripture') + (ver ? ' (' + ver + ')' : '') });
        }
      }
      P.L[lang] = { base, idx, cast, names, re: guideRegex(names), batches, cache: new Map() };
      notes.push(NAMES[lang] + ': ' + batches.length + ' batches' + (cast ? '' : ', no voices.json') + (Object.keys(names).length ? ', ' + Object.keys(names).length + ' names' : ''));
    }
    if (!Object.keys(P.L).length) { el('projectStatus').textContent = 'No index found at that address.'; return; }
    // pair batches by file name
    const byStem = new Map();
    for (const lang of Object.keys(P.L)) for (const b of P.L[lang].batches) {
      const stem = b.file.replace(/\.json$/i, '');
      const row = byStem.get(stem) || { stem, title: b.title, parts: {} };
      if (lang === 'en' || !row.title) row.title = b.title;
      row.parts[lang] = { file: b.file, done: 0, total: 0 };
      byStem.set(stem, row);
    }
    P.rows = Array.from(byStem.values());
    el('guideStatus').textContent = notes.join(' · ');
    renderList();
    el('projectStatus').textContent = 'Counting what is already recorded…';
    for (const row of P.rows) { await countRow(row); renderRow(row); }
    summarize();
    showToast(P.rows.length + ' batches loaded');
  }
  async function countRow(row) {
    for (const lang of Object.keys(row.parts)) {
      const part = row.parts[lang];
      try {
        const list = await lines(lang, part.file);
        let n = 0; for (const it of list) if ((await dbGet(keyOf(lang, it.id))) instanceof Blob) n++;
        part.done = n; part.total = list.length;
      } catch { /* leave as is */ }
    }
  }

  // ---------- the list ----------
  function renderList() {
    const box = el('projectList');
    box.className = 'line-list'; box.innerHTML = '';
    P.rows.forEach((row) => {
      const r = document.createElement('div');
      r.className = 'line-item project-row'; r.dataset.stem = row.stem;
      r.innerHTML = '<div class="line-top"><span class="line-id project-title"></span></div><div class="project-langs"></div>' +
        '<div class="project-actions"><button class="text-button" data-act="run">Record</button><button class="text-button" data-act="export">Export</button><button class="text-button" data-act="open">Open</button><button class="text-button" data-act="redo">Re-record</button></div>';
      r.querySelector('.project-title').textContent = row.title;
      r.querySelector('[data-act=run]').addEventListener('click', () => runAll([row]));
      r.querySelector('[data-act=export]').addEventListener('click', () => exportNew([row]));
      r.querySelector('[data-act=open]').addEventListener('click', () => openBatch(row));
      r.querySelector('[data-act=redo]').addEventListener('click', () => redoBatch(row));
      box.appendChild(r);
      renderRow(row);
    });
  }
  const complete = (row) => Object.keys(row.parts).filter(useLang).every((l) => row.parts[l].total && row.parts[l].done >= row.parts[l].total);
  function applyFilter() {
    const q = (el('projectSearch') && el('projectSearch').value || '').trim().toLowerCase();
    const only = el('onlyIncomplete') && el('onlyIncomplete').checked;
    let shown = 0;
    P.rows.forEach((row) => {
      const r = el('projectList').querySelector('[data-stem="' + CSS.escape(row.stem) + '"]'); if (!r) return;
      const hit = (!q || (row.title + ' ' + row.stem).toLowerCase().includes(q)) && (!only || !complete(row));
      r.hidden = !hit; if (hit) shown++;
    });
    const doneN = P.rows.filter(complete).length;
    if (el('projectFoldTitle')) el('projectFoldTitle').textContent = 'Batches: ' + P.rows.length + ' · ' + doneN + ' complete' + (shown !== P.rows.length ? ' · showing ' + shown : '');
  }
  function renderRow(row) {
    const r = el('projectList').querySelector('[data-stem="' + CSS.escape(row.stem) + '"]');
    if (!r) return;
    const lg = r.querySelector('.project-langs'); lg.innerHTML = '';
    Object.keys(row.parts).forEach((lang) => {
      const p = row.parts[lang];
      const d = document.createElement('div'); d.className = 'project-lang' + (p.total && p.done >= p.total ? ' project-done' : '');
      d.innerHTML = '<span class="line-voice project-count"></span><div class="project-bar"><div></div></div>';
      d.querySelector('.project-count').textContent = lang.toUpperCase() + ' ' + (p.done || 0) + ' / ' + (p.total || '…');
      d.querySelector('.project-bar div').style.width = (p.total ? Math.round((p.done / p.total) * 100) : 0) + '%';
      lg.appendChild(d);
    });
    r.classList.toggle('project-active', P.active === row.stem);
    applyFilter();
  }
  function summarize() {
    const parts = [];
    for (const lang of Object.keys(P.L)) {
      let d = 0, t = 0; P.rows.forEach((row) => { const p = row.parts[lang]; if (p) { d += p.done || 0; t += p.total || 0; } });
      parts.push(NAMES[lang] + ' ' + d + ' / ' + t);
    }
    el('projectStatus').textContent = P.rows.length + ' batches · ' + parts.join(' · ') + ' lines recorded on this device';
    el('projectRun').disabled = P.running || !P.rows.length;
    el('projectStop').disabled = !P.running;
    el('projectExport').disabled = P.running || !P.rows.length;
  }
  async function openBatch(row) {
    const lang = row.parts.en ? 'en' : Object.keys(row.parts)[0];
    try {
      const list = await lines(lang, row.parts[lang].file);
      window.ttsBatchName = row.stem; window.ttsBatchLang = lang;
      el('jsonInput').value = JSON.stringify(list, null, 1);
      parseBatch();
      el('batchPanel').scrollIntoView({ behavior: 'smooth' });
    } catch (e) { showToast(e.message); }
  }

  // ---------- generating ----------
  const live = new Map();
  async function isLive(lang, id) {
    const k = lang + ':' + id;
    if (live.has(k)) return live.get(k);
    let ok = false;
    try { const r = await fetch(P.root + 'audio/' + lang + '/' + safeFilename(id) + '.mp3', { method: 'HEAD', cache: 'no-store' }); ok = r.ok; } catch { ok = false; }
    live.set(k, ok);
    return ok;
  }
  function retryAfter(text) {
    const m = /try again in\s*(?:(\d+)h)?\s*(?:(\d+)m(?!s))?\s*(?:([\d.]+)s)?/i.exec(text || '');
    if (!m) return 0;
    return ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000;
  }
  async function countdown(ms, why) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (P.stop) throw new Error('Stopped.');
      const left = Math.ceil((until - Date.now()) / 60000);
      el('projectProgress').textContent = why + ' Resuming at about ' + new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + ' (' + left + ' min). Keep this app open, or tap Run all later.';
      await wait(Math.min(30000, until - Date.now()));
    }
  }
  async function speak(item) {
    for (let attempt = 0; attempt < 8; attempt++) {
      let response;
      const instructions = window.ttsInstructions(item);
      try {
        response = await fetch(settings().base + '/api/speech', { method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ id: item.id, voice: item.voice, text: item.text }, window.ttsVoiceFor(item), instructions ? { instructions } : {})) });
      } catch (e) { el('projectProgress').textContent = 'Waiting for the server to wake… (' + (attempt + 1) + ')'; await wait(15000); continue; }
      if (response.ok) return await response.blob();
      const d = await response.json().catch(() => ({}));
      const msg = String(d.detail || d.error || '');
      if (response.status === 429 || /rate limit/i.test(msg)) {
        const ms = retryAfter(msg) || 61000;
        if (/per day|RPD/i.test(msg)) await countdown(ms + 30000, 'OpenAI’s daily limit is reached' + (/Limit (\d+)/.exec(msg) ? ' (' + /Limit (\d+)/.exec(msg)[1] + ' requests a day)' : '') + '.');
        else { P.pace = Math.min(30000, Math.max(P.pace * 2, 5000)); await countdown(ms + 2000, 'OpenAI’s per-minute limit; slowing down.'); }
        continue;
      }
      if (response.status >= 500 && attempt < 5) { await wait(8000); continue; }
      throw new Error(msg || 'HTTP ' + response.status);
    }
    throw new Error('The server did not respond after several tries.');
  }
  // ---------- is a take complete? ----------
  // gpt-4o-mini-tts now and then leaves off the end of a line ("I counted his fingers" simply isn't there). A complete
  // take lasts about as long as its text: with the pauses taken out, The Way's recordings run near these many characters
  // a second (measured on 1,450 of them). A take far faster than that is missing words, so it is recorded again, up
  // to three takes, and the longest is kept. Lines that still sound short are listed for you to listen to.
  const CPS = { en: { N: 16.2, M: 19.1, F: 19.6, W: 17.9, S: 16.2 }, es: { N: 14.8, M: 16.6, F: 17.0, W: 16.3, S: 14.8 } };
  const LS_CUT = 'tts_maybe_cut';
  async function speechSeconds(blob) {
    const buf = await blob.arrayBuffer();
    let ab;
    try { ab = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(buf.slice(0)); }
    catch (e) { const AC = window.AudioContext || window.webkitAudioContext; const ctx = new AC(); ab = await new Promise((r, j) => ctx.decodeAudioData(buf.slice(0), r, j)); if (ctx.close) ctx.close(); }
    const d = ab.getChannelData(0), win = Math.max(1, Math.round(ab.sampleRate * 0.02)), thr = Math.pow(10, -38 / 20), minGap = 9;
    let voiced = 0, gap = 0, started = false;
    for (let i = 0; i + win <= d.length; i += win) {
      let sum = 0; for (let k = i; k < i + win; k++) sum += d[k] * d[k];
      if (Math.sqrt(sum / win) >= thr) { if (started && gap < minGap) voiced += gap; gap = 0; voiced++; started = true; }
      else gap++;
    }
    return voiced * 0.02;   // seconds of speech: pauses of 0.18 s or more left out, short ones counted
  }
  async function checkTake(blob, item, lang) {
    const text = String(item.text || '');
    if (text.length < 40 || item.kind === 'scripture') return { ok: true, speech: 0 };
    let sec = 0; try { sec = await speechSeconds(blob); } catch (e) { return { ok: true, speech: 0 }; }
    if (!sec) return { ok: true, speech: 0 };
    const mult = Number(localStorage.getItem('tts_speed') || 1) || 1;
    const base = ((CPS[lang] || CPS.en)[roleOf(item)] || 16) * mult;
    return { ok: text.length / sec <= base * 1.2, speech: sec };
  }
  async function speakComplete(item, lang, where) {
    let best = null;
    for (let take = 1; take <= 3; take++) {
      const blob = await speak(item);
      const c = await checkTake(blob, item, lang);
      if (c.ok) { const cut = getSet(LS_CUT); if (cut.delete(keyOf(lang, item.id))) putSet(LS_CUT, cut); return blob; }
      if (!best || c.speech > best.speech) best = { blob, speech: c.speech };
      if (take < 3) { el('projectProgress').textContent = where + ': that take sounded cut short, recording it again (take ' + (take + 1) + ' of 3)'; await wait(P.pace); }
    }
    const cut = getSet(LS_CUT); cut.add(keyOf(lang, item.id)); putSet(LS_CUT, cut);
    showCutList();
    return best.blob;
  }
  // the lines that still sounded short after three takes: listen, and re-record any that really are cut
  async function showCutList() {
    let box = el('cutList');
    if (!box) { box = document.createElement('div'); box.id = 'cutList'; box.className = 'cut-list'; el('projectProgress').parentNode.after(box); }
    const keys = [...getSet(LS_CUT)];
    if (!keys.length) { box.innerHTML = ''; return; }
    box.innerHTML = '<details><summary>' + keys.length + ' recording' + (keys.length > 1 ? 's' : '') + ' may still be cut short. Listen to check.</summary><ul></ul><button class="secondary-button" type="button" id="cutClear">Clear this list</button></details>';
    const ul = box.querySelector('ul');
    for (const k of keys) {
      const li = document.createElement('li');
      li.textContent = k + ' ';
      const b = document.createElement('button'); b.type = 'button'; b.className = 'secondary-button'; b.textContent = 'Play';
      b.onclick = async () => { const blob = await dbGet(k); if (blob instanceof Blob) { const a = new Audio(URL.createObjectURL(blob)); a.play(); } else showToast('Not on this device anymore.'); };
      li.appendChild(b); ul.appendChild(li);
    }
    el('cutClear').onclick = () => { putSet(LS_CUT, new Set()); showCutList(); };
  }
  async function runAll(only) {
    if (!P.rows.length || P.running) return;
    const rows = Array.isArray(only) ? only : P.rows;
    if (!(await testConnection(false))) { showToast('Connect to your backend first (Settings).'); return; }
    P.running = true; P.stop = false; summarize();
    const skipLive = el('skipLive').checked;
    try {
      for (const row of rows) {
        for (const lang of Object.keys(row.parts)) {
          if (P.stop || !useLang(lang)) continue;
          const part = row.parts[lang];
          const list = await lines(lang, part.file);
          P.active = row.stem; renderRow(row);
          for (let i = 0; i < list.length; i++) {
            if (P.stop) break;
            const item = list[i], key = keyOf(lang, item.id);
            if ((await dbGet(key)) instanceof Blob) continue;
            if (skipLive && !getSet(LS_REDO).has(key) && (await isLive(lang, item.id))) continue;
            el('projectProgress').textContent = row.title + ' · ' + NAMES[lang] + ' · line ' + (i + 1) + ' of ' + list.length;
            const blob = await speakComplete(item, lang, row.title + ' · ' + NAMES[lang] + ' · line ' + (i + 1));
            await dbPut(key, blob);
            const rd = getSet(LS_REDO); if (rd.delete(key)) putSet(LS_REDO, rd);
            part.done++; renderRow(row); summarize();
            await wait(P.pace);
          }
        }
        P.active = null; renderRow(row);
        if (P.stop) break;
      }
      el('projectProgress').textContent = P.stop ? 'Stopped. Tap Run all (or Record on a batch) to carry on.' : (rows.length === 1 ? '“' + rows[0].title + '” is recorded. Tap Export on it to download it.' : 'All batches done.');
      if (!P.stop) showToast(rows.length === 1 ? 'Batch recorded.' : 'Every batch is recorded.');
    } catch (e) {
      el('projectProgress').textContent = e.message === 'Stopped.' ? 'Stopped. Tap Run all to carry on.' : 'Paused: ' + e.message + ' Tap Run all to retry.';
      if (e.message !== 'Stopped.') showToast(e.message);
    } finally { P.running = false; P.active = null; summarize(); P.rows.forEach(renderRow); }
  }

  // ---------- making exports smaller: decode at 24 kHz and re-encode as mono MP3 with lamejs (as in audio-compress-test.html) ----------
  function loadLame() {
    if (window.lamejs) return Promise.resolve(true);
    return new Promise((res) => { const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/lamejs/1.2.1/lame.min.js'; s.onload = () => res(!!window.lamejs); s.onerror = () => res(false); document.head.appendChild(s); });
  }
  const BRT = { 1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] };
  function mp3Kbps(b) {
    let i = 0;
    if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) i = 10 + ((b[6] & 0x7f) << 21 | (b[7] & 0x7f) << 14 | (b[8] & 0x7f) << 7 | (b[9] & 0x7f));
    for (; i < b.length - 4; i++) {
      if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) continue;
      const ver = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3, bri = (b[i + 2] >> 4) & 15, sri = (b[i + 2] >> 2) & 3;
      if (ver === 1 || layer !== 1 || bri === 0 || bri === 15 || sri === 3) continue;
      return BRT[ver === 3 ? 1 : 2][bri];
    }
    return 0;
  }
  async function shrink(blob, kbps) {
    const buf = await blob.arrayBuffer();
    const now = mp3Kbps(new Uint8Array(buf));
    if (now && now <= kbps) return blob;                       // already small enough
    let ab;
    try { ab = await new OfflineAudioContext(1, 1, 24000).decodeAudioData(buf.slice(0)); }
    catch (e) { const AC = window.AudioContext || window.webkitAudioContext; const ctx = new AC(); ab = await new Promise((r, j) => ctx.decodeAudioData(buf.slice(0), r, j)); if (ctx.close) ctx.close(); }
    const n = ab.length, x = new Float32Array(n);
    for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < n; i++) x[i] += d[i] / ab.numberOfChannels; }
    const pcm = new Int16Array(n);
    for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, x[i])); pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff; }
    const enc = new lamejs.Mp3Encoder(1, ab.sampleRate, kbps), parts = [];
    for (let i = 0; i < n; i += 1152) { const o = enc.encodeBuffer(pcm.subarray(i, i + 1152)); if (o.length) parts.push(new Int8Array(o)); }
    const end = enc.flush(); if (end.length) parts.push(new Int8Array(end));
    const out = new Blob(parts, { type: 'audio/mpeg' });
    return out.size > 0 && out.size < blob.size ? out : blob;
  }

  // ---------- exporting: everything new in one ZIP, with audio/en/ and audio/es/ inside ----------
  // (split into parts only if it would pass P.zipBytes, which iPhone Safari may not have the memory to build)
  async function exportNew(only) {
    if (!window.JSZip) { showToast('ZIP library did not load. Check your connection.'); return; }
    const rows = Array.isArray(only) ? only : P.rows;
    const done = getSet(LS_EXPORTED);
    const items = [];
    for (const row of rows) for (const lang of Object.keys(row.parts)) for (const it of await lines(lang, row.parts[lang].file)) {
      const key = keyOf(lang, it.id); if (done.has(key)) continue;
      const blob = await dbGet(key); if (blob instanceof Blob) items.push([lang, it.id, key, blob]);
    }
    if (!items.length) { showToast('Nothing new to export.'); return; }
    el('projectExport').disabled = true;
    // optionally make each recording smaller first
    const kbps = el('shrinkOn') && el('shrinkOn').checked ? Number(el('shrinkKbps').value) || 48 : 0;
    if (kbps) {
      if (!(await loadLame())) { showToast('The MP3 encoder did not load, so the export is not made smaller. Check your connection.'); }
      else {
        let was = 0, now = 0, failedN = 0;
        for (let i = 0; i < items.length; i++) {
          was += items[i][3].size;
          if (i % 5 === 0) { el('projectProgress').textContent = 'Making recordings smaller (' + kbps + ' kbps)… ' + (i + 1) + ' of ' + items.length; await wait(0); }
          try { items[i][3] = await shrink(items[i][3], kbps); } catch (e) { failedN++; }
          now += items[i][3].size;
        }
        showToast('Recordings ' + Math.round((1 - now / was) * 100) + '% smaller' + (failedN ? ' (' + failedN + ' kept as they were)' : ''));
      }
    }
    const total = items.reduce((n, x) => n + x[3].size, 0);
    const parts = Math.max(1, Math.ceil(total / P.zipBytes));
    const stamp = new Date().toISOString().slice(0, 10);
    let part = 1, zip = new JSZip(), bytes = 0, keys = [], files = 0;
    const flush = async () => {
      if (!keys.length) return;
      const name = 'the-way-audio-' + (rows.length === 1 ? rows[0].stem.replace(/[^a-zA-Z0-9._-]+/g, '-') + '-' : '') + stamp + (parts > 1 ? '-part' + part : '') + '.zip';
      el('projectProgress').textContent = 'Packing ' + name + ' (' + keys.length + ' recordings)…';
      const content = await zip.generateAsync({ type: 'blob', compression: 'STORE', streamFiles: true });
      const url = URL.createObjectURL(content), a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      keys.forEach((k) => done.add(k)); putSet(LS_EXPORTED, done);
      files++; part++; zip = new JSZip(); bytes = 0; keys = [];
      await wait(1500);
    };
    for (const [lang, id, key, blob] of items) {
      if (bytes + blob.size > P.zipBytes && keys.length) await flush();
      zip.folder('audio/' + lang).file(safeFilename(id) + '.mp3', blob); bytes += blob.size; keys.push(key);
    }
    await flush();
    const langs = [...new Set(items.map((x) => x[0]))].map((l) => 'audio/' + l).join(' and ');
    el('projectProgress').textContent = 'Exported ' + items.length + ' recordings (' + Math.round(total / 1048576) + ' MB) in ' + (files === 1 ? 'one ZIP' : files + ' ZIP parts') + ', with ' + langs + ' inside. Unzip into the game folder and push.';
    summarize();
  }

  // ---------- re-recording ----------
  async function forget(keys) {
    const rd = getSet(LS_REDO), ex = getSet(LS_EXPORTED);
    for (const k of keys) { await dbDeletePrefix(k); rd.add(k); ex.delete(k); }
    putSet(LS_REDO, rd); putSet(LS_EXPORTED, ex);
  }
  async function redoBatch(row) {
    const langs = Object.keys(row.parts).filter(useLang);
    if (!confirm('Re-record “' + row.title + '” in ' + langs.map((l) => NAMES[l]).join(' and ') + '? Its recordings on this device are cleared and made again on the next run (even if already published), then included in the next export.')) return;
    const keys = [];
    for (const lang of langs) for (const it of await lines(lang, row.parts[lang].file)) keys.push(keyOf(lang, it.id));
    await forget(keys);
    await countRow(row); renderRow(row); summarize();
    showToast(keys.length + ' lines queued to re-record.');
  }
  async function redoName() {
    const word = el('redoWord').value.trim();
    if (!word || !P.rows.length) { showToast('Load the index and type a name first.'); return; }
    const rx = new RegExp('\\b' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-z])', 'i');
    const keys = [];
    for (const row of P.rows) for (const lang of Object.keys(row.parts)) for (const it of await lines(lang, row.parts[lang].file)) if (rx.test(it.text)) keys.push(keyOf(lang, it.id));
    if (!keys.length) { showToast('No spoken line contains “' + word + '”.'); return; }
    if (!confirm('Re-record ' + keys.length + ' line' + (keys.length > 1 ? 's' : '') + ' containing “' + word + '”?')) return;
    await forget(keys);
    for (const row of P.rows) { await countRow(row); renderRow(row); }
    summarize();
    showToast(keys.length + ' line' + (keys.length > 1 ? 's' : '') + ' queued to re-record.');
  }
  function resetExported() {
    if (!confirm('Forget which recordings were already exported? The next export will include everything recorded on this device.')) return;
    localStorage.removeItem(LS_EXPORTED); showToast('Export history cleared.');
  }

  // ---------- wiring ----------
  el('indexUrl').value = localStorage.getItem(LS_URL) || '';
  el('skipLive').checked = localStorage.getItem(LS_SKIP) !== 'off';
  el('skipLive').addEventListener('change', () => localStorage.setItem(LS_SKIP, el('skipLive').checked ? 'on' : 'off'));
  if (el('shrinkOn')) {
    el('shrinkOn').checked = localStorage.getItem('tts_shrink') !== 'off';
    el('shrinkKbps').value = localStorage.getItem('tts_shrink_kbps') || '48';
    el('shrinkOn').addEventListener('change', () => localStorage.setItem('tts_shrink', el('shrinkOn').checked ? 'on' : 'off'));
    el('shrinkKbps').addEventListener('change', () => localStorage.setItem('tts_shrink_kbps', el('shrinkKbps').value));
  }
  el('genSpeed').value = localStorage.getItem('tts_speed') || '1';
  el('genSpeed').addEventListener('change', () => localStorage.setItem('tts_speed', el('genSpeed').value));
  LANGS.forEach((lang) => {
    const cb = el('lang_' + lang); if (!cb) return;
    cb.checked = useLang(lang);
    cb.addEventListener('change', () => { let on = {}; try { on = JSON.parse(localStorage.getItem(LS_LANGS) || '{}'); } catch { /* ignore */ } on[lang] = cb.checked; localStorage.setItem(LS_LANGS, JSON.stringify(on)); });
  });
  el('projectLoad').addEventListener('click', loadIndex);
  el('projectRun').addEventListener('click', () => runAll());
  if (el('projectSearch')) el('projectSearch').addEventListener('input', applyFilter);
  if (el('onlyIncomplete')) { el('onlyIncomplete').checked = localStorage.getItem('tts_only_incomplete') === 'on'; el('onlyIncomplete').addEventListener('change', () => { localStorage.setItem('tts_only_incomplete', el('onlyIncomplete').checked ? 'on' : 'off'); applyFilter(); }); }
  el('projectStop').addEventListener('click', () => { P.stop = true; el('projectStop').disabled = true; el('projectProgress').textContent = 'Stopping after this line…'; });
  el('projectExport').addEventListener('click', () => exportNew());
  el('projectReset').addEventListener('click', resetExported);
  el('redoButton').addEventListener('click', redoName);
  if (el('indexUrl').value) loadIndex();
  showCutList();
})();
