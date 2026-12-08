/* TTS Studio — whole-project queue, English and Spanish together.
   Paste the address of either language's index (e.g. https://YOU.github.io/the-way/dub/en/index.json). The queue
   loads every language next to it (dub/en, dub/es), pairs batches by file name, and records them one line at a time.
   Each language has its own voices (voices.json), pronunciation guide (pronounce.json) and, optionally, a Scripture
   batch (scripture.json) saved from the game. Recordings are stored in this browser: English by line id (as before),
   other languages as "<lang>:<id>". Exports are one ZIP per batch, with audio/en/ and audio/es/ inside.
   Uses settings(), headers(), dbGet(), dbPut(), dbDeletePrefix(), safeFilename(), showToast(), testConnection() and
   parseBatch() from app.js. */
(function () {
  const LANGS = ['en', 'es', 'it'];
  const NAMES = { en: 'English', es: 'Español', it: 'Italiano' };
  const P = { url: '', root: '', project: '', L: {}, rows: [], running: false, stop: false, pace: 250, zipBytes: 150 * 1024 * 1024 };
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
  // ---------- the feeling of one line ----------
  // The role's direction is the same for every line it speaks, so on its own an exclamation like "I have seen the Lord!"
  // is read as evenly as a quiet aside. This reads each line for its feeling (its punctuation, and words of joy, grief,
  // fear, anger, wonder or secrecy) and puts a short direction for that line first, where the voice weighs it most.
  // A line in the game's files can also carry its own "direction", which is used instead.
  const words = (list) => new RegExp('(?<!\\p{L})(?:' + list.replace(/\\w\*/g, '\\p{L}*') + ')(?!\\p{L})', 'iu');
  const MOODS = {
    en: {
      anger: words('blasphem\\w*|hypocrites?|vipers?|woe to|crucify|away with|how dare|liars?|cursed?|stone (?:him|her)|be silent'),
      fear: words('afraid|fear\\w*|terrif\\w*|trembl\\w*|danger\\w*|hide|hiding|arrest\\w*|flee|hurry|quickly|look out'),
      grief: words('wept|weep\\w*|tears?|mourn\\w*|griev\\w*|sorrow\\w*|dead|died|dying|death|tomb|grave|buried|burial|forsaken|lost'),
      joy: words('rejoic\\w*|joy\\w*|glad|praise\\w*|glory|hosanna|hallelujah|alleluia|blessed|risen|alive|seen the lord|wonderful|celebrat\\w*|good news|healed'),
      awe: words('amaz\\w*|astonish\\w*|marvel\\w*|wonder\\w*|angels?|holy|never seen|who is this'),
      hush: words('whisper\\w*|quietly|softly|secret\\w*|don[’\']t tell|listen')
    },
    es: {
      anger: words('blasfem\\w*|hipócritas?|víboras?|ay de|crucifíca\\w*|fuera con|cómo te atreves|mentiros\\w*|maldit\\w*'),
      fear: words('miedo|temor|teme\\w*|aterr\\w*|tembl\\w*|peligro\\w*|escond\\w*|arrest\\w*|deprisa|cuidado|socorro'),
      grief: words('llor\\w*|lágrimas?|luto|duel\\w*|triste\\w*|muert\\w*|murió|morir|tumba|sepulcro|sepult\\w*|abandonad\\w*|perdid\\w*'),
      joy: words('alegr\\w*|gozo\\w*|alab\\w*|gloria|hosanna|aleluya|bendit\\w*|resucit\\w*|vivo|viva|he visto al señor|maravillos\\w*|buena noticia|sanad\\w*'),
      awe: words('asombr\\w*|maravill\\w*|ángel\\w*|sant[oa]s?|nunca hemos visto|quién es este'),
      hush: words('susurr\\w*|en voz baja|secreto\\w*|no se lo digas|escucha\\w*')
    },
    it: {
      anger: words('bestemmi\\w*|ipocriti|vipere|guai a|crocifigg\\w*|come osi|bugiard\\w*|maledett\\w*'),
      fear: words('paura|timore|tem\\w*|terrorizzat\\w*|trem\\w*|pericol\\w*|nascond\\w*|arrest\\w*|presto|attento|attenti|aiuto'),
      grief: words('piang\\w*|pianse|lacrim\\w*|lutto|dolore|trist\\w*|mort\\w*|morì|morire|tomba|sepolcro|sepolt\\w*|abbandonat\\w*|perdut\\w*'),
      joy: words('gioi\\w*|allegr\\w*|lod\\w*|gloria|osanna|alleluia|benedett\\w*|risort\\w*|vivo|viva|meraviglios\\w*|buona notizia|guarit\\w*|evviva'),
      awe: words('stupit\\w*|meravigli\\w*|angel\\w*|sant[oaie]|mai vist\\w*|chi è costui'),
      hush: words('sussurr\\w*|sottovoce|segret\\w*|non dirlo|ascolta\\w*')
    }
  };
  const ORDER = ['anger', 'fear', 'grief', 'joy', 'awe', 'hush'];
  const LOUD = {
    anger: 'It is angry: a raised, hard voice with bite on the consonants; let the heat show.',
    fear: 'It is urgent and frightened: quicker, tight and raised, breath short.',
    grief: 'It is a cry of grief: raw, the voice catching and breaking a little.',
    joy: 'It bursts with joy: bright, breathless and clearly louder and higher than calm speech, almost laughing.',
    awe: 'It is full of amazement: wide-eyed, the pitch rising with wonder.',
    hush: 'It is an urgent hushed exclamation: intense but kept low.',
    none: 'It is an exclamation: give it real energy and lift, so the exclamation is heard, not just read.'
  };
  const SOFT = {
    anger: 'There is an edge here: firmer, colder, words clipped.',
    fear: 'There is fear under this line: hushed and tense, a little quicker.',
    grief: 'The mood is heavy: slower and softer, letting the sorrow sit in the voice.',
    joy: 'There is gladness in this line: let warmth and a smile into the voice.',
    awe: 'There is quiet wonder here: hushed and marveling.',
    hush: 'Say it hushed, close and low, as if not to be overheard.'
  };
  function lineFeeling(item, level) {
    if (level === 'natural') return '';
    if (item.direction) return 'This line: ' + String(item.direction).trim();
    const text = String(item.text || ''), lang = langOf(item), M = MOODS[lang] || MOODS.en;
    const kind = item.kind || '', role = roleOf(item);
    const excl = (text.match(/!/g) || []).length, ask = /\?/.test(text), trails = /…|\.\.\.|—\s*["”’]?\s*$/.test(text);
    const quietKind = kind === 'history' || kind === 'prompt' || kind === 'answer';
    const moodIn = (t) => (quietKind ? null : ORDER.find((m) => M[m].test(t)) || null);
    // an exclamation's feeling comes from the sentence that has it ("…at the burial… I have seen the Lord!" is joy)
    const sentences = text.split(/(?<=[.!?…])\s+/);
    const callOut = /^\s*[¡“"]?\p{Lu}[\p{L}’' ]{1,28}!/u.test(text) && sentences.length > 1;
    const shouted = sentences.filter((x, i) => /!/.test(x) && !(callOut && i === 0));
    const say = [];
    if (role === 'S' || kind === 'scripture') {
      if (excl) say.push('Give the exclamations in this passage their full force: a cry is a cry, not a recitation.');
    } else if (excl && quietKind) {
      say.push('Keep the telling calm, but let any quoted exclamation carry its force.');
    } else if (excl) {
      if (callOut) say.push('It opens by calling out to someone across a crowd: call that out loudly and warmly, then carry on in a speaking voice.');
      if (shouted.length) {
        say.push(LOUD[moodIn(shouted.join(' ')) || moodIn(text) || 'none']);
        if (shouted.length > 1 || /[!?]{2,}|\?!|!\?/.test(text)) say.push('Go further than usual: this is one of the strongest moments.');
      } else { const m = moodIn(sentences.slice(1).join(' ')); if (m) say.push(SOFT[m]); }
    } else { const m = moodIn(text); if (m) say.push(SOFT[m]); }
    if (ask && kind !== 'prompt' && role !== 'S') say.push('Where it asks a question, ask it for real: the pitch rises and you want the answer.');
    if (trails) say.push('Let it trail off where the words break.');
    if (!say.length) return '';
    if (level === 'dramatic') say.push('Commit fully, like a stage actor: big contrasts in volume and pitch. Never flat.');
    return 'This line: ' + say.join(' ');
  }
  window.ttsLineFeeling = lineFeeling;

  // Direction for one line: what this line feels like first, then the role's direction, context for this kind of line
  // and its speaker, and any names in it.
  window.ttsInstructions = function (item) {
    if (!item || !item.text) return '';
    const L = P.L[langOf(item)] || P.L.en || {};
    const tag = roleOf(item);
    const g = L.cast && L.cast.cast && (L.cast.cast[tag] || L.cast.cast.N);
    const s = SERVER_CAST && (SERVER_CAST[tag] || SERVER_CAST.N);
    const parts = [];
    const feel = lineFeeling(item, localStorage.getItem('tts_expr') || 'lively');
    if (feel) parts.push(feel);
    const base = (g && g.instructions) || (s && s.instructions) || '';
    if (base) parts.push(base);
    const kind = L.cast && L.cast.kinds && item.kind && L.cast.kinds[item.kind];
    if (kind) parts.push(kind);
    if (item.speaker) parts.push('Speaker: ' + item.speaker + '.');
    const found = L.re ? [...new Set((item.text.match(L.re) || []))] : [];
    if (found.length) parts.push('Pronunciation: say ' + found.map((n) => n + ' as ' + L.names[n]).join('; ') + '. Capitals mark the stressed syllable; say the names naturally, never spelled out.');
    if (!g && !kind && !item.speaker && !found.length && !feel) return '';
    return parts.join('\n').slice(0, 3000);
  };
  // Gemini wants a short style rather than a long direction. A role in voices.json can give one ("style"); then this
  // line's feeling and its kind's style ("styles") go with it. Without one the server boils the direction down itself.
  function ttsStyle(item, g, L) {
    if (!g || !g.style) return '';
    const feel = lineFeeling(item, localStorage.getItem('tts_expr') || 'lively').replace(/^This line:\s*/, '');
    const kind = L.cast && L.cast.styles && item.kind && L.cast.styles[item.kind];
    return [feel, g.style, kind].filter(Boolean).join(' ').slice(0, 600);
  }
  // The engine: Settings → Voice engine, else the project's voices.json ("provider"), else the server's default.
  window.ttsProjectEngine = () => { for (const l of Object.keys(P.L)) { const c = P.L[l].cast; if (c && c.provider) return c.provider; } return ''; };
  window.ttsVoiceFor = function (item) {
    const L = P.L[langOf(item)] || P.L.en || {};
    const g = L.cast && L.cast.cast && (L.cast.cast[roleOf(item)] || L.cast.cast.N);
    const mult = Number(localStorage.getItem('tts_speed') || 1) || 1;
    const out = { lang: langOf(item) };
    if (g && g.voice) out.openaiVoice = g.voice;
    const sp = ((g && g.speed) || 1) * mult;
    if (Math.abs(sp - 1) > 0.001) out.speed = Math.round(sp * 100) / 100;
    const chosen = localStorage.getItem('tts_provider') || (L.cast && L.cast.provider) || '';
    if (chosen) out.provider = chosen;
    const engine = chosen || (typeof SERVER_ENGINE === 'string' ? SERVER_ENGINE : '');
    if (g && g.voices && g.voices[engine]) out.providerVoice = g.voices[engine];
    const style = ttsStyle(item, g, L);
    if (style) out.style = style;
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
    P.project = (new URL(P.root).pathname.split('/').filter(Boolean).pop() || 'the-way').replace(/[^a-zA-Z0-9._-]+/g, '-');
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
      if (idx.project) P.project = String(idx.project).replace(/[^a-zA-Z0-9._-]+/g, '-');
      P.L[lang] = { base, idx, cast, names, re: guideRegex(names), batches, cache: new Map() };
      notes.push(NAMES[lang] + ': ' + batches.length + ' batches' + (cast ? (cast.provider ? ', engine ' + cast.provider : '') : ', no voices.json') + (Object.keys(names).length ? ', ' + Object.keys(names).length + ' names' : ''));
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
    summarize(); showCutList();
    showToast(P.rows.length + ' batches loaded');
  }
  async function countRow(row) {
    for (const lang of Object.keys(row.parts)) {
      const part = row.parts[lang];
      try {
        const list = await lines(lang, part.file);
        let n = 0; for (const it of list) if ((await dbGet(keyOf(lang, it.id))) instanceof Blob) n++;
        const miss = getSet(LS_MISSING); let m = 0; for (const it of list) if (miss.has(keyOf(lang, it.id))) m++;
        part.done = n; part.total = list.length; part.missing = m;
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
  const complete = (row) => Object.keys(row.parts).filter(useLang).every((l) => row.parts[l].total && row.parts[l].done >= row.parts[l].total && !row.parts[l].missing);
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
      d.querySelector('.project-count').textContent = lang.toUpperCase() + ' ' + (p.done || 0) + ' / ' + (p.total || '…') + (p.missing ? ' · ' + p.missing + ' not in the game' : '');
      if (p.missing) d.classList.remove('project-done');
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

  // ---------- checking the game: which lines have no recording in its audio folder ----------
  // A line can be recorded here and exported, yet never reach the game (a ZIP not pushed, a file moved). This asks the
  // game's site for every line. Anything missing that is still on this device is put back into the next export;
  // anything missing that isn't counts as not recorded, so Run all records it.
  const LS_MISSING = 'tts_missing_live';
  async function checkGame() {
    if (!P.rows.length || P.running) return;
    const btn = el('projectCheck'); btn.disabled = true;
    const todo = [];
    for (const row of P.rows) for (const lang of Object.keys(row.parts)) {
      if (!useLang(lang)) continue;
      try { for (const it of await lines(lang, row.parts[lang].file)) todo.push([lang, it.id]); } catch { /* skip */ }
    }
    const seen = new Set(), list = todo.filter(([l, id]) => { const k = keyOf(l, id); if (seen.has(k)) return false; seen.add(k); return true; });
    const missing = new Set(); let n = 0;
    live.clear();
    const worker = async () => {
      while (list.length) {
        const [lang, id] = list.shift();
        if (!(await isLive(lang, id))) missing.add(keyOf(lang, id));
        if (++n % 25 === 0) el('projectProgress').textContent = 'Checking the game… ' + n + ' of ' + seen.size + ' lines' + (missing.size ? ', ' + missing.size + ' missing so far' : '');
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    putSet(LS_MISSING, missing);
    const exported = getSet(LS_EXPORTED); let onDevice = 0;
    for (const k of missing) { if ((await dbGet(k)) instanceof Blob) { onDevice++; exported.delete(k); } }
    putSet(LS_EXPORTED, exported);
    for (const row of P.rows) { await countRow(row); renderRow(row); }
    summarize();
    const toRecord = missing.size - onDevice;
    el('projectProgress').textContent = missing.size
      ? missing.size + ' line' + (missing.size > 1 ? 's are' : ' is') + ' not in the game. ' + (onDevice ? onDevice + ' ' + (onDevice > 1 ? 'are' : 'is') + ' recorded on this device: tap Export new and push the ZIP. ' : '') + (toRecord ? toRecord + ' need' + (toRecord > 1 ? '' : 's') + ' recording: turn on Only incomplete to find ' + (toRecord > 1 ? 'them' : 'it') + '.' : '')
      : 'Every line has its recording in the game.';
    if (toRecord) { el('onlyIncomplete').checked = true; localStorage.setItem('tts_only_incomplete', 'on'); applyFilter(); }
    btn.disabled = false;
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
      try {
        response = await fetch(settings().base + '/api/speech', { method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(speechBody(item)) });
      } catch (e) { el('projectProgress').textContent = 'Waiting for the server to wake… (' + (attempt + 1) + ')'; await wait(15000); continue; }
      if (response.ok) {
        noteSpend(response);
        const said = response.headers.get('X-TTS-Transcript');
        return { blob: await response.blob(), transcript: said ? decodeURIComponent(said) : '', provider: response.headers.get('X-TTS-Provider') || '' };
      }
      const d = await response.json().catch(() => ({}));
      const msg = String(d.detail || d.error || '');
      if (response.status === 429 || /rate limit|RESOURCE_EXHAUSTED/i.test(msg)) {
        const ms = retryAfter(msg) || 61000;
        if (/per.?day|RPD/i.test(msg)) await countdown(ms + 30000, 'The voice service’s daily limit is reached' + (/Limit (\d+)/.exec(msg) ? ' (' + /Limit (\d+)/.exec(msg)[1] + ' requests a day)' : '') + '.');
        else { P.pace = Math.min(30000, Math.max(P.pace * 2, 5000)); await countdown(ms + 2000, 'The voice service’s per-minute limit; slowing down.'); }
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
  const CPS = { en: { N: 16.2, M: 19.1, F: 19.6, W: 17.9, S: 16.2 }, es: { N: 14.8, M: 16.6, F: 17.0, W: 16.3, S: 14.8 }, it: { N: 14.8, M: 16.6, F: 17.0, W: 16.3, S: 14.8 } };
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
  // ---------- is there a voice in it at all? ----------
  // Given a word of one or two letters ("y", "a", "no"), Google's Chirp voices sometimes return only a breath, or
  // nothing at all. Every take is now listened to: voiced sound is loud enough (above -38 dB) and has a pitch, a
  // waveform that repeats 70 to 400 times a second, the way a vowel does; a breath or hiss doesn't repeat. A take
  // with almost no voiced sound, or far too little for its text, is recorded again.
  async function decodeTake(blob) {
    const buf = await blob.arrayBuffer();
    try { return await new OfflineAudioContext(1, 1, 24000).decodeAudioData(buf.slice(0)); }
    catch (e) { const AC = window.AudioContext || window.webkitAudioContext; const ctx = new AC(); try { return await new Promise((r, j) => { const q = ctx.decodeAudioData(buf.slice(0), r, j); if (q && q.catch) q.catch(j); }); } finally { if (ctx.close) ctx.close(); } }
  }
  async function voiceIn(blob) {
    const ab = await decodeTake(blob);
    return Object.assign({ seconds: ab.duration }, voiceStats(ab.getChannelData(0), ab.sampleRate));
  }
  function voiceStats(d, sr) {
    // work at about 8,000 samples a second, in 30 ms frames: plenty for finding a pitch, and quick on a phone
    const step = Math.max(1, Math.round(sr / 8000)), rate = sr / step, n = Math.floor(d.length / step);
    const x = new Float32Array(n);
    let peak = 0;
    for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < step; k++) s += d[i * step + k]; x[i] = s / step; }
    for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; }
    const win = Math.round(rate * 0.03), lo = Math.floor(rate / 400), hi = Math.ceil(rate / 70), thr = Math.pow(10, -38 / 20);
    let loud = 0, voiced = 0;
    for (let i = 0; i + win + hi <= n; i += win) {
      let e0 = 0; for (let k = i; k < i + win; k++) e0 += x[k] * x[k];
      if (Math.sqrt(e0 / win) < thr) continue;
      loud++;
      let best = 0;
      for (let lag = lo; lag <= hi; lag++) {
        let c = 0, e1 = 0;
        for (let k = i; k < i + win; k++) { c += x[k] * x[k + lag]; e1 += x[k + lag] * x[k + lag]; }
        const r = c / Math.sqrt(e0 * e1 + 1e-12);
        if (r > best) best = r;
      }
      if (best > 0.5) voiced++;                  // repeats at a pitch: a voice, not a breath
    }
    return { loud: loud * 0.03, voiced: voiced * 0.03, peak };
  }
  window.ttsVoiceStats = voiceStats;              // for testing
  // How much voiced sound a line needs at the least: a short word about a tenth of a second; longer lines about one
  // second for every 45 letters (real speech has two or three times that).
  function voiceNeeded(text) {
    const letters = (String(text).match(/\p{L}/gu) || []).length;
    return Math.max(0.1, Math.min(letters / 45, 6));
  }
  async function voiceCheck(blob, text) {
    let v; try { v = await voiceIn(blob); } catch (e) { return { ok: true, why: '', v: null }; }   // can't decode here: don't block
    if (v.peak < 0.02 || v.loud < 0.06) return { ok: false, why: 'silent', v };
    if (v.voiced < voiceNeeded(text)) return { ok: false, why: v.voiced < 0.1 ? 'breath' : 'short', v };
    return { ok: true, why: '', v };
  }
  // A word of three letters or fewer is sent the way Chirp reads clearly: capitalized with a full stop ("No.").
  // Spanish "y" goes as "i" (the same sound; "Y." alone could be read as the letter's name, "i griega"). Each retake
  // tries another way of writing it. The recording keeps the word's own name, so LuxVox still finds it.
  const SAY_AS = { es: { y: 'i' } };
  function takeText(item, lang, take) {
    const text = String(item.text || '').trim();
    if (!/^\p{L}{1,3}$/u.test(text)) return text;
    const w = (SAY_AS[lang] && SAY_AS[lang][text.toLowerCase()]) || text;
    const cap = w.charAt(0).toUpperCase() + w.slice(1);
    return [cap + '.', cap + '…', '«' + w + '».'][take - 1] || cap + '.';
  }
  const WHY = { silent: 'that take was silent', breath: 'that take was only a breath, no voice', short: 'that take had too little voice for its text' };
  const LS_CUT_WHY = 'tts_cut_why';
  function cutWhy(k, why) {
    let m; try { m = JSON.parse(localStorage.getItem(LS_CUT_WHY) || '{}'); } catch { m = {}; }
    if (why === undefined) return m[k] || '';
    if (why) m[k] = why; else delete m[k];
    localStorage.setItem(LS_CUT_WHY, JSON.stringify(m));
  }
  // OpenAI Realtime also says what it actually read; a take whose words differ from the line by more than one word in
  // ten is recorded again too.
  async function speakComplete(item, lang, where) {
    let best = null;
    const key = keyOf(lang, item.id);
    for (let take = 1; take <= 3; take++) {
      const said = takeText(item, lang, take);
      const { blob, transcript, provider } = await speak(said === item.text ? item : Object.assign({}, item, { text: said }));
      // Google's Chirp voices don't drop words (that was a gpt-4o-mini-tts habit) and speak faster than the timing
      // below was measured on, so their takes aren't timed. Every take is checked for a voice, though.
      const voice = await voiceCheck(blob, item.text);
      const c = provider === 'google' ? { ok: true, speech: 0 } : await checkTake(blob, item, lang);
      const match = transcript ? wordMatch(transcript, said) : 1;
      if (voice.ok && c.ok && match >= 0.9) { const cut = getSet(LS_CUT); if (cut.delete(key)) putSet(LS_CUT, cut); cutWhy(key, ''); return ensureMp3(blob); }
      const rank = (voice.ok ? 1e6 : (voice.v ? voice.v.voiced * 1e5 : 0)) + match * 1000 + c.speech;
      if (!best || rank > best.rank) best = { blob, rank, why: voice.ok ? (match < 0.9 ? 'reworded' : 'short') : voice.why };
      if (take < 3) { el('projectProgress').textContent = where + ': ' + (!voice.ok ? WHY[voice.why] : match < 0.9 ? 'that take changed some words' : 'that take sounded cut short') + ', recording it again (take ' + (take + 1) + ' of 3)'; await wait(P.pace); }
    }
    const cut = getSet(LS_CUT); cut.add(key); putSet(LS_CUT, cut); cutWhy(key, best.why);
    showCutList();
    return ensureMp3(best.blob);
  }

  // ---------- checking what's already recorded ----------
  // Listens to every recording (from this device, or from the site if it isn't here) and lists the ones that are
  // silent or only a breath, with Play, Fine and Redo like any other flagged line.
  async function checkVoices() {
    if (!P.rows.length || P.running) { if (!P.rows.length) showToast('Load the index first.'); return; }
    const btn = el('projectVoices'); btn.disabled = true;
    stayAwake(true);
    const todo = [], seen = new Set();
    for (const row of P.rows) for (const lang of Object.keys(row.parts)) {
      if (!useLang(lang)) continue;
      try { for (const it of await lines(lang, row.parts[lang].file)) { const k = keyOf(lang, it.id); if (!seen.has(k)) { seen.add(k); todo.push([lang, it, k]); } } } catch { /* skip */ }
    }
    // short lines first: that's where the trouble is
    todo.sort((a, b) => String(a[1].text).length - String(b[1].text).length);
    const total = todo.length; let n = 0, bad = 0, none = 0;
    const cut = getSet(LS_CUT);
    const worker = async () => {
      while (todo.length && !P.stopCheck) {
        const [lang, it, k] = todo.shift();
        let blob = await dbGet(k);
        if (!(blob instanceof Blob)) {
          try { const r = await fetch(P.root + 'audio/' + lang + '/' + safeFilename(it.id) + '.mp3', { cache: 'no-store' }); blob = r.ok ? await r.blob() : null; } catch { blob = null; }
        }
        if (!blob) none++;
        else {
          const c = await voiceCheck(blob, it.text);
          if (!c.ok) { bad++; cut.add(k); cutWhy(k, c.why); }
        }
        if (++n % 10 === 0 || !todo.length) el('projectProgress').textContent = 'Listening to the recordings… ' + n + ' of ' + total + (bad ? ', ' + bad + ' with no clear voice so far' : '') + '. Tap the button again to stop.';
      }
    };
    P.stopCheck = false; P.checking = true; btn.disabled = false; btn.textContent = 'Stop checking';
    try { await Promise.all(Array.from({ length: 6 }, worker)); }
    finally {
      P.checking = false; btn.textContent = 'Check for silent clips'; stayAwake(false);
      putSet(LS_CUT, cut);
      el('projectProgress').textContent = (P.stopCheck ? 'Stopped after ' + n + ' of ' + total + '. ' : 'Listened to ' + (n - none) + ' recordings. ') +
        (bad ? bad + ' ha' + (bad > 1 ? 've' : 's') + ' no clear voice: they are listed below to play and redo.' : 'Every one has a voice in it.') +
        (none ? ' ' + none + ' aren\u2019t recorded yet.' : '');
      await showCutList();
      if (bad) { const d = el('cutList') && el('cutList').querySelector('details'); if (d) { d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }
    }
  }
  // The lines that still sounded short (or reworded) after three takes. Each shows its text and batch, with
  // Play, Fine (take it off the list) and Redo (record just that line again now); or re-record them all at once.
  async function findLines(keys) {
    const want = new Set(keys), out = new Map();
    for (const row of P.rows) for (const lang of Object.keys(row.parts)) {
      let list; try { list = await lines(lang, row.parts[lang].file); } catch { continue; }
      for (const it of list) { const k = keyOf(lang, it.id); if (want.has(k) && !out.has(k)) out.set(k, { item: it, row, lang }); }
    }
    return out;
  }
  function dropCut(keys) { const cut = getSet(LS_CUT); keys.forEach((k) => cut.delete(k)); putSet(LS_CUT, cut); }
  async function showCutList() {
    let box = el('cutList');
    if (!box) { box = document.createElement('div'); box.id = 'cutList'; box.className = 'cut-list'; el('projectProgress').parentNode.after(box); }
    const keys = [...getSet(LS_CUT)];
    if (!keys.length) { box.innerHTML = ''; return; }
    const wasOpen = !!box.querySelector('details[open]');
    const found = P.rows.length ? await findLines(keys) : new Map();
    box.innerHTML = '<details' + (wasOpen ? ' open' : '') + '><summary>' + keys.length + ' recording' + (keys.length > 1 ? 's' : '') + ' may be silent, only a breath, cut short or reworded. Listen to check.</summary>' +
      '<p class="cut-help">Play each one. <b>Fine</b> takes it off the list; <b>Redo</b> records just that line again with the engine in Settings. ' +
      'Short words are sent as “No.” or “I.” and checked for a voice, so a redo usually fixes them.</p><ul></ul>' +
      '<div class="cut-actions"><button class="primary-button" type="button" id="cutRedoAll">Re-record all ' + keys.length + '</button>' +
      '<button class="secondary-button" type="button" id="cutClear">They all sound fine</button></div></details>';
    const ul = box.querySelector('ul');
    for (const k of keys) {
      const f = found.get(k);
      const li = document.createElement('li');
      const txt = document.createElement('div'); txt.className = 'cut-text';
      txt.innerHTML = '<span></span><small></small>';
      txt.firstChild.textContent = f ? f.item.text : k;
      const why = { silent: 'silent', breath: 'only a breath', short: 'little voice', reworded: 'reworded' }[cutWhy(k)];
      txt.lastChild.textContent = (f ? f.row.title + ' · ' + NAMES[f.lang] : (P.rows.length ? 'No longer in the project' : 'Load the index to see this line')) + (why ? ' · ' + why : '');
      const btns = document.createElement('div'); btns.className = 'cut-btns';
      const mk = (label, fn, cls) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls || 'secondary-button'; b.textContent = label; b.onclick = fn; btns.appendChild(b); return b; };
      mk('▶', async () => {
        let blob = await dbGet(k);
        if (!(blob instanceof Blob) && f) { try { const r = await fetch(P.root + 'audio/' + f.lang + '/' + safeFilename(f.item.id) + '.mp3', { cache: 'no-store' }); if (r.ok) blob = await r.blob(); } catch { /* offline */ } }
        if (blob instanceof Blob) new Audio(URL.createObjectURL(blob)).play(); else showToast('Not on this device or the site.');
      });
      mk('Fine', () => { dropCut([k]); cutWhy(k, ''); showCutList(); });
      if (f) mk('Redo', async (ev) => {
        if (P.running) { showToast('Wait for the current run to finish (or Stop it).'); return; }
        const b = ev.currentTarget; b.disabled = true; b.textContent = '…';
        stayAwake(true);
        try {
          if (!(await testConnection(false))) { showToast('Connect to your backend first (Settings).'); return; }
          await forget([k]);
          const blob = await speakComplete(f.item, f.lang, f.row.title);
          await dbPut(k, blob);
          const rd = getSet(LS_REDO); if (rd.delete(k)) putSet(LS_REDO, rd);
          await countRow(f.row); renderRow(f.row); summarize();
          new Audio(URL.createObjectURL(blob)).play().catch(() => {});
          showToast(getSet(LS_CUT).has(k) ? 'Re-recorded, but it still sounds short. Listen to it.' : 'Re-recorded. It will be in the next export.');
        } catch (e) { showToast(e.message); }
        finally { stayAwake(false); showCutList(); }
      }, 'primary-button');
      li.appendChild(txt); li.appendChild(btns); ul.appendChild(li);
    }
    el('cutClear').onclick = () => { putSet(LS_CUT, new Set()); localStorage.removeItem(LS_CUT_WHY); showCutList(); };
    el('cutRedoAll').onclick = async () => {
      if (P.running) { showToast('A run is already going.'); return; }
      const ks = [...getSet(LS_CUT)], f = await findLines(ks), have = ks.filter((x) => f.has(x));
      if (!have.length) { showToast('Load the index first.'); return; }
      if (!confirm('Re-record these ' + have.length + ' line' + (have.length > 1 ? 's' : '') + ' now? Each is recorded again with the engine in Settings and included in the next export.')) return;
      await forget(have);
      const rows = [...new Set(have.map((x) => f.get(x).row))];
      for (const row of rows) { await countRow(row); renderRow(row); }
      summarize();
      await runAll(rows);
      showCutList();
    };
  }
  // ---------- keeping the screen on while recording ----------
  // iPhone pauses a page once the screen locks or you switch apps, and the run stops with it. While recording or
  // exporting, TTS Studio asks to keep the screen on (and asks again when you come back, since iPhone lets go of it
  // whenever the page is hidden).
  const Awake = { lock: null, want: 0, failed: '' };
  async function grabAwake() {
    if (Awake.lock || !Awake.want || document.visibilityState !== 'visible') return;
    if (!('wakeLock' in navigator)) { Awake.failed = 'this browser can\u2019t'; return; }
    try {
      Awake.lock = await navigator.wakeLock.request('screen'); Awake.failed = '';
      Awake.lock.addEventListener('release', () => { Awake.lock = null; awakeNote(); });
    } catch (e) { Awake.failed = (e && e.message) || 'it was refused'; }
  }
  function awakeNote() {
    let box = el('awakeNote');
    if (!box) { box = document.createElement('div'); box.id = 'awakeNote'; box.className = 'awake-note'; el('projectProgress').parentNode.after(box); }
    box.hidden = !Awake.want;
    box.textContent = Awake.lock
      ? 'The screen stays on while this runs. Keep TTS Studio in front: recording pauses if you switch apps, and carries on when you come back.'
      : Awake.failed
        ? 'Couldn\u2019t keep the screen on (' + Awake.failed + '). While recording, set Settings → Display & Brightness → Auto-Lock to Never, turn off Low Power Mode, and keep TTS Studio in front.'
        : 'Recording pauses while TTS Studio is in the background, and the screen stays on again when you come back.';
    box.classList.toggle('warn', !Awake.lock);
  }
  async function stayAwake(on) {
    Awake.want = Math.max(0, Awake.want + (on ? 1 : -1));
    if (Awake.want) await grabAwake();
    else if (Awake.lock) { const l = Awake.lock; Awake.lock = null; try { await l.release(); } catch (e) { /* already gone */ } }
    awakeNote();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !Awake.want) return;
    grabAwake().then(awakeNote);
    if (P.running) el('projectProgress').textContent = 'Welcome back: carrying on…';
  });
  window.ttsStayAwake = stayAwake;   // for checking it from the console
  window.addEventListener('beforeunload', (e) => { if (P.running) { e.preventDefault(); e.returnValue = ''; } });
  async function runAll(only) {
    if (!P.rows.length || P.running) return;
    stayAwake(true);   // asked straight away, while the tap still counts
    try { await runAllInner(only); } finally { stayAwake(false); }
  }
  async function runAllInner(only) {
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
            const ms = getSet(LS_MISSING); if (ms.delete(key)) { putSet(LS_MISSING, ms); if (part.missing) part.missing--; }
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
    const out = await encodeMp3(blob, kbps);   // in app.js
    return out.size > 0 && out.size < blob.size ? out : blob;
  }

  // ---------- exporting: everything new in one ZIP, with audio/en/ and audio/es/ inside ----------
  // (split into parts only if it would pass P.zipBytes, which iPhone Safari may not have the memory to build)
  async function exportNew(only) {
    stayAwake(true);
    try { await exportNewInner(only); } finally { stayAwake(false); }
  }
  async function exportNewInner(only) {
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
      const name = (P.project || 'the-way') + '-audio-' + (rows.length === 1 ? rows[0].stem.replace(/[^a-zA-Z0-9._-]+/g, '-') + '-' : '') + stamp + (parts > 1 ? '-part' + part : '') + '.zip';
      el('projectProgress').textContent = 'Packing ' + name + ' (' + keys.length + ' recordings)…';
      const content = await zip.generateAsync({ type: 'blob', compression: 'STORE', streamFiles: true });
      const url = URL.createObjectURL(content), a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      keys.forEach((k) => done.add(k)); putSet(LS_EXPORTED, done);
      { const ms = getSet(LS_MISSING); keys.forEach((k) => ms.delete(k)); putSet(LS_MISSING, ms); }
      files++; part++; zip = new JSZip(); bytes = 0; keys = [];
      await wait(1500);
    };
    for (const [lang, id, key, blob] of items) {
      if (bytes + blob.size > P.zipBytes && keys.length) await flush();
      zip.folder('audio/' + lang).file(safeFilename(id) + '.mp3', blob); bytes += blob.size; keys.push(key);
    }
    await flush();
    const langs = [...new Set(items.map((x) => x[0]))].map((l) => 'audio/' + l).join(' and ');
    el('projectProgress').textContent = 'Exported ' + items.length + ' recordings (' + Math.round(total / 1048576) + ' MB) in ' + (files === 1 ? 'one ZIP' : files + ' ZIP parts') + ', with ' + langs + ' inside. Unzip into the ' + (P.project === 'the-way' ? 'game' : P.project) + ' folder and push.';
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
  // Lines that now get their own direction (exclamations, and lines with a strong mood): re-record them to hear it
  async function redoFeeling() {
    if (!P.rows.length) { showToast('Load the index first.'); return; }
    const strong = el('redoAllFeeling') && el('redoAllFeeling').checked;
    const keys = [];
    for (const row of P.rows) for (const lang of Object.keys(row.parts).filter(useLang)) for (const it of await lines(lang, row.parts[lang].file)) {
      const f = lineFeeling(it, 'lively');
      if (f && (strong || /!/.test(it.text))) keys.push(keyOf(lang, it.id));
    }
    if (!keys.length) { showToast('No lines to re-record.'); return; }
    if (!confirm('Re-record ' + keys.length + ' line' + (keys.length > 1 ? 's' : '') + (strong ? ' with a strong feeling' : ' with an exclamation') + '? Their recordings on this device are cleared and made again on the next run, even if already published.')) return;
    await forget(keys);
    for (const row of P.rows) { await countRow(row); renderRow(row); }
    summarize();
    showToast(keys.length + ' lines queued to re-record. Tap Run all.');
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
  if (el('genExpr')) {
    el('genExpr').value = localStorage.getItem('tts_expr') || 'lively';
    el('genExpr').addEventListener('change', () => localStorage.setItem('tts_expr', el('genExpr').value));
  }
  if (el('redoFeeling')) el('redoFeeling').addEventListener('click', redoFeeling);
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
  if (el('projectCheck')) el('projectCheck').addEventListener('click', checkGame);
  if (el('projectVoices')) el('projectVoices').addEventListener('click', () => { if (P.checking) P.stopCheck = true; else checkVoices(); });
  el('projectReset').addEventListener('click', resetExported);
  el('redoButton').addEventListener('click', redoName);
  if (el('indexUrl').value) loadIndex();
  showCutList();
})();
