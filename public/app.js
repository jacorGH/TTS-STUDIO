const DEFAULT_API_BASE = "";
const CAST_ROLES = {N:"Narrator",W:"Woman narrator",S:"Scripture",M:"Man",F:"Woman",NW:"Narrator (woman)",SW:"Scripture (woman)",WM:"Practice (man)"};
// the role, and the voice this line will actually use (from the game's voices.json once an index is loaded)
const CAST_LABELS = new Proxy({}, {get:(_, tag)=>CAST_ROLES[tag]||String(tag)});
function castLabel(item){const v=typeof window.ttsVoiceFor==="function"?window.ttsVoiceFor(item).openaiVoice:"";return (CAST_ROLES[item.voice]||item.voice)+(v?" · "+v:"");}
const $ = id => document.getElementById(id);
let batch = [];
let generated = new Map();
let stopRequested = false;
let activeAudioUrl = null;
let toastTimer;

const dbPromise = new Promise((resolve, reject) => {
  const request = indexedDB.open("tts-studio-audio", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("audio");
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function dbGet(key) {
  try { const db = await dbPromise; return await new Promise((resolve,reject)=>{const r=db.transaction("audio").objectStore("audio").get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);}); }
  catch { return null; }
}
async function dbPut(key, value) {
  const db = await dbPromise;
  return new Promise((resolve,reject)=>{const r=db.transaction("audio","readwrite").objectStore("audio").put(value,key);r.onsuccess=()=>resolve();r.onerror=()=>reject(r.error);});
}
async function dbDeletePrefix(prefix) {
  const db = await dbPromise;
  return new Promise((resolve,reject)=>{
    const tx=db.transaction("audio","readwrite"), store=tx.objectStore("audio"), r=store.openCursor();
    r.onsuccess=()=>{const c=r.result;if(c){if(String(c.key).startsWith(prefix))c.delete();c.continue();}};
    tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
  });
}
function settings(){return {base:(localStorage.getItem("tts_api_base")||DEFAULT_API_BASE).replace(/\/+$/,""),code:localStorage.getItem("tts_access_code")||""};}
function headers(){return {"x-app-access-code":settings().code};}
function showToast(message){$("toast").textContent=message;$("toast").classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>$("toast").classList.remove("show"),2600);}
function setConnection(ok,message){$("connectionBadge").textContent=ok?"Connected":"Not connected";$("connectionBadge").className="status-badge "+(ok?"good":"bad");$("connectionText").textContent=message;}
function setProgress(done,total,label){const pct=total?Math.round(done/total*100):0;$("progressBar").style.width=pct+"%";$("progressPercent").textContent=pct+"%";$("progressLabel").textContent=label;$("generatedCount").textContent=`${done} / ${total}`;}
function safeText(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function normalizeBase(base){return base.replace(/\/+$/,"");}
// English recordings are stored by id (as always); other languages by "<lang>:<id>", so the two never collide.
function batchKey(item){return item.lang&&item.lang!=="en"?`${item.lang}:${item.id}`:`${item.id}`;}

/* ---------- voice engines, cost tally, MP3 and take checks (also used by project.js) ---------- */
// The backend can speak with several engines (OpenAI, OpenAI Realtime, Gemini, Google Chirp). Settings → Voice engine
// picks one for everything; "Project's choice" uses the project's voices.json, else the server's default.
let ENGINES=[], SERVER_ENGINE="";
const engineInfo=id=>ENGINES.find(e=>e.id===id)||null;
function renderEngines(){
  const sel=$("providerSelect");if(!sel)return;
  const cur=localStorage.getItem("tts_provider")||"";
  const def=engineInfo(SERVER_ENGINE);
  sel.innerHTML=`<option value="">Project’s choice${def?" (else "+safeText(def.label)+")":""}</option>`+ENGINES.map(e=>`<option value="${safeText(e.id)}"${e.ready?"":" disabled"}>${safeText(e.label)}${e.ready?"":" · not set up"}</option>`).join("");
  sel.value=ENGINES.some(e=>e.id===cur&&e.ready)?cur:"";
  const show=()=>{const e=engineInfo(sel.value)||def;$("providerNote").textContent=e?`${e.model}: ${e.note||""}`:"Test the connection to see the engines your server has.";};
  sel.onchange=()=>{show();renderTryVoices();};show();renderTryVoices();
}
// The request for one line: its text and language, the role's voice and speed, its direction, and the engine.
function speechBody(item){
  const v=typeof window.ttsVoiceFor==="function"?window.ttsVoiceFor(item):{};
  const ins=typeof window.ttsInstructions==="function"?window.ttsInstructions(item):"";
  const body=Object.assign({id:item.id,voice:item.voice,text:item.text,lang:item.lang||"en"},v,ins?{instructions:ins}:{});
  if(!body.provider&&localStorage.getItem("tts_provider"))body.provider=localStorage.getItem("tts_provider");
  return body;
}
// A running tally of what this device has spent this month, from the estimate the server sends with each recording.
// Google Chirp's first 1,000,000 characters each month are free, so they count as $0.
const LS_SPEND="tts_spend";
function spendState(){const m=new Date().toISOString().slice(0,7);let s;try{s=JSON.parse(localStorage.getItem(LS_SPEND)||"{}");}catch{s={};}if(s.month!==m)s={month:m,usd:0,lines:0,googleChars:0,by:{}};return s;}
function noteSpend(res){
  const p=res.headers.get("X-TTS-Provider")||"",cost=Number(res.headers.get("X-TTS-Cost"))||0,chars=Number(res.headers.get("X-TTS-Chars"))||0;
  const s=spendState();let usd=cost;
  if(p==="google"){const free=1e6,before=s.googleChars;s.googleChars+=chars;usd=(Math.max(0,s.googleChars-free)-Math.max(0,before-free))*30/1e6;}
  s.usd+=usd;s.lines++;s.by[p]=(s.by[p]||0)+usd;localStorage.setItem(LS_SPEND,JSON.stringify(s));renderSpend();
}
function spendText(){const s=spendState();let t=`This month on this device: about $${s.usd.toFixed(2)} for ${s.lines.toLocaleString()} recording${s.lines===1?"":"s"}`;if(s.googleChars)t+=` · Google Chirp ${s.googleChars.toLocaleString()} of 1,000,000 free characters`;return t+".";}
function renderSpend(){document.querySelectorAll(".spend-note").forEach(e=>e.textContent=spendText());}
// Gemini and OpenAI Realtime send WAV; recordings are kept and exported as MP3, so they are encoded here with lamejs.
function loadLameJs(){
  if(window.lamejs)return Promise.resolve(true);
  return new Promise(res=>{const s=document.createElement("script");s.src="https://cdnjs.cloudflare.com/ajax/libs/lamejs/1.2.1/lame.min.js";s.onload=()=>res(!!window.lamejs);s.onerror=()=>res(false);document.head.appendChild(s);});
}
async function encodeMp3(blob,kbps){
  const buf=await blob.arrayBuffer();let ab;
  try{ab=await new OfflineAudioContext(1,1,24000).decodeAudioData(buf.slice(0));}
  catch(e){const AC=window.AudioContext||window.webkitAudioContext;const ctx=new AC();try{ab=await new Promise((r,j)=>{const q=ctx.decodeAudioData(buf.slice(0),r,j);if(q&&q.catch)q.catch(j);});}finally{if(ctx.close)ctx.close();}}
  const n=ab.length,x=new Float32Array(n);
  for(let c=0;c<ab.numberOfChannels;c++){const d=ab.getChannelData(c);for(let i=0;i<n;i++)x[i]+=d[i]/ab.numberOfChannels;}
  const pcm=new Int16Array(n);for(let i=0;i<n;i++){const v=Math.max(-1,Math.min(1,x[i]));pcm[i]=v<0?v*0x8000:v*0x7fff;}
  const enc=new lamejs.Mp3Encoder(1,ab.sampleRate,kbps),parts=[];
  for(let i=0;i<n;i+=1152){const o=enc.encodeBuffer(pcm.subarray(i,i+1152));if(o.length)parts.push(new Int8Array(o));}
  const end=enc.flush();if(end.length)parts.push(new Int8Array(end));
  return new Blob(parts,{type:"audio/mpeg"});
}
async function ensureMp3(blob){
  if(/mpeg|mp3/i.test(blob.type))return blob;
  if(!(await loadLameJs()))throw new Error("The MP3 encoder did not load. Check your connection and try again.");
  const out=await encodeMp3(blob,64);
  if(!out.size)throw new Error("Could not convert the recording to MP3.");
  return out;
}
// OpenAI Realtime may reword a line now and then. It sends back what it actually said; this compares the words
// (ignoring case, accents and punctuation) and gives the share that match, 1 = identical.
function wordsOf(s){return String(s||"").toLowerCase().normalize("NFD").replace(/\p{M}/gu,"").replace(/[^\p{L}\p{N}'’ ]+/gu," ").replace(/[’]/g,"'").split(/\s+/).filter(Boolean);}
function wordMatch(said,text){
  const a=wordsOf(text),b=wordsOf(said);if(!a.length)return 1;
  let prev=Array.from({length:b.length+1},(_,j)=>j);
  for(let i=1;i<=a.length;i++){const cur=[i];for(let j=1;j<=b.length;j++)cur[j]=Math.min(prev[j]+1,cur[j-1]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));prev=cur;}
  return Math.max(0,1-prev[b.length]/a.length);
}

/* ---------- Try voices: hear one sentence in any voice of the chosen engine ---------- */
const GOOGLE_VOICE_INFO={Achernar:"woman · soft",Aoede:"woman · breezy",Autonoe:"woman · bright",Callirrhoe:"woman · easy-going",Despina:"woman · smooth",Erinome:"woman · clear",Gacrux:"woman · mature",Kore:"woman · firm",Laomedeia:"woman · upbeat",Leda:"woman · youthful",Pulcherrima:"woman · forward",Sulafat:"woman · warm",Vindemiatrix:"woman · gentle",Zephyr:"woman · bright",Achird:"man · friendly",Algenib:"man · gravelly",Algieba:"man · smooth",Alnilam:"man · firm",Charon:"man · informative",Enceladus:"man · breathy",Fenrir:"man · excitable",Iapetus:"man · clear",Orus:"man · firm",Puck:"man · upbeat",Rasalgethi:"man · informative",Sadachbia:"man · lively",Sadaltager:"man · knowledgeable",Schedar:"man · even",Umbriel:"man · easy-going",Zubenelgenubi:"man · casual"};
const TRY_TEXT={es:"Un día de otoño, visité a mi amigo Sherlock Holmes en su casa de Baker Street.",it:"Buongiorno! Come stai? Io sto bene, grazie.",en:"One autumn day, I visited my friend Sherlock Holmes at his home on Baker Street."};
function tryEngine(){return ($("providerSelect")&&$("providerSelect").value)||(typeof window.ttsProjectEngine==="function"&&window.ttsProjectEngine())||SERVER_ENGINE;}
function renderTryVoices(){
  const sel=$("tryVoice");if(!sel)return;
  const e=engineInfo(tryEngine());const list=e&&e.ready?e.voices||[]:[];
  const keep=sel.value;
  const google=e&&(e.id==="google"||e.id==="gemini");
  const rank=v=>/^woman/.test(GOOGLE_VOICE_INFO[v]||"")?0:1;
  const sorted=google?[...list].sort((a,b)=>rank(a)-rank(b)||a.localeCompare(b)):list;
  sel.innerHTML=sorted.map(v=>`<option value="${safeText(v)}">${safeText(v)}${google&&GOOGLE_VOICE_INFO[v]?" ("+GOOGLE_VOICE_INFO[v]+")":""}</option>`).join("")||'<option value="">Test the connection first</option>';
  if(list.includes(keep))sel.value=keep;
  $("tryNote").textContent=e?`${e.label}${e.id==="google"?" · samples come out of the free monthly characters":""}`:"";
}
async function tryVoice(){
  const eng=tryEngine(),voice=$("tryVoice").value,lang=$("tryLang").value;
  if(!voice){showToast("Test the connection first.");return;}
  const text=$("tryText").value.trim()||TRY_TEXT[lang];
  const body={id:"try-"+voice,voice:"N",text:text.slice(0,500),lang,provider:eng};
  if(/^openai/.test(eng))body.openaiVoice=voice;else body.providerVoice=voice;
  const btn=$("tryPlay");btn.disabled=true;btn.textContent="…";
  try{
    const r=await fetch(settings().base+"/api/speech",{method:"POST",headers:{...headers(),"Content-Type":"application/json"},body:JSON.stringify(body)});
    if(!r.ok){const d=await r.json().catch(()=>({}));throw new Error(d.error||("HTTP "+r.status));}
    noteSpend(r);
    const a=new Audio(URL.createObjectURL(await r.blob()));await a.play();
  }catch(e){showToast(e.message);}
  finally{btn.disabled=false;btn.textContent="▶ Play";}
}

async function testConnection(showMessage=true){
  const {base,code}=settings();
  if(!base||!code){setConnection(false,"Set your backend URL and access code in Settings.");if(showMessage)$("settingsMessage").textContent="Enter both values first.";return false;}
  try{
    const health=await fetch(base+"/health");
    if(!health.ok)throw new Error("Backend health check failed.");
    const response=await fetch(base+"/api/voices",{headers:{"x-app-access-code":code}});
    if(!response.ok){const d=await response.json().catch(()=>({}));throw new Error(d.error||"Access check failed.");}
    const data=await response.json();
    ENGINES=Array.isArray(data.providers)?data.providers:[];SERVER_ENGINE=data.provider||"";renderEngines();
    const eng=engineInfo(localStorage.getItem("tts_provider")||SERVER_ENGINE);
    setConnection(true,`Connected · ${eng?eng.label+" ("+eng.model+")":data.model||"TTS model ready"}`);
    if(showMessage)$("settingsMessage").textContent=`Connected. ${eng?eng.label+": "+eng.model:"Model: "+data.model}`;
    return true;
  }catch(e){setConnection(false,e.message);if(showMessage)$("settingsMessage").textContent=e.message;return false;}
}

function parseBatch(){
  try{
    const parsed=JSON.parse($("jsonInput").value);
    if(!Array.isArray(parsed))throw new Error("The top-level JSON value must be an array.");
    if(!parsed.length)throw new Error("The JSON array is empty.");
    const seen=new Set();
    batch=parsed.map((item,index)=>{
      if(!item||typeof item!=="object")throw new Error(`Entry ${index+1} is not an object.`);
      const id=String(item.id??"").trim(), voice=String(item.voice??"N").toUpperCase(), text=String(item.text??"");
      if(!id)throw new Error(`Entry ${index+1} is missing its id.`);
      if(seen.has(id))throw new Error(`Duplicate id: ${id}`);
      if(!text.trim())throw new Error(`Entry ${index+1} has no text.`);
      if(text.length>4096)throw new Error(`Entry ${index+1} exceeds 4,096 characters.`);
      seen.add(id);
      // Scripture goes with its Bible's language (s-RV1909-… is Spanish; s-WEB/KJV/ASV-… English), whatever batch was open before
      const bib=/^s-([A-Za-z0-9]+)-/.exec(id), lang=String(item.lang??(bib?(/^RV/i.test(bib[1])?"es":"en"):null)??window.ttsBatchLang??"en").toLowerCase();
      return Object.assign({id,voice,text,lang},item.kind?{kind:item.kind}:{},item.speaker?{speaker:item.speaker}:{});
    });
    renderBatch();
    loadCached();
    $("parseStatus").textContent=`${batch.length} valid entries · ${batch.filter(x=>!CAST_ROLES[x.voice]).length} unknown voice tags use N`;
    $("generateButton").disabled=false;
    updateExportButton();
    showToast(`${batch.length} dialogue entries loaded`);
  }catch(e){$("parseStatus").textContent=e.message;showToast(e.message);}
}
function renderBatch(){
  $("lineCount").textContent=`${batch.length} lines`;
  const only=$("onlyMissing")&&$("onlyMissing").checked;
  const shown=only?batch.filter(x=>!generated.has(batchKey(x))):batch;
  const missing=batch.filter(x=>!generated.has(batchKey(x))).length;
  if($("lineFoldTitle"))$("lineFoldTitle").textContent=`Lines: ${batch.length} · ${missing} not recorded yet`;
  $("lineList").className="line-list";
  if(only&&!shown.length&&batch.length){$("lineList").innerHTML='<div class="empty-state">Every line in this batch is recorded.</div>';return;}
  $("lineList").innerHTML=shown.map(item=>`<div class="line-item"><div class="line-top"><span class="line-id">${safeText(item.id)}</span><span class="line-voice">${safeText(item.voice)} · ${safeText(castLabel(item))}</span></div><div class="line-text">${safeText(item.text)}</div></div>`).join("");
}
async function loadCached(){
  generated.clear();
  for(const item of batch){const blob=await dbGet(batchKey(item));if(blob instanceof Blob)generated.set(batchKey(item),blob);}
  renderAudio();
  const done=batch.filter(x=>generated.has(batchKey(x))).length;
  setProgress(done,batch.length,done?`${done} recording${done===1?"":"s"} restored from this device`:"Ready when you are");
}
async function generateBatch(){
  if(!batch.length)return;
  if(!(await testConnection(false))){showToast("Connect to your backend first.");return;}
  stopRequested=false;$("generateButton").disabled=true;$("stopButton").disabled=false;
  let done=batch.filter(x=>generated.has(batchKey(x))).length;
  setProgress(done,batch.length,"Preparing batch…");
  for(let i=0;i<batch.length;i++){
    if(stopRequested)break;
    const item=batch[i], key=batchKey(item);
    if(generated.has(key))continue;
    setProgress(done,batch.length,`Generating ${i+1} of ${batch.length} · ${item.id}`);
    try{
      const response=await fetch(settings().base+"/api/speech",{
        method:"POST",headers:{...headers(),"Content-Type":"application/json"},
        body:JSON.stringify(speechBody(item))
      });
      if(!response.ok){const detail=await response.json().catch(()=>({}));const m=String(detail.detail||detail.error||`HTTP ${response.status}`);if(/per.?day|RPD/i.test(m)){const t=/try again in\s*([\dhms.]+)/i.exec(m);throw new Error(`The daily limit is reached. Try again in ${t?t[1]:"a while"}.`);}if(response.status===429||/rate limit/i.test(m))throw new Error("Per-minute limit reached; wait a minute and retry.");throw new Error(m);}
      noteSpend(response);
      const blob=await ensureMp3(await response.blob());
      generated.set(key,blob);
      await dbPut(key,blob);
      done++;renderAudio();setProgress(done,batch.length,`Saved ${item.id}`);
    }catch(e){
      showToast(`Stopped at ${item.id}: ${e.message}`);
      break;
    }
  }
  $("generateButton").disabled=false;$("stopButton").disabled=true;
  const completed=batch.filter(x=>generated.has(batchKey(x))).length;
  setProgress(completed,batch.length,stopRequested?"Paused by you":completed===batch.length?"Batch complete":"Batch paused · retry to continue");
  updateExportButton();
  if(completed===batch.length)showToast("All audio recordings generated.");
}
function renderAudio(){
  const items=batch.filter(x=>generated.has(batchKey(x)));
  if($("audioFoldTitle"))$("audioFoldTitle").textContent=`Recordings: ${items.length} of ${batch.length}`;
  if(typeof renderBatch==="function"&&batch.length)renderBatch();
  $("audioList").innerHTML=items.map(item=>{
    const blob=generated.get(batchKey(item));
    const url=URL.createObjectURL(blob);
    return `<div class="audio-item"><div class="audio-item-head"><strong>${safeText(item.id)}.mp3</strong><span class="audio-state">READY</span></div><audio controls preload="none" src="${url}"></audio></div>`;
  }).join("");
  updateExportButton();
}
function updateExportButton(){$("exportZipButton").disabled=generated.size===0;}
async function exportZip(){
  if(!window.JSZip){showToast("ZIP library did not load. Check your connection.");return;}
  const zip=new JSZip();
  for(const item of batch){const blob=generated.get(batchKey(item));if(blob)zip.folder(`audio/${item.lang||"en"}`).file(`${safeFilename(item.id)}.mp3`,blob);}
  const content=await zip.generateAsync({type:"blob",compression:"DEFLATE",compressionOptions:{level:3}});
  const url=URL.createObjectURL(content), a=document.createElement("a");
  a.href=url;a.download=(window.ttsBatchName?String(window.ttsBatchName).replace(/[^a-zA-Z0-9._-]+/g,"-"):"tts-audio-en")+".zip";document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function safeFilename(s){return String(s).replace(/[^a-zA-Z0-9._-]/g,"_").slice(0,180)||"recording";}
function clearBatch(){
  if(!confirm("Clear this batch from the app? Saved audio remains in this browser unless you remove website data."))return;
  batch=[];generated.clear();$("jsonInput").value="";$("lineList").className="line-list empty-state";$("lineList").textContent="Import or paste a batch to see your dialogue entries.";
  $("lineCount").textContent="0 lines";$("parseStatus").textContent="No dialogue loaded";$("audioList").innerHTML="";
  $("generateButton").disabled=true;setProgress(0,0,"Ready when you are");updateExportButton();
}
function openSettings(){
  const s=settings();$("apiBase").value=s.base;$("accessCode").value=s.code;$("settingsMessage").textContent="";renderEngines();renderSpend();
  $("settingsModal").hidden=false;
}
function saveSettings(){
  localStorage.setItem("tts_api_base",normalizeBase($("apiBase").value.trim()));
  localStorage.setItem("tts_access_code",$("accessCode").value);
  if($("providerSelect"))localStorage.setItem("tts_provider",$("providerSelect").value);
  $("settingsModal").hidden=true;testConnection(false);showToast("Settings saved on this device.");
}
async function loadSample(){
  try{const r=await fetch("./sample-batch.json");if(!r.ok)throw new Error();$("jsonInput").value=JSON.stringify([{id:"s-KJV-7c5c72ce",voice:"S",text:"And now when the even was come, because it was the preparation, that is, the day before the sabbath, Joseph of Arimathea, an honourable counsellor, which also waited for the kingdom of God, came, and went in boldly unto Pilate, and craved the body of Jesus."}],null,2);parseBatch();}
  catch{$("jsonInput").value=JSON.stringify([{id:"s-KJV-7c5c72ce",voice:"S",text:"And now when the even was come, because it was the preparation, that is, the day before the sabbath, Joseph of Arimathea, an honourable counsellor, which also waited for the kingdom of God, came, and went in boldly unto Pilate, and craved the body of Jesus."}],null,2);parseBatch();}
}

$("settingsOpen").addEventListener("click",openSettings);
$("settingsClose").addEventListener("click",()=>$("settingsModal").hidden=true);
$("settingsCancel").addEventListener("click",()=>$("settingsModal").hidden=true);
$("saveSettings").addEventListener("click",saveSettings);
if($("tryPlay")){$("tryPlay").addEventListener("click",tryVoice);$("tryLang").addEventListener("change",()=>{$("tryText").placeholder=TRY_TEXT[$("tryLang").value];});}
$("testConnection").addEventListener("click",()=>{localStorage.setItem("tts_api_base",normalizeBase($("apiBase").value.trim()));localStorage.setItem("tts_access_code",$("accessCode").value);testConnection(true);});
$("chooseFile").addEventListener("click",()=>$("fileInput").click());
$("fileInput").addEventListener("change",async e=>{const f=e.target.files?.[0];if(!f)return;try{$("jsonInput").value=await f.text();window.ttsBatchName=f.name.replace(/\.json$/i,"");parseBatch();}catch{showToast("Could not read that file.");}e.target.value="";});
$("parseButton").addEventListener("click",parseBatch);
$("loadSample").addEventListener("click",loadSample);
$("generateButton").addEventListener("click",generateBatch);
$("stopButton").addEventListener("click",()=>{stopRequested=true;$("stopButton").disabled=true;});
$("exportZipButton").addEventListener("click",exportZip);
$("clearButton").addEventListener("click",clearBatch);
const dz=$("dropzone");
["dragenter","dragover"].forEach(ev=>dz.addEventListener(ev,e=>{e.preventDefault();dz.style.borderColor="#a8d7c4";}));
["dragleave","drop"].forEach(ev=>dz.addEventListener(ev,e=>{e.preventDefault();dz.style.borderColor="";}));
dz.addEventListener("drop",async e=>{const f=e.dataTransfer.files?.[0];if(!f)return;try{$("jsonInput").value=await f.text();parseBatch();}catch{showToast("Could not read that file.");}});
(async()=>{await testConnection(false);renderSpend();})();

if($("onlyMissing"))$("onlyMissing").addEventListener("change",renderBatch);
