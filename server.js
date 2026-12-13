const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const SOURCES_FILE = path.join(__dirname, 'sources.json');
const ROCKY_BASE = 'https://rockyvideo.st';

const DEFAULT_M3U_SOURCES = [
  { name: 'appl4e BDIX', url: 'https://gist.githubusercontent.com/appl4e/7b74fcaa947e663ffbcf6062f916cd67/raw/eeae7aaecd625f3b8055bae683eb789babd43162/apples-bdix-iptv-m3u-pl.m3u' },
  { name: 'IPTV-By-Shovo', url: 'https://shovo127.github.io/IPTV-By-Shovo/index.m3u' },
  { name: 'IPTV-By-Shovo Raw', url: 'https://raw.githubusercontent.com/shovo127/IPTV-By-Shovo/main/streams/index.m3u' },
  { name: 'M3U8 Sports Gist', url: 'https://gist.githubusercontent.com/proyecto/d48fd6ba38d0543b260840068a7fbbe1/raw' },
  { name: 'IPTV-Org Sports Category', url: 'https://iptv-org.github.io/iptv/categories/sports.m3u' },
  { name: 'IPTV-Org Index', url: 'https://iptv-org.github.io/iptv/index.m3u' },
  { name: 'maximmur Sports M3U8', url: 'https://raw.githubusercontent.com/maximmur/iptvlist/cur/sport.m3u8' }
];

const ARABIC_TO_EN_HINTS = [
  ['ريال مدريد', 'real madrid'],
  ['برشلونة', 'barcelona'],
  ['مانشستر يونايتد', 'manchester united'],
  ['مانشستر سيتي', 'manchester city'],
  ['ليفربول', 'liverpool'],
  ['أرسنال', 'arsenal'],
  ['تشيلسي', 'chelsea'],
  ['توتنهام', 'tottenham'],
  ['بايرن ميونخ', 'bayern munich'],
  ['دورتموند', 'dortmund'],
  ['ميلان', 'milan'],
  ['إنتر', 'inter'],
  ['يوفنتوس', 'juventus'],
  ['نابولي', 'napoli'],
  ['أتلتيكو مدريد', 'atletico madrid'],
  ['باريس سان جيرمان', 'paris saint germain'],
  ['الهلال', 'al hilal'],
  ['النصر', 'al nassr'],
  ['الاتحاد', 'al ittihad'],
  ['الأهلي', 'al ahly'],
  ['الزمالك', 'zamalek']
];

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function norm(str = '') {
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff\s]/g, ' ')
    .replace(/\b(fc|cf|sc|ac|as|cd|ud|rc|rcd|real|club|de|la|el|al|sporting|athletic|utd|united|city)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function expandTeamTerms(queryTeam = '') {
  const raw = String(queryTeam || '').trim().toLowerCase();
  const terms = new Set();
  if (raw) terms.add(raw);
  const n = norm(raw);
  if (n) terms.add(n);
  for (const [ar, en] of ARABIC_TO_EN_HINTS) {
    if (raw.includes(ar) || n.includes(ar) || raw.includes(en) || n.includes(en)) {
      terms.add(ar);
      terms.add(en);
      terms.add(norm(en));
    }
  }
  return Array.from(terms).filter(Boolean);
}

function teamMatches(haystack, queryTeam) {
  if (!haystack || !queryTeam) return false;
  const hNorm = norm(haystack);
  const hRaw = String(haystack).toLowerCase();
  const candidates = expandTeamTerms(queryTeam);

  for (const cand of candidates) {
    if (!cand) continue;
    if (hRaw.includes(cand) || (hNorm && hNorm.includes(cand))) return true;
    const words = cand.split(' ').filter(w => w.length >= 3);
    if (words.length > 0 && words.every(w => hNorm.includes(w) || hRaw.includes(w))) return true;
  }
  return false;
}

async function fetchText(url, timeoutMs = 6500, referer = ROCKY_BASE) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
        'Accept': 'application/json, text/plain, text/html, */*',
        ...(referer ? { 'Referer': referer } : {})
      }
    });
    if (!res.ok) return '';
    return await res.text();
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, timeoutMs = 6500, referer = ROCKY_BASE) {
  const txt = await fetchText(url, timeoutMs, referer);
  if (!txt) return null;
  try {
    return JSON.parse(txt);
  } catch {
    return null;
  }
}

function toAbsUrl(rawUrl, baseUrl = ROCKY_BASE) {
  if (!rawUrl) return '';
  const clean = String(rawUrl).replace(/\\\//g, '/').trim();
  if (clean.startsWith('//')) return 'https:' + clean;
  if (/^https?:\/\//i.test(clean)) return clean;
  try {
    return new URL(clean, baseUrl).toString();
  } catch {
    return `${baseUrl.replace(/\/+$/, '')}/${clean.replace(/^\.?\//, '')}`;
  }
}

function scoreStream(stream) {
  let score = 0;
  const isHttps = /^https:\/\//i.test(stream.url);
  const isHls = stream.type === 'hls' || /\.m3u8(\?|$)/i.test(stream.url);
  const isTs = /\.ts(\?|$)/i.test(stream.url) && !isHls;
  const sportHint = /(sport|bein|tnt|ssc|alkass|abu\s*dhabi|football|soccer|match|live|hd|arena|sky|espn|koora|yalla)/i.test(stream.name + ' ' + stream.url);

  if (isHls) score += 50;
  else if (!isTs) score += 20;
  else score -= 35;

  if (isHttps) score += 25;
  else score -= 30;

  if (sportHint) score += 20;

  const lat = Number(stream.latency) || 999;
  score += Math.max(0, 30 - Math.min(30, Math.floor(lat / 40)));

  return score;
}

function extractStreamsFromPayload(payload, baseLatency = 120, baseUrl = ROCKY_BASE, provider = 'RockyVideo') {
  const found = [];
  const seen = new Set();

  function addStream(url, label, type = 'embed', hd = true) {
    const abs = toAbsUrl(url, baseUrl);
    if (!abs || seen.has(abs)) return;
    if (abs.includes('/api/events.php') || abs.includes('googletagmanager') || abs.includes('analytics')) return;
    seen.add(abs);
    const stream = {
      name: `${label || provider} ${hd ? '(HD)' : '(SD)'}`,
      url: abs,
      type: abs.includes('.m3u8') ? 'hls' : type,
      status: 'متاح للفحص',
      latency: baseLatency
    };
    stream.stabilityScore = scoreStream(stream);
    found.push(stream);
  }

  function walk(node, keyHint = '') {
    if (!node) return;
    if (typeof node === 'string') {
      const candidate = toAbsUrl(node.trim(), baseUrl);
      if (isDirectVideoStreamUrl(candidate)) {
        addStream(candidate, keyHint || `${provider} HLS`, 'hls', true);
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, keyHint || `Stream #${idx + 1}`));
      return;
    }
    if (typeof node === 'object') {
      const label = node.name || node.title || node.server || node.channel || keyHint || provider;
      const hd = node.hd !== undefined ? Boolean(node.hd) : true;
      for (const [k, v] of Object.entries(node)) {
        if (typeof v === 'string' && /url|embed|stream|m3u8|iframe|src|link|watch|play|source/i.test(k)) {
          addStream(v, label, k.includes('m3u8') ? 'hls' : 'embed', hd);
        } else if (typeof v === 'object' && v !== null) {
          walk(v, label);
        }
      }
    }
  }

  walk(payload);
  return found;
}

function isDirectVideoStreamUrl(absUrl = '') {
  const u = String(absUrl || '').trim();
  if (!/^https?:\/\//i.test(u)) return false;
  if (/(app-store|play\.google|apps\.apple|kora\s*plus|كورة\s*بلس|download|banner|ads|adserver|doubleclick|googlesyndication|facebook\.com|twitter\.com|t\.me|telegram|whatsapp|popads|histats|googletagmanager|analytics)/i.test(u)) {
    return false;
  }
  // Only accept real video/stream container URLs (.m3u8, .mp4, .m3u, or explicit stream playlist/manifest endpoints)
  return /\.(m3u8|mp4|m3u)(\?|$)/i.test(u) || /(?:manifest\.m3u8|playlist\.m3u8|master\.m3u8)/i.test(u);
}

function isJunkPageOrAdUrl(absUrl, baseUrl = '') {
  return !isDirectVideoStreamUrl(absUrl);
}

function extractStreamsFromHtml(html, baseLatency = 180, baseUrl = ROCKY_BASE, provider = 'Web Site') {
  if (!html) return [];
  const found = [];
  const seen = new Set();

  const patterns = [
    // Direct HLS / MP4 video URLs anywhere in scripts, JSON, or attributes
    /(https?:\/\/[^"'\\\s<>]+\.(?:m3u8|mp4)(?:\?[^"'\\\s<>]*)?)/gi,
    // Video / source tags pointing directly to m3u8/mp4
    /(?:video|source)[^>]+(?:src|data-src)=["']([^"']+\.(?:m3u8|mp4)(?:\?[^"']*)?)["']/gi
  ];

  let idx = 1;
  for (const re of patterns) {
    let m;
    while ((m = re.exec(html)) !== null) {
      const abs = toAbsUrl(m[1], baseUrl);
      if (!abs || seen.has(abs)) continue;
      if (!isDirectVideoStreamUrl(abs)) continue;
      seen.add(abs);
      const isHls = /\.m3u8(\?|$)/i.test(abs);
      const stream = {
        name: `${provider} ${isHls ? 'HLS' : 'MP4'} #${idx++} (HD)`,
        url: abs,
        type: 'hls',
        status: 'فيديو مباشر',
        latency: baseLatency + idx * 15
      };
      stream.stabilityScore = scoreStream(stream);
      found.push(stream);
      if (found.length >= 6) break;
    }
    if (found.length >= 6) break;
  }
  return found;
}

function extractMatchLinksFromHtml(html, baseUrl, home, away) {
  if (!html) return [];
  const links = [];
  const seen = new Set();
  const anchorRe = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    const href = toAbsUrl(m[1], baseUrl);
    if (!href || seen.has(href)) continue;
    const text = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const hitHome = home && teamMatches(text + ' ' + href, home);
    const hitAway = away && teamMatches(text + ' ' + href, away);
    if ((hitHome && hitAway) || hitHome || hitAway) {
      seen.add(href);
      links.push({ href, label: text || 'Match Page', priority: (hitHome && hitAway) ? 2 : 1 });
    }
  }
  return links.sort((a, b) => b.priority - a.priority).slice(0, 4);
}

function flattenEvents(data) {
  if (!data) return [];
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.events)) return data.events;
  if (Array.isArray(data.data)) return data.data;
  if (Array.isArray(data.matches)) return data.matches;
  if (typeof data === 'object') {
    for (const v of Object.values(data)) {
      if (Array.isArray(v)) return v;
    }
  }
  return [];
}

const DEFAULT_WEB_SITES = [
  { name: 'Yalla Shoot (yalla7)', url: 'https://yalla7.site/', enabled: true },
  { name: 'Shoot Yalla TV', url: 'https://shootyalla.tv/', enabled: true },
  { name: 'Yalla TV Co', url: 'https://yalla-tv.co/', enabled: true },
  { name: 'Yalla Kora Matches', url: 'https://www.yallakora.com/matches-center', enabled: true },
  { name: 'Yalla Live Site', url: 'https://ylive.site/', enabled: true },
  { name: 'Yalla Live Bio', url: 'https://yallalive.bio/', enabled: true },
  { name: 'Shoot Soccer', url: 'https://shoot.soccer/', enabled: true },
  { name: 'Kora TV Live', url: 'https://kora-tv.tv/', enabled: true },
  { name: 'Live Kooray', url: 'https://livekooray.com/', enabled: true },
  { name: 'Totalsportek Center', url: 'https://totalsportek.center/', enabled: true },
  { name: 'Live Soccer TV', url: 'https://www.livesoccertv.com/', enabled: true }
];

function readConfiguredSites() {
  try {
    const raw = JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8'));
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw.sites) ? raw.sites : []);
    const merged = [...list];
    const seenUrls = new Set(merged.map(s => (s && s.url ? String(s.url).trim() : '')));
    for (const def of DEFAULT_WEB_SITES) {
      if (!seenUrls.has(def.url)) {
        seenUrls.add(def.url);
        merged.push(def);
      }
    }
    return merged.filter(s => s && s.url && s.enabled !== false);
  } catch {
    return [...DEFAULT_WEB_SITES];
  }
}

function parseM3uChannels(m3uText, sourceName, baseLatency = 160) {
  const lines = String(m3uText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const channels = [];
  let pendingName = '';

  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      const commaIdx = line.lastIndexOf(',');
      pendingName = commaIdx !== -1 ? line.slice(commaIdx + 1).trim() : 'Sport Channel';
      continue;
    }
    if (line.startsWith('#')) continue;
    if (/^https?:\/\//i.test(line)) {
      const chName = pendingName || sourceName;
      const isSport = /(sport|bein|tnt|ssc|alkass|abu\s*dhabi|football|soccer|match|espn|arena|sky)/i.test(chName);
      if (isSport || channels.length < 35) {
        const stream = {
          name: `${chName} (${sourceName})`,
          url: line,
          type: /\.m3u8(\?|$)/i.test(line) ? 'hls' : 'embed',
          status: 'قائمة M3U',
          latency: baseLatency
        };
        stream.stabilityScore = scoreStream(stream);
        channels.push(stream);
      }
      pendingName = '';
    }
  }
  return channels.slice(0, 40);
}

async function discoverRockyStreams(home, away) {
  const streams = [];
  const t0 = Date.now();
  const rawEvents = await fetchJson(`${ROCKY_BASE}/api/events.php?sport=football`, 6500, ROCKY_BASE);
  const latency = Date.now() - t0;
  const events = flattenEvents(rawEvents);

  if (events.length > 0) {
    const matched = events.filter(ev => {
      const text = [
        ev.title, ev.name, ev.match, ev.event, ev.slug,
        ev.home, ev.away, ev.home_team, ev.away_team,
        ev.teams?.home?.name, ev.teams?.away?.name
      ].filter(Boolean).join(' ');
      const hitHome = home && teamMatches(text, home);
      const hitAway = away && teamMatches(text, away);
      return (hitHome && hitAway) || hitHome || hitAway;
    });

    const candidates = matched.length > 0 ? matched.slice(0, 3) : [];
    for (const ev of candidates) {
      extractStreamsFromPayload(ev, latency, ROCKY_BASE, 'RockyVideo').forEach(s => streams.push(s));

      const pageLink = ev.url || ev.watch_url || ev.stream_url || ev.embed_url || ev.link ||
        (ev.slug ? `/event/${ev.slug}` : '') ||
        (ev.id ? `/event.php?id=${ev.id}` : '');

      if (pageLink) {
        const absPage = toAbsUrl(pageLink, ROCKY_BASE);
        const subJson = await fetchJson(absPage, 5000, ROCKY_BASE);
        if (subJson) {
          extractStreamsFromPayload(subJson, latency + 40, absPage, 'RockyVideo').forEach(s => streams.push(s));
        } else {
          const subHtml = await fetchText(absPage, 5000, ROCKY_BASE);
          extractStreamsFromHtml(subHtml, latency + 60, absPage, 'Rocky').forEach(s => streams.push(s));
        }
      }
    }
  }
  return { streams, eventsFound: events.length };
}

async function discoverConfiguredSitesStreams(home, away) {
  const sites = readConfiguredSites();
  const collected = [];

  await Promise.allSettled(sites.map(async site => {
    const baseUrl = /^https?:\/\//i.test(site.url) ? site.url : 'https://' + site.url;
    const siteLabel = site.name || new URL(baseUrl).hostname;
    const t0 = Date.now();
    const html = await fetchText(baseUrl, 6000, baseUrl);
    const lat = Date.now() - t0;
    if (!html) return;

    extractStreamsFromHtml(html, lat + 40, baseUrl, siteLabel).forEach(s => collected.push(s));

    const matchPages = extractMatchLinksFromHtml(html, baseUrl, home, away);
    for (const mp of matchPages) {
      const subHtml = await fetchText(mp.href, 5000, baseUrl);
      if (subHtml) {
        extractStreamsFromHtml(subHtml, lat + 80, mp.href, siteLabel).forEach(s => collected.push(s));
      }
    }
  }));

  return collected;
}

async function discoverM3uFallbackStreams(home, away) {
  const combined = [];
  await Promise.allSettled(DEFAULT_M3U_SOURCES.map(async src => {
    const t0 = Date.now();
    const txt = await fetchText(src.url, 6000, '');
    const lat = Date.now() - t0;
    if (txt && (txt.includes('#EXTM3U') || txt.includes('#EXTINF'))) {
      parseM3uChannels(txt, src.name, lat).forEach(ch => combined.push(ch));
    }
  }));

  const teamSpecific = combined.filter(ch =>
    (home && teamMatches(ch.name, home)) || (away && teamMatches(ch.name, away))
  );

  if (teamSpecific.length > 0) return teamSpecific.slice(0, 12);
  return combined.slice(0, 18);
}

// Get/Save sites (for Settings tab)
app.get('/api/sites', (req, res) => {
  try {
    const data = JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8'));
    const saved = Array.isArray(data.sites) ? data.sites : [];
    const seen = new Set(saved.map(s => s && s.url));
    const combined = [...saved];
    for (const d of DEFAULT_WEB_SITES) {
      if (!seen.has(d.url)) {
        seen.add(d.url);
        combined.push(d);
      }
    }
    res.json({ sites: combined });
  } catch {
    res.json({ sites: [...DEFAULT_WEB_SITES] });
  }
});

app.post('/api/sites', (req, res) => {
  try {
    const sites = Array.isArray(req.body?.sites) ? req.body.sites : [];
    fs.writeFileSync(SOURCES_FILE, JSON.stringify({ sites }, null, 2), 'utf8');
    res.json({ ok: true, sites });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Multi-source stream discovery & stability ranking
app.get('/api/streams', async (req, res) => {
  const home = (req.query.home || '').trim();
  const away = (req.query.away || '').trim();
  const arHome = (req.query.arHome || '').trim();
  const qHome = arHome || home;

  const [rockyRes, sitesRes, m3uRes] = await Promise.allSettled([
    discoverRockyStreams(qHome, away),
    discoverConfiguredSitesStreams(qHome, away),
    discoverM3uFallbackStreams(qHome, away)
  ]);

  const rockyData = rockyRes.status === 'fulfilled' ? rockyRes.value : { streams: [], eventsFound: 0 };
  const siteStreams = sitesRes.status === 'fulfilled' ? sitesRes.value : [];
  const m3uStreams = m3uRes.status === 'fulfilled' ? m3uRes.value : [];

  // Filter out streams that explicitly belong to a DIFFERENT match when home/away are known
  const hasMatchContext = Boolean(qHome || away);
  const matchFiltered = [...rockyData.streams, ...siteStreams].filter(s => {
    if (!s || !s.url) return false;
    const label = String(s.name || '');
    const hitHome = qHome && teamMatches(label, qHome);
    const hitAway = away && teamMatches(label, away);
    if (hitHome || hitAway) return true;
    // If the label looks like another match ("Team A - Team B" or "Team A vs Team B") without our teams, drop it
    if (hasMatchContext && /(\s+-\s+|\s+vs\s+|\s+ضد\s+)/i.test(label)) return false;
    return true;
  });

  // For M3U fallback, only include channels matching the team or clean sports channels (never unrelated match labels)
  const cleanM3u = m3uStreams.filter(s => {
    if (!s || !s.url) return false;
    const label = String(s.name || '');
    if (/(\s+-\s+|\s+vs\s+|\s+ضد\s+)/i.test(label) && !teamMatches(label, qHome) && !teamMatches(label, away)) {
      return false;
    }
    return true;
  });

  const all = [...matchFiltered, ...cleanM3u];

  // Deduplicate by URL and rank by stability score & latency
  const uniqueMap = new Map();
  for (const s of all) {
    if (!s || !s.url) continue;
    const scored = { ...s, stabilityScore: s.stabilityScore ?? scoreStream(s) };
    const prev = uniqueMap.get(scored.url);
    if (!prev || scored.stabilityScore > prev.stabilityScore) {
      uniqueMap.set(scored.url, scored);
    }
  }

  const ranked = Array.from(uniqueMap.values()).sort((a, b) => {
    if (b.stabilityScore !== a.stabilityScore) return b.stabilityScore - a.stabilityScore;
    return (Number(a.latency) || 999) - (Number(b.latency) || 999);
  });

  res.json({
    source: 'Multi-Source Aggregator (RockyVideo + Configured Sites + M3U)',
    match: `${home} vs ${away}`,
    eventsFound: rockyData.eventsFound,
    count: ranked.length,
    streams: ranked
  });
});

app.listen(PORT, () => {
  console.log(`MATCHAT server running on port ${PORT}`);
});
