/* server/leadsimple.js — Owner Leads (LeadSimple), READ-ONLY
 *
 * The only outbound call is lsGet(): GET https://api.leadsimple.com/rest/...  Nothing here can POST/PUT/PATCH/DELETE
 * to LeadSimple. The only thing that is ever written is a local mapping file (data/leadsimple_config.json, gitignored),
 * and only by an admin dashboard session.
 *
 * Key: LEADSIMPLE_API_KEY in the server environment (never in the repo). Auth is `Authorization: Bearer <key>` (verified).
 *
 * What counts as a lead / converted / lost is NOT decided in code. It comes from the mapping file, which an admin
 * sets from the stages that /api/owner-leads/setup lists. Until it is set, /api/owner-leads reports "not configured".
 *
 *   lead       = a deal in the configured pipeline, created in the period (optionally only those assigned to the configured assignee)
 *   converted  = such a deal whose CURRENT stage is in converted_stage_ids
 *   lost       = such a deal whose CURRENT stage is in lost_stage_ids
 *   open       = every other lead (reported separately, never folded into "not converted")
 */

const fs = require('node:fs/promises');
const path = require('node:path');

const BASE = 'https://api.leadsimple.com/rest';
const CONFIG_FILE = process.env.LEADSIMPLE_CONFIG_FILE || path.resolve('data/leadsimple_config.json');
const MAX_PAGES = 40;

function authHeader() {
  const key = process.env.LEADSIMPLE_API_KEY;
  if (!key) throw Object.assign(new Error('LEADSIMPLE_API_KEY is not set on the server.'), { status: 503, code: 'no_key' });
  return `${process.env.LEADSIMPLE_AUTH_SCHEME || 'Bearer'} ${key}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** GET only. Honors LeadSimple's rate limit (1000 records and 100 requests per minute): on 429 waits x-ratelimit-retry-after, then retries. */
async function lsGet(pathname, query = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v != null && v !== '') qs.set(k, String(v));
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(`${BASE}${pathname}${qs.toString() ? '?' + qs : ''}`, { method: 'GET', headers: { Authorization: authHeader(), Accept: 'application/json' } });
    if (r.status === 429 && attempt < 3) { await sleep((Number(r.headers.get('x-ratelimit-retry-after')) || 60) * 1000 + 1000); continue; }
    const text = await r.text();
    let json; try { json = text ? JSON.parse(text) : {}; } catch { json = {}; }
    if (!r.ok) throw Object.assign(new Error(r.status === 401 || r.status === 403 ? 'LeadSimple rejected the API key.' : r.status === 429 ? 'LeadSimple rate limit hit (1000 records per minute); try again shortly.' : `LeadSimple ${pathname} → ${r.status}`), { status: r.status === 429 ? 429 : 502 });
    return json;
  }
}

const listOf = (j) => (Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : []);

/** Page-number paging (verified): ?page_number=&per_page= (max 200), meta.total_pages. /deals returns newest first, so
 *  `stop(rows)` lets callers quit once a page reaches data older than the period (saves rate-limit budget). */
async function lsAll(pathname, query = {}, stop) {
  const out = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const j = await lsGet(pathname, { ...query, per_page: 200, page_number: page });
    const rows = listOf(j); out.push(...rows);
    if (!rows.length || page >= (j?.meta?.total_pages || 1)) return { rows: out, truncated: false };
    if (stop && stop(rows)) return { rows: out, truncated: false };
  }
  return { rows: out, truncated: true };
}

async function readConfig() { try { return JSON.parse(await fs.readFile(CONFIG_FILE, 'utf8')); } catch { return null; } }
async function writeConfig(c) { await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true }); await fs.writeFile(CONFIG_FILE, JSON.stringify(c, null, 2)); }

/* Deal shape (verified against the live API): stage {id,name,status}, pipeline_id, created_at, assignee {id,name,email}. */
const idOf = (v) => (v && typeof v === 'object' ? v.id : v);
const dealStage = (d) => idOf(d.stage_id ?? d.stage ?? d.current_stage ?? d.current_stage_id);
const dealPipeline = (d) => idOf(d.pipeline_id ?? d.pipeline);
const dealCreated = (d) => d.created_at ?? d.created ?? d.inserted_at ?? null;
const dealAssignee = (d, field) => idOf(d[field]);

const laFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
const laDate = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? null : laFmt.format(new Date(t)); };
const addDays = (str, n) => { const d = new Date(`${str}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const mondayOf = (str) => addDays(str, -((new Date(`${str}T00:00:00Z`).getUTCDay() + 6) % 7));
const TREND_WEEKS = 12;

/** Pure. The deals that count as leads (right pipeline, optional assignee filter), each tagged converted / lost / open. */
function classify(deals, cfg) {
  const conv = new Set((cfg.converted_stage_ids || []).map(String));
  const lost = new Set((cfg.lost_stage_ids || []).map(String));
  const ids = (cfg.assignee_ids || []).map(String);
  const out = [];
  for (const d of deals) {
    if (String(dealPipeline(d)) !== String(cfg.pipeline_id)) continue;
    if (cfg.assignee_field && ids.length && !ids.includes(String(dealAssignee(d, cfg.assignee_field)))) continue;
    const date = laDate(dealCreated(d));
    if (!date) continue;
    const st = String(dealStage(d));
    out.push({ id: d.id, name: d.name || '(unnamed)', date, week: mondayOf(date), bucket: conv.has(st) ? 'converted' : lost.has(st) ? 'lost' : 'open',
      stage: d.stage && d.stage.name || null, stage_status: d.stage && d.stage.status || null, assignee: d.assignee && d.assignee.name || null, link: d.link || null, stage_id: st });
  }
  return out;
}

/** Pure. Period counts (since inclusive, before exclusive, Pacific dates) for the stat cards. */
function tally(leads, { since, before }) {
  const mine = leads.filter((l) => l.date >= since && l.date < before);
  const n = (b) => mine.filter((l) => l.bucket === b).length;
  const converted = n('converted'), lost = n('lost'), open = n('open'), received = mine.length;
  return { received, converted, lost, open, not_converted: lost, conversion_rate: received ? converted / received : null,
    decided_conversion_rate: converted + lost ? converted / (converted + lost) : null };
}

/** Pure. One row per Monday-start week (Pacific), oldest first, ending with the week containing todayLA.
 *  Cohort view: a lead is counted in the week it was created, with its CURRENT outcome, so recent weeks are immature. */
function trend(leads, todayLA, weeks = TREND_WEEKS) {
  const cur = mondayOf(todayLA);
  const rows = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const w = addDays(cur, -7 * i);
    const mine = leads.filter((l) => l.week === w);
    const c = (b) => mine.filter((l) => l.bucket === b).length;
    const received = mine.length;
    rows.push({ week_start: w, received, converted: c('converted'), lost: c('lost'), open: c('open'), rate: received ? c('converted') / received : null, current_week: i === 0 });
  }
  return rows;
}

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

const dealCache = new Map();

function mountLeadSimple(app, { requireAdminUser, todayInLA }) {
  const express = require('express');
  const fail = (res, e) => { console.error('[owner-leads]', e.message); res.status(e.status || 500).json({ error: e.message, code: e.code || undefined }); };

  // Discovery: pipelines, their stages, and one sample deal's field names so the mapping can be checked against reality.
  app.get('/api/owner-leads/setup', async (_req, res) => {
    try {
      const pipelines = listOf(await lsGet('/pipelines'));
      const withStages = [];
      for (const p of pipelines) withStages.push({ ...p, stages: listOf(await lsGet(`/pipelines/${encodeURIComponent(p.id)}/stages`)) });
      const users = listOf(await lsGet('/users')).map((u) => ({ id: u.id, name: u.name }));
      res.json({ pipelines: withStages, users, config: await readConfig() });
    } catch (e) { fail(res, e); }
  });

  // Saves the LOCAL mapping only. Admin session only. Never touches LeadSimple.
  app.post('/api/owner-leads/config', requireAdminUser, express.json(), async (req, res) => {
    try {
      const b = req.body || {};
      const arr = (x) => (Array.isArray(x) ? x.map(String) : []);
      const cfg = { pipeline_id: b.pipeline_id != null ? String(b.pipeline_id) : '', converted_stage_ids: arr(b.converted_stage_ids), lost_stage_ids: arr(b.lost_stage_ids),
        assignee_field: b.assignee_field ? String(b.assignee_field) : (Array.isArray(b.assignee_ids) && b.assignee_ids.length ? 'assignee' : ''), assignee_ids: arr(b.assignee_ids), assignee_label: b.assignee_label ? String(b.assignee_label).slice(0, 80) : '' };
      if (!cfg.pipeline_id || !cfg.converted_stage_ids.length) return res.status(400).json({ error: 'pipeline_id and at least one converted stage are required.' });
      if (cfg.converted_stage_ids.some((s) => cfg.lost_stage_ids.includes(s))) return res.status(400).json({ error: 'A stage cannot be both converted and lost.' });
      await writeConfig(cfg); res.json({ ok: true, config: cfg });
    } catch (e) { fail(res, e); }
  });

  app.get('/api/owner-leads', async (req, res) => {
    try {
      const before = isDate(req.query.before) ? String(req.query.before) : null;
      const today = todayInLA();
      const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1);
      const end = before || d.toISOString().slice(0, 10);
      const since = isDate(req.query.since) ? String(req.query.since) : (() => { const x = new Date(`${end}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - 30); return x.toISOString().slice(0, 10); })();
      const cfg = await readConfig();
      if (!cfg || !cfg.pipeline_id) return res.json({ configured: false, message: 'Owner Leads is not configured: choose the pipeline and which stages mean converted / lost.' });
      // One fetch covers the selected period AND the 12-week trend; deals come newest first so paging stops at the window start.
      const fetchSince = [since, addDays(mondayOf(today), -7 * (TREND_WEEKS - 1))].sort()[0];
      const key = `${cfg.pipeline_id}|${fetchSince}`;
      let hit = dealCache.get(key);
      if (!hit || Date.now() - hit.at > 15 * 60 * 1000) {
        const sinceMs = Date.parse(`${fetchSince}T00:00:00-08:00`);
        const got = await lsAll('/deals', { pipeline_id: cfg.pipeline_id }, (rows) => Date.parse(dealCreated(rows[rows.length - 1])) < sinceMs);
        hit = { at: Date.now(), ...got }; dealCache.set(key, hit);
      }
      const leads = classify(hit.rows, cfg).filter((l) => l.date >= fetchSince);
      res.json({ configured: true, since, before: end, config: cfg, truncated: hit.truncated, deals_fetched: hit.rows.length, fetched_at: new Date(hit.at).toISOString(),
        ...tally(leads, { since, before: end }), trend: trend(leads, today), leads,
        definitions: { lead: 'Deal in the configured pipeline created in the period' + (cfg.assignee_ids?.length ? ` and assigned (field "${cfg.assignee_field}") to ${cfg.assignee_label || cfg.assignee_ids.join(', ')}` : ' (no assignee filter)'),
          converted: 'Lead whose current stage is in converted_stage_ids', not_converted: 'Lead whose current stage is in lost_stage_ids (open leads are counted separately)',
          conversion_rate: 'converted / received; decided_conversion_rate = converted / (converted + lost)',
          trend: 'Weeks run Monday–Sunday (Pacific). A lead counts in the week it was created, with its current outcome, so recent weeks are still maturing.' } });
    } catch (e) { fail(res, e); }
  });
}

module.exports = { mountLeadSimple, classify, tally, trend };
