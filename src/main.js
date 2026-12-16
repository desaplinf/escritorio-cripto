import {
  createChart, CandlestickSeries, LineSeries, HistogramSeries, createSeriesMarkers, LineStyle,
} from 'lightweight-charts';
import './style.css';
import { loadTopCoins, fetchKlines, subscribeLive, autoInterval, INTERVAL_MS } from './data.js';
import { ema, rsi, describeTrend } from './indicators.js';
import { computeORB } from './orb.js';
import { prepare, analogForecast, score } from './predict.js';

// ---------- utilidades ----------
const $ = (sel, root = document) => root.querySelector(sel);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'checked') el.checked = !!v;
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  kids.flat().forEach((c) => el.append(c?.nodeType ? c : document.createTextNode(c ?? '')));
  return el;
};
const fmtPrice = (v) => (v == null || isNaN(v) ? '-' : v.toLocaleString('es-ES', {
  minimumFractionDigits: v >= 1000 ? 2 : v >= 1 ? 3 : 6, maximumFractionDigits: v >= 1000 ? 2 : v >= 1 ? 4 : 8,
}));
const PF = { type: 'custom', formatter: (v) => fmtPrice(v), minMove: 1e-8 };
const fmtPct = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2).replace('.', ',')} %`;
const fmtVol = (v) => Intl.NumberFormat('es-ES', { notation: 'compact', maximumFractionDigits: 2 }).format(v);
// lightweight-charts dibuja en UTC; desplazamos para ver la hora local del dispositivo.
const toChartTime = (ms) => Math.floor(ms / 1000) - new Date(ms).getTimezoneOffset() * 60;
const fmtDate = (ms, withTime = true) => new Date(ms).toLocaleString('es-ES', withTime
  ? { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }
  : { day: '2-digit', month: '2-digit', year: 'numeric' });
const fmtHour = (ms) => new Date(ms).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
const fmtSince = (ms) => (new Date(ms).toDateString() === new Date().toDateString() ? '' : 'ayer ') + fmtHour(ms);

const RANGES = {
  '1D': 86400e3, '1S': 7 * 86400e3, '1M': 30 * 86400e3, '3M': 91 * 86400e3, '6M': 182 * 86400e3,
  '1A': 365 * 86400e3, '3A': 3 * 365 * 86400e3, MAX: Date.now() - Date.UTC(2017, 7, 1),
};
const RANGE_LABEL = { '1D': '1 día', '1S': '1 semana', '1M': '1 mes', '3M': '3 meses', '6M': '6 meses', '1A': '1 año', '3A': '3 años', MAX: 'Todo', custom: 'Fechas…' };
const HIST_INTERVALS = ['auto', '5m', '15m', '1h', '4h', '1d', '1w'];
const LIVE_INTERVALS = ['1s', '1m', '3m', '5m', '15m'];
// Ventana de estudio del panel en vivo: cuánto tiempo hacia atrás se muestra (máx. 24 h).
const LIVE_WINDOWS = { '30m': 30 * 60e3, '1h': 3600e3, '2h': 2 * 3600e3, '4h': 4 * 3600e3, '8h': 8 * 3600e3, '12h': 12 * 3600e3, '24h': 24 * 3600e3 };
const WINDOW_LABEL = { '30m': '30 min', '1h': '1 h', '2h': '2 h', '4h': '4 h', '8h': '8 h', '12h': '12 h', '24h': '24 h' };
const MAX_LIVE_BARS = 1500;

const THEMES = {
  dark: { bg: '#0f1420', text: '#c7d0e0', grid: '#1c2433', up: '#26a69a', down: '#ef5350', line: '#4f8cff' },
  light: { bg: '#ffffff', text: '#2a2f3a', grid: '#eef1f6', up: '#089981', down: '#f23645', line: '#2962ff' },
};

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('ce-' + k)) ?? d; } catch { return d; } },
  set(k, v) { localStorage.setItem('ce-' + k, JSON.stringify(v)); },
};

let theme = store.get('theme', 'dark');
let coins = [];
let notifyOn = store.get('notify', false);
const panels = new Map(); // id -> Panel

// Los dos paneles grandes pueden ir vinculados (misma moneda en los dos).
const LINKED = ['hist-A', 'live-A'];
let linkOn = store.get('link', true);

// ---------- Panel ----------
class Panel {
  constructor(id, defaults) {
    this.id = id;
    this.cfg = { ...defaults, ...store.get('panel-' + id, {}) };
    this.kind = this.cfg.kind; // 'history' | 'live'
    this.data = [];
    this.indicatorSeries = [];
    this.lines = new Map(); // línea de precio -> título (para ocultar/mostrar)
    this.hover = false;
    this.unsub = null;
    this.reqId = 0;
    this.buildDom();
    this.buildChart();
  }

  save() { store.set('panel-' + this.id, this.cfg); }

  buildDom() {
    const c = this.cfg;
    const live = this.kind === 'live';
    this.coinSel = h('select', { class: 'coin', title: 'Moneda', onchange: (e) => this.setCoin(e.target.value, true) });
    this.fillCoins();

    const intervals = live ? LIVE_INTERVALS : HIST_INTERVALS;
    this.intSel = h('select', { title: 'Tamaño de cada vela', onchange: (e) => { c.interval = e.target.value; this.save(); this.reload(); } },
      intervals.map((i) => h('option', { value: i, selected: c.interval === i }, i === 'auto' ? 'vela auto' : `vela ${i}`)));

    const grip = h('span', { class: 'grip', title: 'Arrastra para mover este panel a otro hueco' }, '⠿');
    grip.addEventListener('pointerdown', (e) => startPanelDrag(e, this));
    const kids = [grip, this.coinSel];
    if (live) {
      this.winSel = h('select', { title: 'Periodo de estudio: cuánto tiempo hacia atrás se muestra', onchange: (e) => { c.window = e.target.value; this.save(); this.reload(); } },
        Object.entries(WINDOW_LABEL).map(([k, l]) => h('option', { value: k, selected: c.window === k }, `últ. ${l}`)));
      kids.push(this.winSel, this.intSel);
      const chk = h('input', { type: 'checkbox', checked: c.levels, onchange: (e) => { c.levels = e.target.checked; this.save(); this.applyLevels(); } });
      kids.push(h('label', { class: 'chk', title: 'Si está marcado, las líneas de máximo/mínimo y de la estrategia ORB aparecen al pasar el puntero por el gráfico' }, chk, 'Niveles'));
    } else {
      this.rangeSel = h('select', { title: 'Periodo', onchange: (e) => { c.range = e.target.value; this.save(); this.toggleCustom(); this.reload(); } },
        Object.entries(RANGE_LABEL).map(([k, l]) => h('option', { value: k, selected: c.range === k }, l)));
      const today = new Date().toISOString().slice(0, 10);
      this.fromIn = h('input', { type: 'date', value: c.from || today, max: today, onchange: (e) => { c.from = e.target.value; this.save(); this.reload(); } });
      this.toIn = h('input', { type: 'date', value: c.to || today, max: today, onchange: (e) => { c.to = e.target.value; this.save(); this.reload(); } });
      this.customBox = h('span', { class: 'custom' }, this.fromIn, '→', this.toIn);
      kids.push(this.rangeSel, this.customBox, this.intSel);
    }
    if (this.id === LINKED[0]) {
      kids.push(h('label', { class: 'chk link', title: 'Misma moneda en los dos paneles grandes' },
        h('input', { type: 'checkbox', checked: linkOn, onchange: (e) => setLink(e.target.checked) }), '🔗'));
    }
    kids.push(h('span', { class: 'spacer' }), this.buildMenu(),
      h('button', { class: 'icon', title: 'Ampliar / reducir este panel', onclick: () => this.root.classList.toggle('maxed') }, '⤢'));

    this.titleEl = h('div', { class: 'ptitle' });
    this.statsEl = h('div', { class: 'pstats' });
    this.chartEl = h('div', { class: 'chart' });
    this.infoEl = h('div', { class: 'info hidden' });
    this.chartWrap = h('div', { class: 'chartwrap', onpointerleave: () => this.setHover(false) }, this.chartEl, this.infoEl);
    this.signalEl = live ? h('div', { class: 'signal hidden' }) : null;
    this.root = h('section', { class: `panel ${this.kind}`, id: this.id },
      h('header', {}, h('div', { class: 'controls' }, kids), h('div', { class: 'phead' }, this.titleEl, this.statsEl)),
      this.chartWrap, this.signalEl);
    this.toggleCustom();
  }

  // Menú ⚙ con las opciones menos usadas, para no llenar la cabecera de botones.
  buildMenu() {
    const c = this.cfg;
    const check = (key, label, after) => h('label', { class: 'mitem' },
      h('input', { type: 'checkbox', checked: c[key], onchange: (e) => { c[key] = e.target.checked; this.save(); after(); } }), label);
    const body = h('div', { class: 'menu-body' },
      h('label', { class: 'mitem' }, 'Gráfico ', h('select', { onchange: (e) => { c.type = e.target.value; this.save(); this.rebuildSeries(); } },
        h('option', { value: 'candles', selected: c.type === 'candles' }, 'Velas'),
        h('option', { value: 'line', selected: c.type === 'line' }, 'Línea'))),
      check('ema', 'Medias EMA 20 y 50', () => this.renderIndicators()),
      check('rsi', 'RSI 14 (fuerza)', () => this.renderIndicators()),
      this.kind === 'live' ? check('orb', 'Estrategia apertura EEUU (ORB)', () => this.refreshORB()) : null,
      h('label', { class: 'mitem' }, 'Panel ', h('select', { onchange: (e) => switchKind(this, e.target.value) },
        h('option', { value: 'live', selected: this.kind === 'live' }, 'En vivo'),
        h('option', { value: 'history', selected: this.kind === 'history' }, 'Histórico'))));
    return h('details', { class: 'menu' }, h('summary', { class: 'icon', title: 'Opciones del panel' }, '⚙'), body);
  }

  fillCoins() {
    const cur = this.cfg.coin;
    this.coinSel.replaceChildren(...(coins.length ? coins : [{ symbol: cur, name: cur, rank: '' }]).map((co) =>
      h('option', { value: co.symbol, selected: co.symbol === cur }, `${co.rank ? co.rank + '. ' : ''}${co.symbol} · ${co.name}`)));
  }

  toggleCustom() { if (this.customBox) this.customBox.style.display = this.cfg.range === 'custom' ? '' : 'none'; }

  buildChart() {
    const t = THEMES[theme];
    this.chart = createChart(this.chartEl, {
      autoSize: true,
      layout: { background: { color: t.bg }, textColor: t.text, fontSize: 11, panes: { separatorColor: t.grid } },
      grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: this.cfg.interval === '1s' },
      localization: { locale: 'es-ES' },
    });
    this.vol = this.chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    this.chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    this.rebuildSeries(false);
    this.chart.subscribeClick((p) => this.onClick(p));
    this.chart.subscribeCrosshairMove((p) => this.setHover(!!p.point));
  }

  destroy() {
    this.reqId++;
    this.unsub?.();
    clearTimeout(this.orbTimer);
    this.chart.remove();
    this.root.remove();
  }

  applyTheme() {
    const t = THEMES[theme];
    this.chart.applyOptions({ layout: { background: { color: t.bg }, textColor: t.text, panes: { separatorColor: t.grid } }, grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } } });
    this.rebuildSeries();
  }

  rebuildSeries(render = true) {
    const t = THEMES[theme];
    if (this.series) { this.markers?.detach?.(); this.chart.removeSeries(this.series); }
    this.maxLine = this.minLine = this.extKey = null;
    this.orbLines = [];
    this.lines.clear();
    this.series = this.cfg.type === 'candles'
      ? this.chart.addSeries(CandlestickSeries, { priceFormat: PF, upColor: t.up, downColor: t.down, borderVisible: false, wickUpColor: t.up, wickDownColor: t.down })
      : this.chart.addSeries(LineSeries, { priceFormat: PF, color: t.line, lineWidth: 2 });
    this.markers = createSeriesMarkers(this.series, []);
    if (render) {
      this.render(false);
      if (this.kind === 'live' && this.cfg.orb) this.refreshORB();
    }
  }

  setCoin(sym, fromUser) {
    if (this.cfg.coin === sym) return;
    this.cfg.coin = sym; this.save();
    this.coinSel.value = sym;
    this.reload();
    if (fromUser && linkOn && LINKED.includes(this.id)) {
      panels.get(LINKED.find((x) => x !== this.id))?.setCoin(sym, false);
    }
  }

  // ----- niveles (máx/mín, ORB): en vivo solo se ven al pasar el puntero si «Niveles» está marcado -----
  levelsVisible() { return this.kind === 'history' || (this.cfg.levels && this.hover); }

  addLine(opts) {
    const on = this.levelsVisible();
    const line = this.series.createPriceLine({ ...opts, lineVisible: on, axisLabelVisible: on, title: on ? opts.title : '' });
    this.lines.set(line, opts.title);
    return line;
  }
  removeLine(line) { if (!line) return; this.series.removePriceLine(line); this.lines.delete(line); }

  setHover(v) {
    if (v === this.hover) return;
    this.hover = v;
    if (this.kind === 'live') this.applyLevels();
  }

  applyLevels() {
    const on = this.levelsVisible();
    if (on === this.levelsShown) return;
    this.levelsShown = on;
    for (const [line, title] of this.lines) line.applyOptions({ lineVisible: on, axisLabelVisible: on, title: on ? title : '' });
    this.updateMarkers();
    this.signalEl?.classList.toggle('expanded', on);
  }

  // ----- datos -----
  // En vivo: intervalo de vela real, más grueso si el elegido daría demasiadas velas para la ventana.
  liveInterval() {
    const win = LIVE_WINDOWS[this.cfg.window];
    let i = LIVE_INTERVALS.indexOf(this.cfg.interval);
    while (i < LIVE_INTERVALS.length - 1 && win / INTERVAL_MS[LIVE_INTERVALS[i]] > MAX_LIVE_BARS) i++;
    return LIVE_INTERVALS[i];
  }

  async reload(silent = false) {
    const id = ++this.reqId;
    this.unsub?.(); this.unsub = null;
    if (!silent) this.hideInfo();
    this.effInterval = this.kind === 'live' ? this.liveInterval() : this.cfg.interval;
    this.chart.applyOptions({ timeScale: { secondsVisible: this.effInterval === '1s' } });
    if (!silent) { this.titleEl.textContent = `${this.cfg.coin}/USDT · cargando…`; this.statsEl.textContent = ''; this.ticker = null; }
    try {
      if (this.kind === 'history') {
        let start, end = Date.now();
        if (this.cfg.range === 'custom') {
          start = new Date(this.cfg.from + 'T00:00:00').getTime();
          end = Math.min(Date.now(), new Date(this.cfg.to + 'T23:59:59').getTime());
          if (!(start < end)) throw new Error('Rango de fechas no válido');
        } else start = end - RANGES[this.cfg.range];
        let iv = this.cfg.interval === 'auto' ? autoInterval(end - start) : this.cfg.interval;
        // evita pedir demasiadas velas si el usuario fuerza un intervalo muy fino
        if ((end - start) / INTERVAL_MS[iv] > 3000) iv = autoInterval(end - start, 3000);
        this.effInterval = iv;
        const data = await fetchKlines(this.cfg.coin, iv, { start, end, max: 3000 });
        if (id !== this.reqId) return;
        this.data = data;
        this.render(!silent);
      } else {
        const start = Date.now() - LIVE_WINDOWS[this.cfg.window];
        const data = await fetchKlines(this.cfg.coin, this.effInterval, { start: Math.floor(start / INTERVAL_MS[this.effInterval]) * INTERVAL_MS[this.effInterval], max: MAX_LIVE_BARS + 10 });
        if (id !== this.reqId) return;
        this.data = data;
        this.render(true);
        this.unsub = subscribeLive(this.cfg.coin, this.effInterval, {
          onKline: (k, closed) => this.onLive(k, closed),
          onTicker: (tk) => this.onTicker(tk),
          onStatus: (s) => this.root.classList.toggle('stale', s !== 'live'),
        });
        this.refreshORB();
      }
    } catch (e) {
      if (id !== this.reqId) return;
      this.titleEl.textContent = `${this.cfg.coin}/USDT · error al cargar datos (${e.message}). Reintentando…`;
      setTimeout(() => id === this.reqId && this.reload(), 8000);
    }
  }

  render(fit) {
    const d = this.data;
    const t = THEMES[theme];
    this.timeIndex = new Map(d.map((c, i) => [toChartTime(c.t), i]));
    this.series.setData(d.map((c) => this.cfg.type === 'candles'
      ? { time: toChartTime(c.t), open: c.open, high: c.high, low: c.low, close: c.close }
      : { time: toChartTime(c.t), value: c.close }));
    this.vol.setData(d.map((c) => ({ time: toChartTime(c.t), value: c.volume, color: (c.close >= c.open ? t.up : t.down) + '55' })));
    this.renderIndicators();
    this.updateExtremes();
    this.updateTitle();
    if (fit) requestAnimationFrame(() => requestAnimationFrame(() => this.chart.timeScale().fitContent()));
  }

  renderIndicators() {
    this.indicatorSeries.forEach((s) => this.chart.removeSeries(s));
    this.indicatorSeries = [];
    const closes = this.data.map((c) => c.close);
    const times = this.data.map((c) => toChartTime(c.t));
    const toLine = (arr) => arr.map((v, i) => (v == null ? { time: times[i] } : { time: times[i], value: v }));
    this.ema20 = ema(closes, 20); this.ema50 = ema(closes, 50); this.rsi14 = rsi(closes, 14);
    if (this.cfg.ema) {
      const a = this.chart.addSeries(LineSeries, { priceFormat: PF, color: '#f5a623', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      const b = this.chart.addSeries(LineSeries, { priceFormat: PF, color: '#b36bff', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
      a.setData(toLine(this.ema20)); b.setData(toLine(this.ema50));
      this.indicatorSeries.push(a, b);
    }
    if (this.cfg.rsi) {
      const r = this.chart.addSeries(LineSeries, { color: '#4fc3f7', lineWidth: 1, priceLineVisible: false, priceFormat: { type: 'custom', formatter: (v) => v.toFixed(0), minMove: 1 } }, 1);
      r.setData(toLine(this.rsi14));
      [70, 30].forEach((p) => r.createPriceLine({ price: p, color: '#888', lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false }));
      this.indicatorSeries.push(r);
      this.chart.panes()[1]?.setHeight(70);
    }
  }

  updateExtremes() {
    const d = this.data;
    if (!d.length) return;
    let hi = 0, lo = 0;
    d.forEach((c, i) => { if (c.high > d[hi].high) hi = i; if (c.low < d[lo].low) lo = i; });
    this.extremes = { hi: d[hi], lo: d[lo] };
    const key = `${d[hi].high}|${d[lo].low}|${d[hi].t}|${d[lo].t}`;
    if (key === this.extKey) return;
    this.extKey = key;
    this.removeLine(this.maxLine); this.removeLine(this.minLine);
    this.maxLine = this.addLine({ price: d[hi].high, color: '#26a69a', lineWidth: 1, lineStyle: LineStyle.Dashed, title: 'Máx' });
    this.minLine = this.addLine({ price: d[lo].low, color: '#ef5350', lineWidth: 1, lineStyle: LineStyle.Dashed, title: 'Mín' });
    this.updateMarkers();
  }

  updateMarkers() {
    const ms = [];
    if (this.levelsVisible()) {
      if (this.extremes) {
        ms.push({ time: toChartTime(this.extremes.hi.t), position: 'aboveBar', color: '#26a69a', shape: 'arrowDown', text: 'Máx' });
        ms.push({ time: toChartTime(this.extremes.lo.t), position: 'belowBar', color: '#ef5350', shape: 'arrowUp', text: 'Mín' });
      }
      if (this.cfg.orb && this.orb?.events?.length && this.data.length) {
        const first = this.data[0].t;
        const step = INTERVAL_MS[this.effInterval] || 60e3;
        for (const ev of this.orb.events) {
          if (ev.t < first) continue;
          const snap = Math.floor((ev.t - 1) / step) * step; // vela que contiene el evento
          const colors = { entry: '#2ecc71', t1: '#f1c40f', t2: '#f1c40f', stop: '#e74c3c', bear: '#e74c3c' };
          ms.push({ time: toChartTime(snap), position: ev.type === 'entry' ? 'belowBar' : 'aboveBar', color: colors[ev.type], shape: ev.type === 'entry' ? 'arrowUp' : 'arrowDown', text: ev.text });
        }
      }
    }
    ms.sort((a, b) => a.time - b.time);
    // solo marcadores con vela existente
    this.markers.setMarkers(ms.filter((m) => this.timeIndex?.has(m.time)));
  }

  updateTitle() {
    const d = this.data;
    if (!d.length) { this.titleEl.textContent = `${this.cfg.coin}/USDT · sin datos`; return; }
    const first = d[0], last = d[d.length - 1];
    const ch = ((last.close - first.open) / first.open) * 100;
    if (this.kind === 'history') {
      this.titleEl.innerHTML = `<b>${this.cfg.coin}/USDT</b> histórico · ${fmtDate(first.t, false)} → ${fmtDate(last.closeT, false)} <span class="muted">(vela ${this.effInterval})</span>`;
      this.statsEl.innerHTML = `Var. periodo <b class="${ch >= 0 ? 'up' : 'down'}">${fmtPct(ch)}</b> · Máx <b class="up">${fmtPrice(this.extremes.hi.high)}</b> · Mín <b class="down">${fmtPrice(this.extremes.lo.low)}</b>`;
    } else {
      this.renderTicker(last.close);
    }
  }

  onLive(k, closed) {
    const d = this.data;
    const t = THEMES[theme];
    const last = d[d.length - 1];
    let isNew = false;
    if (last && last.t === k.t) d[d.length - 1] = k;
    else if (!last || k.t > last.t) { d.push(k); isNew = true; }
    else return;
    if (isNew) {
      // la ventana de estudio avanza: se descartan las velas que se salen por la izquierda
      const cutoff = Date.now() - LIVE_WINDOWS[this.cfg.window];
      let trimmed = false;
      while (d.length > 1 && d[0].closeT < cutoff) { d.shift(); trimmed = true; }
      if (trimmed) { this.render(false); this.maybeRefreshORB(); return; }
      this.timeIndex.set(toChartTime(k.t), d.length - 1);
    }
    const time = toChartTime(k.t);
    this.series.update(this.cfg.type === 'candles' ? { time, open: k.open, high: k.high, low: k.low, close: k.close } : { time, value: k.close });
    this.vol.update({ time, value: k.volume, color: (k.close >= k.open ? t.up : t.down) + '55' });
    this.updateExtremes();
    if (closed) {
      this.renderIndicators();
      if (this.effInterval !== '1s' || Date.now() - (this.lastOrbCheck || 0) > 60e3) this.maybeRefreshORB();
    }
    this.renderTicker(k.close);
  }

  onTicker(tk) { this.ticker = tk; this.renderTicker(tk.last); }

  renderTicker(price) {
    const tk = this.ticker;
    const prev = this.lastPrice;
    this.lastPrice = price;
    const cls = prev == null ? '' : price > prev ? 'flash-up' : price < prev ? 'flash-down' : '';
    const pct = tk ? ` <b class="${tk.changePct >= 0 ? 'up' : 'down'}">${fmtPct(tk.changePct)}</b> <span class="muted">24h</span>` : '';
    this.titleEl.innerHTML = `<b>${this.cfg.coin}/USDT</b> <span class="dot" title="En vivo"></span> <span class="big ${cls}">${fmtPrice(price)}</span>${pct}`;
    const ex = this.extremes;
    const adj = this.effInterval !== this.cfg.interval ? ` <span class="muted" title="Con vela ${this.cfg.interval} saldrían demasiadas velas para este periodo">(vela ${this.effInterval})</span>` : '';
    this.statsEl.innerHTML = `Desde ${this.data.length ? fmtSince(this.data[0].t) : '-'}: Máx <b class="up">${fmtPrice(ex?.hi.high)}</b> · Mín <b class="down">${fmtPrice(ex?.lo.low)}</b>${tk ? ` · Vol 24h ${fmtVol(tk.volume)} $` : ''}${adj}`;
  }

  // ----- ORB y señales -----
  maybeRefreshORB() { if (Date.now() - (this.lastOrbCheck || 0) > 30e3) this.refreshORB(); }

  async refreshORB() {
    if (this.kind !== 'live') return;
    this.lastOrbCheck = Date.now();
    clearTimeout(this.orbTimer);
    this.orbLines?.forEach((l) => this.removeLine(l));
    this.orbLines = [];
    if (!this.cfg.orb) { this.orb = null; this.signalEl.classList.add('hidden'); this.updateMarkers(); return; }
    const sym = this.cfg.coin;
    const req = this.reqId;
    try {
      const [orb, h1] = await Promise.all([computeORB(sym), fetchKlines(sym, '1h', { limit: 250 })]);
      if (req !== this.reqId || !this.cfg.orb) return;
      this.orbLines.forEach((l) => this.removeLine(l));
      this.orbLines = [];
      this.orb = orb;
      const L = orb?.levels || {};
      const add = (price, color, title, style = LineStyle.Solid) => price != null && this.orbLines.push(this.addLine({ price, color, lineWidth: 2, lineStyle: style, title }));
      add(L.orHigh, '#2ecc71', 'ORB máx · COMPRA si cierra encima');
      add(L.orLow, '#e74c3c', 'ORB mín · no comprar debajo');
      if (L.entry != null) {
        add(L.stop, '#e74c3c', 'STOP · vender', LineStyle.Dotted);
        add(L.t1, '#f1c40f', 'Objetivo 1', LineStyle.Dotted);
        add(L.t2, '#f1c40f', 'Objetivo 2', LineStyle.Dotted);
      } else if (L.mid != null) add(L.mid, '#999', 'ORB medio', LineStyle.Dotted);
      this.updateMarkers();

      // contexto de tendencia en 1h (para no ir contra la tendencia mayor)
      const closes = h1.map((c) => c.close);
      const e50 = ema(closes, 50).at(-1), e200 = ema(closes, 200).at(-1), r = rsi(closes, 14).at(-1);
      const trendUp = e50 > e200;
      const ctx = `Tendencia 1h: <b class="${trendUp ? 'up' : 'down'}">${trendUp ? 'alcista' : 'bajista'}</b> (EMA50 ${trendUp ? '>' : '<'} EMA200) · RSI 1h <b>${r?.toFixed(0)}</b>${r > 70 ? ' sobrecompra' : r < 30 ? ' sobreventa' : ''}`;
      let note = '';
      if (orb?.status.code === 'long' && !trendUp) note = '<br>⚠️ La ruptura va contra la tendencia de 1h: señal más débil.';
      if (orb?.status.code === 'waiting' && trendUp) note = '<br>✔️ Tendencia de 1h a favor de una ruptura alcista.';
      const nyOpen = orb ? fmtHour(orb.session.open) : '';
      // Siempre se ve una línea corta; el detalle solo con «Niveles» y el puntero encima.
      this.signalEl.innerHTML = `<div class="sig-${orb?.status.code}"><span class="muted">ORB:</span> ${orb?.status.text || 'Sin datos'}</div>
        <div class="more"><div class="muted">Apertura EEUU ${nyOpen} hora local · ${ctx}${note}</div>
        <div class="disc">Educativo. No es asesoramiento financiero; ninguna estrategia garantiza beneficios.</div></div>`;
      this.signalEl.classList.remove('hidden');
      const code = orb?.status.code;
      if (this.prevOrbCode && code !== this.prevOrbCode && ['long', 't1', 'done_t2', 'stopped', 'bearish'].includes(code)) notify(`${sym}: ${orb.status.text}`);
      this.prevOrbCode = code;
    } catch (e) {
      this.signalEl.textContent = 'No se pudo calcular la estrategia ORB: ' + e.message;
      this.signalEl.classList.remove('hidden');
    }
    this.orbTimer = setTimeout(() => this.refreshORB(), 60e3);
  }

  // ----- clic en vela -----
  onClick(p) {
    if (p.time == null) { this.hideInfo(); return; }
    const i = this.timeIndex.get(p.time);
    if (i == null) return;
    const c = this.data[i];
    const ch = ((c.close - c.open) / c.open) * 100;
    const amp = ((c.high - c.low) / c.low) * 100;
    const trend = describeTrend(this.data, i, this.ema20, this.ema50, this.rsi14);
    const end = Math.min(c.closeT, Date.now());
    this.infoEl.innerHTML = `<button class="x" title="Cerrar">✕</button>
      <div class="ih">${fmtDate(c.t)} → ${fmtDate(end)} <span class="muted">(${this.effInterval})</span></div>
      <table>
        <tr><td>Apertura</td><td>${fmtPrice(c.open)}</td></tr>
        <tr><td>Máximo</td><td class="up">${fmtPrice(c.high)}</td></tr>
        <tr><td>Mínimo</td><td class="down">${fmtPrice(c.low)}</td></tr>
        <tr><td>Cierre</td><td>${fmtPrice(c.close)}</td></tr>
        <tr><td>Variación</td><td class="${ch >= 0 ? 'up' : 'down'}">${fmtPct(ch)}</td></tr>
        <tr><td>Amplitud</td><td>${amp.toFixed(2)} %</td></tr>
        <tr><td>Volumen</td><td>${fmtVol(c.volume)} ${this.cfg.coin}</td></tr>
      </table>
      <ul>${trend.map((t) => `<li>${t}</li>`).join('')}</ul>`;
    $('.x', this.infoEl).onclick = () => this.hideInfo();
    this.infoEl.classList.remove('hidden');
  }
  hideInfo() { this.infoEl.classList.add('hidden'); }
}

// ---------- Panel de pronóstico ----------
const HORIZONS = {
  '15m': { ms: 15 * 60e3, iv: '1m', label: '15 min' }, '30m': { ms: 30 * 60e3, iv: '1m', label: '30 min' },
  '1h': { ms: 3600e3, iv: '5m', label: '1 hora' }, '2h': { ms: 2 * 3600e3, iv: '5m', label: '2 horas' },
  '4h': { ms: 4 * 3600e3, iv: '15m', label: '4 horas' }, '12h': { ms: 12 * 3600e3, iv: '1h', label: '12 horas' },
  '24h': { ms: 24 * 3600e3, iv: '1h', label: '24 horas' },
};
const HIST_BARS = 40000; // velas de historial donde buscar parecidos
const BACKTEST = 60; // periodos pasados que se evalúan
const SHOW_PERIODS = 16; // periodos pasados que se dibujan
const historyCache = new Map();
const pause = () => new Promise((r) => setTimeout(r, 0));

async function loadHistory(sym, iv, onProgress) {
  const key = sym + '|' + iv;
  const step = INTERVAL_MS[iv];
  let data = historyCache.get(key);
  if (!data) {
    const now = Date.now();
    const start = Math.floor((now - HIST_BARS * step) / step) * step;
    const chunks = [];
    for (let t = start; t < now; t += 1000 * step) chunks.push(t);
    const parts = [];
    for (let i = 0; i < chunks.length; i += 8) {
      const got = await Promise.all(chunks.slice(i, i + 8).map((t) => fetchKlines(sym, iv, { start: t, end: t + 1000 * step - 1, max: 1000 })));
      parts.push(...got);
      onProgress?.(Math.min(1, (i + 8) / chunks.length));
    }
    data = parts.flat();
  } else {
    // completar desde la última vela guardada
    const more = await fetchKlines(sym, iv, { start: data.at(-1).t, max: 3000 });
    data = data.filter((c) => c.t < (more[0]?.t ?? Infinity)).concat(more);
  }
  const seen = new Set();
  data = data.filter((c) => !seen.has(c.t) && seen.add(c.t)).sort((a, b) => a.t - b.t);
  historyCache.set(key, data);
  return data;
}

class PredPanel {
  constructor(id, defaults) {
    this.id = id;
    this.kind = 'pred';
    this.cfg = { ...defaults, ...store.get('panel-' + id, {}) };
    this.reqId = 0;
    this.buildDom();
    this.buildChart();
  }

  save() { store.set('panel-' + this.id, this.cfg); }
  get H() { return HORIZONS[this.cfg.horizon]; }
  get logKey() { return `pred-log-${this.cfg.coin}-${this.cfg.horizon}`; }

  buildDom() {
    const c = this.cfg;
    const grip = h('span', { class: 'grip', title: 'Arrastra para mover este panel a otro hueco' }, '⠿');
    grip.addEventListener('pointerdown', (e) => startPanelDrag(e, this));
    this.coinSel = h('select', { class: 'coin', title: 'Moneda', onchange: (e) => { c.coin = e.target.value; this.save(); this.reload(); } });
    this.fillCoins();
    const horSel = h('select', { title: 'Cuánto tiempo hacia delante se pronostica', onchange: (e) => { c.horizon = e.target.value; this.save(); this.reload(); } },
      Object.entries(HORIZONS).map(([k, v]) => h('option', { value: k, selected: c.horizon === k }, `próx. ${v.label}`)));
    const help = h('details', { class: 'menu' }, h('summary', { class: 'icon', title: '¿Cómo funciona?' }, '?'),
      h('div', { class: 'menu-body help' },
        h('b', {}, 'Cómo se pronostica'),
        h('p', {}, 'Se toma la forma de las últimas velas y se buscan en el historial de la moneda (hasta 40.000 velas) las 25 situaciones más parecidas. Lo que pasó después en esos casos, ajustado a la volatilidad de hoy, da la línea naranja (mediana) y la zona probable (20–80 %).'),
        h('p', {}, 'Cada periodo pasado se pronostica solo con datos anteriores a él, para medir el acierto sin trampa. Las predicciones hechas con la app abierta se guardan y cuentan como «en vivo».'),
        h('p', {}, '● verde: acertó si sube o baja. ● rojo: falló. «Sin pronóstico» es el error de decir que el precio no cambia: si nuestro error no es menor, el pronóstico no aporta.'),
        h('p', { class: 'muted' }, 'Experimental y educativo. No es asesoramiento financiero.')));
    this.titleEl = h('div', { class: 'ptitle' });
    this.statsEl = h('div', { class: 'pstats' });
    this.chartEl = h('div', { class: 'chart' });
    this.nowEl = h('div', { class: 'signal' });
    this.root = h('section', { class: 'panel pred', id: this.id },
      h('header', {}, h('div', { class: 'controls' }, grip, this.coinSel, horSel, h('span', { class: 'spacer' }), help,
        h('button', { class: 'icon', title: 'Ampliar / reducir este panel', onclick: () => this.root.classList.toggle('maxed') }, '⤢')),
      h('div', { class: 'phead' }, this.titleEl, this.statsEl)),
      h('div', { class: 'chartwrap' }, this.chartEl), this.nowEl);
  }

  fillCoins() { Panel.prototype.fillCoins.call(this); }

  buildChart() {
    const t = THEMES[theme];
    this.chart = createChart(this.chartEl, {
      autoSize: true,
      layout: { background: { color: t.bg }, textColor: t.text, fontSize: 11 },
      grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true, rightOffset: 2 },
      localization: { locale: 'es-ES' },
    });
    const line = (o) => this.chart.addSeries(LineSeries, { priceFormat: PF, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, ...o });
    this.real = line({ color: t.line, lineWidth: 2, lastValueVisible: true, priceLineVisible: true, crosshairMarkerVisible: true, title: 'Real' });
    this.pastA = line({ color: '#f5a623', lineWidth: 2, lineStyle: LineStyle.Dashed });
    this.pastB = line({ color: '#f5a623', lineWidth: 2, lineStyle: LineStyle.Dashed });
    this.bandHi = line({ color: '#f5a62399', lineWidth: 1, lineStyle: LineStyle.Dotted });
    this.bandLo = line({ color: '#f5a62399', lineWidth: 1, lineStyle: LineStyle.Dotted });
    this.next = line({ color: '#ff9800', lineWidth: 3, lastValueVisible: true, title: 'Pronóstico' });
    this.markers = createSeriesMarkers(this.real, []);
  }

  applyTheme() {
    const t = THEMES[theme];
    this.chart.applyOptions({ layout: { background: { color: t.bg }, textColor: t.text }, grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } } });
    this.real.applyOptions({ color: t.line });
  }

  destroy() { this.reqId++; this.unsub?.(); this.chart.remove(); this.root.remove(); }

  async reload() {
    const id = ++this.reqId;
    this.unsub?.(); this.unsub = null;
    const { iv } = this.H;
    this.titleEl.innerHTML = `<b>${this.cfg.coin}/USDT</b> pronóstico · cargando historial…`;
    this.statsEl.textContent = ''; this.nowEl.textContent = '';
    try {
      this.data = await loadHistory(this.cfg.coin, iv, (p) => { if (id === this.reqId) this.titleEl.innerHTML = `<b>${this.cfg.coin}/USDT</b> pronóstico · cargando historial ${Math.round(p * 100)} %…`; });
      if (id !== this.reqId) return;
      await this.compute(id, true);
      this.unsub = subscribeLive(this.cfg.coin, iv, {
        onKline: (k, closed) => this.onLive(k, closed, id),
        onStatus: (s) => this.root.classList.toggle('stale', s !== 'live'),
      });
    } catch (e) {
      if (id !== this.reqId) return;
      this.titleEl.textContent = `${this.cfg.coin}/USDT · error al cargar datos (${e.message}). Reintentando…`;
      setTimeout(() => id === this.reqId && this.reload(), 8000);
    }
  }

  onLive(k, closed, id) {
    if (id !== this.reqId) return;
    const d = this.data, last = d.at(-1);
    if (last.t === k.t) d[d.length - 1] = k; else if (k.t > last.t) d.push(k); else return;
    this.real.update({ time: toChartTime(k.t), value: k.close });
    if (closed && !this.busy) this.compute(id, false);
  }

  // Calcula el pronóstico actual y evalúa los periodos pasados.
  async compute(id, fit) {
    this.busy = true;
    try {
      const { ms, iv } = this.H;
      const step = INTERVAL_MS[iv], steps = Math.round(ms / step);
      const W = Math.max(24, Math.min(60, steps * 2));
      // solo velas cerradas
      const d = this.data.filter((c) => c.closeT < Date.now());
      const P = prepare(d.map((c) => c.close));
      const idx = new Map(d.map((c, i) => [c.t, i]));
      const log = store.get(this.logKey, []);
      const logBy = new Map(log.map((e) => [e.t0, e]));

      // periodos pasados alineados a la rejilla del horizonte: pronóstico hecho al empezar cada uno
      const curStart = Math.floor(Date.now() / ms) * ms;
      const results = [];
      for (let k = BACKTEST; k >= 1; k--) {
        const t0 = curStart - k * ms;
        const i0 = idx.get(t0 - step); // última vela cerrada antes del inicio
        const iEnd = idx.get(t0 + ms - step);
        if (i0 == null || iEnd == null) continue;
        let e = logBy.get(t0);
        if (!e) {
          const f = analogForecast(P, i0, steps, { W });
          if (!f) continue;
          e = { t0, p0: d[i0].close, med: f.med, lo: f.lo, hi: f.hi, probUp: f.probUp, live: false };
        }
        results.push({ ...e, end: d[iEnd].close, s: score(e, e.p0, d[iEnd].close) });
        if (k % 10 === 0) { await pause(); if (id !== this.reqId) return; }
      }

      // pronóstico del periodo en curso (se guarda una vez: es el registro "en vivo")
      const iCur = idx.get(curStart - step);
      if (iCur != null && !logBy.has(curStart)) {
        const f = analogForecast(P, iCur, steps, { W });
        if (f) {
          log.push({ t0: curStart, p0: d[iCur].close, med: f.med.map((v) => +v.toFixed(6)), lo: f.lo.map((v) => +v.toFixed(6)), hi: f.hi.map((v) => +v.toFixed(6)), probUp: f.probUp, live: true });
          store.set(this.logKey, log.slice(-300));
        }
      }
      // pronóstico desde ahora (última vela cerrada) hacia delante
      const iNow = d.length - 1;
      const fNow = analogForecast(P, iNow, steps, { W });
      if (id !== this.reqId) return;
      this.draw(d, results, fNow, steps, step, fit);
      this.describe(d, results, fNow, steps, step);
    } finally { this.busy = false; }
  }

  draw(d, results, fNow, steps, step, fit) {
    const shown = results.slice(-SHOW_PERIODS);
    const from = shown.length ? shown[0].t0 - steps * step : d.at(-1).t - SHOW_PERIODS * steps * step;
    const real = d.filter((c) => c.t >= from);
    this.real.setData(real.map((c) => ({ time: toChartTime(c.t), value: c.close })));
    // las predicciones pasadas alternan en dos series para que no se unan entre sí
    const segA = [], segB = [];
    shown.forEach((r, n) => {
      const seg = n % 2 ? segB : segA;
      // cada pronóstico empieza al inicio del periodo con el precio de la última vela cerrada
      r.med.forEach((m, s) => seg.push({ time: toChartTime(r.t0 + (s - 1) * step), value: r.p0 * (1 + m) }));
      seg.push({ time: toChartTime(r.t0 + steps * step) });
    });
    const clean = (a) => a.filter((p, i) => i === a.length - 1 || p.time < a[i + 1].time);
    this.pastA.setData(clean(segA).filter((p, i, a) => !(i === a.length - 1 && p.value == null)));
    this.pastB.setData(clean(segB).filter((p, i, a) => !(i === a.length - 1 && p.value == null)));
    if (fNow) {
      const last = d.at(-1);
      const pt = (arr) => arr.map((m, s) => ({ time: toChartTime(last.t + s * step), value: last.close * (1 + m) }));
      this.next.setData(pt(fNow.med)); this.bandHi.setData(pt(fNow.hi)); this.bandLo.setData(pt(fNow.lo));
    } else { this.next.setData([]); this.bandHi.setData([]); this.bandLo.setData([]); }
    const times = new Set(real.map((c) => toChartTime(c.t)));
    this.markers.setMarkers(shown.map((r) => ({ time: toChartTime(r.t0 + (steps - 1) * step), position: 'inBar', shape: 'circle', size: 0.6, color: r.s.hit ? '#26a69a' : '#ef5350' }))
      .filter((m) => times.has(m.time)));
    if (fit) requestAnimationFrame(() => requestAnimationFrame(() => this.chart.timeScale().fitContent()));
  }

  describe(d, results, fNow, steps, step) {
    const H = this.H;
    const n = results.length;
    const hits = results.filter((r) => r.s.hit).length;
    const live = results.filter((r) => r.live);
    const avg = (arr, f) => arr.reduce((a, r) => a + f(r), 0) / (arr.length || 1);
    const err = avg(results, (r) => r.s.err) * 100, naive = avg(results, (r) => r.s.naiveErr) * 100;
    const band = avg(results, (r) => (r.s.inBand ? 1 : 0)) * 100;
    const hitPct = n ? (hits / n) * 100 : 0;
    this.titleEl.innerHTML = `<b>${this.cfg.coin}/USDT</b> pronóstico próx. ${H.label} <span class="muted">(vela ${H.iv}, ${fmtVol(d.length)} velas de historial)</span>`;
    this.statsEl.innerHTML = n
      ? `Acierto subida/bajada <b class="${hitPct > 52 ? 'up' : hitPct < 48 ? 'down' : ''}">${hitPct.toFixed(0)} %</b> (${hits}/${n})`
        + ` · Error medio <b class="${err < naive ? 'up' : 'down'}">${err.toFixed(2).replace('.', ',')} %</b> <span class="muted" title="Error si se dijera que el precio no cambia">(sin pronóstico ${naive.toFixed(2).replace('.', ',')} %)</span>`
        + ` · En zona ${band.toFixed(0)} %`
        + (live.length ? ` · <span title="Predicciones guardadas con la app abierta">en vivo ${live.filter((r) => r.s.hit).length}/${live.length}</span>` : '')
      : 'Aún no hay periodos para evaluar.';
    if (!fNow) { this.nowEl.textContent = 'No hay suficiente historial para pronosticar.'; return; }
    const last = d.at(-1);
    const m = fNow.med.at(-1), lo = fNow.lo.at(-1), hi = fNow.hi.at(-1);
    const up = Math.round(fNow.probUp * fNow.n);
    const until = fmtHour(last.t + (steps + 1) * step);
    this.nowEl.innerHTML = `<div><b>Hasta las ${until}:</b> <b class="${m >= 0 ? 'up' : 'down'}">${m >= 0 ? '▲' : '▼'} ${fmtPct(m * 100)}</b> → ${fmtPrice(last.close * (1 + m))}`
      + ` <span class="muted">· subió en ${up} de ${fNow.n} casos parecidos · zona probable ${fmtPrice(last.close * (1 + lo))} – ${fmtPrice(last.close * (1 + hi))}</span></div>`
      + `<div class="disc">Experimental y educativo: busca situaciones parecidas en el pasado; no es asesoramiento financiero.</div>`;
  }
}

// ---------- paneles: valores por defecto, cambio de tipo y vínculo ----------
const BASE = { type: 'candles', ema: false, rsi: false, orb: false, levels: true };
const KIND_DEFAULTS = {
  history: { kind: 'history', range: '1M', interval: 'auto' },
  live: { kind: 'live', interval: '1m', window: '4h' },
};
const PANEL_DEFAULTS = {
  'hist-A': { ...BASE, ...KIND_DEFAULTS.history, coin: 'BTC', ema: true },
  'live-A': { ...BASE, ...KIND_DEFAULTS.live, coin: 'BTC', orb: true },
  pred: { kind: 'pred', coin: 'BTC', horizon: '1h' },
  c1: { ...BASE, ...KIND_DEFAULTS.live, coin: 'ETH' },
  c2: { ...BASE, ...KIND_DEFAULTS.live, coin: 'SOL' },
  c3: { ...BASE, ...KIND_DEFAULTS.live, coin: 'XRP' },
};

function makePanel(id) {
  const p = id === 'pred' ? new PredPanel(id, PANEL_DEFAULTS[id]) : new Panel(id, PANEL_DEFAULTS[id]);
  panels.set(id, p);
  return p;
}

function switchKind(panel, kind) {
  if (panel.kind === kind) return;
  const cfg = { ...panel.cfg, ...KIND_DEFAULTS[kind] };
  store.set('panel-' + panel.id, cfg);
  const slot = panel.root.parentElement;
  panel.destroy();
  const p = makePanel(panel.id);
  slot.append(p.root);
  p.reload();
}

function setLink(on) {
  linkOn = on; store.set('link', on);
  LINKED.forEach((id) => { const i = $('.link input', panels.get(id)?.root); if (i) i.checked = on; });
  if (on) {
    const [a, b] = LINKED.map((id) => panels.get(id));
    b?.setCoin(a.cfg.coin, false);
  }
}

// ---------- disposición: arrastrar paneles y cambiar tamaños ----------
const DEFAULT_LAYOUT = { order: ['hist-A', 'live-A', 'pred', 'c1', 'c2', 'c3'], rows: [3, 2], top: [1, 1, 1], bottom: [1, 1, 1] };
let layout = { ...structuredClone(DEFAULT_LAYOUT), ...store.get('layout', {}) };
if (!Array.isArray(layout.order) || [...layout.order].sort().join() !== [...DEFAULT_LAYOUT.order].sort().join()) layout = structuredClone(DEFAULT_LAYOUT);
const saveLayout = () => store.set('layout', layout);

let slots = [];
let rowEls = [];

function buildGrid() {
  const grid = h('main', { class: 'grid' });
  slots = layout.order.map((_, i) => h('div', { class: 'slot', 'data-slot': i }));
  const top = h('div', { class: 'row top' });
  const bottom = h('div', { class: 'row bottom' });
  rowEls = [top, bottom];
  const fill = (row, idx, key) => idx.forEach((s, j) => {
    if (j) row.append(gutter('v', row, j - 1, key));
    slots[s].style.flexGrow = layout[key][j];
    row.append(slots[s]);
  });
  fill(top, [0, 1, 2], 'top');
  fill(bottom, [3, 4, 5], 'bottom');
  top.style.flexGrow = layout.rows[0]; bottom.style.flexGrow = layout.rows[1];
  grid.append(top, gutter('h', grid, 0, 'rows'), bottom);
  return grid;
}

// Separador que se arrastra para repartir el espacio entre dos vecinos.
function gutter(dir, container, i, key) {
  const g = h('div', { class: `gutter ${dir}`, title: 'Arrastra para cambiar el tamaño' });
  g.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    g.setPointerCapture(e.pointerId);
    const items = key === 'rows' ? rowEls : [...container.querySelectorAll(':scope > .slot')];
    const a = items[i], b = items[i + 1];
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    const horiz = dir === 'v';
    const startPos = horiz ? e.clientX : e.clientY;
    const sizeA = horiz ? ra.width : ra.height, total = sizeA + (horiz ? rb.width : rb.height);
    const growTotal = layout[key][i] + layout[key][i + 1];
    document.body.classList.add(horiz ? 'resizing-x' : 'resizing-y');
    const move = (ev) => {
      const d = (horiz ? ev.clientX : ev.clientY) - startPos;
      const frac = Math.min(0.85, Math.max(0.15, (sizeA + d) / total));
      layout[key][i] = +(growTotal * frac).toFixed(3);
      layout[key][i + 1] = +(growTotal * (1 - frac)).toFixed(3);
      a.style.flexGrow = layout[key][i]; b.style.flexGrow = layout[key][i + 1];
    };
    const up = () => {
      g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up);
      document.body.classList.remove('resizing-x', 'resizing-y');
      saveLayout();
    };
    g.addEventListener('pointermove', move); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
  });
  return g;
}

// Arrastrar el asa ⠿ de un panel y soltarlo sobre otro: se intercambian.
function startPanelDrag(e, panel) {
  e.preventDefault();
  const grip = e.currentTarget;
  grip.setPointerCapture(e.pointerId);
  const from = panel.root.parentElement;
  const ghost = h('div', { class: 'drag-ghost' }, `${panel.cfg.coin} · ${{ live: 'en vivo', history: 'histórico', pred: 'pronóstico' }[panel.kind]}`);
  document.body.append(ghost);
  document.body.classList.add('dragging');
  from.classList.add('drag-from');
  let target = null;
  const move = (ev) => {
    ghost.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 12}px)`;
    const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.slot');
    if (el !== target) { target?.classList.remove('drop-target'); target = el && el !== from ? el : null; target?.classList.add('drop-target'); }
  };
  const up = () => {
    grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up);
    ghost.remove();
    document.body.classList.remove('dragging');
    from.classList.remove('drag-from');
    if (target) {
      target.classList.remove('drop-target');
      const other = target.firstElementChild;
      target.append(panel.root);
      if (other) from.append(other);
      layout.order = slots.map((s) => s.firstElementChild?.id);
      saveLayout();
      // el gráfico cambia de tamaño: reencuadrar
      setTimeout(() => panels.forEach((p) => p.chart.timeScale().fitContent()), 50);
    }
  };
  move(e);
  grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
}

// ---------- avisos ----------
function toast(msg) {
  const t = h('div', { class: 'toast' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), 9000);
}
function notify(msg) {
  toast(msg);
  if (notifyOn && 'Notification' in window && Notification.permission === 'granted') {
    try { new Notification('Escritorio Cripto', { body: msg }); } catch { /* WebView sin soporte */ }
  }
}

// ---------- arranque ----------
async function main() {
  const app = $('#app');
  const notifBtn = h('button', { class: 'tog' + (notifyOn ? ' on' : ''), title: 'Avisos de la estrategia', onclick: async () => {
    if (!notifyOn && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
    notifyOn = !notifyOn; store.set('notify', notifyOn); notifBtn.classList.toggle('on', notifyOn);
    toast(notifyOn ? 'Avisos activados (con la app abierta).' : 'Avisos desactivados.');
  } }, '🔔 Avisos');
  const themeBtn = h('button', { class: 'tog', title: 'Tema claro/oscuro', onclick: () => {
    theme = theme === 'dark' ? 'light' : 'dark'; store.set('theme', theme);
    document.documentElement.dataset.theme = theme; panels.forEach((p) => p.applyTheme());
  } }, '🌓');
  const resetBtn = h('button', { class: 'tog', title: 'Volver a colocar los paneles y tamaños como al principio', onclick: () => {
    store.set('layout', DEFAULT_LAYOUT); location.reload();
  } }, '↺ Disposición');
  document.documentElement.dataset.theme = theme;
  app.append(h('div', { class: 'topbar' },
    h('div', { class: 'brand' }, '₿ Escritorio Cripto ', h('span', { class: 'muted' }, 'arrastra ⠿ para mover paneles · ⚙ opciones')),
    h('div', { class: 'tb-right' }, resetBtn, notifBtn, themeBtn)));

  const grid = buildGrid();
  app.append(grid, h('footer', {}, 'Datos: Binance (público) y CoinGecko. Herramienta educativa: no es asesoramiento financiero; invertir en cripto conlleva riesgo de pérdida total.'));

  layout.order.forEach((id, i) => slots[i].append(makePanel(id).root));
  document.addEventListener('click', (e) => {
    document.querySelectorAll('details.menu[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; });
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.querySelectorAll('.panel.maxed').forEach((p) => p.classList.remove('maxed')); });

  coins = await loadTopCoins(30).catch(() => []);
  panels.forEach((p) => p.fillCoins());
  panels.forEach((p) => p.reload());

  // refresco del histórico cada 5 minutos (la última vela cambia), sin mover la vista
  setInterval(() => [...panels.values()].filter((p) => p.kind === 'history' && p.cfg.range !== 'custom' && !document.hidden).forEach((p) => p.reload(true)), 5 * 60e3);
}

main();
