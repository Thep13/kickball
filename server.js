const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const cloudscraper = require('cloudscraper');
const cors = require('cors');

const app = express();
app.use(cors());

const BASE_URL = 'https://kicksball.com';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

// ---------------- Cookie & HTTP ----------------
let cookieJar = '';

function saveCookies(setCookie) {
  if (!setCookie) return;
  const arr = Array.isArray(setCookie) ? setCookie : [setCookie];
  const map = new Map();
  cookieJar.split('; ').filter(Boolean).forEach(c => {
    const i = c.indexOf('=');
    if (i > 0) map.set(c.slice(0, i), c.slice(i + 1));
  });
  arr.forEach(c => {
    const part = c.split(';')[0];
    const i = part.indexOf('=');
    if (i > 0) map.set(part.slice(0, i), part.slice(i + 1));
  });
  cookieJar = Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

// รายการ Proxy ฟรี (เรียงตามที่คาดว่าจะผ่าน Cloudflare ได้)
const PROXIES = [
  { name: 'allorigins', url: (u) => 'https://api.allorigins.win/raw?url=' + encodeURIComponent(u) },
  { name: 'corsproxy.io', url: (u) => 'https://corsproxy.io/?' + encodeURIComponent(u) },
  { name: 'cors.lol', url: (u) => 'https://api.cors.lol/?url=' + encodeURIComponent(u) },
  { name: 'thingproxy', url: (u) => 'https://thingproxy.freeboard.io/fetch/' + u },
  { name: 'cors.eu.org', url: (u) => 'https://cors.eu.org/' + u },
  { name: 'codetabs', url: (u) => 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(u) },
  { name: 'proxy.cors.sh', url: (u) => 'https://proxy.cors.sh/' + u },
  { name: 'cors-anywhere', url: (u) => 'https://cors-anywhere.herokuapp.com/' + u }
];

let lastProxyDebug = [];

async function fetchHtml(url, referer = BASE_URL + '/') {
  const headers = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
    'Referer': referer,
    'Cookie': cookieJar
  };

  const debug = [];
  lastProxyDebug = debug;

  // Helper: ตรวจว่า HTML ใช้ได้หรือไม่
  const isGood = (html) => typeof html === 'string' && (html.includes('tv-card') || html.includes('tv-grid'));

  // 1) cloudscraper
  try {
    const res = await cloudscraper({
      uri: url, method: 'GET', headers, timeout: 30000, resolveWithFullResponse: true
    });
    saveCookies(res.headers && res.headers['set-cookie']);
    const body = res.body || res;
    if (isGood(body)) {
      debug.push({ via: 'cloudscraper', ok: true, len: body.length });
      return body;
    }
    debug.push({ via: 'cloudscraper', ok: false, len: String(body).length });
  } catch (e) {
    debug.push({ via: 'cloudscraper', ok: false, error: e.message });
  }

  // 2) axios ตรง
  try {
    const res = await axios.get(url, { headers, timeout: 30000, maxRedirects: 5, validateStatus: () => true });
    saveCookies(res.headers && res.headers['set-cookie']);
    if (isGood(res.data)) {
      debug.push({ via: 'axios-direct', ok: true, len: res.data.length });
      return res.data;
    }
    debug.push({ via: 'axios-direct', ok: false, len: String(res.data).length });
  } catch (e) {
    debug.push({ via: 'axios-direct', ok: false, error: e.message });
  }

  // 3) ลอง Proxy ฟรีทีละตัว
  for (const p of PROXIES) {
    try {
      const proxied = p.url(url);
      const res = await axios.get(proxied, {
        headers: { 'User-Agent': UA },
        timeout: 25000,
        maxRedirects: 5,
        validateStatus: () => true
      });
      const html = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
      if (isGood(html)) {
        debug.push({ via: p.name, ok: true, len: html.length });
        return html;
      }
      debug.push({ via: p.name, ok: false, status: res.status, len: html.length });
    } catch (e) {
      debug.push({ via: p.name, ok: false, error: e.message });
    }
  }

  // 4) คืนค่าล่าสุดจาก axios (แม้ไม่ผ่าน)
  try {
    const res = await axios.get(url, { headers, timeout: 30000, validateStatus: () => true });
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
  } catch (e) {
    throw new Error('fetchHtml failed: ' + e.message);
  }
}

// ---------------- Extractors ----------------
function findM3u8(text) {
  if (!text) return '';
  const clean = text.replace(/\\\//g, '/');
  const pats = [
    /(https?:\/\/[a-z0-9.-]*streaming-api\.xyz\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?)/i,
    /(https?:\/\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?)/i,
    /"file"\s*:\s*"(https?:[^"]+)"/i,
    /"source"\s*:\s*"(https?:[^"]+)"/i
  ];
  for (const p of pats) {
    const m = clean.match(p);
    if (m && m[1]) return m[1];
  }
  return '';
}

function findIframe(text) {
  if (!text) return '';
  const clean = text.replace(/\\\//g, '/');
  const m = clean.match(/<iframe[^>]+src=["']([^"']+)["']/i);
  if (m && m[1]) return m[1];
  return '';
}

// ---------------- Web UI ----------------
app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>KicksBall TV</title>
<style>
  *{box-sizing:border-box}
  html,body{margin:0;padding:0}
  body{background:#0a0d11;color:#eee;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:14px;outline:none;overflow-x:hidden}
  h1{font-size:22px;margin:6px 0 14px;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
  .top-btn{background:#6c5ce7;color:#fff;border:2px solid transparent;padding:8px 16px;border-radius:8px;font-weight:700;cursor:pointer;font-size:14px}
  .top-btn:focus{outline:none;border-color:#fff;box-shadow:0 0 0 4px rgba(108,92,231,.6);transform:scale(1.06)}
  .search{display:flex;gap:8px;margin-bottom:12px}
  .search input{flex:1;padding:10px;border-radius:8px;border:2px solid #333;background:#1a1a1f;color:#fff;font-size:14px}
  .search input:focus{outline:none;border-color:#6c5ce7}
  .search button{padding:10px 14px;border-radius:8px;border:2px solid transparent;background:#6c5ce7;color:#fff;font-weight:600;cursor:pointer}
  #catTabs{display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap}
  .cat-tab{background:#2a2a33;color:#eee;border:2px solid transparent;padding:8px 14px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer}
  .cat-tab:focus{outline:none;border-color:#fff;background:#3b3b46;transform:scale(1.05)}
  .cat-tab.active{background:#6c5ce7;color:#fff}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px}
  .card{background:#161b22;border-radius:10px;cursor:pointer;border:3px solid transparent;padding:10px;display:flex;align-items:center;gap:10px}
  .card:focus{outline:none;border-color:#6c5ce7;transform:scale(1.04);box-shadow:0 0 0 4px rgba(108,92,231,.4);z-index:1}
  .card .logo{width:48px;height:48px;border-radius:8px;background:#26262e;display:flex;align-items:center;justify-content:center;overflow:hidden;flex-shrink:0}
  .card img{width:100%;height:100%;object-fit:contain;display:block}
  .card .info{flex:1;min-width:0}
  .card .n{font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .card .c{font-size:11px;color:#888;margin-top:2px}

  #player{position:fixed;inset:0;background:#000;display:none;flex-direction:column;z-index:999}
  #videoWrap{flex:1;background:#000;position:relative;display:flex;align-items:center;justify-content:center}
  #video{width:100%;height:100%;background:#000;outline:none;object-fit:contain}
  #floatingBar{position:absolute;top:14px;left:14px;right:14px;display:flex;justify-content:space-between;align-items:center;gap:10px;z-index:30;pointer-events:none}
  body.is-fullscreen #floatingBar, body.is-fullscreen #tvControls, body.is-fullscreen #status { display:none !important; }
  #floatingBar button{pointer-events:auto;background:rgba(0,0,0,.75);color:#fff;border:2px solid transparent;padding:10px 16px;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer}
  #floatingBar button:focus{outline:none;border-color:#fff;background:#6c5ce7}
  #btnBackCh{background:rgba(52,152,219,.85) !important}
  #btnHomePlay{background:rgba(108,92,231,.9) !important}
  .pTitle{color:#fff;font-size:14px;font-weight:600;background:rgba(0,0,0,.65);padding:8px 14px;border-radius:10px;max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;pointer-events:none}
  #status{position:absolute;top:70px;left:14px;background:rgba(0,0,0,.85);padding:10px 14px;border-radius:8px;font-size:13px;display:none;max-width:85%;z-index:20}
  #tvControls{display:none;position:absolute;bottom:14px;left:50%;transform:translateX(-50%);background:rgba(0,0,0,.85);padding:8px 14px;border-radius:10px;gap:8px;z-index:25;align-items:center}
  #tvControls button{background:#2a2a33;color:#fff;border:2px solid transparent;padding:8px 14px;border-radius:8px;font-size:15px;cursor:pointer}
  #tvControls button:focus{outline:none;border-color:#fff;background:#6c5ce7;transform:scale(1.1)}
</style>
<script src="https://cdn.jsdelivr.net/npm/hls.js@1.5.17"></script>
</head>
<body>
<h1>
  <button class="top-btn" onclick="goHome()" tabindex="0">🏠 HOME</button>
  KicksBall TV
</h1>
<div class="search">
  <input id="q" placeholder="ค้นหาช่อง เช่น CNN, กีฬา..." tabindex="0" />
  <button onclick="doSearch()" tabindex="0">ค้นหา</button>
</div>
<div id="catTabs">
  <button class="cat-tab" data-cat="" tabindex="0">ทุกหมวด</button>
  <button class="cat-tab" data-cat="ข่าว" tabindex="0">ข่าว</button>
  <button class="cat-tab" data-cat="บันเทิง" tabindex="0">บันเทิง</button>
  <button class="cat-tab" data-cat="กีฬา" tabindex="0">กีฬา</button>
  <button class="cat-tab" data-cat="การ์ตูนและรายการเด็ก" tabindex="0">การ์ตูนและรายการเด็ก</button>
  <button class="cat-tab" data-cat="สาระความรู้" tabindex="0">สาระความรู้</button>
</div>
<div id="grid" class="grid">กำลังโหลด...</div>

<div id="player">
  <div id="videoWrap">
    <div id="floatingBar">
      <button id="btnBackCh" tabindex="0">⬅ กลับไปเลือกช่อง</button>
      <div class="pTitle" id="pTitle">กำลังเล่น</div>
      <button id="btnHomePlay" tabindex="0">🏠 HOME</button>
    </div>
    <video id="video" controls playsinline tabindex="0"></video>
    <div id="status"></div>
    <div id="tvControls">
      <button id="btnFS" tabindex="0">⛶ เต็มจอ</button>
    </div>
  </div>
</div>

<script>
let currentRef='', hls=null;
let currentSearch='', currentCat='', loading=false;
let lastFocusedCard = null;

const grid=document.getElementById('grid'), player=document.getElementById('player'),
      video=document.getElementById('video'), statusBox=document.getElementById('status'),
      pTitle=document.getElementById('pTitle'), qInput=document.getElementById('q'),
      tvControls=document.getElementById('tvControls'), btnFS=document.getElementById('btnFS'),
      btnBackCh=document.getElementById('btnBackCh'), btnHomePlay=document.getElementById('btnHomePlay');

function showStatus(m){ if(!m){statusBox.style.display='none';return;} statusBox.textContent=m; statusBox.style.display='block'; }
function isTV(){ return /TV|Android TV|SmartTV|BRAVIA|Web0S/i.test(navigator.userAgent) || window.innerWidth > 1200; }

function loadCatalog(search){
  if(loading) return;
  loading=true;
  if(search !== undefined) currentSearch = search;
  grid.innerHTML='กำลังโหลด...';
  const params=new URLSearchParams();
  if(currentSearch) params.set('search', currentSearch);
  if(currentCat) params.set('cat', currentCat);
  fetch('/api/catalog?'+params.toString()).then(r=>r.json()).then(data=>{
    loading=false;
    grid.innerHTML='';
    if(!data.channels||!data.channels.length){
      grid.innerHTML='<div style="padding:20px;color:#888">ไม่พบรายการ</div>'; return;
    }
    data.channels.forEach((c, i)=>{
      const d=document.createElement('div'); d.className='card'; d.tabIndex=0;
      const logoHtml = c.logo ? '<img src="'+c.logo+'" onerror="this.style.display=\\'none\\'">' : '';
      d.innerHTML='<div class="logo">'+logoHtml+'</div><div class="info"><div class="n">'+c.name+'</div><div class="c">'+c.cat+'</div></div>';
      d.onclick=()=>openChannel(c.slug, c.name);
      d.onkeydown=(e)=>{ if(e.key==='Enter'){ e.preventDefault(); openChannel(c.slug, c.name); } };
      grid.appendChild(d);
      if(i===0 && !search) setTimeout(()=>d.focus(), 100);
    });
  }).catch(e=>{ loading=false; grid.innerHTML='<div style="padding:20px;color:#e74c3c">Error: '+e.message+'</div>'; });
}

function doSearch(){ loadCatalog(qInput.value.trim()); }
loadCatalog('');

document.querySelectorAll('.cat-tab').forEach(btn=>{
  btn.onclick = ()=>{
    document.querySelectorAll('.cat-tab').forEach(x=>x.classList.remove('active'));
    btn.classList.add('active');
    currentCat = btn.dataset.cat;
    loadCatalog(undefined);
  };
});
document.querySelector('.cat-tab[data-cat=""]').classList.add('active');

function goHome(){
  try { video.pause(); } catch(_) {}
  if(hls){ hls.destroy(); hls=null; }
  video.removeAttribute('src');
  player.style.display='none'; tvControls.style.display='none';
  if(document.fullscreenElement) document.exitFullscreen().catch(()=>{});
  setTimeout(()=>{
    window.scrollTo({top:0, behavior:'instant'});
    const firstCard = lastFocusedCard || grid.querySelector('.card');
    if(firstCard) firstCard.focus();
  }, 150);
}

function backToChannels(){
  try { video.pause(); } catch(_) {}
  if(hls){ hls.destroy(); hls=null; }
  try { video.removeAttribute('src'); video.load(); } catch(_) {}
  if(document.fullscreenElement){ document.exitFullscreen().catch(()=>{}); document.body.classList.remove('is-fullscreen'); }
  showStatus('เลือกช่องที่ต้องการดูด้านล่าง');
  video.style.display = 'none';
  const active = grid.querySelector('.card');
  if(active) active.focus();
}

async function enterFullscreen(){
  try {
    const el = document.documentElement;
    if(!document.fullscreenElement){
      if(el.requestFullscreen) await el.requestFullscreen();
      else if(video.webkitEnterFullscreen) video.webkitEnterFullscreen();
    }
    document.body.classList.add('is-fullscreen');
  } catch(_) {}
}
function exitFullscreen(){
  if(document.fullscreenElement) document.exitFullscreen().catch(()=>{});
  document.body.classList.remove('is-fullscreen');
}

async function openChannel(slug, name){
  currentRef = 'https://kicksball.com/tv/'+slug;
  player.style.display='flex';
  video.style.display = '';
  pTitle.textContent = name || slug;
  showStatus('กำลังดึงลิงก์ช่อง...');
  try { video.pause(); } catch(_) {}
  if(hls){ hls.destroy(); hls=null; }
  try{
    const res=await fetch('/api/stream/'+encodeURIComponent(slug)).then(r=>r.json());
    if(!res.url){ showStatus('ดึงลิงก์ไม่ได้: '+(res.error||'ไม่พบวิดีโอ')); return; }
    const proxied='/proxy?url='+encodeURIComponent(res.url)+'&ref='+encodeURIComponent(res.referer||currentRef);
    showStatus('กำลังเล่น...');
    if(Hls.isSupported() && res.url.includes('.m3u8')){
      hls=new Hls({ xhrSetup:(xhr)=>{ xhr.withCredentials=false; } });
      hls.loadSource(proxied); hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, async ()=>{
        showStatus(''); try { await video.play(); } catch(_) {}
        if(isTV()){ await enterFullscreen(); setTimeout(()=>{ video.focus(); }, 300); }
      });
      hls.on(Hls.Events.ERROR,(_,data)=>{ if(data.fatal) showStatus('HLS Error: '+data.type+' / '+data.details); });
    }else{
      video.src=proxied;
      video.onloadedmetadata = async ()=>{
        try { await video.play(); } catch(_) {}
        if(isTV()) await enterFullscreen();
        showStatus('');
      };
      video.onerror = ()=> showStatus('เล่นวิดีโอไม่ได้ (MIME/format)');
    }
  }catch(e){ showStatus('Error: '+e.message); }
}

btnBackCh.onclick = ()=> backToChannels();
btnHomePlay.onclick = ()=> goHome();
btnFS.onclick = ()=>{ if(document.fullscreenElement) exitFullscreen(); else enterFullscreen(); };

document.addEventListener('fullscreenchange', ()=>{
  if(document.fullscreenElement) document.body.classList.add('is-fullscreen');
  else document.body.classList.remove('is-fullscreen');
});

document.addEventListener('keydown', (e)=>{
  if(e.key==='Home' || e.keyCode===3){ e.preventDefault(); goHome(); return; }
  if(e.key==='Escape' || e.key==='GoBack' || e.key==='Backspace' || e.keyCode===4){
    if(document.fullscreenElement){ e.preventDefault(); exitFullscreen(); return; }
    if(player.style.display==='flex'){ e.preventDefault(); backToChannels(); return; }
  }
  if(document.activeElement===qInput && e.key==='Enter'){ e.preventDefault(); doSearch(); return; }
  if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)){
    const el = document.activeElement;
    if(el && el.classList && el.classList.contains('card')) lastFocusedCard = el;
  }
});
</script>
</body>
</html>`);
});

// ---------------- API: Catalog ----------------
app.get('/api/catalog', async (req, res) => {
  try {
    const search = req.query.search || '';
    const cat = req.query.cat || '';
    let url = `${BASE_URL}/tv`;
    const params = [];
    if (cat) params.push(`cat=${encodeURIComponent(cat)}`);
    if (search) params.push(`q=${encodeURIComponent(search)}`);
    if (params.length) url += '?' + params.join('&');

    const html = await fetchHtml(url);
    const $ = cheerio.load(html);
    const channels = [];
    const seen = new Set();

    $('a.tv-card').each((_, el) => {
      const href = $(el).attr('href') || '';
      const slug = href.split('/').filter(Boolean).pop();
      if (!slug || seen.has(slug)) return;
      seen.add(slug);
      const name = $(el).find('.tv-name').text().trim() || slug;
      const catText = $(el).find('.tv-cat').text().trim() || '';
      let logo = $(el).find('.tv-logo-wrap img').attr('src') || '';
      if (logo.startsWith('/')) logo = BASE_URL + logo;
      channels.push({ slug, name, cat: catText, logo });
    });

    res.json({ channels, raw_len: html.length, has_tvcard: html.includes('tv-card'), proxy_tried: lastProxyDebug });
  } catch (e) {
    res.json({ channels: [], error: e.message, proxy_tried: lastProxyDebug });
  }
});

// ---------------- API: Stream ----------------
app.get('/api/stream/:slug', async (req, res) => {
  try {
    const { slug } = req.params;
    const pageUrl = `${BASE_URL}/tv/${slug}`;
    const html = await fetchHtml(pageUrl);

    let videoUrl = findM3u8(html);

    if (!videoUrl) {
      const iframe = findIframe(html);
      if (iframe) {
        let iframeUrl = iframe;
        if (iframeUrl.startsWith('//')) iframeUrl = 'https:' + iframeUrl;
        if (iframeUrl.startsWith('/')) iframeUrl = BASE_URL + iframeUrl;
        try {
          const embedHtml = await fetchHtml(iframeUrl, pageUrl);
          videoUrl = findM3u8(embedHtml);
        } catch(_) {}
      }
    }

    if (!videoUrl) {
      const m = html.match(/(https?:\/\/[a-z0-9.-]*streaming-api\.xyz\/[^\s"'<>]+)/i);
      if (m) videoUrl = m[1].replace(/\\\//g, '/');
    }

    res.json({
      url: videoUrl,
      referer: pageUrl,
      error: videoUrl ? undefined : 'ไม่พบลิงก์วิดีโอ (อาจติด Cloudflare)',
      html_len: html.length,
      proxy_tried: lastProxyDebug,
      htmlSample: videoUrl ? undefined : html.slice(0, 1200)
    });
  } catch (e) {
    res.json({ url: '', error: e.message });
  }
});

// ---------------- Proxy ----------------
app.get('/proxy', async (req, res) => {
  try {
    const target = req.query.url;
    const ref = req.query.ref || (BASE_URL + '/');
    if (!target) return res.status(400).send('missing url');
    const headers = {
      'User-Agent': UA, 'Referer': ref, 'Origin': BASE_URL,
      'Accept': '*/*', 'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
      'Cookie': cookieJar
    };
    const r = await axios.get(target, {
      responseType: 'stream', headers, timeout: 30000, maxRedirects: 5, validateStatus: () => true
    });
    const ct = r.headers['content-type'] || '';
    const isM3u8 = target.includes('.m3u8') || ct.includes('mpegurl') || ct.includes('m3u8');
    if (isM3u8) {
      const chunks = [];
      for await (const c of r.data) chunks.push(c);
      const text = Buffer.concat(chunks).toString('utf8');
      const base = new URL(target);
      const rewrite = (line) => {
        line = line.trim();
        if (!line) return line;
        if (line.startsWith('#EXT-X-KEY') || line.startsWith('#EXT-X-MAP')) {
          return line.replace(/URI="([^"]+)"/g, (_, u) => {
            const abs = new URL(u, base).toString();
            return `URI="/proxy?url=${encodeURIComponent(abs)}&ref=${encodeURIComponent(ref)}"`;
          });
        }
        if (line.startsWith('#')) return line;
        const abs = new URL(line, base).toString();
        return `/proxy?url=${encodeURIComponent(abs)}&ref=${encodeURIComponent(ref)}`;
      };
      const rewritten = text.split('\n').map(rewrite).join('\n');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-cache');
      return res.send(rewritten);
    }
    res.setHeader('Content-Type', ct || 'video/mp2t');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    r.data.pipe(res);
  } catch (e) {
    res.status(500).send('proxy error: ' + e.message);
  }
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => console.log(`KicksBall Web TV running on http://localhost:${PORT}`));
