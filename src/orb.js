// Estrategia "Opening Range Breakout" (ORB) sobre la apertura de Wall Street.
//
// Idea: la bolsa de EEUU abre a las 9:30 (hora de Nueva York). La primera hora
// concentra mucho volumen también en cripto. Se marca el MÁXIMO y el MÍNIMO de
// esa primera hora (el "rango de apertura"):
//   - Cierre de vela de 5 min por ENCIMA del máximo  -> posible ENTRADA (compra).
//   - Stop (salida por protección): punto medio del rango.
//   - Objetivo 1 = entrada + 1 x riesgo, Objetivo 2 = entrada + 2 x riesgo.
//   - Cierre por DEBAJO del mínimo -> ruptura bajista: no comprar / salir.
//   - Si no se alcanza nada, se cierra al final de la sesión (16:00 NY).
// Es una herramienta EDUCATIVA. No es asesoramiento financiero.

import { fetchKlines } from './data.js';

const NY = 'America/New_York';

function nyParts(date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: NY, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(date).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, wd: p.weekday };
}

/** Convierte una hora "de pared" de Nueva York a timestamp UTC (ms). Maneja horario de verano. */
export function nyToUtc(y, m, d, h, mi) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const p = nyParts(new Date(guess));
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
  return guess + (guess - asUtc);
}

/** Última sesión de EEUU (lunes a viernes) cuya apertura ya ha ocurrido. */
export function currentSession(now = new Date(), rangeMinutes = 60) {
  let probe = new Date(now);
  for (let i = 0; i < 8; i++) {
    const p = nyParts(probe);
    const open = nyToUtc(p.y, p.m, p.d, 9, 30);
    const weekend = p.wd === 'Sat' || p.wd === 'Sun';
    if (!weekend && open <= now.getTime()) {
      return {
        open,
        rangeEnd: open + rangeMinutes * 60e3,
        close: nyToUtc(p.y, p.m, p.d, 16, 0),
        isToday: i === 0,
        label: `${String(p.d).padStart(2, '0')}/${String(p.m).padStart(2, '0')}/${p.y}`,
      };
    }
    probe = new Date(probe.getTime() - 86400e3);
    // ir al final del día anterior en NY
    const q = nyParts(probe);
    probe = new Date(nyToUtc(q.y, q.m, q.d, 23, 59));
  }
  return null;
}

/**
 * Calcula niveles y estado de la estrategia para un símbolo.
 * Devuelve { session, levels, status, events } o null si no hay datos.
 */
export async function computeORB(symbol, { rangeMinutes = 60, now = new Date() } = {}) {
  const session = currentSession(now, rangeMinutes);
  if (!session) return null;
  const candles = await fetchKlines(symbol, '5m', { start: session.open, end: Math.min(session.close, now.getTime()), limit: 1000 });
  const inRange = candles.filter((c) => c.t < session.rangeEnd);
  const nowMs = now.getTime();
  const nyNow = nyParts(now);
  const weekend = nyNow.wd === 'Sat' || nyNow.wd === 'Sun';

  if (nowMs < session.rangeEnd || inRange.length === 0) {
    const mins = Math.max(0, Math.ceil((session.rangeEnd - nowMs) / 60e3));
    const partial = inRange.length ? {
      high: Math.max(...inRange.map((c) => c.high)), low: Math.min(...inRange.map((c) => c.low)),
    } : null;
    return {
      session, levels: partial ? { orHigh: partial.high, orLow: partial.low } : null,
      status: { code: 'forming', text: `Formando el rango de apertura (faltan ${mins} min). Aún no hay señal.` },
      events: [],
    };
  }

  const orHigh = Math.max(...inRange.map((c) => c.high));
  const orLow = Math.min(...inRange.map((c) => c.low));
  const mid = (orHigh + orLow) / 2;
  const levels = { orHigh, orLow, mid };

  const after = candles.filter((c) => c.t >= session.rangeEnd);
  const events = [];
  let state = 'waiting', entry = null, stop = null, t1 = null, t2 = null;

  for (const c of after) {
    const closeTime = c.t + 5 * 60e3;
    if (closeTime > nowMs) break; // vela aún abierta
    if (state === 'waiting') {
      if (c.close > orHigh) {
        state = 'long'; entry = c.close; stop = mid;
        const risk = entry - stop;
        t1 = entry + risk; t2 = entry + 2 * risk;
        events.push({ t: closeTime, type: 'entry', price: entry, text: 'Entrada (ruptura alcista)' });
      } else if (c.close < orLow) {
        state = 'bearish';
        events.push({ t: closeTime, type: 'bear', price: c.close, text: 'Ruptura bajista: no comprar' });
        break;
      }
    } else if (state === 'long' || state === 't1') {
      if (c.low <= (state === 't1' ? entry : stop)) {
        events.push({ t: closeTime, type: 'stop', price: state === 't1' ? entry : stop, text: state === 't1' ? 'Salida en entrada (tras objetivo 1)' : 'Stop: salir' });
        state = state === 't1' ? 'done_t1' : 'stopped';
        break;
      }
      if (state === 'long' && c.high >= t1) {
        state = 't1';
        events.push({ t: closeTime, type: 't1', price: t1, text: 'Objetivo 1 alcanzado (vender parte)' });
      }
      if (state === 't1' && c.high >= t2) {
        state = 'done_t2';
        events.push({ t: closeTime, type: 't2', price: t2, text: 'Objetivo 2 alcanzado: salir' });
        break;
      }
    }
  }
  Object.assign(levels, { entry, stop, t1, t2 });

  const fmt = (v) => (v == null ? '-' : v.toLocaleString('es-ES', { maximumFractionDigits: v < 1 ? 6 : 2 }));
  const sessionOver = nowMs > session.close;
  const texts = {
    waiting: sessionOver ? 'Sesión terminada sin ruptura: no hubo señal.' : `Esperando ruptura. COMPRA si una vela de 5 min cierra por encima de ${fmt(orHigh)}. Evitar si cierra por debajo de ${fmt(orLow)}.`,
    long: `EN POSICIÓN (educativo). Entrada ${fmt(entry)} · Stop ${fmt(stop)} · Obj.1 ${fmt(t1)} · Obj.2 ${fmt(t2)}${sessionOver ? ' · Sesión cerrada: salir.' : ''}`,
    t1: `Objetivo 1 conseguido. Subir stop a la entrada (${fmt(entry)}). Obj.2 ${fmt(t2)}${sessionOver ? ' · Sesión cerrada: salir.' : ''}`,
    done_t1: 'Operación cerrada: objetivo 1 y salida en la entrada.',
    done_t2: 'Operación cerrada en objetivo 2.',
    stopped: 'Operación cerrada por stop (pérdida limitada).',
    bearish: `Ruptura bajista (cierre bajo ${fmt(orLow)}): la estrategia indica NO comprar hoy.`,
  };
  let text = texts[state];
  if (weekend) text = `Bolsa de EEUU cerrada (fin de semana). Mostrando la sesión del ${session.label}. ` + text;
  else if (!session.isToday) text = `Sesión del ${session.label}. ` + text;
  return { session, levels, status: { code: state, text }, events };
}
