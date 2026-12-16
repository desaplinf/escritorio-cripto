// Capa de datos 100% gratuita y sin claves:
//  - CoinGecko (API pública) para el ranking por capitalización.
//  - Binance (endpoints públicos de datos de mercado) para velas e info en tiempo real.

const REST_BASES = ['https://data-api.binance.vision', 'https://api.binance.com'];
const WS_BASES = ['wss://data-stream.binance.vision', 'wss://stream.binance.com:9443'];

// Monedas estables y "envoltorios" (wrapped/staked) que no tiene sentido estudiar:
// su precio replica al dólar u otra moneda.
const EXCLUDE = new Set([
  'usdt', 'usdc', 'dai', 'fdusd', 'usde', 'usds', 'tusd', 'pyusd', 'usdd', 'busd', 'susde', 'usd1',
  'rlusd', 'usdtb', 'bsc-usd', 'buidl', 'usdf', 'usdg', 'usd0', 'gusd', 'frax', 'lusd', 'eurc', 'eurt',
  'xaut', 'paxg', 'steth', 'wsteth', 'wbtc', 'weth', 'weeth', 'cbbtc', 'wbeth', 'jitosol', 'bnsol',
  'reth', 'meth', 'ezeth', 'rseth', 'lbtc', 'solvbtc', 'tbtc', 'cbeth', 'clbtc', 'bbsol', 'msol',
  'figr_heloc', 'bfusd', 'syrupusdc', 'ousg', 'usyc', 'usdai', 'stusds',
]);

// Lista de respaldo si CoinGecko no responde (orden aproximado por capitalización).
const FALLBACK = ['BTC', 'ETH', 'XRP', 'BNB', 'SOL', 'TRX', 'DOGE', 'ADA', 'HYPE', 'LINK', 'BCH', 'XLM',
  'SUI', 'AVAX', 'HBAR', 'LTC', 'TON', 'SHIB', 'DOT', 'UNI', 'XMR', 'AAVE', 'PEPE', 'ENA', 'NEAR',
  'APT', 'ETC', 'ONDO', 'ICP', 'TAO', 'POL', 'ARB', 'ATOM', 'FIL', 'WLD'];

let restBase = REST_BASES[0];

async function binance(path) {
  let lastErr;
  for (const base of [restBase, ...REST_BASES.filter((b) => b !== restBase)]) {
    try {
      const r = await fetch(base + path);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      restBase = base;
      return await r.json();
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

/** Devuelve las 30 monedas con más capitalización que cotizan contra USDT en Binance. */
export async function loadTopCoins(n = 30) {
  const cacheKey = 'top-coins-v1';
  const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
  if (cached && Date.now() - cached.t < 6 * 3600e3) return cached.coins;

  let tradable;
  try {
    const prices = await binance('/api/v3/ticker/price');
    tradable = new Set(prices.map((p) => p.symbol));
  } catch { tradable = null; }

  let coins = [];
  try {
    const r = await fetch('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=80&page=1');
    if (!r.ok) throw new Error('coingecko');
    const list = await r.json();
    for (const c of list) {
      const sym = c.symbol.toUpperCase();
      if (EXCLUDE.has(c.symbol.toLowerCase()) || EXCLUDE.has(c.id)) continue;
      if (tradable && !tradable.has(sym + 'USDT')) continue;
      if (coins.some((x) => x.symbol === sym)) continue;
      coins.push({ symbol: sym, name: c.name, rank: c.market_cap_rank, cap: c.market_cap, image: c.image });
      if (coins.length >= n) break;
    }
  } catch {
    coins = [];
  }
  if (coins.length < 10) {
    coins = FALLBACK.filter((s) => !tradable || tradable.has(s + 'USDT')).slice(0, n)
      .map((s, i) => ({ symbol: s, name: s, rank: i + 1 }));
    return coins; // no se cachea el respaldo
  }
  localStorage.setItem(cacheKey, JSON.stringify({ t: Date.now(), coins }));
  return coins;
}

const parseKline = (k) => ({
  t: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5], closeT: k[6],
});

/** Velas históricas. Pagina hacia delante si el rango pide más de 1000 velas (máx. `max`). */
export async function fetchKlines(symbol, interval, { start, end, limit = 1000, max = 3000 } = {}) {
  const out = [];
  let from = start;
  while (true) {
    let q = `/api/v3/klines?symbol=${symbol}USDT&interval=${interval}&limit=${Math.min(limit, 1000)}`;
    if (from) q += `&startTime=${from}`;
    if (end) q += `&endTime=${end}`;
    const rows = (await binance(q)).map(parseKline);
    out.push(...rows);
    if (!start || rows.length < 1000 || out.length >= max) break;
    from = rows[rows.length - 1].t + 1;
  }
  return out;
}

/**
 * Suscripción en tiempo real (vela en curso + ticker 24h).
 * onKline(candle, isClosed), onTicker({last, changePct, high, low, volume}).
 * Devuelve una función para cerrar la conexión.
 */
export function subscribeLive(symbol, interval, { onKline, onTicker, onStatus }) {
  const s = symbol.toLowerCase() + 'usdt';
  let ws, closed = false, attempt = 0, timer;
  const connect = () => {
    const base = WS_BASES[attempt % WS_BASES.length];
    ws = new WebSocket(`${base}/stream?streams=${s}@kline_${interval}/${s}@miniTicker`);
    ws.onopen = () => { onStatus?.('live'); };
    ws.onmessage = (ev) => {
      const { stream, data } = JSON.parse(ev.data);
      if (stream.includes('@kline')) {
        const k = data.k;
        onKline?.({ t: k.t, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v, closeT: k.T }, k.x);
      } else if (stream.includes('miniTicker')) {
        const o = +data.o, c = +data.c;
        onTicker?.({ last: c, changePct: ((c - o) / o) * 100, high: +data.h, low: +data.l, volume: +data.q });
      }
    };
    ws.onclose = () => {
      if (closed) return;
      onStatus?.('reconnecting');
      attempt++;
      timer = setTimeout(connect, Math.min(1000 * attempt, 10000));
    };
    ws.onerror = () => ws.close();
  };
  connect();
  return () => { closed = true; clearTimeout(timer); ws?.close(); };
}

export const INTERVAL_MS = {
  '1s': 1e3, '1m': 60e3, '3m': 180e3, '5m': 300e3, '15m': 900e3, '30m': 1800e3, '1h': 3600e3,
  '2h': 7200e3, '4h': 14400e3, '6h': 21600e3, '12h': 43200e3, '1d': 86400e3, '3d': 259200e3,
  '1w': 604800e3, '1M': 2592000e3,
};

/** Elige el intervalo más fino que no supere ~`maxBars` velas para el rango dado. */
export function autoInterval(rangeMs, maxBars = 1000) {
  const order = ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d', '3d', '1w', '1M'];
  return order.find((i) => rangeMs / INTERVAL_MS[i] <= maxBars) || '1M';
}
