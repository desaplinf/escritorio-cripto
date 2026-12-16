# Escritorio Cripto (web + Android) · 100 % gratuito

Escritorio de estudio para las 30 criptomonedas con mayor capitalización (se excluyen
monedas estables como USDT/USDC y versiones "envueltas" como WBTC, porque su precio
solo copia al dólar o a otra moneda).

> ⚠️ Herramienta educativa. No es asesoramiento financiero. Ninguna estrategia
> garantiza beneficios y en cripto se puede perder todo lo invertido.

## Qué hace ya (MVP)

| Panel | Contenido |
|---|---|
| Arriba izquierda | Histórico de la moneda principal en el periodo elegido (1 día … todo, o fechas a medida) |
| Arriba centro | Moneda principal **en directo** (WebSocket; velas de 1s a 15m) con **periodo de estudio** de 30 min a 24 h hacia atrás |
| Arriba derecha | **Pronóstico** experimental de 15 min a 1 mes (realidad en velas o línea, líneas de máx/mín, cierres, aperturas y tendencia), con las predicciones pasadas frente a lo que pasó de verdad |
| Abajo (3 paneles) | Tres monedas distintas, en directo por defecto (cada uno se puede pasar a histórico en ⚙) |

Cada panel tiene un botón **i** que explica qué significa cada color y línea.

**Disposición**: arrastra el asa ⠿ de un panel y suéltalo sobre otro para intercambiarlos;
arrastra las rayitas entre paneles para cambiar su tamaño; ⤢ amplía un panel a toda la
pantalla (Esc para volver). Se guarda en el dispositivo; «↺ Disposición» la restablece.

En cada panel: selector de moneda (top 30), periodo / tamaño de vela y, en ⚙, **velas o
línea**, EMA 20/50, RSI 14, estrategia ORB y tipo de panel (en vivo / histórico). Al
**pinchar una vela** sale una ficha con apertura, máximo, mínimo, cierre, variación,
amplitud, volumen y tendencia. El 🔗 vincula la moneda de los dos paneles grandes.

En los paneles en vivo, las **líneas de máximo/mínimo y de la estrategia ORB** (con sus
textos) solo aparecen **al pasar el puntero por el gráfico** (en el móvil, al mantener el
dedo), y solo si la casilla **Niveles** está marcada. La cabecera muestra siempre el
máximo y mínimo del periodo de estudio.

## Pronóstico por situaciones parecidas (experimental)

1. Se carga el historial de la moneda (hasta 40.000 velas; vela de 1m a 1d según el periodo).
2. Se toma la forma de las últimas velas (24–60) y se buscan las **25 situaciones más parecidas**
   del historial (forma normalizada por volatilidad, sin solaparse).
3. Lo que pasó después, ajustado a la volatilidad actual, da la **mediana** (violeta) y la
   **zona probable** (percentiles 20–80: rosa arriba, verde agua abajo). Cada línea tiene su color (ver «i»).
4. **Varios periodos a la vez**: el periodo principal (15 min … 1 mes) y los que se marquen en
   ⚙ → «Predecir también», cada uno con su color y una tabla resumen.
5. **Consejos** (educativos): COMPRAR si ≥ 60 % de los casos subieron y la mediana sube > 0,15 %
   (entrada, objetivo, objetivo 2 y stop en el gráfico); VENDER / NO COMPRAR si ≥ 60 % bajaron
   (salida, recompra y límite); si no, ESPERAR con «entrar si baja a» y «salir si sube a».
6. Para medir el acierto, los últimos 60 periodos se pronostican **solo con datos anteriores**;
   también se simula cómo habrían salido las compras aconsejadas (objetivo, stop o final).
   ⚠ avisa cuando el modelo no ha demostrado ventaja para esa moneda y periodo.
7. Las predicciones hechas con la app abierta se guardan en el dispositivo y cuentan como «en vivo».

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
