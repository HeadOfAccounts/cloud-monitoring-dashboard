/* Resource monitor dashboard.
 * Talks to the Flask API: GET /vms, /alerts, /thresholds, /metrics and PUT /thresholds.
 * All data from the API is written to the page with textContent (never innerHTML),
 * because any host can POST a vm_id to the API.
 */
(() => {
  'use strict';

  // ---------- config ----------
  const CFG = Object.assign({ apiUrl: '', refreshSeconds: 15, staleAfterSeconds: 60 }, window.MONITOR_CONFIG);
  const API = resolveApi(CFG.apiUrl);
  const REFRESH_MS = Math.max(5, Number(CFG.refreshSeconds) || 15) * 1000;
  const STALE_MS = Math.max(15, Number(CFG.staleAfterSeconds) || 60) * 1000;

  const RANGES = { '1h': 3600e3, '24h': 24 * 3600e3, '7d': 7 * 24 * 3600e3 };
  const RANGE_LABEL = { '1h': '1 h', '24h': '24 h', '7d': '7 d' };
  // Long ranges change slowly, so their charts refresh less often than the VM list.
  const CHART_REFRESH_MS = { '1h': REFRESH_MS, '24h': 60e3, '7d': 300e3 };
  const METRICS = [
    { key: 'cpu', label: 'CPU', color: '--teal' },
    { key: 'memory', label: 'Memory', color: '--indigo' },
    { key: 'disk', label: 'Disk', color: '--umber' },
  ];

  // GET /metrics returns at most 1000 rows, newest first, so long ranges are fetched
  // in aligned windows. A window that comes back full is split in half and refetched.
  const CHUNK_MS = 3 * 3600e3;
  const ROW_CAP = 1000;
  const MAX_POINTS = 600;
  const GROUP_GAP_MS = 90e3;

  // ---------- state ----------
  const state = {
    range: '1h',
    vm: null,
    vms: [],
    alerts: [],
    thresholds: { cpu: 80, memory: 85, disk: 90 },
    connected: false,
    attempted: false,
    lastOk: 0,
    error: '',
    alertScope: 'all',
    group: true,
    series: null,
    seriesAt: 0,
    histError: '',
  };
  let loadToken = 0;
  let timer = null;
  const windowCache = new Map();
  const charts = {};

  const $ = id => document.getElementById(id);

  // ---------- helpers ----------
  function resolveApi(url) {
    if (url) return String(url).replace(/\/+$/, '');
    const web = location.protocol === 'http:' || location.protocol === 'https:';
    return web && location.hostname ? `${location.protocol}//${location.hostname}:5000` : 'http://localhost:5000';
  }

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'vars') for (const [n, val] of Object.entries(v)) el.style.setProperty(n, val);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  // The API stores ISO 8601 UTC strings, usually with microseconds ("...:00.123456+00:00").
  function parseTs(s) {
    if (!s) return NaN;
    let t = String(s).replace(/(\.\d{3})\d+/, '$1');
    if (!/(Z|[+-]\d\d:?\d\d)$/i.test(t)) t += 'Z';
    return Date.parse(t);
  }
  // Same shape the collector sends. The API compares ts as text, so keep the format identical.
  const apiTs = ms => new Date(ms).toISOString().slice(0, 19) + '+00:00';

  const fmtTime = ms => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const fmtClock = ms => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const fmtDateTime = ms => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const isNum = v => typeof v === 'number' && Number.isFinite(v);
  const pct = v => (isNum(v) ? v.toFixed(1) : 'n/a');
  const clamp = v => Math.min(100, Math.max(0, isNum(v) ? v : 0));

  function ago(ms) {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 60) return `${s} s ago`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min ago`;
    const hrs = Math.floor(m / 60);
    if (hrs < 48) return `${hrs} h ${m % 60} min ago`;
    return `${Math.floor(hrs / 24)} d ago`;
  }

  function uptime(sec) {
    sec = Math.max(0, Math.floor(sec));
    const d = Math.floor(sec / 86400), hr = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d) return `${d} d ${hr} h`;
    if (hr) return `${hr} h ${m} min`;
    return `${Math.max(m, 1)} min`;
  }

  async function api(path, opts) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(API + path, Object.assign({ signal: ctl.signal }, opts));
      if (!r.ok) {
        let msg = '';
        try { msg = (await r.json()).error; } catch (_) { /* not JSON */ }
        throw new Error(msg || `HTTP ${r.status}`);
      }
      return await r.json();
    } catch (e) {
      throw e.name === 'AbortError' ? new Error('request timed out') : e;
    } finally {
      clearTimeout(t);
    }
  }

  // ---------- URL hash (shareable view) ----------
  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    if (RANGES[p.get('range')]) state.range = p.get('range');
    if (p.get('vm')) state.vm = p.get('vm');
  }
  function writeHash() {
    const p = new URLSearchParams({ range: state.range });
    if (state.vm) p.set('vm', state.vm);
    history.replaceState(null, '', '#' + p.toString());
  }

  // ---------- status + banner ----------
  function renderStatus() {
    const el = $('status');
    el.dataset.state = state.connected ? 'live' : state.attempted ? 'down' : 'wait';
    $('status-text').textContent = state.connected
      ? `Live, updated ${fmtTime(state.lastOk)}`
      : state.attempted ? 'Disconnected' : 'Connecting';
  }

  function renderBanner() {
    const el = $('banner');
    if (state.connected || !state.attempted) { el.hidden = true; el.textContent = ''; return; }
    let msg = `Can't reach the API at ${API} (${state.error || 'no response'}).`;
    msg += state.lastOk
      ? ` Showing data from ${fmtTime(state.lastOk)}. Retrying every ${REFRESH_MS / 1000} s.`
      : ' Check that the API is running and that apiUrl in config.js is correct. Retrying every ' + REFRESH_MS / 1000 + ' s.';
    if (el.textContent !== msg) el.textContent = msg;
    el.hidden = false;
  }

  // ---------- VM list ----------
  function renderVMs() {
    const ul = $('vm-list');
    const focused = document.activeElement && ul.contains(document.activeElement) ? document.activeElement.dataset.vm : null;
    const now = Date.now();

    if (!state.vms.length) {
      ul.replaceChildren(h('li', { class: 'empty' }, state.lastOk
        ? 'No VMs have reported yet. Start a collector and its VM appears here within a minute.'
        : 'Waiting for the API.'));
      return;
    }

    const items = state.vms.map(vm => {
      const ts = parseTs(vm.ts);
      const stale = !(now - ts <= STALE_MS);
      const over = stale ? [] : METRICS.filter(m => vm[m.key] > state.thresholds[m.key]);
      const status = stale ? `Last reading ${isNaN(ts) ? 'unknown' : ago(ts)}`
        : over.length ? `Over limit: ${over.map(m => m.label).join(', ')}` : 'Within limits';
      const cls = ['vm', vm.vm_id === state.vm && 'selected', over.length && 'over', stale && 'stale'].filter(Boolean).join(' ');

      return h('li', { class: cls, onclick: () => selectVm(vm.vm_id) },
        h('div', { class: 'vm-id' },
          h('button', { type: 'button', class: 'vm-name', 'data-vm': vm.vm_id, 'aria-pressed': String(vm.vm_id === state.vm) }, vm.vm_id),
          h('span', { class: 'vm-state' }, status),
          h('span', { class: 'vm-up' }, isNum(vm.uptime) ? `Up ${uptime(vm.uptime)}` : '')),
        METRICS.map(m => {
          const limit = state.thresholds[m.key];
          const isOver = over.includes(m);
          return h('div', { class: 'metric' + (isOver ? ' over' : ''), 'data-key': m.key },
            h('div', { class: 'm-top' }, h('span', null, m.label), h('span', null, `limit ${limit}%`)),
            h('span', { class: 'm-val' }, pct(vm[m.key]), isNum(vm[m.key]) && h('small', null, '%')),
            h('div', { class: 'bar', 'aria-hidden': 'true', title: `Limit ${limit}%`, vars: { '--v': clamp(vm[m.key]) + '%', '--t': clamp(limit) + '%' } },
              h('i', { class: 'fill' }), h('i', { class: 'notch' })));
        }));
    });
    ul.replaceChildren(...items);

    if (focused) {
      const again = [...ul.querySelectorAll('.vm-name')].find(b => b.dataset.vm === focused);
      if (again) again.focus();
    }
  }

  function ensureSelection() {
    if (state.vm && state.vms.some(v => v.vm_id === state.vm)) return;
    const first = state.vms.length ? state.vms[0].vm_id : null;
    if (first !== state.vm) { state.vm = first; state.series = null; writeHash(); }
  }

  function selectVm(id) {
    if (id === state.vm) return;
    state.vm = id;
    state.series = null;
    state.histError = '';
    writeHash();
    renderVMs();
    renderAlerts();
    renderHistory();
    refreshCharts(true);
  }

  // ---------- alerts ----------
  // The API writes one alert per reading above a limit. Group runs of repeats into one incident.
  function buildIncidents(rows, group) {
    const sorted = rows.map(a => ({ vm: a.vm_id, metric: a.metric, value: a.value, threshold: a.threshold, t: parseTs(a.ts) }))
      .filter(a => !isNaN(a.t)).sort((a, b) => a.t - b.t);
    const out = [];
    const open = new Map();
    for (const a of sorted) {
      const key = a.vm + '\u0000' + a.metric;
      const cur = group ? open.get(key) : null;
      if (cur && a.t - cur.last <= GROUP_GAP_MS) {
        cur.last = a.t; cur.count++; cur.peak = Math.max(cur.peak, a.value); cur.threshold = a.threshold;
      } else {
        const g = { vm: a.vm, metric: a.metric, first: a.t, last: a.t, count: 1, peak: a.value, threshold: a.threshold };
        open.set(key, g);
        out.push(g);
      }
    }
    return out.sort((a, b) => b.last - a.last);
  }

  function renderAlerts() {
    const now = Date.now();
    const since = now - RANGES[state.range];
    const label = RANGE_LABEL[state.range];

    $('scope-all').setAttribute('aria-pressed', String(state.alertScope === 'all'));
    const scopeVm = $('scope-vm');
    scopeVm.textContent = state.vm ? `${state.vm} only` : 'Selected VM';
    scopeVm.disabled = !state.vm;
    scopeVm.setAttribute('aria-pressed', String(state.alertScope === 'vm' && !!state.vm));

    const rows = state.alerts.filter(a => {
      const t = parseTs(a.ts);
      return t >= since && (state.alertScope === 'all' || a.vm_id === state.vm);
    });
    const items = buildIncidents(rows, state.group);
    const noun = state.group ? 'incident' : 'alert';
    $('alerts-sub').textContent = items.length
      ? `${items.length} ${noun}${items.length === 1 ? '' : 's'} in the last ${label}`
      : `No alerts in the last ${label}`;

    const ul = $('alert-list');
    if (!items.length) {
      ul.replaceChildren(h('li', { class: 'empty' }, 'Alerts appear here when a reading goes over a limit.'));
    } else {
      ul.replaceChildren(...items.map(g => {
        const live = now - g.last <= STALE_MS;
        const detail = g.count > 1
          ? `Limit ${g.threshold}%, ${g.count} readings, ${fmtClock(g.first)} to ${fmtClock(g.last)}`
          : `Limit ${g.threshold}% at ${fmtTime(g.last)}`;
        return h('li', { class: 'alert' + (live ? ' live' : '') },
          h('div', { class: 'a-head' },
            h('span', { class: 'a-vm' }, g.vm),
            h('span', { class: 'a-metric' }, (METRICS.find(m => m.key === g.metric) || { label: g.metric }).label),
            h('span', { class: 'a-val' }, pct(g.peak) + '%')),
          h('time', { class: 'a-when', datetime: new Date(g.last).toISOString(), title: fmtDateTime(g.last) }, ago(g.last)),
          h('p', { class: 'a-detail' }, live && h('span', { class: 'a-live' }, 'Still over. '), detail));
      }));
    }

    // The API only returns the latest 100 alerts, so a long range can be cut short.
    const oldest = state.alerts.reduce((m, a) => { const t = parseTs(a.ts); return isNaN(t) ? m : Math.min(m, t); }, Infinity);
    const note = $('alerts-note');
    const cut = state.alerts.length >= 100 && oldest > since;
    note.hidden = !cut;
    if (cut) note.textContent = `The API returns the latest 100 alerts, so alerts before ${fmtDateTime(oldest)} aren't shown.`;
  }

  // ---------- history charts ----------
  function initCharts() {
    if (typeof Chart === 'undefined') return false;
    const root = getComputedStyle(document.documentElement);
    const css = n => root.getPropertyValue(n).trim();
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    Chart.defaults.font.size = 13;

    const zone = {
      id: 'thresholdZone',
      beforeDatasetsDraw(chart, _args, opts) {
        if (opts.value == null) return;
        const { ctx, chartArea: { left, right }, scales: { y } } = chart;
        const yLimit = y.getPixelForValue(opts.value);
        const yTop = y.getPixelForValue(y.max);
        ctx.save();
        ctx.fillStyle = css('--over-zone');
        ctx.fillRect(left, yTop, right - left, yLimit - yTop);
        ctx.setLineDash([6, 4]);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = css('--over');
        ctx.beginPath();
        ctx.moveTo(left, yLimit);
        ctx.lineTo(right, yLimit);
        ctx.stroke();
        ctx.restore();
      },
    };

    for (const m of METRICS) {
      const canvas = document.querySelector(`.chart[data-metric="${m.key}"] canvas`);
      charts[m.key] = new Chart(canvas, {
        type: 'line',
        data: { datasets: [{ data: [], borderColor: css(m.color), backgroundColor: css(m.color), borderWidth: 1.75, pointRadius: 0, pointHoverRadius: 4, tension: 0, spanGaps: false }] },
        options: {
          animation: false,
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'nearest', axis: 'x', intersect: false },
          scales: {
            x: {
              type: 'linear',
              grid: { color: css('--line'), drawTicks: false },
              border: { display: false },
              ticks: { color: css('--muted'), maxRotation: 0, padding: 6, callback: v => xLabel(v) },
              afterBuildTicks: xTicks,
            },
            y: {
              min: 0, max: 100,
              grid: { color: css('--line') },
              border: { display: false },
              ticks: { color: css('--muted'), stepSize: 25, callback: v => v + '%' },
            },
          },
          plugins: {
            legend: { display: false },
            thresholdZone: { value: null },
            tooltip: {
              displayColors: false,
              filter: item => isNum(item.parsed.y),
              callbacks: {
                title: items => (items.length ? fmtDateTime(items[0].parsed.x) : ''),
                label: c => `${m.label} ${c.parsed.y.toFixed(1)}%`,
              },
            },
          },
        },
        plugins: [zone],
      });
    }
    return true;
  }

  // Tick marks at round local times: every 10 min (1 h), 4 h (24 h), 1 day (7 d).
  function xTicks(scale) {
    const span = scale.max - scale.min;
    const step = span <= 3.7e6 ? 600e3 : span <= 88e6 ? 4 * 3600e3 : 86400e3;
    const east = -new Date(scale.min).getTimezoneOffset() * 60000;
    const ticks = [];
    for (let t = Math.ceil((scale.min + east) / step) * step - east; t <= scale.max; t += step) ticks.push({ value: t });
    scale.ticks = ticks;
  }
  function xLabel(v) {
    return state.range === '7d'
      ? new Date(v).toLocaleDateString([], { weekday: 'short', day: 'numeric' })
      : fmtClock(v);
  }

  async function pool(tasks, size) {
    const out = new Array(tasks.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(size, tasks.length) }, async () => {
      while (i < tasks.length) { const j = i++; out[j] = await tasks[j](); }
    }));
    return out;
  }

  async function fetchWindow(vm, from, to) {
    const q = `vm_id=${encodeURIComponent(vm)}&from=${encodeURIComponent(apiTs(from))}&to=${encodeURIComponent(apiTs(to))}`;
    const rows = await api('/metrics?' + q);
    if (rows.length >= ROW_CAP && to - from > 60e3) {
      const mid = Math.floor((from + to) / 2);
      const [a, b] = await Promise.all([fetchWindow(vm, from, mid), fetchWindow(vm, mid, to)]);
      return a.concat(b);
    }
    return rows;
  }

  async function loadSeries(vm, rangeKey) {
    const now = Date.now();
    const start = now - RANGES[rangeKey];
    const tasks = [];
    for (let i = Math.floor(start / CHUNK_MS); i <= Math.floor(now / CHUNK_MS); i++) {
      const from = i * CHUNK_MS, to = from + CHUNK_MS, key = `${vm}|${i}`;
      tasks.push(async () => {
        if (windowCache.has(key)) return windowCache.get(key);
        const rows = await fetchWindow(vm, from, to);
        if (to < now - 120e3) windowCache.set(key, rows); // finished windows never change
        return rows;
      });
    }
    if (windowCache.size > 400) for (const k of windowCache.keys()) { windowCache.delete(k); if (windowCache.size <= 200) break; }

    const parts = await pool(tasks, 6);
    const seen = new Set();
    const pts = [];
    for (const rows of parts) {
      for (const r of rows) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        const t = parseTs(r.ts);
        if (t >= start) pts.push({ t, cpu: r.cpu, memory: r.memory, disk: r.disk });
      }
    }
    pts.sort((a, b) => a.t - b.t);
    return { pts, start, now };
  }

  // Keep the highest reading in each bucket so short spikes stay visible on 24 h and 7 d.
  function downsample(pts, start, end) {
    if (pts.length <= MAX_POINTS) return { shown: pts, bucketMs: 0 };
    const bucketMs = (end - start) / MAX_POINTS;
    const buckets = new Map();
    for (const p of pts) {
      const i = Math.floor((p.t - start) / bucketMs);
      const b = buckets.get(i);
      if (!b) buckets.set(i, { cpu: p.cpu, memory: p.memory, disk: p.disk });
      else for (const m of METRICS) b[m.key] = Math.max(b[m.key], p[m.key]);
    }
    const shown = [...buckets.entries()].sort((a, b) => a[0] - b[0])
      .map(([i, b]) => Object.assign({ t: start + (i + 0.5) * bucketMs }, b));
    return { shown, bucketMs };
  }

  function gapLimit(pts) {
    if (pts.length < 3) return 60e3;
    const diffs = [];
    for (let i = 1; i < pts.length; i++) diffs.push(pts[i].t - pts[i - 1].t);
    diffs.sort((a, b) => a - b);
    return Math.max(diffs[Math.floor(diffs.length / 2)] * 4, 60e3);
  }

  // Insert a null where readings stop so the line breaks instead of bridging an outage.
  function toSeries(pts, key, gap) {
    const out = [];
    pts.forEach((p, i) => {
      if (i && p.t - pts[i - 1].t > gap) out.push({ x: (p.t + pts[i - 1].t) / 2, y: null });
      out.push({ x: p.t, y: p[key] });
    });
    return out;
  }

  async function refreshCharts(force) {
    if (!charts.cpu) return; // chart library missing, nothing to draw
    if (!state.vm) { state.series = null; renderHistory(); return; }
    if (!force && Date.now() - state.seriesAt < CHART_REFRESH_MS[state.range]) return;
    const token = ++loadToken;
    const vm = state.vm, range = state.range;
    $('history').classList.add('loading');
    try {
      const { pts, start, now } = await loadSeries(vm, range);
      if (token !== loadToken) return;
      const end = Math.max(now, pts.length ? pts[pts.length - 1].t : 0);
      const { shown, bucketMs } = downsample(pts, start, end);
      state.series = { vm, range, pts, shown, bucketMs, start, end, gap: gapLimit(shown) };
      state.seriesAt = Date.now();
      state.histError = '';
    } catch (e) {
      if (token !== loadToken) return;
      state.histError = e.message || 'request failed';
    } finally {
      if (token === loadToken) { $('history').classList.remove('loading'); renderHistory(); }
    }
  }

  function renderHistory() {
    const s = state.series;
    const sub = $('hist-sub');
    sub.classList.toggle('err', !!state.histError);
    if (state.histError) sub.textContent = `Couldn't load history (${state.histError}). Retrying.`;
    else if (!state.vm) sub.textContent = 'Charts appear once a VM reports.';
    else if (!s) sub.textContent = `${state.vm}, loading`;
    else {
      const bucket = s.bucketMs >= 60e3 ? `${Math.round(s.bucketMs / 60e3)} min` : `${Math.round(s.bucketMs / 1e3)} s`;
      sub.textContent = `${s.vm}, last ${RANGE_LABEL[s.range]}` + (s.bucketMs ? `. Each point is the highest reading in a ${bucket} window.` : '');
    }

    for (const m of METRICS) {
      const fig = document.querySelector(`.chart[data-metric="${m.key}"]`);
      const none = fig.querySelector('.none');
      const stats = fig.querySelector('.c-stats');
      const limit = state.thresholds[m.key];
      const have = !!(s && s.pts.length);

      const chart = charts[m.key];
      if (chart) {
        const x = chart.options.scales.x;
        const start = s ? s.start : Date.now() - RANGES[state.range];
        x.min = start;
        x.max = s ? s.end : start + RANGES[state.range];
        chart.options.plugins.thresholdZone.value = limit;
        chart.data.datasets[0].data = have ? toSeries(s.shown, m.key, s.gap) : [];
        chart.update('none');
      }

      none.hidden = !(s && !have);
      none.textContent = s && !have ? `No readings from ${s.vm} in the last ${RANGE_LABEL[s.range]}.` : '';

      if (have) {
        const latest = s.pts[s.pts.length - 1][m.key];
        const peak = s.pts.reduce((mx, p) => Math.max(mx, p[m.key]), -Infinity);
        stats.replaceChildren(stat('Now', pct(latest) + '%', latest > limit), stat('Peak', pct(peak) + '%', peak > limit), stat('Limit', limit + '%', false));
        fig.querySelector('canvas').setAttribute('aria-label',
          `${m.label} history for ${s.vm}, last ${RANGE_LABEL[s.range]}. Now ${pct(latest)}%, peak ${pct(peak)}%, limit ${limit}%.`);
      } else {
        stats.replaceChildren(stat('Limit', limit + '%', false));
        fig.querySelector('canvas').setAttribute('aria-label', `${m.label} history, no data`);
      }
    }
  }
  function stat(label, text, hot) {
    return h('span', null, label + ' ', h('b', { class: hot ? 'hot' : '' }, text));
  }

  // ---------- live refresh ----------
  async function refreshLive() {
    try {
      const [vms, alerts, thr] = await Promise.all([api('/vms'), api('/alerts'), api('/thresholds')]);
      state.vms = vms.sort((a, b) => String(a.vm_id).localeCompare(String(b.vm_id), undefined, { numeric: true }));
      state.alerts = alerts;
      state.thresholds = Object.assign({}, state.thresholds, thr);
      state.connected = true;
      state.lastOk = Date.now();
      state.error = '';
      ensureSelection();
    } catch (e) {
      state.connected = false;
      state.error = e.message || 'request failed';
    }
    state.attempted = true;
    renderStatus();
    renderBanner();
    renderVMs();
    renderAlerts();
  }

  async function tick() {
    if (!document.hidden) {
      await refreshLive();
      if (state.connected) await refreshCharts(false);
    }
    clearTimeout(timer);
    timer = setTimeout(tick, REFRESH_MS);
  }

  // ---------- controls ----------
  function setRange(range) {
    if (!RANGES[range]) return;
    state.range = range;
    state.series = null;
    state.histError = '';
    writeHash();
    document.querySelectorAll('.range button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.range === range)));
    renderAlerts();
    renderHistory();
    refreshCharts(true);
  }

  function initControls() {
    document.querySelectorAll('.range button').forEach(b => b.addEventListener('click', () => setRange(b.dataset.range)));
    document.querySelectorAll('.range button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.range === state.range)));
    $('scope-all').addEventListener('click', () => { state.alertScope = 'all'; renderAlerts(); });
    $('scope-vm').addEventListener('click', () => { state.alertScope = 'vm'; renderAlerts(); });
    $('group-toggle').addEventListener('change', e => { state.group = e.target.checked; renderAlerts(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { clearTimeout(timer); tick(); } });

    // thresholds dialog
    const dlg = $('thresholds-dialog'), form = $('thresholds-form'), err = $('thr-error'), save = $('thr-save');
    $('open-thresholds').addEventListener('click', () => {
      for (const m of METRICS) { const i = $('thr-' + m.key); i.value = state.thresholds[m.key]; i.removeAttribute('aria-invalid'); }
      err.textContent = '';
      dlg.showModal();
      $('thr-cpu').focus();
    });
    $('thr-cancel').addEventListener('click', () => dlg.close());
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const body = {};
      for (const m of METRICS) {
        const input = $('thr-' + m.key);
        const v = Number(input.value);
        const ok = input.value.trim() !== '' && Number.isFinite(v) && v >= 1 && v <= 100;
        input.setAttribute('aria-invalid', String(!ok));
        if (!ok) { err.textContent = `${m.label} limit must be a number from 1 to 100.`; input.focus(); return; }
        body[m.key] = v;
      }
      err.textContent = '';
      save.disabled = true;
      save.textContent = 'Saving';
      try {
        const res = await api('/thresholds', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        state.thresholds = Object.assign({}, state.thresholds, res);
        dlg.close();
        renderVMs();
        renderHistory();
      } catch (ex) {
        err.textContent = `Couldn't save thresholds (${ex.message}). Try again.`;
      } finally {
        save.disabled = false;
        save.textContent = 'Save thresholds';
      }
    });
  }

  // ---------- start ----------
  async function start() {
    readHash();
    initControls();
    const hasCharts = initCharts();
    renderStatus();
    renderVMs();
    renderAlerts();
    renderHistory();
    if (!hasCharts) {
      $('hist-sub').textContent = 'Chart library not found. Check that vendor/chart.umd.js is next to index.html.';
      $('hist-sub').classList.add('err');
    }
    await refreshLive();
    if (state.connected && hasCharts) await refreshCharts(true);
    clearTimeout(timer);
    timer = setTimeout(tick, REFRESH_MS);
  }

  start();
})();
