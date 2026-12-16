// Indicadores técnicos clásicos (cálculo local, sin servicios externos).

export function ema(values, period) {
  const k = 2 / (period + 1);
  const out = new Array(values.length).fill(null);
  let prev = null;
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) continue;
    if (prev === null) {
      prev = values.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0) / period;
    } else {
      prev = values[i] * k + prev * (1 - k);
    }
    out[i] = prev;
  }
  return out;
}

export function rsi(values, period = 14) {
  const out = new Array(values.length).fill(null);
  let gain = 0, loss = 0;
  for (let i = 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    const g = Math.max(d, 0), l = Math.max(-d, 0);
    if (i <= period) {
      gain += g; loss += l;
      if (i === period) { gain /= period; loss /= period; out[i] = 100 - 100 / (1 + gain / (loss || 1e-12)); }
    } else {
      gain = (gain * (period - 1) + g) / period;
      loss = (loss * (period - 1) + l) / period;
      out[i] = 100 - 100 / (1 + gain / (loss || 1e-12));
    }
  }
  return out;
}

export function macd(values, fast = 12, slow = 26, signal = 9) {
  const f = ema(values, fast), s = ema(values, slow);
  const line = values.map((_, i) => (f[i] !== null && s[i] !== null ? f[i] - s[i] : null));
  const firstIdx = line.findIndex((v) => v !== null);
  const sig = new Array(values.length).fill(null);
  if (firstIdx >= 0) {
    const e = ema(line.slice(firstIdx), signal);
    e.forEach((v, j) => { sig[firstIdx + j] = v; });
  }
  return { line, signal: sig, hist: line.map((v, i) => (v !== null && sig[i] !== null ? v - sig[i] : null)) };
}

/** Resumen de tendencia para el periodo de una vela concreta. */
export function describeTrend(candles, i, ema20, ema50, rsiArr) {
  const c = candles[i];
  const parts = [];
  parts.push(c.close >= c.open ? 'Vela alcista' : 'Vela bajista');
  if (ema20?.[i] && ema50?.[i]) {
    parts.push(ema20[i] > ema50[i] ? 'Tendencia alcista (EMA20 > EMA50)' : 'Tendencia bajista (EMA20 < EMA50)');
  }
  if (i >= 5) {
    const ch = ((c.close - candles[i - 5].close) / candles[i - 5].close) * 100;
    parts.push(`Últimas 5 velas: ${ch >= 0 ? '+' : ''}${ch.toFixed(2)} %`);
  }
  if (rsiArr?.[i] != null) {
    const r = rsiArr[i];
    parts.push(`RSI ${r.toFixed(0)}${r > 70 ? ' (sobrecompra)' : r < 30 ? ' (sobreventa)' : ''}`);
  }
  return parts;
}
