console.log("CWD =", process.cwd());
import dotenv from 'dotenv';
dotenv.config();
// index_health_vax_with_info.js
// Extends previous Health bot to add a "Disease / Virus info" menu
// - Adds an Info button to main menu
// - Provides an interactive sub-menu (Common viruses OR ask for disease name)
// - If user types a disease name, calls Gemini for a short, simple overview (symptoms, prevention, when to seek care)
// - Preserves Telugu handling and safety rules


import express from 'express';
import axios from 'axios';
import { createClient } from 'redis';

const app = express();
app.use(express.json());

// ---------- config (env) ----------
const VERIFY_TOKEN = process.env.VERIFY_TOKEN;
console.log("VERIFY_TOKEN:", VERIFY_TOKEN);
const PHONE_ID = process.env.PHONE_ID || '';
const TOKEN = process.env.WHATSAPP_TOKEN || '';
const REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const GEMINI_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

// ---------- redis fallback ----------
let redisClient = null; let redisAvailable = false;
async function initRedis(){ try{ redisClient = createClient({ url: REDIS_URL }); redisClient.on('error', e=>console.error('Redis error',e)); await redisClient.connect(); redisAvailable=true; console.log('Redis connected'); }catch(e){ console.warn('Redis not available, using memory sessions'); redisAvailable=false; redisClient=null } }
await initRedis();
const memorySessions = {};
async function getSession(id){ if(redisAvailable){ const r=await redisClient.get(`sess:${id}`); return r?JSON.parse(r):null } return memorySessions[id]||null }
async function setSession(id,obj){ if(redisAvailable) await redisClient.set(`sess:${id}`,JSON.stringify(obj),{EX:60*60*24*7}); else memorySessions[id]=obj }
async function delSession(id){ if(redisAvailable) await redisClient.del(`sess:${id}`); else delete memorySessions[id] }

// ---------- localization ----------
const L = {
  english: {
    chooseLang: 'Hi — I can help with health questions. Please choose a language:',
    askSymptom: 'Please describe your symptoms.',
    askDuration: 'How long?',
    askSeverity: 'Severity (mild/moderate/severe)',
    fallback: 'Sorry — I only handle health-related questions.',
    emergency: 'This could be an emergency — seek urgent care now.',
    askAgain: 'Anything else?'
  },
  telugu: {
    chooseLang: 'నమస్తే — నేను ఆరోగ్య ప్రశ్నలలో సహాయం చేయగలను. దయచేసి భాష ఎంచుకోండి:',
    askSymptom: 'దయచేసి మీ లక్షణాలు వివరించండి.',
    askDuration: 'ఇది ఎంతకాలం నుంచి ఉంది?',
    askSeverity: 'తీవ్రత (లేత/మధ్య/తీవ్ర)',
    fallback: 'క్షమించండి — నేను ఆరోగ్య సంబంధ ప్రశ్నలకు మాత్రమే స్పందిస్తాను.',
    emergency: 'ఇది అత్యవసర పరిస్థితి కావొచ్చు. వెంటనే వైద్య సహాయం పొందండి.',
    askAgain: 'ఇంకా ఏదైనా?'
  }
};

// ---------- vaccination schedules ----------
const VACCINATION_SCHEDULES = {
  telugu: {
    infant: `శిశు (0-12 months) సాధారణ టీకా పట్టిక:\n- జననం: BCG, OPV\n- 6 వారాలు: Pentavalent (DPT-HepB-Hib), OPV, PCV\n- 10,14 వారాలు: Pentavalent, OPV, PCV\n- 9–12 నెలలు: Measles-containing vaccine\nప్రత్యేక వివరాలకు స్థానిక ఆరోగ్య కేంద్రాన్ని సంప్రదించండి.`,
    child: `బాల్య (1-5 years): స్కూల్-ఎంట్రీ బూస్టర్‌లు (MMR) మరియు స్థానిక షెడ్యూల్ ప్రకారం బూస్టర్‌లు.`,
    adult: `వయోజనులు: టేటనస్ బూస్టర్ ప్రతి 10 సంవత్సరాలకు ఒకసారి; ఫ్లూ వాక్సిన్ వార్షికంగా (అత్యాపేక్ష వర్గాలకు).`
  },
  english: {
    infant: `Infant (0-12 months) typical schedule:\n- Birth: BCG, OPV\n- 6 weeks: Pentavalent (DPT-HepB-Hib), OPV, PCV\n- 10,14 weeks: Pentavalent, OPV, PCV\n- 9–12 months: Measles-containing vaccine\nVerify with local health centre.`,
    child: `Child (1-5 years): school-entry boosters (MMR) and additional boosters per local schedule.`,
    adult: `Adults: tetanus booster every 10 years; annual flu vaccine for high-risk groups.`
  }
};

// ---------- safety & sanitizer ----------
const DOSAGE_RX = /\b(\d{1,4}\s*(mg|g|mcg|μg|ml|mL|units|IU|drops?|tablets?|capsules?|pills?)|dose|dosage|prescribe|take\s+\d)\b/i;
function looksUnsafe(text){ if(!text) return false; if(DOSAGE_RX.test(text)) return true; const f=['prescription','tablet','capsule']; for(const s of f) if(new RegExp(`\\b${s}\\b`,'i').test(text)) return true; return false }

// ---------- WhatsApp helpers ----------
async function sendText(to, body){ if(!TOKEN) return; const payload={ messaging_product:'whatsapp', to, type:'text', text:{ body } }; try{ await axios.post(`https://graph.facebook.com/v24.0/${PHONE_ID}/messages`, payload, { headers:{ Authorization:`Bearer ${TOKEN}`, 'Content-Type':'application/json' } }); }catch(e){ console.error('sendText', e?.response?.data||e.message); throw e } }
async function sendButtons(to, body, buttons){ const payload={ messaging_product:'whatsapp', to, type:'interactive', interactive:{ type:'button', body:{ text: body }, action:{ buttons: buttons.map(b=>({ type:'reply', reply:{ id: b.id, title: b.title } })) } } }; try{ await axios.post(`https://graph.facebook.com/v24.0/${PHONE_ID}/messages`, payload, { headers:{ Authorization:`Bearer ${TOKEN}`, 'Content-Type':'application/json' } }); }catch(e){ console.error('sendButtons', e?.response?.data||e.message); throw e } }

// ---------- Gemini calls ----------
async function callGeminiGeneral({ language, symptomText, duration, severity }){
  const system = `You are a safety-first medical assistant. Provide general, non-prescriptive advice. Keep answer very simple and short (<=50 words). Respond in ${language}.`;
  const user = `Language: ${language}\nSymptoms: ${symptomText}\nDuration: ${duration||'not specified'}\nSeverity: ${severity||'not specified'}`;
  const payload = { contents:[ { parts:[ { text: system }, { text: user } ] } ] };
  const res = await axios.post(GEMINI_URL, payload, { headers:{ 'Content-Type':'application/json', 'x-goog-api-key': GEMINI_API_KEY }, timeout:20000 });
  const cand = res.data?.candidates?.[0]; let text = null; if(cand?.content?.[0]?.parts?.[0]?.text) text=cand.content[0].parts[0].text; else if(cand?.content?.parts?.[0]?.text) text=cand.content.parts[0].text; else if(cand?.content?.[0]?.text) text=cand.content[0].text; else text=cand?.content?JSON.stringify(cand.content):null; return text?text.trim():null;
}

async function callGeminiDiseaseOverview({ language, diseaseName }){
  const system = `You are a concise medical educator. Provide a short, simple overview about the named disease or virus: 1- sentence description, 3 key symptoms (comma-separated), 2 short prevention tips, and when to seek medical care. Never give prescriptions or dosages. Respond in ${language} and keep it <=60 words.`;
  const user = `Disease: ${diseaseName}`;
  const payload = { contents:[ { parts:[ { text: system }, { text: user } ] } ] };
  const res = await axios.post(GEMINI_URL, payload, { headers:{ 'Content-Type':'application/json', 'x-goog-api-key': GEMINI_API_KEY }, timeout:20000 });
  const cand = res.data?.candidates?.[0]; let text = null; if(cand?.content?.[0]?.parts?.[0]?.text) text=cand.content[0].parts[0].text; else if(cand?.content?.parts?.[0]?.text) text=cand.content.parts[0].text; else if(cand?.content?.[0]?.text) text=cand.content[0].text; else text=cand?.content?JSON.stringify(cand.content):null; return text?text.trim():null;
}

// ---------- small utils ----------
const GREETINGS = ['hi','hello','hey','namaste','నమస్తే','హలో','హాయ్'];
function isGreeting(t){ if(!t) return false; const s=t.trim().toLowerCase(); for(const g of GREETINGS) if(s===g || s.includes(g)) return true; return false }
const EMERGENCY = ['chest pain','cannot breathe','loss of consciousness','severe bleeding','stroke','not breathing'];
const EMERGENCY_TE = ['గుండెల్లో నొప్పి','శ్వాస తీసుకోలేకపోవడం','తీవ్ర రక్తస్రావం','స్ట్రోక్'];

// ---------- webhook verification ----------
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  console.log('MODE:', mode);
  console.log('TOKEN FROM META:', token);
  console.log('EXPECTED TOKEN:', process.env.VERIFY_TOKEN);
  console.log('CHALLENGE:', challenge);

  if (
    mode === 'subscribe' &&
    token &&
    VERIFY_TOKEN &&
    token.trim() === VERIFY_TOKEN.trim()
  ) {
    return res.status(200).send(challenge);
  }

  return res.sendStatus(403);
});

// ---------- webhook handler (main) ----------
app.post('/webhook', async (req,res)=>{
  res.sendStatus(200);
  try{
    const body=req.body; const changes=body.entry?.[0]?.changes?.[0]; const value=changes?.value; const messages=value?.messages; if(!messages) return; const message=messages[0]; const from=message.from; const rawText=(message.text?.body||'').trim(); console.log('incoming',from,':',rawText.slice(0,200));

    // greeting -> force language pick
    if(isGreeting(rawText)){
      let session = await getSession(from);
      if(!session) session={ state:'AWAIT_LANG', lang:null, symptomText:null, followups:{} };
      session.state='AWAIT_LANG'; session.lang=null; await setSession(from, session);
      try{ await sendButtons(from, 'Choose language / భాష ఎంచుకోండి', [{ id:'lang_telugu', title:'తెలుగు' }, { id:'lang_english', title:'English' }]); }catch(e){ await sendText(from, L.telugu.chooseLang); }
      return;
    }

    // load session
    let session = await getSession(from);
    if(!session){ session={ state:'AWAIT_LANG', lang:null, symptomText:null, followups:{} }; await setSession(from, session); try{ await sendButtons(from, 'Choose language / భాష ఎంచుకోండి', [{ id:'lang_telugu', title:'తెలుగు' }, { id:'lang_english', title:'English' }]); }catch(e){ await sendText(from, L.telugu.chooseLang); } return }

    const rawLower = rawText.toLowerCase();

    // quick emergency checks
    for(const k of EMERGENCY) if(rawLower.includes(k)){ await sendText(from, session.lang==='telugu'?L.telugu.emergency:L.english.emergency); await delSession(from); return }
    for(const k of EMERGENCY_TE) if(rawText.includes(k)){ await sendText(from, session.lang==='telugu'?L.telugu.emergency:L.english.emergency); await delSession(from); return }

    // interactive handling
    const isInteractive = (message.type && message.type==='interactive') || !!message.interactive;
    if(isInteractive){ const interactive = message.interactive||{}; const rid = interactive?.button_reply?.id || interactive?.list_reply?.id || null;
      // language buttons
      if(rid==='lang_telugu'){ session.lang='telugu'; session.state='AWAIT_MENU'; await setSession(from, session); await sendButtons(from, 'మెయిన్ మెనూ: ఎంచుకోండి', [{ id:'menu_health', title:'ఆరోగ్యం' }, { id:'menu_info', title:'తথ్యాలు' }, { id:'menu_vax', title:'టీకాలు' }]); return }
      if(rid==='lang_english'){ session.lang='english'; session.state='AWAIT_MENU'; await setSession(from, session); await sendButtons(from, 'Main menu: choose', [{ id:'menu_health', title:'Health' }, { id:'menu_info', title:'Info' }, { id:'menu_vax', title:'Vaccines' }]); return }

      // main menu handlers
      if(rid==='menu_health'){ session.state='AWAIT_SYMPTOM'; await setSession(from, session); await sendText(from, session.lang==='telugu'?L.telugu.askSymptom:L.english.askSymptom); return }
      if(rid==='menu_vax'){ session.state='AWAIT_VAX_MENU'; await setSession(from, session); await sendVaccinationMenu(from, session.lang||'english'); return }
      if(rid==='menu_info'){ session.state='AWAIT_INFO_MENU'; await setSession(from, session); await sendButtons(from, session.lang==='telugu' ? 'ఏ సమాచారం కావాలి? (ఎంపిక లేదా ఆసుపత్రి / వైరస్ పేరు టైప్ చేయండి)' : 'What info? Choose or type a disease/virus name', [ { id:'info_common', title: session.lang==='telugu'?'ప్రధాన వైరస్':'Common' }, { id:'info_name', title: session.lang==='telugu'?'నీ పేరు టైప్ చేయి':'Type name' } ]); return }

      // info submenu actions
      if(rid==='info_common'){ // give a short list and ask which one
        const listText = session.lang==='telugu' ? 'ప్రధాన వైరస్‌లు: జ్వరం (Fever), గుండె, ఖచ్చిత సమాచారం కోసం ఒక పేరు పంపండి.' : 'Common: influenza, dengue, covid. To get info, type the disease/virus name.';
        await sendText(from, listText); await setSession(from, session); return;
      }
      if(rid==='info_name'){ session.state='AWAIT_DISEASE_NAME'; await setSession(from, session); await sendText(from, session.lang==='telugu' ? 'దయచేసి రోగం లేదా వైరస్ పేరు టైప్ చేయండి (ఉదా: dengue)' : 'Please type the disease/virus name (e.g., dengue)'); return }
    }

    // text flows
    if(session.state==='AWAIT_LANG'){
      const u = rawLower;
      if(u==='1' || rawText.includes('తెలుగు') || u.includes('telugu')){ session.lang='telugu'; session.state='AWAIT_MENU'; await setSession(from, session); await sendButtons(from, 'మెయిన్ మెనూ: ఎంచుకోండి', [{ id:'menu_health', title:'ఆరోగ్యం' }, { id:'menu_info', title:'తথ్యాలు' }, { id:'menu_vax', title:'టీకాలు' }]); return }
      if(u==='2' || u.includes('english')){ session.lang='english'; session.state='AWAIT_MENU'; await setSession(from, session); await sendButtons(from, 'Main menu: choose', [{ id:'menu_health', title:'Health' }, { id:'menu_info', title:'Info' }, { id:'menu_vax', title:'Vaccines' }]); return }
      await sendButtons(from, session.lang==='telugu'?L.telugu.chooseLang:L.english.chooseLang, [{ id:'lang_telugu', title:'తెలుగు' }, { id:'lang_english', title:'English' }]); return
    }

    if(session.state==='AWAIT_MENU'){
      const u=rawLower;
      if(u==='1' || rawText.includes('ఆరోగ్య') || u.includes('health')){ session.state='AWAIT_SYMPTOM'; await setSession(from, session); await sendText(from, session.lang==='telugu'?L.telugu.askSymptom:L.english.askSymptom); return }
      if(u==='2' || rawText.includes('టీకా') || u.includes('vax') || u.includes('vaccin')){ session.state='AWAIT_VAX_MENU'; await setSession(from, session); await sendVaccinationMenu(from, session.lang||'english'); return }
      if(u.includes('info') || rawText.includes('తథ్య') || rawText.includes('తথ్య') ) { session.state='AWAIT_INFO_MENU'; await setSession(from, session); await sendButtons(from, session.lang==='telugu'?'ఏ సమాచారం కావాలి?':'What info?', [{ id:'info_common', title: session.lang==='telugu'?'ప్రధాన వైరస్':'Common' }, { id:'info_name', title: session.lang==='telugu'?'నీ పేరు టైప్ చేయి':'Type name' }]); return }
      await sendButtons(from, session.lang==='telugu'?'మెయిన్ మెనూ: ఎంచుకోండి':'Main menu: choose', [{ id:'menu_health', title: session.lang==='telugu'?'ఆరోగ్యం':'Health' }, { id:'menu_info', title: session.lang==='telugu'?'తథ్యాలు':'Info' }, { id:'menu_vax', title: session.lang==='telugu'?'టీకాలు':'Vaccines' }]); return
    }

    if(session.state==='AWAIT_SYMPTOM'){
      session.symptomText = rawText; session.state='AWAIT_DURATION'; await setSession(from, session); await sendText(from, session.lang==='telugu'?L.telugu.askDuration:L.english.askDuration); return }

    if(session.state==='AWAIT_DURATION'){ session.followups.duration=rawText; session.state='AWAIT_SEVERITY'; await setSession(from, session); await sendText(from, session.lang==='telugu'?L.telugu.askSeverity:L.english.askSeverity); return }

    if(session.state==='AWAIT_SEVERITY'){
      session.followups.severity=rawText; await setSession(from, session);
      if(looksUnsafe(session.symptomText) || looksUnsafe(session.followups.duration)){ await sendText(from, session.lang==='telugu'?'క్షమించండి — మందుల సూచనలు ఇవ్వలేను. వైద్యుడిని సంప్రదించండి.':'Sorry — cannot provide prescriptions. Please consult a clinician.'); await delSession(from); return }
      const language = session.lang==='telugu'?'Telugu':'English'; const symptomText=session.symptomText||''; const duration=session.followups.duration||''; const severity=session.followups.severity||'';
      let reply = null; try{ reply = await callGeminiGeneral({ language, symptomText, duration, severity }); }catch(e){ await sendText(from, session.lang==='telugu'?'క్షమించండి — సేవలో లోపం ఉంది.':'Sorry — trouble calling assistant.'); await delSession(from); return }
      if(!reply){ await sendText(from, session.lang==='telugu'?'సమాధానం లేదు.':'No response.'); await delSession(from); return }
      if(looksUnsafe(reply)){ await sendText(from, session.lang==='telugu'?'నన్ను అనుమతించండి — మందుల మోతాదులు ఇవ్వలేను.':'I cannot provide medication dosing.'); await delSession(from); return }
      // simplify to first 2 sentences
      const sents = reply.split(/(?<=[.!?])\s+/); const simple = sents.length>2? sents.slice(0,2).join(' '):reply; await sendText(from, simple); await sendText(from, session.lang==='telugu'?L.telugu.askAgain:L.english.askAgain); session.state='AWAIT_MENU'; session.symptomText=null; session.followups={}; await setSession(from, session); return }

    // disease info flows
    if(session.state==='AWAIT_INFO_MENU'){
      // if user typed a disease name directly
      if(rawText && !rawLower.startsWith('info') && rawText.length < 120){ // assume this is a disease name
        session.state='AWAIT_DISEASE_NAME'; session.pendingInfo={}; await setSession(from, session); await sendText(from, session.lang==='telugu'?'రవండి... సమాచారం సేకరిస్తున్నాను':'Got it — fetching info');
        // fall through to AWAIT_DISEASE_NAME handling
      }
    }

    if(session.state==='AWAIT_DISEASE_NAME'){
      const diseaseName = rawText;
      if(!diseaseName || diseaseName.length<2){ await sendText(from, session.lang==='telugu'?'దయచేసి సరైన పేరు ఇవ్వండి':'Please provide a valid disease name'); return }
      // call Gemini for disease overview
      const language = session.lang==='telugu'?'Telugu':'English';
      let overview = null;
      try{ overview = await callGeminiDiseaseOverview({ language, diseaseName }); }catch(e){ await sendText(from, session.lang==='telugu'?'ఓపిక పెట్టండి — సర్వర్ లోపం.':'Please wait — error fetching info.'); await delSession(from); return }
      if(!overview){ await sendText(from, session.lang==='telugu'?'సమాచారం లభించలేదు':'No information found'); await delSession(from); return }
      if(looksUnsafe(overview)){ await sendText(from, session.lang==='telugu'?'క్షమించండి — మందుల సూచనలు ఇవ్వలేను.':'Cannot provide medication dosing.'); await delSession(from); return }
      await sendText(from, overview);
      await sendText(from, session.lang==='telugu'?'ఇంకా కావాలా? మెయిన్ మెనూ చూపిస్తున్నాం':'Anything else? Returning to main menu');
      session.state='AWAIT_MENU'; await setSession(from, session); await sendButtons(from, session.lang==='telugu'?'మెయిన్ మెనూ: ఎంచుకోండి':'Main menu: choose', [{ id:'menu_health', title: session.lang==='telugu'?'ఆరోగ్యం':'Health' }, { id:'menu_info', title: session.lang==='telugu'?'తథ్యాలు':'Info' }, { id:'menu_vax', title: session.lang==='telugu'?'టీకాలు':'Vaccines' }]); return }

    // vaccination menu handled earlier (vax flows handled via sendVaccinationMenu and VACCINATION_SCHEDULES)
    // fallback
    const fallback = session.lang==='telugu'?L.telugu.fallback:L.english.fallback; await sendText(from, fallback);
  }catch(e){ console.error('webhook handler error', e?.response?.data||e.message) }
});
// ---------- start server ----------
const PORT = process.env.PORT || 3000; app.listen(PORT, ()=>console.log(`Server listening on ${PORT}`));
