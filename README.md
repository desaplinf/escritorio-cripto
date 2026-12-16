# Escritorio Cripto (web + Android) · 100 % gratuito

Escritorio de estudio para las 30 criptomonedas con mayor capitalización (se excluyen
monedas estables como USDT/USDC y versiones "envueltas" como WBTC, porque su precio
solo copia al dólar o a otra moneda).

> ⚠️ Herramienta educativa. No es asesoramiento financiero. Ninguna estrategia
> garantiza beneficios y en cripto se puede perder todo lo invertido.

## Qué hace ya (MVP)

| Panel | Contenido |
|---|---|
| Arriba izquierda | Histórico de la moneda A en el periodo elegido (1 día … todo, o fechas a medida) |
| Arriba derecha | Moneda A **en directo** (WebSocket, se actualiza al instante; velas de 1s a 15m) |
| Abajo izquierda / derecha | Lo mismo para una moneda B, para comparar |

En cada panel: selector de moneda (top 30), periodo / tamaño de vela, **velas o línea**,
**líneas de máximo y mínimo** del periodo, EMA 20/50, RSI 14 y, al **pinchar una vela**,
una ficha con apertura, máximo, mínimo, cierre, variación, amplitud, volumen y tendencia.
El 🔗 vincula la moneda del histórico con la del directo de su fila.

En los paneles en directo, el botón **ORB** dibuja la estrategia de la primera hora de
Wall Street (ver abajo) con aviso en pantalla y notificación del navegador (🔔).

## Pila tecnológica (todo gratis, sin claves)

- **Vite + JavaScript**: una sola base de código para web y APK.
- **TradingView Lightweight Charts** (código abierto, Apache 2.0) para los gráficos.
- **Binance API pública** (`data-api.binance.vision`): velas históricas y WebSocket en tiempo real.
- **CoinGecko API pública**: ranking por capitalización (se guarda 6 h en el dispositivo).
- **Capacitor**: empaqueta la web como APK de Android.
- **GitHub Actions**: compila el APK y publica la web (GitHub Pages) sin coste.

## Cómo usarlo

```bash
npm install
npm run dev        # abre http://localhost:5173 (también desde el móvil en la misma wifi)
npm run build      # genera la web en dist/
```

**APK**: al subir el código a GitHub, el flujo `Android APK` genera `app-debug.apk`
(Actions → última ejecución → Artifacts). En local necesitas Android Studio:
`npx cap add android && npm run android:sync && npm run android:open`.

**Web**: el flujo `Web (GitHub Pages)` la publica si el repositorio es público. Con
repositorio privado, Vercel, Netlify o Cloudflare Pages la publican gratis
(comando de build `npm run build`, carpeta `dist`).

## Estrategia ORB (Opening Range Breakout) de la apertura de EEUU

1. Wall Street abre a las **9:30 de Nueva York** (15:30 en España; 14:30 UTC en invierno).
2. Se mide el **máximo y mínimo de la primera hora** (9:30–10:30 NY): el *rango de apertura*.
3. **Entrada (compra)**: cuando una vela de 5 min **cierra por encima del máximo** del rango.
4. **Stop (salida para limitar pérdida)**: punto medio del rango.
5. **Objetivo 1** = entrada + 1× riesgo (vender parte y subir el stop a la entrada);
   **objetivo 2** = entrada + 2× riesgo.
6. Si una vela de 5 min **cierra por debajo del mínimo**: ruptura bajista → no comprar ese día.
7. Si no se toca nada, se cierra al final de la sesión (16:00 NY).
8. Filtro extra: se indica si la tendencia de 1 h (EMA50 vs EMA200) va a favor o en contra.

Limitaciones: es una estrategia pensada para acciones; en cripto funciona peor en días
sin noticias, en fines de semana (bolsa cerrada) y en festivos de EEUU (no se detectan aún).

## Hoja de ruta sugerida

- [ ] Alertas de precio personalizadas y notificaciones nativas en Android (Capacitor Local Notifications).
- [ ] MACD, Bandas de Bollinger, VWAP y perfil de volumen.
- [ ] Lista de favoritos y orden por variación / volumen.
- [ ] **Backtest** de la estrategia ORB por moneda (% de aciertos, beneficio medio, peor racha).
- [ ] Sincronizar ejes de tiempo entre paneles y modo "comparar en %" (dos monedas en un gráfico).
- [ ] Dibujar líneas a mano (soportes / resistencias) y guardarlas.
- [ ] Índice de miedo y codicia, dominancia de BTC y calendario de eventos macro (IPC, Fed).
- [ ] Diario de operaciones simuladas (*paper trading*) para practicar sin dinero real.
