const express = require('express');
const cheerio = require('cheerio');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const SOURCES_FILE = path.join(__dirname, 'sources.json');

function loadSites() {
  try {
    return JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8')).sites || [];
  } catch {
    return [];
  }
}

function saveSites(sites) {
  fs.writeFileSync(SOURCES_FILE, JSON.stringify({ sites }, null, 2), 'utf8');
}

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8'
};

async function fetchWithTimeout(url, options = {}, ms = 6000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), ms);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal, headers: { ...HEADERS, ...(options.headers || {}) } });
    clearTimeout(id);
    return res;
  } catch (e) {
    clearTimeout(id);
    throw e;
  }
}

// Extract iframes and m3u8 links from a match page
async function extractStreamsFromPage(pageUrl, siteName) {
  const found = [];
  const start = Date.now();
  try {
    const res = await fetchWithTimeout(pageUrl, {}, 6500);
    if (!res.ok) return found;
    const html = await res.text();
    const latency = Date.now() - start;
    const $ = cheerio.load(html);

    // 1. Direct m3u8 links in HTML/scripts
    const m3u8Matches = html.match(/https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/gi) || [];
    [...new Set(m3u8Matches)].forEach((u, idx) => {
      found.push({
        id: `${siteName}-hls-${idx}-${Date.now()}`,
        name: `${siteName} — سيرفر مباشر HLS #${idx + 1}`,
        url: u,
        type: 'hls',
        latency,
        score: Math.max(20, 100 - Math.round(latency / 30)) + 15,
        status: 'يعمل (HLS مباشر)',
        available: true
      });
    });

    // 2. Embedded iframes
    $('iframe').each((idx, el) => {
      let src = $(el).attr('src') || $(el).attr('data-src') || '';
      if (!src || src.includes('google') || src.includes('facebook') || src.includes('ads')) return;
      if (src.startsWith('//')) src = 'https:' + src;
      else if (src.startsWith('/')) {
        try { src = new URL(src, pageUrl).href; } catch {}
      }
      if (src.startsWith('http')) {
        found.push({
          id: `${siteName}-iframe-${idx}-${Date.now()}`,
          name: `${siteName} — سيرفر بث #${idx + 1}`,
          url: src,
          type: 'iframe',
          latency,
          score: Math.max(15, 95 - Math.round(latency / 30)),
          status: 'متاح (مشغل مدمج)',
          available: true
        });
      }
    });
  } catch {}
  return found;
}

// Search a streaming site homepage for a match link
async function scrapeSiteForMatch(site, keywords) {
  const streams = [];
  try {
    const res = await fetchWithTimeout(site.url, {}, 6000);
    if (!res.ok) return streams;
    const html = await res.text();
    const $ = cheerio.load(html);

    const candidateLinks = new Set();
    $('a').each((_, el) => {
      const text = ($(el).text() || '').toLowerCase();
      const href = $(el).attr('href') || '';
      if (!href || href === '#') return;
      const matched = keywords.some(k => k && text.includes(k));
      if (matched) {
        try {
          candidateLinks.add(new URL(href, site.url).href);
        } catch {}
      }
    });

    const linksArr = Array.from(candidateLinks).slice(0, 2);
    for (const link of linksArr) {
      const extracted = await extractStreamsFromPage(link, site.name);
      streams.push(...extracted);
    }
  } catch {}
  return streams;
}

// API: Get configured sites
app.get('/api/sites', (req, res) => {
  res.json({ sites: loadSites() });
});

// API: Update configured sites
app.post('/api/sites', (req, res) => {
  if (!Array.isArray(req.body.sites)) return res.status(400).json({ error: 'Invalid sites' });
  saveSites(req.body.sites);
  res.json({ ok: true, sites: req.body.sites });
});

// API: Discover & rank live streams for a match
app.get('/api/streams', async (req, res) => {
  const home = (req.query.home || '').toLowerCase().trim();
  const away = (req.query.away || '').toLowerCase().trim();
  const arHome = (req.query.arHome || '').toLowerCase().trim();
  const arAway = (req.query.arAway || '').toLowerCase().trim();

  const keywords = [home, away, arHome, arAway].filter(Boolean);
  const sites = loadSites().filter(s => s.enabled);

  const results = await Promise.allSettled(sites.map(s => scrapeSiteForMatch(s, keywords)));
  let allStreams = [];
  results.forEach(r => {
    if (r.status === 'fulfilled' && Array.isArray(r.value)) {
      allStreams.push(...r.value);
    }
  });

  // Deduplicate by URL and sort by score descending
  const seen = new Set();
  allStreams = allStreams.filter(s => {
    if (seen.has(s.url)) return false;
    seen.add(s.url);
    return true;
  }).sort((a, b) => b.score - a.score);

  res.json({
    match: `${req.query.home || ''} vs ${req.query.away || ''}`,
    count: allStreams.length,
    streams: allStreams
  });
});

app.listen(PORT, () => {
  console.log(`MATCHAT Server running on port ${PORT}`);
});
