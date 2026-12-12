const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const SOURCES_FILE = path.join(__dirname, 'sources.json');
const ROCKY_BASE = 'https://rockyvideo.st';

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Normalize team names to handle accents, abbreviations, and prefixes
function norm(str = '') {
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(fc|cf|sc|ac|as|cd|ud|rc|rcd|real|club|de|la|el|al|sporting|athletic|utd|united|city)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function teamMatches(haystack, queryTeam) {
  if (!haystack || !queryTeam) return false;
  const a = norm(haystack);
  const b = norm(queryTeam);
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  const words = b.split(' ').filter(w => w.length >= 3);
  return words.length > 0 && words.every(w => a.includes(w));
}

async function fetchJson(url, timeoutMs = 7000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
        'Accept': 'application/json, text/plain, */*'
      }
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchHtml(url, timeoutMs = 7000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
        'Referer': ROCKY_BASE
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

function toAbsUrl(rawUrl) {
  if (!rawUrl) return '';
  const clean = String(rawUrl).replace(/\\\//g, '/').trim();
  if (clean.startsWith('//')) return 'https:' + clean;
  if (clean.startsWith('/')) return ROCKY_BASE + clean;
  if (/^https?:\/\//i.test(clean)) return clean;
  return `${ROCKY_BASE}/${clean.replace(/^\.?\//, '')}`;
}

function extractStreamsFromPayload(payload, baseLatency = 120) {
  const found = [];
  const seen = new Set();

  function addStream(url, label, type = 'embed', hd = true) {
    const abs = toAbsUrl(url);
    if (!abs || seen.has(abs)) return;
    if (abs.includes('/api/events.php') || abs.includes('googletagmanager') || abs.includes('analytics')) return;
    seen.add(abs);
    found.push({
      name: `${label || 'RockyVideo'} ${hd ? '(HD)' : '(SD)'}`,
      url: abs,
      type: abs.includes('.m3u8') ? 'hls' : type,
      status: 'شغال مباشر',
      latency: baseLatency
    });
  }

  function walk(node, keyHint = '') {
    if (!node) return;
    if (typeof node === 'string') {
      if (node.includes('.m3u8') || /embed|player|stream|watch|live/i.test(keyHint)) {
        if (/^(\/|https?:\/\/|\/\/)/.test(node.trim())) {
          addStream(node, keyHint || 'RockyVideo Stream', 'embed', true);
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, keyHint || `Stream #${idx + 1}`));
      return;
    }
    if (typeof node === 'object') {
      const label = node.name || node.title || node.server || node.channel || keyHint || 'RockyVideo';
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

function extractStreamsFromHtml(html, baseLatency = 180) {
  if (!html) return [];
  const found = [];
  const seen = new Set();

  const patterns = [
    /(?:iframe|embed|source|video)[^>]+(?:src|data-src)=["']([^"']+)["']/gi,
    /["'](https?:\/\/[^"'\s]+(?:\.m3u8|embed|player|stream|watch|live)[^"'\s]*)["']/gi,
    /["'](\/(?:embed|player|stream|watch|live)[^"'\s]*)["']/gi
  ];

  let idx = 1;
  for (const re of patterns) {
    let m;
    while ((m = re.exec(html)) !== null) {
      const abs = toAbsUrl(m[1]);
      if (!abs || seen.has(abs)) continue;
      if (/\.(css|js|png|jpg|jpeg|webp|svg|ico|woff2?)(\?|$)/i.test(abs)) continue;
      seen.add(abs);
      found.push({
        name: `Rocky Server #${idx++} (HD)`,
        url: abs,
        type: abs.includes('.m3u8') ? 'hls' : 'embed',
        status: 'شغال مباشر',
        latency: baseLatency + idx * 15
      });
      if (found.length >= 8) break;
    }
    if (found.length >= 8) break;
  }
  return found;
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

// Get/Save sites (for Settings tab)
app.get('/api/sites', (req, res) => {
  try {
    const data = JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8'));
    res.json(data);
  } catch {
    res.json({ sites: [] });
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

// Stream discovery using RockyVideo Private API (/api/events.php?sport=football)
app.get('/api/streams', async (req, res) => {
  const home = (req.query.home || '').trim();
  const away = (req.query.away || '').trim();

  const t0 = Date.now();
  const rawEvents = await fetchJson(`${ROCKY_BASE}/api/events.php?sport=football`, 7000);
  const latency = Date.now() - t0;
  const events = flattenEvents(rawEvents);

  const streams = [];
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
      // 1. Direct stream/embed fields inside the JSON event
      extractStreamsFromPayload(ev, latency).forEach(s => streams.push(s));

      // 2. If the event points to an event/watch/stream URL or ID, fetch it to extract embeds
      const pageLink = ev.url || ev.watch_url || ev.stream_url || ev.embed_url || ev.link ||
        (ev.slug ? `/event/${ev.slug}` : '') ||
        (ev.id ? `/event.php?id=${ev.id}` : '');

      if (pageLink) {
        const absPage = toAbsUrl(pageLink);
        const subJson = await fetchJson(absPage, 5000);
        if (subJson) {
          extractStreamsFromPayload(subJson, latency + 40).forEach(s => streams.push(s));
        } else {
          const subHtml = await fetchHtml(absPage, 5000);
          extractStreamsFromHtml(subHtml, latency + 60).forEach(s => streams.push(s));
        }
      }
    }
  }

  // Deduplicate by URL
  const unique = [];
  const seenUrls = new Set();
  for (const s of streams) {
    if (!seenUrls.has(s.url)) {
      seenUrls.add(s.url);
      unique.push(s);
    }
  }

  res.json({
    source: 'RockyVideo API',
    match: `${home} vs ${away}`,
    eventsFound: events.length,
    count: unique.length,
    streams: unique
  });
});

app.listen(PORT, () => {
  console.log(`MATCHAT server running on port ${PORT}`);
});
