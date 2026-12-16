import {
  createChart, CandlestickSeries, LineSeries, HistogramSeries, createSeriesMarkers, LineStyle,
} from 'lightweight-charts';
import './style.css';
import { loadTopCoins, fetchKlines, subscribeLive, autoInterval, INTERVAL_MS } from './data.js';
import { ema, rsi, describeTrend } from './indicators.js';
import { computeORB } from './orb.js';
import { prepare, analogForecast, score, advise, simulateAdvice } from './predict.js';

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

// ---------- leyenda «i» ----------
function swatch(kind, color) {
  if (kind === 'candle') return '<span class="sw candle"><i style="background:#26a69a"></i><i style="background:#ef5350"></i></span>';
  if (kind === 'bar') return `<span class="sw bar" style="background:${color}"></span>`;
  if (kind === 'area') return `<span class="sw area" style="background:${color}"></span>`;
  const style = { dash: 'dashed', dot: 'dotted', solid: 'solid', line: 'solid', thick: 'solid' }[kind];
  return `<span class="sw" style="border-top:${kind === 'thick' ? 4 : 2}px ${style} ${color}"></span>`;
}
const legendRows = (rows) => `<table class="legend">${rows.map(([k, c, t]) => `<tr><td>${swatch(k, c)}</td><td>${t}</td></tr>`).join('')}</table>`;
function legendButton(getHtml) {
  const body = h('div', { class: 'menu-body help' });
  return h('details', { class: 'menu', ontoggle: (e) => { if (e.target.open) body.innerHTML = getHtml(); } },
    h('summary', { class: 'icon info-btn', title: 'Qué significa cada color y línea' }, 'i'), body);
}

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
      if (!c.lines) c.lines = c.levels === false ? 'off' : 'hover';
      kids.push(h('select', { title: 'Cuándo se ven las líneas de máximo/mínimo y de la estrategia ORB', onchange: (e) => { c.lines = e.target.value; this.save(); this.applyLevels(); } },
        [['hover', '📏 al pasar'], ['always', '📏 fijas'], ['off', '📏 ocultas']].map(([v, l]) => h('option', { value: v, selected: c.lines === v }, l))));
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
    kids.push(h('span', { class: 'spacer' }), legendButton(() => this.legend()), this.buildMenu(),
      h('button', { class: 'icon', title: 'Ampliar / reducir este panel', onclick: () => { this.root.classList.toggle('maxed'); setTimeout(() => this.chart.timeScale().fitContent(), 350); } }, '⤢'));

    this.titleEl = h('div', { class: 'ptitle' });
    this.statsEl = h('div', { class: 'pstats' });
    this.chartEl = h('div', { class: 'chart' });
    this.infoEl = h('div', { class: 'info hidden' });
    this.chartWrap = h('div', { class: 'chartwrap', onpointerenter: () => this.setHover(true), onpointerleave: () => this.setHover(false) }, this.chartEl, this.infoEl);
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
  levelsVisible() { return this.kind === 'history' || this.cfg.lines === 'always' || (this.cfg.lines === 'hover' && this.hover); }

  addLine(opts) {
    const on = this.levelsVisible();
    const line = this.series.createPriceLine({ ...opts, lineVisible: on, axisLabelVisible: on, title: on ? opts.title : '' });
    this.lines.set(line, opts.title);
    return line;
  }
  removeLine(line) { if (!line) return; this.series.removePriceLine(line); this.lines.delete(line); }

  // Al salir se espera un poco: así no parpadea al rozar el borde o las escalas.
  setHover(v) {
    clearTimeout(this.hoverTimer);
    if (v) { this.hover = true; if (this.kind === 'live') this.applyLevels(); return; }
    this.hoverTimer = setTimeout(() => { this.hover = false; if (this.kind === 'live') this.applyLevels(); }, 400);
  }

  applyLevels() {
    const on = this.levelsVisible();
    if (on === this.levelsShown) return;
    this.levelsShown = on;
    for (const [line, title] of this.lines) line.applyOptions({ lineVisible: on, axisLabelVisible: on, title: on ? title : '' });
    this.updateMarkers();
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
    const showMarks = this.kind === 'history' || this.cfg.lines === 'always';
    if (showMarks) {
      if (this.extremes && this.kind === 'history') {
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
      this.signalEl.innerHTML = `<div class="sig-${orb?.status.code}"><span class="muted">ORB:</span> ${orb?.status.text || 'Sin datos'} <span class="muted">· más en ⓘ</span></div>`;
      this.orbDetail = `Apertura EEUU ${nyOpen} hora local · ${ctx}${note}`;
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

  legend() {
    const live = this.kind === 'live';
    const rows = [
      ['candle', '', 'Vela verde: cerró más alto de lo que abrió (subió). Vela roja: cerró más bajo (bajó). La mecha marca el máximo y mínimo de ese tramo.'],
      ['bar', '#26a69a88', 'Barras de abajo: volumen (cuánto se negoció). Verde si la vela subió, roja si bajó.'],
      ['dash', '#26a69a', `<b>Máx</b>: precio más alto del ${live ? 'periodo de estudio' : 'periodo'}.`],
      ['dash', '#ef5350', `<b>Mín</b>: precio más bajo del ${live ? 'periodo de estudio' : 'periodo'}.`],
      ['dot', '#4f8cff', 'Línea fina punteada con etiqueta de color: precio actual.'],
    ];
    if (this.cfg.ema) rows.push(['line', '#f5a623', '<b>EMA 20</b>: media de las últimas 20 velas (tendencia corta).'], ['line', '#b36bff', '<b>EMA 50</b>: media de 50 velas (tendencia media). Si la naranja está encima de la morada, la tendencia corta es alcista.']);
    if (this.cfg.rsi) rows.push(['line', '#4fc3f7', '<b>RSI 14</b> (abajo): fuerza del movimiento. Más de 70 = sobrecompra (posible freno), menos de 30 = sobreventa.']);
    if (live && this.cfg.orb) rows.push(
      ['solid', '#2ecc71', '<b>ORB máx</b>: máximo de la primera hora de Wall Street. Si una vela de 5 min cierra encima, la estrategia marca COMPRA.'],
      ['solid', '#e74c3c', '<b>ORB mín</b>: mínimo de esa primera hora. Si cierra debajo, la estrategia dice no comprar.'],
      ['dot', '#999', '<b>ORB medio</b>: mitad del rango; se usa como stop tras comprar.'],
      ['dot', '#e74c3c', '<b>STOP</b>: precio de salida para limitar la pérdida.'],
      ['dot', '#f1c40f', '<b>Objetivo 1 y 2</b>: precios para vender con ganancia (1 y 2 veces el riesgo).']);
    let html = legendRows(rows);
    if (live) html += `<p class="muted">Con el selector 📏 eliges si las líneas salen al pasar el puntero, fijas u ocultas.</p>`;
    if (live && this.cfg.orb && this.orbDetail) html += `<p>${this.orbDetail}</p>`;
    return `<b>Cómo leer este gráfico</b>${html}<p class="muted">Pincha una vela para ver su ficha. Educativo; no es asesoramiento financiero.</p>`;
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
  '4h': { ms: 4 * 3600e3, iv: '15m', label: '4 horas' }, '8h': { ms: 8 * 3600e3, iv: '30m', label: '8 horas' },
  '12h': { ms: 12 * 3600e3, iv: '1h', label: '12 horas' }, '24h': { ms: 24 * 3600e3, iv: '1h', label: '1 día' },
  '3d': { ms: 3 * 86400e3, iv: '2h', label: '3 días' }, '1w': { ms: 7 * 86400e3, iv: '4h', label: '1 semana' },
  '2w': { ms: 14 * 86400e3, iv: '12h', label: '2 semanas' }, '1M': { ms: 30 * 86400e3, iv: '1d', label: '1 mes' },
};
const HIST_BARS = 40000; // velas de historial donde buscar parecidos
const HIST_FROM = Date.UTC(2017, 0, 1);
const BACKTEST = 60; // periodos pasados que se evalúan
// Un color distinto para cada línea del gráfico de pronóstico.
const PC = {
  pred: '#d16bff', bandHi: '#f48fb1', bandLo: '#80cbc4', past: ['#ff9100', '#ffd740'], zone: '#d16bff',
  hi: '#26a69a', lo: '#ef5350', hiClose: '#4dd0e1', loClose: '#a1887f', hiOpen: '#fff176', loOpen: '#ff7043', trend: '#e0e0e0',
  entry: '#2979ff', tp: '#00e676', tp2: '#b2ff59', stop: '#ff1744', rebuy: '#40c4ff', buyBelow: '#2979ff', sellAbove: '#ff6d00',
};
// colores de los horizontes extra que se comparan a la vez
const EXTRA_COLORS = ['#00e5ff', '#ffea00', '#76ff03', '#ff4081', '#b388ff', '#ffab40'];
const historyCache = new Map();
const pause = () => new Promise((r) => setTimeout(r, 0));

async function loadHistory(sym, iv, onProgress) {
  const key = sym + '|' + iv;
  const step = INTERVAL_MS[iv];
  let data = historyCache.get(key);
  if (!data) {
    const now = Date.now();
    const start = Math.floor(Math.max(now - HIST_BARS * step, HIST_FROM) / step) * step;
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
  const now = Date.now();
  data = data.filter((c) => c.t <= now && !seen.has(c.t) && seen.add(c.t)).sort((a, b) => a.t - b.t);
  historyCache.set(key, data);
  return data;
}

/**
 * Evalúa un horizonte: pronostica los últimos periodos (cada uno solo con datos anteriores),
 * simula los consejos que se habrían dado y calcula el pronóstico desde ahora.
 */
async function evaluateHorizon(data, H, { logKey, isCancelled } = {}) {
  const step = INTERVAL_MS[H.iv], steps = Math.round(H.ms / step);
  const W = Math.max(24, Math.min(60, steps * 2));
  const d = data.filter((c) => c.closeT < Date.now()); // solo velas cerradas
  const P = prepare(d.map((c) => c.close));
  const idx = new Map(d.map((c, i) => [c.t, i]));
  const log = logKey ? store.get(logKey, []) : [];
  const logBy = new Map(log.map((e) => [e.t0, e]));
  const curStart = Math.floor(Date.now() / H.ms) * H.ms;
  const results = [];
  for (let k = BACKTEST; k >= 1; k--) {
    const t0 = curStart - k * H.ms;
    const i0 = idx.get(t0 - step); // última vela cerrada antes del inicio
    const iEnd = idx.get(t0 + H.ms - step);
    if (i0 == null || iEnd == null) continue;
    let e = logBy.get(t0);
    if (!e) {
      const f = analogForecast(P, i0, steps, { W });
      if (!f) continue;
      e = { t0, p0: d[i0].close, med: f.med, lo: f.lo, hi: f.hi, probUp: f.probUp, live: false };
    }
    const adv = advise(e, e.p0);
    results.push({ ...e, end: d[iEnd].close, s: score(e, e.p0, d[iEnd].close), adv, sim: simulateAdvice(adv, e.p0, d.slice(i0 + 1, iEnd + 1)) });
    if (k % 10 === 0) { await pause(); if (isCancelled?.()) return null; }
  }
  // registro "en vivo": el pronóstico del periodo en curso se guarda una vez
  const iCur = idx.get(curStart - step);
  if (logKey && iCur != null && !logBy.has(curStart)) {
    const f = analogForecast(P, iCur, steps, { W });
    if (f) {
      const r6 = (a) => a.map((v) => +v.toFixed(6));
      log.push({ t0: curStart, p0: d[iCur].close, med: r6(f.med), lo: r6(f.lo), hi: r6(f.hi), probUp: f.probUp, live: true });
      store.set(logKey, log.slice(-300));
    }
  }
  const fNow = analogForecast(P, d.length - 1, steps, { W });
  const avg = (arr, f) => arr.reduce((a, r) => a + f(r), 0) / (arr.length || 1);
  const n = results.length, hits = results.filter((r) => r.s.hit).length;
  const buys = results.filter((r) => r.adv.action === 'buy'), sells = results.filter((r) => r.adv.action === 'sell');
  const stats = {
    n, hits, hitPct: n ? (hits / n) * 100 : 0,
    err: avg(results, (r) => r.s.err) * 100, naive: avg(results, (r) => r.s.naiveErr) * 100,
    band: avg(results, (r) => (r.s.inBand ? 1 : 0)) * 100,
    live: results.filter((r) => r.live),
    buys: buys.length, buyWins: buys.filter((r) => r.sim.ret > 0).length, buyAvg: avg(buys, (r) => r.sim.ret) * 100,
    sells: sells.length, sellWins: sells.filter((r) => r.sim.ret > 0).length,
  };
  stats.skill = stats.hitPct > 52 && stats.err < stats.naive;
  const lastBar = d.at(-1);
  return { H, d, results, fNow, steps, step, stats, lastBar, adv: fNow ? advise(fNow, lastBar.close) : null };
}

const PRED_LINES = [
  ['lHiLo', 'Máx / mín (mechas)'], ['lClose', 'Máx / mín de cierre'], ['lOpen', 'Máx / mín de apertura'], ['lTrend', 'Línea de tendencia'],
  ['lAdvice', 'Consejos: entrada, objetivo y stop'],
];

class PredPanel {
  constructor(id, defaults) {
    this.id = id;
    this.kind = 'pred';
    this.cfg = { ...defaults, ...store.get('panel-' + id, {}) };
    if (!HORIZONS[this.cfg.horizon]) this.cfg.horizon = '1h';
    if (!Array.isArray(this.cfg.extra)) this.cfg.extra = [];
    this.reqId = 0;
    this.lines = [];
    this.extraSeries = [];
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
    this.horSel = h('select', { title: 'Periodo principal: cuánto tiempo hacia delante se intenta predecir', onchange: (e) => { c.horizon = e.target.value; c.extra = c.extra.filter((x) => x !== c.horizon); this.save(); this.buildExtraMenu(); this.reload(); } },
      Object.entries(HORIZONS).map(([k, v]) => h('option', { value: k, selected: c.horizon === k }, `predecir ${v.label}`)));
    const showSel = h('select', { title: 'Cuántos pronósticos anteriores se dibujan para compararlos con la realidad', onchange: (e) => { c.show = +e.target.value; this.save(); this.redraw(true); } },
      [4, 8, 16, 32].map((n) => h('option', { value: n, selected: c.show === n }, `ver ${n} anteriores`)));
    const check = (key, label) => h('label', { class: 'mitem' },
      h('input', { type: 'checkbox', checked: c[key], onchange: (e) => { c[key] = e.target.checked; this.save(); this.redraw(false); this.describe(); } }), label);
    this.extraBox = h('div', { class: 'extra-box' });
    this.buildExtraMenu();
    const menu = h('details', { class: 'menu' }, h('summary', { class: 'icon', title: 'Opciones del gráfico' }, '⚙'),
      h('div', { class: 'menu-body' },
        h('label', { class: 'mitem' }, 'Realidad en ', h('select', { onchange: (e) => { c.chart = e.target.value; this.save(); this.buildRealSeries(); this.redraw(false); } },
          h('option', { value: 'candles', selected: c.chart === 'candles' }, 'Velas'), h('option', { value: 'line', selected: c.chart === 'line' }, 'Línea'))),
        PRED_LINES.map(([k, l]) => check(k, l)),
        h('div', { class: 'mhead' }, 'Predecir también:'), this.extraBox));
    this.titleEl = h('div', { class: 'ptitle' });
    this.statsEl = h('div', { class: 'pstats' });
    this.chartEl = h('div', { class: 'chart' });
    this.adviceEl = h('div', { class: 'advice' });
    this.tableEl = h('div', { class: 'htable' });
    this.root = h('section', { class: 'panel pred', id: this.id },
      h('header', {}, h('div', { class: 'controls' }, grip, this.coinSel, this.horSel, showSel, h('span', { class: 'spacer' }), legendButton(() => this.legend()), menu,
        h('button', { class: 'icon', title: 'Ampliar / reducir este panel', onclick: () => { this.root.classList.toggle('maxed'); setTimeout(() => this.chart.timeScale().fitContent(), 350); } }, '⤢')),
      h('div', { class: 'phead' }, this.titleEl, this.statsEl)),
      h('div', { class: 'chartwrap' }, this.chartEl), h('div', { class: 'signal' }, this.adviceEl, this.tableEl));
  }

  buildExtraMenu() {
    const c = this.cfg;
    this.extraBox.replaceChildren(...Object.entries(HORIZONS).filter(([k]) => k !== c.horizon).map(([k, v]) => h('label', { class: 'mitem' },
      h('input', { type: 'checkbox', checked: c.extra.includes(k), onchange: (e) => {
        c.extra = e.target.checked ? [...c.extra, k] : c.extra.filter((x) => x !== k);
        c.extra = Object.keys(HORIZONS).filter((x) => c.extra.includes(x)).slice(0, EXTRA_COLORS.length);
        this.save(); this.computeExtras(this.reqId);
      } }), v.label)));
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
    // fondo suave en la zona futura (lo que aún no ha pasado)
    this.zone = this.chart.addSeries(HistogramSeries, { priceScaleId: 'zone', color: PC.zone + '1f', priceLineVisible: false, lastValueVisible: false });
    this.chart.priceScale('zone').applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
    const line = (o) => this.chart.addSeries(LineSeries, { priceFormat: PF, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, ...o });
    this.line = line;
    this.trend = line({ color: PC.trend, lineWidth: 1, lineStyle: LineStyle.Dashed });
    this.pastA = line({ color: PC.past[0], lineWidth: 2, lineStyle: LineStyle.Dashed });
    this.pastB = line({ color: PC.past[1], lineWidth: 2, lineStyle: LineStyle.Dashed });
    this.bandHi = line({ color: PC.bandHi, lineWidth: 1, lineStyle: LineStyle.Dotted });
    this.bandLo = line({ color: PC.bandLo, lineWidth: 1, lineStyle: LineStyle.Dotted });
    this.next = line({ color: PC.pred, lineWidth: 3, lastValueVisible: true, title: 'Pronóstico' });
    this.buildRealSeries();
  }

  buildRealSeries() {
    const t = THEMES[theme];
    if (this.real) { this.markers?.detach?.(); this.chart.removeSeries(this.real); }
    this.lines = [];
    this.real = this.cfg.chart === 'candles'
      ? this.chart.addSeries(CandlestickSeries, { priceFormat: PF, upColor: t.up, downColor: t.down, borderVisible: false, wickUpColor: t.up, wickDownColor: t.down, title: 'Real' })
      : this.chart.addSeries(LineSeries, { priceFormat: PF, color: t.line, lineWidth: 2, title: 'Real' });
    this.markers = createSeriesMarkers(this.real, []);
    this.real.setSeriesOrder(1); // la realidad debajo: el pronóstico se dibuja encima
  }

  applyTheme() {
    const t = THEMES[theme];
    this.chart.applyOptions({ layout: { background: { color: t.bg }, textColor: t.text }, grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } } });
    this.buildRealSeries(); this.redraw(false);
  }

  destroy() { this.reqId++; this.unsub?.(); this.chart.remove(); this.root.remove(); }

  async reload() {
    const id = ++this.reqId;
    this.unsub?.(); this.unsub = null;
    this.ev = null; this.extras = []; this.extrasFitted = false;
    const { iv } = this.H;
    this.titleEl.innerHTML = `<b>${this.cfg.coin}/USDT</b> pronóstico · cargando historial…`;
    this.statsEl.textContent = ''; this.adviceEl.textContent = ''; this.tableEl.textContent = '';
    try {
      this.data = await loadHistory(this.cfg.coin, iv, (p) => { if (id === this.reqId) this.titleEl.innerHTML = `<b>${this.cfg.coin}/USDT</b> pronóstico · cargando historial ${Math.round(p * 100)} %…`; });
      if (id !== this.reqId) return;
      await this.compute(id, true);
      this.unsub = subscribeLive(this.cfg.coin, iv, {
        onKline: (k, closed) => this.onLive(k, closed, id),
        onStatus: (s) => this.root.classList.toggle('stale', s !== 'live'),
      });
      this.computeExtras(id);
    } catch (e) {
      if (id !== this.reqId) return;
      this.titleEl.textContent = `${this.cfg.coin}/USDT · error al cargar datos (${e.message}). Reintentando…`;
      setTimeout(() => id === this.reqId && this.reload(), 8000);
    }
  }

  point(c) { return this.cfg.chart === 'candles' ? { time: toChartTime(c.t), open: c.open, high: c.high, low: c.low, close: c.close } : { time: toChartTime(c.t), value: c.close }; }

  onLive(k, closed, id) {
    if (id !== this.reqId) return;
    const d = this.data, last = d.at(-1);
    if (last.t === k.t) d[d.length - 1] = k; else if (k.t > last.t) d.push(k); else return;
    this.real.update(this.point(k));
    if (closed && !this.busy) this.compute(id, false).then(() => this.computeExtras(id));
  }

  async compute(id, fit) {
    this.busy = true;
    try {
      const ev = await evaluateHorizon(this.data, this.H, { logKey: this.logKey, isCancelled: () => id !== this.reqId });
      if (!ev || id !== this.reqId) return;
      this.ev = ev;
      this.redraw(fit);
      this.describe();
    } finally { this.busy = false; }
  }

  // Otros periodos elegidos en ⚙: cada uno con su historial y su color.
  async computeExtras(id) {
    const keys = this.cfg.extra.filter((k) => k !== this.cfg.horizon);
    const out = [];
    for (const k of keys) {
      try {
        const H = HORIZONS[k];
        const data = await loadHistory(this.cfg.coin, H.iv);
        if (id !== this.reqId) return;
        const ev = await evaluateHorizon(data, H, { isCancelled: () => id !== this.reqId });
        if (!ev || id !== this.reqId) return;
        out.push({ key: k, ev, color: EXTRA_COLORS[Object.keys(HORIZONS).filter((x) => this.cfg.extra.includes(x)).indexOf(k) % EXTRA_COLORS.length] });
      } catch { /* se intenta en la siguiente actualización */ }
    }
    this.extras = out;
    this.drawExtras();
    this.describe();
    if (!this.extrasFitted) { this.extrasFitted = true; requestAnimationFrame(() => this.chart.timeScale().fitContent()); }
  }

  drawExtras() {
    this.extraSeries.forEach((s) => this.chart.removeSeries(s));
    this.extraSeries = [];
    for (const x of this.extras || []) {
      const { fNow, lastBar, step } = x.ev;
      if (!fNow) continue;
      const s = this.line({ color: x.color, lineWidth: 2, lastValueVisible: true, title: x.ev.H.label });
      // se reparte sobre la rejilla de velas del periodo principal para que el eje de tiempo sea uniforme
      const px = fNow.med.map((m, i) => [lastBar.t + i * step, lastBar.close * (1 + m)]);
      const end = px.at(-1)[0];
      const base = this.ev ? this.ev.lastBar.t : lastBar.t, mainStep = this.ev ? this.ev.step : step;
      const mult = Math.max(1, Math.ceil((end - base) / mainStep / 600));
      const pts = [];
      for (let T = base; T <= end; T += mult * mainStep) {
        let j = px.findIndex((p) => p[0] >= T);
        let v;
        if (j <= 0) v = px[0][1];
        else { const [t0, v0] = px[j - 1], [t1, v1] = px[j]; v = v0 + ((v1 - v0) * (T - t0)) / (t1 - t0); }
        pts.push({ time: toChartTime(T), value: v });
      }
      s.setData(pts);
      this.extraSeries.push(s);
    }
  }

  redraw(fit) {
    if (!this.ev) return;
    const { d, results, fNow, steps, step, adv, lastBar } = this.ev;
    const shown = results.slice(-(this.cfg.show || 8));
    const from = shown.length ? shown[0].t0 - steps * step : lastBar.t - 8 * steps * step;
    const real = this.data.filter((c) => c.t >= from);
    this.real.setData(real.map((c) => this.point(c)));

    // pronósticos anteriores: dos colores que se alternan para distinguir cada uno
    const segA = [], segB = [];
    shown.forEach((r, n) => {
      const seg = n % 2 ? segB : segA;
      r.med.forEach((m, s) => seg.push({ time: toChartTime(r.t0 + (s - 1) * step), value: r.p0 * (1 + m) }));
      seg.push({ time: toChartTime(r.t0 + steps * step) });
    });
    const tidy = (a) => a.filter((p, i) => (i === a.length - 1 ? p.value != null : p.time < a[i + 1].time));
    this.pastA.setData(tidy(segA)); this.pastB.setData(tidy(segB));

    const fut = [];
    if (fNow) {
      const pt = (arr) => arr.map((m, s) => ({ time: toChartTime(lastBar.t + s * step), value: lastBar.close * (1 + m) }));
      this.next.setData(pt(fNow.med)); this.bandHi.setData(pt(fNow.hi)); this.bandLo.setData(pt(fNow.lo));
      for (let s = 1; s <= steps; s++) fut.push({ time: toChartTime(lastBar.t + s * step), value: 1 });
    } else { this.next.setData([]); this.bandHi.setData([]); this.bandLo.setData([]); }
    this.zone.setData(fut);

    // líneas de referencia, cada una con su color
    this.lines.forEach((l) => this.real.removePriceLine(l));
    this.lines = [];
    const add = (price, color, title, style = LineStyle.SparseDotted, width = 1) => this.lines.push(this.real.createPriceLine({ price, color, lineWidth: width, lineStyle: style, title }));
    const ext = (f) => { const v = real.map(f); return [Math.max(...v), Math.min(...v)]; };
    if (real.length) {
      if (this.cfg.lHiLo) { add(ext((c) => c.high)[0], PC.hi, 'Máx', LineStyle.Dashed); add(ext((c) => c.low)[1], PC.lo, 'Mín', LineStyle.Dashed); }
      if (this.cfg.lClose) { const [a, b] = ext((c) => c.close); add(a, PC.hiClose, 'Máx cierre'); add(b, PC.loClose, 'Mín cierre'); }
      if (this.cfg.lOpen) { const [a, b] = ext((c) => c.open); add(a, PC.hiOpen, 'Máx apertura'); add(b, PC.loOpen, 'Mín apertura'); }
    }
    if (this.cfg.lAdvice && adv) {
      if (adv.action === 'buy') {
        add(adv.entry, PC.entry, 'ENTRADA · comprar', LineStyle.Solid, 2);
        add(adv.tp, PC.tp, 'OBJETIVO · vender', LineStyle.Solid, 2);
        if (adv.tp2 > adv.tp * 1.0005) add(adv.tp2, PC.tp2, 'Objetivo 2', LineStyle.Dashed, 1);
        add(adv.stop, PC.stop, 'STOP · salir', LineStyle.Solid, 2);
      } else if (adv.action === 'sell') {
        add(adv.exit, PC.sellAbove, 'SALIDA · vender', LineStyle.Solid, 2);
        add(adv.rebuy, PC.rebuy, 'Recompra', LineStyle.Dashed, 2);
        add(adv.stop, PC.stop, 'Límite: si supera, falla', LineStyle.Solid, 2);
      } else {
        add(adv.buyBelow, PC.buyBelow, 'Entrar si baja a', LineStyle.Dashed, 2);
        add(adv.sellAbove, PC.sellAbove, 'Salir si sube a', LineStyle.Dashed, 2);
      }
    }
    // tendencia: recta de regresión de los cierres mostrados, prolongada hasta el final del pronóstico
    if (this.cfg.lTrend && real.length > 2) {
      const n = real.length, ys = real.map((c) => c.close);
      const mx = (n - 1) / 2, my = ys.reduce((a, b) => a + b, 0) / n;
      let num = 0, den = 0;
      ys.forEach((y, x) => { num += (x - mx) * (y - my); den += (x - mx) ** 2; });
      const b = num / den, a = my - b * mx;
      this.trend.setData([{ time: toChartTime(real[0].t), value: a }, { time: toChartTime(real[0].t + (n - 1 + steps) * step), value: a + b * (n - 1 + steps) }]);
      this.trendSlope = (b * steps) / my;
    } else { this.trend.setData([]); this.trendSlope = null; }

    // marcadores: consejo dado al empezar cada periodo y ● acierto al final
    const times = new Set(real.map((c) => toChartTime(c.t)));
    const ms = [];
    shown.forEach((r) => {
      ms.push({ time: toChartTime(r.t0 + (steps - 1) * step), position: 'aboveBar', shape: 'circle', size: 0.7, color: r.s.hit ? '#26a69a' : '#ef5350' });
      if (this.cfg.lAdvice && r.adv.action !== 'wait') {
        ms.push(r.adv.action === 'buy'
          ? { time: toChartTime(r.t0), position: 'belowBar', shape: 'arrowUp', color: PC.entry, text: 'C' }
          : { time: toChartTime(r.t0), position: 'aboveBar', shape: 'arrowDown', color: PC.sellAbove, text: 'V' });
      }
    });
    if (this.cfg.lAdvice && adv && adv.action !== 'wait') {
      ms.push(adv.action === 'buy'
        ? { time: toChartTime(lastBar.t), position: 'belowBar', shape: 'arrowUp', color: PC.entry, text: 'COMPRAR' }
        : { time: toChartTime(lastBar.t), position: 'aboveBar', shape: 'arrowDown', color: PC.sellAbove, text: 'VENDER' });
    }
    this.markers.setMarkers(ms.filter((m) => times.has(m.time)).sort((a, b) => a.time - b.time));
    this.drawExtras();
    if (fit) requestAnimationFrame(() => requestAnimationFrame(() => this.chart.timeScale().fitContent()));
  }

  describe() {
    if (!this.ev) return;
    const { d, fNow, steps, step, stats: st, adv, lastBar } = this.ev;
    const H = this.H;
    const pc = (v) => v.toFixed(2).replace('.', ',');
    this.titleEl.innerHTML = `<b>${this.cfg.coin}/USDT</b> <span class="pred-tag">pronóstico ${H.label}</span> <span class="muted">(vela ${H.iv}, ${fmtVol(d.length)} velas de historial)</span>`;
    this.statsEl.innerHTML = st.n
      ? `Acertó subida/bajada <b class="${st.hitPct > 52 ? 'up' : st.hitPct < 48 ? 'down' : ''}">${st.hitPct.toFixed(0)} %</b> (${st.hits} de ${st.n})`
        + ` · Error <b class="${st.err < st.naive ? 'up' : 'down'}">${pc(st.err)} %</b> <span class="muted" title="Error si se dijera que el precio no cambia">(sin pronóstico ${pc(st.naive)} %)</span>`
        + (st.buys ? ` · Compras aconsejadas: <b class="${st.buyAvg > 0 ? 'up' : 'down'}">${Math.round((st.buyWins / st.buys) * 100)} % ganadoras</b> (${st.buys}, media ${fmtPct(st.buyAvg)})` : '')
        + (st.live.length ? ` · <span title="Predicciones guardadas con la app abierta">en vivo ${st.live.filter((r) => r.s.hit).length}/${st.live.length}</span>` : '')
      : 'Aún no hay periodos para evaluar.';

    if (!fNow) { this.adviceEl.textContent = 'No hay suficiente historial para pronosticar.'; this.tableEl.textContent = ''; return; }
    const m = fNow.med.at(-1);
    const endT = lastBar.t + (steps + 1) * step;
    const until = new Date(endT).toDateString() === new Date().toDateString() ? `las ${fmtHour(endT)}` : `el ${fmtDate(endT)}`;
    const up = Math.round(fNow.probUp * fNow.n);
    const weak = st.skill ? '' : ' <span class="warn" title="En los periodos pasados el pronóstico no mejoró a decir «no cambia» o no acertó más del 52 %">⚠ señal poco fiable aquí</span>';
    let txt;
    if (adv.action === 'buy') {
      txt = `<span class="badge buy">COMPRAR</span> entrada <b style="color:${PC.entry}">${fmtPrice(adv.entry)}</b> · objetivo <b style="color:${PC.tp}">${fmtPrice(adv.tp)}</b>`
        + ` (${fmtPct((adv.tp / adv.entry - 1) * 100)}) · objetivo 2 <b style="color:${PC.tp2}">${fmtPrice(adv.tp2)}</b> · stop <b style="color:${PC.stop}">${fmtPrice(adv.stop)}</b> (${fmtPct((adv.stop / adv.entry - 1) * 100)})`
        + ` <span class="muted">· ganancia/riesgo ${adv.rr.toFixed(1).replace('.', ',')}</span>`;
    } else if (adv.action === 'sell') {
      txt = `<span class="badge sell">VENDER / NO COMPRAR</span> salida <b style="color:${PC.sellAbove}">${fmtPrice(adv.exit)}</b> · recompra posible en <b style="color:${PC.rebuy}">${fmtPrice(adv.rebuy)}</b>`
        + ` · si supera <b style="color:${PC.stop}">${fmtPrice(adv.stop)}</b> la previsión falla`;
    } else {
      txt = `<span class="badge wait">ESPERAR</span> sin ventaja clara · entrar si baja a <b style="color:${PC.buyBelow}">${fmtPrice(adv.buyBelow)}</b> · salir si sube a <b style="color:${PC.sellAbove}">${fmtPrice(adv.sellAbove)}</b>`;
    }
    this.adviceEl.innerHTML = `<div>${txt}${weak}</div>`
      + `<div class="muted">Hasta ${until}: <b class="${m >= 0 ? 'up' : 'down'}">${m >= 0 ? '▲' : '▼'} ${fmtPct(m * 100)}</b> → ${fmtPrice(lastBar.close * (1 + m))} · subió en ${up} de ${fNow.n} casos parecidos`
      + `${this.trendSlope != null ? ` · tendencia ${this.trendSlope >= 0 ? 'alcista' : 'bajista'}` : ''}</div>`;

    // tabla con todos los periodos pedidos
    const rows = [{ ev: this.ev, color: PC.pred, label: H.label }, ...(this.extras || []).map((x) => ({ ev: x.ev, color: x.color, label: x.ev.H.label }))];
    const name = { buy: '<span class="up">comprar</span>', sell: '<span class="down">vender</span>', wait: 'esperar' };
    this.tableEl.innerHTML = rows.length > 1 || this.cfg.extra.length ? `<table class="htab"><tr class="muted"><td></td><td>Periodo</td><td>Previsión</td><td>Precio</td><td>Prob. subida</td><td>Acierto pasado</td><td>Consejo</td></tr>${rows.map(({ ev, color, label }) => {
      if (!ev.fNow) return '';
      const mm = ev.fNow.med.at(-1);
      return `<tr><td><span class="sw" style="border-top:3px solid ${color}"></span></td><td>${label}</td><td class="${mm >= 0 ? 'up' : 'down'}">${mm >= 0 ? '▲' : '▼'} ${fmtPct(mm * 100)}</td>`
        + `<td>${fmtPrice(ev.lastBar.close * (1 + mm))}</td><td>${Math.round(ev.fNow.probUp * 100)} %</td><td>${ev.stats.hitPct.toFixed(0)} %${ev.stats.skill ? '' : ' ⚠'}</td><td>${name[ev.adv.action]}</td></tr>`;
    }).join('')}</table>` : '<span class="muted">Puedes añadir más periodos en ⚙ → «Predecir también».</span>';
    this.tableEl.insertAdjacentHTML('beforeend', '<div class="disc">Experimental y educativo: los consejos salen de situaciones parecidas del pasado y no son asesoramiento financiero. Puedes perder dinero.</div>');
  }

  legend() {
    const rows = [
      [this.cfg.chart === 'candles' ? 'candle' : 'line', THEMES[theme].line, `<b>Realidad</b>: lo que ha hecho el precio (${this.cfg.chart === 'candles' ? 'vela verde = subió, roja = bajó' : 'línea azul'}).`],
      ['thick', PC.pred, '<b>Pronóstico</b> del periodo principal: camino más probable desde ahora.'],
      ['dot', PC.bandHi, '<b>Zona alta</b>: solo 2 de cada 10 casos parecidos acabaron por encima.'],
      ['dot', PC.bandLo, '<b>Zona baja</b>: solo 2 de cada 10 acabaron por debajo.'],
      ['area', PC.zone + '44', '<b>Fondo violeta</b>: el futuro, lo que aún no ha pasado.'],
      ['dash', PC.past[0], '<b>Pronósticos anteriores</b> (naranja y amarillo alternos), para compararlos con la realidad. ● verde: acertó si subía o bajaba; ● rojo: falló.'],
    ];
    (this.extras || []).forEach((x) => rows.push(['line', x.color, `<b>Pronóstico a ${x.ev.H.label}</b> (periodo extra).`]));
    if (this.cfg.lHiLo) rows.push(['dash', PC.hi, '<b>Máx</b>: precio más alto de lo mostrado.'], ['dash', PC.lo, '<b>Mín</b>: precio más bajo de lo mostrado.']);
    if (this.cfg.lClose) rows.push(['dot', PC.hiClose, '<b>Máx cierre</b>: cierre más alto (ignora picos de un momento).'], ['dot', PC.loClose, '<b>Mín cierre</b>: cierre más bajo.']);
    if (this.cfg.lOpen) rows.push(['dot', PC.hiOpen, '<b>Máx apertura</b>.'], ['dot', PC.loOpen, '<b>Mín apertura</b>.']);
    if (this.cfg.lTrend) rows.push(['dash', PC.trend, '<b>Tendencia</b>: recta que mejor se ajusta a los cierres, prolongada al futuro.']);
    if (this.cfg.lAdvice) rows.push(
      ['solid', PC.entry, '<b>ENTRADA</b>: precio de compra si el consejo es COMPRAR (flecha azul «C» en el pasado).'],
      ['solid', PC.tp, '<b>OBJETIVO</b>: vender con ganancia aquí (mediana del pronóstico).'],
      ['dash', PC.tp2, '<b>Objetivo 2</b>: zona alta, ganancia mayor y menos probable.'],
      ['solid', PC.stop, '<b>STOP</b>: si el precio llega aquí, salir para limitar la pérdida.'],
      ['solid', PC.sellAbove, '<b>SALIDA / VENDER</b>: si el consejo es vender (flecha naranja «V»). Con ESPERAR: «salir si sube a».'],
      ['dash', PC.rebuy, '<b>Recompra</b>: precio al que se espera poder volver a comprar más barato.']);
    return `<b>Cómo leer el pronóstico</b>${legendRows(rows)}
      <p><b>Consejo</b>: COMPRAR si al menos 6 de cada 10 casos parecidos subieron y la mediana sube más de un 0,15 %; VENDER si al menos 6 de cada 10 bajaron; si no, ESPERAR. «Compras aconsejadas» dice cómo habrían salido en los periodos pasados (saliendo en el objetivo, en el stop o al final). ⚠ avisa si el pronóstico no ha demostrado acertar con esta moneda y periodo.</p>
      <p>Método: se buscan en el historial (hasta 40.000 velas) las 25 situaciones más parecidas a la actual y se mira qué pasó después. Los periodos pasados se calculan solo con datos anteriores a ellos.</p>
      <p class="muted">Experimental y educativo. No es asesoramiento financiero.</p>`;
  }
}

// ---------- paneles: valores por defecto, cambio de tipo y vínculo ----------
const BASE = { type: 'candles', ema: false, rsi: false, orb: false, lines: 'hover' };
const KIND_DEFAULTS = {
  history: { kind: 'history', range: '1M', interval: 'auto' },
  live: { kind: 'live', interval: '1m', window: '4h' },
};
const PANEL_DEFAULTS = {
  'hist-A': { ...BASE, ...KIND_DEFAULTS.history, coin: 'BTC', ema: true },
  'live-A': { ...BASE, ...KIND_DEFAULTS.live, coin: 'BTC', orb: true },
  pred: { kind: 'pred', coin: 'BTC', horizon: '1h', chart: 'candles', show: 8, lHiLo: false, lClose: false, lOpen: false, lTrend: true, lAdvice: true, extra: ['15m', '4h'] },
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
