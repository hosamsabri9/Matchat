const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const SOURCES_FILE = path.join(__dirname, 'sources.json');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Helper: normalize team names (remove accents, punctuation, lowercase)
function norm(str = '') {
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(fc|cf|sc|ac|as|cd|ud|rc|rcd|real|club|de|la|el|al|sporting|athletic)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function teamMatches(titleOrTeam, queryTeam) {
  if (!titleOrTeam || !queryTeam) return false;
  const a = norm(titleOrTeam);
  const b = norm(queryTeam);
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  const words = b.split(' ').filter(w => w.length >= 3);
  return words.some(w => a.includes(w));
}

// Fetch JSON with timeout
async function fetchJson(url, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
        'Accept': 'application/json'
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

// Stream discovery API (plays directly inside app iframe/player)
app.get('/api/streams', async (req, res) => {
  const home = (req.query.home || '').trim();
  const away = (req.query.away || '').trim();
  const streams = [];

  const apiBases = ['https://streamed.su', 'https://streamed.pk'];

  for (const base of apiBases) {
    const t0 = Date.now();
    const matches = await fetchJson(`${base}/api/matches/football`, 7000);
    if (!Array.isArray(matches) || matches.length === 0) continue;

    // Find matching game by home/away team names
    const found = matches.find(m => {
      const title = m.title || '';
      const hName = m.teams?.home?.name || '';
      const aName = m.teams?.away?.name || '';
      const hitHome = teamMatches(title, home) || teamMatches(hName, home) || teamMatches(aName, home);
      const hitAway = teamMatches(title, away) || teamMatches(hName, away) || teamMatches(aName, away);
      return (hitHome && hitAway) || (home && hitHome) || (away && hitAway);
    });

    if (found && Array.isArray(found.sources) && found.sources.length > 0) {
      const sourcePromises = found.sources.slice(0, 6).map(async (src) => {
        const st0 = Date.now();
        const data = await fetchJson(`${base}/api/stream/${src.source}/${src.id}`, 6000);
        const latency = Date.now() - st0;
        if (!Array.isArray(data)) return [];
        return data
          .filter(item => item && item.embedUrl)
          .map((item, idx) => ({
            name: `${src.source.toUpperCase()} #${item.streamNo || idx + 1} ${item.hd ? '(HD)' : '(SD)'}`,
            url: item.embedUrl,
            type: 'embed',
            status: item.language ? `شغال • ${item.language}` : 'شغال مباشر',
            latency
          }));
      });

      const resolved = await Promise.all(sourcePromises);
      resolved.flat().forEach(s => streams.push(s));
      if (streams.length > 0) break; // Got working streams from this mirror
    }
  }

  // Sort HD first, then lowest latency
  streams.sort((a, b) => {
    const hdA = a.name.includes('(HD)') ? 0 : 1;
    const hdB = b.name.includes('(HD)') ? 0 : 1;
    return hdA - hdB || a.latency - b.latency;
  });

  res.json({
    match: `${home} vs ${away}`,
    count: streams.length,
    streams
  });
});

app.listen(PORT, () => {
  console.log(`MATCHAT server running on port ${PORT}`);
});
