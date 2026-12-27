const { createClient } = require('@supabase/supabase-js');

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[character]));
const safeUrl = value => {
  try {
    const parsed = new URL(String(value || ''));
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
};
const textValue = (value, max = 500) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const dateLabel = value => {
  if (!value) return '';
  let date = value instanceof Date ? value : new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
  if (Number.isNaN(date.getTime())) return textValue(value, 80);
  return new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date);
};
const jsonForScript = value => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, character => ({
  '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\u2028': '\\u2028', '\u2029': '\\u2029'
}[character]));

function renderNotFound(siteOrigin) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Opportunity not found — HackTheta</title><link rel="stylesheet" href="/hacktheta-v22.9.css"><meta name="robots" content="noindex"></head><body class="public-opportunity-share-page"><main class="public-share-shell"><a class="public-share-brand" href="/"><img src="/kyzept-symbol-green.png" alt=""><span><b>HackTheta</b><small>Discover · Connect · Build</small></span></a><section class="public-share-card public-share-not-found"><div class="eyebrow">HACKTHETA OPPORTUNITY</div><h1>This opportunity link is unavailable.</h1><p>The listing may have been removed or is no longer public. Visit HackTheta to explore other opportunities.</p><a class="btn btn-primary" href="${escapeHtml(siteOrigin)}/">Visit HackTheta ↗</a></section></main></body></html>`;
}

function renderOpportunityPage({ event, id, siteOrigin }) {
  const title = textValue(event.title || 'HackTheta opportunity', 180);
  const organizer = textValue(event.organizer || event.sourceName || event.sourcePlatform || 'Organiser not listed', 120);
  const source = textValue(event.sourceName || event.sourcePlatform || organizer, 120);
  const category = textValue(event.category || event.opportunityType || event.type || 'Opportunity', 80);
  const description = textValue(event.description || event.summary || 'Open the official organiser page for the full opportunity description.', 1000);
  const officialUrl = safeUrl(event.officialRegistrationUrl || event.officialEventUrl || event.sourceUrl);
  const location = textValue(event.location || [event.city, event.region || event.state, event.country].filter(Boolean).join(', '), 150);
  const mode = textValue(event.mode || event.format || event.eventMode || '', 60);
  const prize = textValue(event.prize || (Number(event.prizePool) > 0 ? `${event.currency || ''} ${event.prizePool}`.trim() : ''), 100);
  const tracks = Array.isArray(event.tracks) ? event.tracks.slice(0, 4).map(x => textValue(x, 40)).filter(Boolean).join(', ') : textValue(event.tracks || event.tags || '', 120);
  const eligibility = textValue(event.eligibility || '', 180);
  const deadline = dateLabel(event.registrationDeadline || event.deadline);
  const startDate = dateLabel(event.startAt || event.startDate);
  const eventUrl = `${siteOrigin}/opportunity?id=${encodeURIComponent(id)}`;
  const details = [
    ['Organiser', organizer], ['Category', category], ['Format', mode], ['Location', location],
    ['Registration deadline', deadline], ['Starts', startDate], ['Prize', prize],
    ['Tracks', tracks], ['Eligibility', eligibility]
  ].filter(([, value]) => value).slice(0, 8);
  const shareText = [
    `🚀 ${title}`,
    'Discover this opportunity on HackTheta.',
    description,
    ...details.map(([label, value]) => `${label}: ${value}`),
    `HackTheta details: ${eventUrl}`,
    officialUrl ? `Official organiser / registration link: ${officialUrl}` : ''
  ].filter(Boolean).join('\n').slice(0, 2000);
  const pageDescription = description.length > 190 ? `${description.slice(0, 187)}...` : description;
  const pageTitle = `${title} | HackTheta`;
  const factsMarkup = details.map(([label, value]) => `<div class="public-share-fact"><small>${escapeHtml(label)}</small><b>${escapeHtml(value)}</b></div>`).join('');
  const eventUrlForScript = jsonForScript(eventUrl);
  const titleForScript = jsonForScript(title);
  const messageForScript = jsonForScript(shareText);
  const officialButton = officialUrl
    ? `<a class="btn btn-primary" href="${escapeHtml(officialUrl)}" target="_blank" rel="noopener noreferrer">Visit official registration page ↗</a>`
    : `<span class="public-share-no-official">The source did not provide an official registration URL.</span>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#3E5F4D">
  <title>${escapeHtml(pageTitle)}</title>
  <meta name="description" content="${escapeHtml(pageDescription)}">
  <link rel="canonical" href="${escapeHtml(eventUrl)}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="HackTheta">
  <meta property="og:title" content="${escapeHtml(pageTitle)}">
  <meta property="og:description" content="${escapeHtml(pageDescription)}">
  <meta property="og:url" content="${escapeHtml(eventUrl)}">
  <meta property="og:image" content="${escapeHtml(siteOrigin)}/kyzept-ai-logo-green.png">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${escapeHtml(pageTitle)}">
  <meta name="twitter:description" content="${escapeHtml(pageDescription)}">
  <link rel="stylesheet" href="/hacktheta-v22.9.css">
  <style>
    body.public-opportunity-share-page{min-height:100vh;background:var(--bg);color:var(--text)}
    .public-share-shell{width:min(900px,calc(100% - 36px));margin:0 auto;padding:32px 0 64px}
    .public-share-brand{display:inline-flex;align-items:center;gap:11px;color:var(--text);text-decoration:none;margin-bottom:26px}
    .public-share-brand img{width:38px;height:38px;object-fit:contain}
    .public-share-brand span{display:grid;gap:2px}.public-share-brand b{font:700 20px 'Space Grotesk',sans-serif;letter-spacing:-.5px}.public-share-brand small{font-size:10px;color:var(--muted);letter-spacing:.08em;text-transform:uppercase}
    .public-share-card{border:1px solid var(--line);background:var(--surface);border-radius:24px;padding:clamp(22px,5vw,48px);box-shadow:var(--shadow)}
    .public-share-topline{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px}
    .public-share-source{font-size:11px;font-weight:800;letter-spacing:.08em;color:var(--cyan);text-transform:uppercase}
    .public-share-card h1{font:700 clamp(30px,5vw,48px)/1.1 'Space Grotesk',sans-serif;letter-spacing:-1.8px;margin:12px 0}
    .public-share-organizer{color:var(--muted);font-size:14px;margin-bottom:22px}
    .public-share-description{font-size:15px;line-height:1.8;color:var(--muted);white-space:pre-line;overflow-wrap:anywhere}
    .public-share-facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:11px;margin:24px 0}
    .public-share-fact{padding:14px;border:1px solid var(--line);border-radius:13px;background:var(--surface2);min-width:0}
    .public-share-fact small{display:block;color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:.07em;margin-bottom:6px}
    .public-share-fact b{font-size:13px;line-height:1.5;overflow-wrap:anywhere}
    .public-share-actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:25px}
    .public-share-actions .btn{min-height:44px}
    .public-share-linkbox{margin-top:26px;padding:16px;border:1px dashed var(--line);border-radius:13px;overflow-wrap:anywhere}
    .public-share-linkbox small{display:block;color:var(--muted);font-size:10px;font-weight:800;letter-spacing:.08em;margin-bottom:7px}
    .public-share-linkbox a{color:var(--cyan);font-size:12px;line-height:1.6}
    .public-share-disclaimer{border-top:1px solid var(--line);margin-top:26px;padding-top:16px;color:var(--muted);font-size:11px;line-height:1.7}
    .public-share-no-official{font-size:12px;color:var(--muted);align-self:center}
    .public-share-not-found{max-width:680px;margin:60px auto}
    .public-share-not-found h1{font-size:clamp(30px,5vw,42px);margin:14px 0}
    .public-share-not-found p{color:var(--muted);line-height:1.7}
    @media(max-width:600px){.public-share-shell{padding-top:22px}.public-share-card{border-radius:18px}.public-share-facts{grid-template-columns:1fr}.public-share-actions{flex-direction:column}.public-share-actions .btn{width:100%}}
  </style>
</head>
<body class="public-opportunity-share-page">
  <main class="public-share-shell">
    <a class="public-share-brand" href="/"><img src="/kyzept-symbol-green.png" alt=""><span><b>HackTheta</b><small>Discover · Connect · Build</small></span></a>
    <article class="public-share-card">
      <div class="public-share-topline"><span class="eyebrow">HACKTHETA OPPORTUNITY</span><span class="public-share-source">Listed on ${escapeHtml(source)}</span></div>
      <h1>${escapeHtml(title)}</h1>
      <p class="public-share-organizer">Organised by ${escapeHtml(organizer)}</p>
      <p class="public-share-description">${escapeHtml(description)}</p>
      ${factsMarkup ? `<div class="public-share-facts">${factsMarkup}</div>` : ''}
      <div class="public-share-actions">
        ${officialButton}
        <button class="btn btn-outline" id="shareOpportunityBtn" type="button">↗ Share this opportunity</button>
        <button class="btn btn-outline" id="copyOpportunityBtn" type="button">⧉ Copy message and link</button>
      </div>
      <div class="public-share-linkbox"><small>HACKTHETA DETAILS LINK</small><a href="${escapeHtml(eventUrl)}">${escapeHtml(eventUrl)}</a></div>
      <p class="public-share-disclaimer">HackTheta is an opportunity discovery platform, not the event organiser. Check the organiser's official page for the latest eligibility, dates, fees, rules and registration requirements.</p>
    </article>
  </main>
  <script>
    const shareTitle = ${titleForScript};
    const shareMessage = ${messageForScript};
    const shareUrl = ${eventUrlForScript};
    async function copyShareText(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        try { await navigator.clipboard.writeText(text); return; } catch (_) {}
      }
      const field = document.createElement('textarea'); field.value = text; field.setAttribute('readonly', '');
      field.style.position = 'fixed'; field.style.opacity = '0'; document.body.append(field); field.select();
      const copied = document.execCommand('copy'); field.remove();
      if (!copied) throw new Error('Clipboard access was blocked by this browser.');
    }
    document.getElementById('shareOpportunityBtn').addEventListener('click', async () => {
      if (navigator.share) {
        try { await navigator.share({ title: shareTitle, text: shareMessage, url: shareUrl }); return; }
        catch (error) { if (error && error.name === 'AbortError') return; }
      }
      try { await copyShareText(shareMessage); alert('Message and links copied. Paste them into any app.'); }
      catch (_) { alert('Sharing is unavailable in this browser. Use the Copy message and link button.'); }
    });
    document.getElementById('copyOpportunityBtn').addEventListener('click', async () => {
      try { await copyShareText(shareMessage); alert('Full opportunity message and links copied.'); }
      catch (error) { alert(error.message || 'Clipboard access was blocked.'); }
    });
  </script>
</body>
</html>`;
}

module.exports = async function opportunityShare(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });
  const id = String(req.query?.id || '').trim();
  if (!id || id.length > 180 || /[\/\\\u0000-\u001f]/.test(id)) {
    return res.status(400).send('Invalid opportunity link.');
  }
  const forwardedProto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const forwardedHost = String(req.headers['x-forwarded-host'] || req.headers.host || 'hackverse-theta.vercel.app').split(',')[0].trim();
  const host = /^[a-z0-9.-]+(?::\d+)?$/i.test(forwardedHost) ? forwardedHost : 'hackverse-theta.vercel.app';
  const siteOrigin = process.env.PUBLIC_SITE_URL?.replace(/\/$/, '') || `${forwardedProto === 'http' ? 'http' : 'https'}://${host}`;

  try {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error('Opportunity sharing is not configured.');
    const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await supabase.from('documents').select('data')
      .eq('collection_path', 'hackathons').eq('doc_id', id).maybeSingle();
    if (error) throw error;
    const event = data?.data;
    if (!event || event.visibility !== 'public') {
      res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(404).send(renderNotFound(siteOrigin));
    }
    res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(renderOpportunityPage({ event, id, siteOrigin }));
  } catch (error) {
    console.error('Public opportunity share page failed:', error);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(error.status || 503).send(renderNotFound(siteOrigin));
  }
};
