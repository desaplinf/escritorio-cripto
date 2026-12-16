// Pronóstico por "situaciones parecidas" (análogos, k vecinos más cercanos).
//
// Idea: se toma la forma de las últimas W velas de la moneda y se buscan en TODO su
// historial cargado los K momentos cuya forma (normalizada por volatilidad) más se
// parece. Lo que pasó después en esos K casos se reescala a la volatilidad actual y se
// combina: la mediana es el pronóstico y los percentiles 20–80 dan el rango probable.
// Es EXPERIMENTAL y EDUCATIVO: el pasado no garantiza el futuro.

const pct = (sorted, p) => {
  if (!sorted.length) return 0;
  const x = (sorted.length - 1) * p, i = Math.floor(x), f = x - i;
  return sorted[i] + (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]) * f;
};

/** Prepara el historial: retornos logarítmicos y sumas acumuladas para volatilidades rápidas. */
export function prepare(closes) {
  const n = closes.length;
  const lc = new Float64Array(n), s1 = new Float64Array(n), s2 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    lc[i] = Math.log(closes[i]);
    const r = i ? lc[i] - lc[i - 1] : 0;
    s1[i] = (i ? s1[i - 1] : 0) + r;
    s2[i] = (i ? s2[i - 1] : 0) + r * r;
  }
  return { n, lc, s1, s2 };
}

// desviación típica de los retornos de las velas (i-W, i]
function vol(P, i, W) {
  const a = P.s1[i] - P.s1[i - W], b = P.s2[i] - P.s2[i - W];
  return Math.sqrt(Math.max(b / W - (a / W) ** 2, 1e-12));
}

/**
 * Pronostica `steps` velas tras la vela `endIdx` usando solo datos hasta `endIdx`
 * (así sirve también para evaluar hacia atrás sin hacer trampa).
 * Devuelve retornos acumulados (en tanto por uno) para s = 0..steps.
 */
export function analogForecast(P, endIdx, steps, { W = 36, K = 25 } = {}) {
  const { lc } = P;
  if (endIdx < W * 3 + steps) return null;
  const sq = vol(P, endIdx, W);
  const q = new Float64Array(W);
  for (let k = 0; k < W; k++) q[k] = (lc[endIdx - W + k] - lc[endIdx]) / sq;

  const last = endIdx - steps; // el futuro del candidato tiene que ser conocido en endIdx
  const cand = [];
  for (let i = W; i <= last; i++) {
    const si = vol(P, i, W);
    let d = 0;
    for (let k = 0; k < W; k++) {
      const z = (lc[i - W + k] - lc[i]) / si - q[k];
      d += z * z;
    }
    const lv = Math.log(sq / si);
    cand.push([d / W + lv * lv, i, si]);
  }
  cand.sort((a, b) => a[0] - b[0]);

  // los K mejores sin solaparse (evita contar varias veces el mismo episodio)
  const picked = [];
  for (const c of cand) {
    if (picked.every((p) => Math.abs(p[1] - c[1]) >= W)) picked.push(c);
    if (picked.length >= K) break;
  }
  if (picked.length < 5) return null;

  const paths = picked.map(([, i, si]) => {
    const scale = Math.min(3, Math.max(1 / 3, sq / si));
    const out = new Float64Array(steps + 1);
    for (let s = 1; s <= steps; s++) out[s] = (lc[i + s] - lc[i]) * scale;
    return out;
  });
  const med = [], lo = [], hi = [];
  for (let s = 0; s <= steps; s++) {
    const col = paths.map((p) => p[s]).sort((a, b) => a - b);
    med.push(Math.expm1(pct(col, 0.5))); lo.push(Math.expm1(pct(col, 0.2))); hi.push(Math.expm1(pct(col, 0.8)));
  }
  const ups = paths.filter((p) => p[steps] > 0).length;
  return { med, lo, hi, probUp: ups / paths.length, n: paths.length, similarity: picked.map((p) => p[0]) };
}

/** Compara una predicción con lo que pasó. */
export function score(pred, p0, actualEnd) {
  const real = actualEnd / p0 - 1;
  const m = pred.med.at(-1);
  return {
    real,
    hit: Math.sign(real) === Math.sign(m) || (Math.abs(real) < 1e-9 && Math.abs(m) < 1e-9),
    err: Math.abs(real - m),
    naiveErr: Math.abs(real), // error de decir "se queda igual"
    inBand: real >= pred.lo.at(-1) && real <= pred.hi.at(-1),
  };
}

/**
 * Consejo a partir de un pronóstico (EDUCATIVO, no es asesoramiento financiero).
 *  - buy: probabilidad de subida >= 60 % y mediana >= +0,15 % (para cubrir comisiones).
 *  - sell: probabilidad de subida <= 40 % y mediana <= -0,15 %.
 *  - wait: en otro caso; se dan los límites de la zona probable para entrar o salir.
 * Precios: entry/exit (ahora), tp (objetivo = mediana), tp2 (zona alta), stop (por debajo de la zona baja).
 */
export function advise(f, p0) {
  const m = f.med.at(-1), lo = f.lo.at(-1), hi = f.hi.at(-1);
  const buf = Math.max((hi - lo) * 0.25, 0.001);
  if (f.probUp >= 0.6 && m >= 0.0015) {
    const a = { action: 'buy', entry: p0, tp: p0 * (1 + m), tp2: p0 * (1 + Math.max(hi, m)), stop: p0 * (1 + Math.min(lo, -buf) - buf) };
    a.rr = (a.tp - a.entry) / (a.entry - a.stop);
    if (a.rr >= 0.5) return a;
  }
  if (f.probUp <= 0.4 && m <= -0.0015) {
    const a = { action: 'sell', exit: p0, rebuy: p0 * (1 + m), stop: p0 * (1 + Math.max(hi, buf) + buf) };
    a.rr = (a.exit - a.rebuy) / (a.stop - a.exit);
    if (a.rr >= 0.5) return a;
  }
  return { action: 'wait', buyBelow: p0 * (1 + Math.min(lo, -buf)), sellAbove: p0 * (1 + Math.max(hi, buf)) };
}

/**
 * Simula un consejo pasado con las velas del periodo (de la primera a la última).
 * Compra: sale en el stop o en el objetivo si se tocan (lo que ocurra antes); si no, al final.
 * Venta: acierta si el precio acabó más bajo (se evitó esa bajada).
 */
export function simulateAdvice(a, p0, bars) {
  if (a.action === 'buy') {
    for (const c of bars) {
      if (c.low <= a.stop) return { ret: a.stop / p0 - 1, how: 'stop' };
      if (c.high >= a.tp) return { ret: a.tp / p0 - 1, how: 'objetivo' };
    }
    return { ret: bars.at(-1).close / p0 - 1, how: 'final' };
  }
  if (a.action === 'sell') return { ret: p0 / bars.at(-1).close - 1, how: 'final' };
  return null;
}
