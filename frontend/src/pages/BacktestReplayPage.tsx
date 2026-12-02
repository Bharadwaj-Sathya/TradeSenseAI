/**
 * Backtest Replay Page — lightweight-charts v5
 *
 * Features:
 *  Candlestick series  · Volume histogram (sub-pane)
 *  EMA 9 / EMA 21 overlays  · RSI pane (bottom)
 *  Trade entry ▲/▼ markers  · Exit labels + P&L via createSeriesMarkers
 *  Selected trade: entry / exit price-lines (dashed)
 *  Click chart → highlight nearest trade
 *  Click trade row → scroll chart to that bar
 *  Crosshair hover → live OHLC + signal readout
 *  Keyboard ← → to step through trades
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  CrosshairMode,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type Time,
} from "lightweight-charts";
import {
  AlertTriangle, BarChart2, ChevronLeft, ChevronRight,
  Clock, Crosshair, Play, Pause, RotateCcw, RefreshCw, TrendingDown, TrendingUp, Zap,
} from "lucide-react";
import {
  fetchAvailableDates, runReplay,
  type BarDebugEntry, type ReplayCandle, type ReplayRequest, type ReplayResponse,
  type ReplaySignal, type ReplayTrade,
} from "../api/backtestReplay";
import { fetchStrategies, type StrategyResponse } from "../api/strategies";

// ─── Constants ────────────────────────────────────────────────────────────────

const UNDERLYINGS = ["NIFTY", "BANKNIFTY", "SENSEX"] as const;

const DAY_TAG_COLORS: Record<string, string> = {
  trend:   "#16C784",
  range:   "#4E8CF5",
  gap:     "#F5A623",
  expiry:  "#a78bfa",
  low_atr: "#EA3943",
  normal:  "#9499A5",
};

const EXIT_COLORS: Record<string, string> = {
  TARGET:          "#16C784",
  STOPLOSS:        "#EA3943",
  SIGNAL_REVERSAL: "#F5A623",
  TIMEOUT:         "#4E8CF5",
  EOD:             "#555C6E",
};
const EXIT_LABELS: Record<string, string> = {
  TARGET: "Target", STOPLOSS: "Stop Loss",
  SIGNAL_REVERSAL: "Signal Flip", TIMEOUT: "Timeout", EOD: "End of Day",
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(n: number | null | undefined, d = 2): string {
  if (n == null) return "—";
  return n.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
}
function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", {
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hour12: false, timeZone: "Asia/Kolkata",
  });
}
function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", {
    day: "2-digit", month: "short", year: "2-digit",
  });
}
function toTime(iso: string): Time {
  return Math.floor(new Date(iso).getTime() / 1000) as Time;
}

function calcEMA(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function calcRSI(closes: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let avgG = 0, avgL = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) avgG += d; else avgL -= d;
  }
  avgG /= period; avgL /= period;
  out[period] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
    avgG = (avgG * (period - 1) + g) / period;
    avgL = (avgL * (period - 1) + l) / period;
    out[i] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
  }
  return out;
}

// ─── Chart component ──────────────────────────────────────────────────────────

interface LWChartProps {
  candles: ReplayCandle[];
  signals: ReplaySignal[];
  trades: ReplayTrade[];
  selectedTradeId: number | null;
  onCandleHover: (c: ReplayCandle | null, s: ReplaySignal | null) => void;
  onTradeClick: (id: number) => void;
  scrollToTrade: ReplayTrade | null;
}

function LWChart({
  candles, signals, trades, selectedTradeId,
  onCandleHover, onTradeClick, scrollToTrade,
}: LWChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef     = useRef<IChartApi | null>(null);

  // Series refs (v5: ISeriesApi<"Candlestick"> etc.)
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volSeriesRef    = useRef<ISeriesApi<"Histogram">  | null>(null);
  const ema9SeriesRef   = useRef<ISeriesApi<"Line">       | null>(null);
  const ema21SeriesRef  = useRef<ISeriesApi<"Line">       | null>(null);
  const rsiSeriesRef    = useRef<ISeriesApi<"Line">       | null>(null);
  const rsiObRef        = useRef<ISeriesApi<"Line">       | null>(null);
  const rsiOsRef        = useRef<ISeriesApi<"Line">       | null>(null);

  // Markers plugin ref
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);

  // ── Create chart once ──────────────────────────────────────────────────────
  useEffect(() => {
    if (!containerRef.current) return;

    const chart = createChart(containerRef.current, {
      layout: {
        background: { color: "#13161C" },
        textColor:  "#9499A5",
        fontSize:   11,
        fontFamily: "'DM Sans', sans-serif",
      },
      grid: {
        vertLines: { color: "#1E222C", style: LineStyle.Dotted },
        horzLines: { color: "#1E222C", style: LineStyle.Dotted },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "#555C6E", width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#252A35" },
        horzLine: { color: "#555C6E", width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#252A35" },
      },
      rightPriceScale: {
        borderColor:  "#252A35",
        textColor:    "#9499A5",
        scaleMargins: { top: 0.08, bottom: 0.3 },
      },
      timeScale: {
        borderColor:    "#252A35",
        timeVisible:    true,
        secondsVisible: false,
        tickMarkFormatter: (time: number) =>
          new Date(time * 1000).toLocaleTimeString("en-IN", {
            hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata",
          }),
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true },
      handleScale:  { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
    });
    chartRef.current = chart;

    // ── v5: chart.addSeries(definition, options) ───────────────────────────

    // Candlestick
    const cs = chart.addSeries(CandlestickSeries, {
      upColor:        "#16C784",
      downColor:      "#EA3943",
      borderUpColor:  "#16C784",
      borderDownColor:"#EA3943",
      wickUpColor:    "#16C784",
      wickDownColor:  "#EA3943",
      priceScaleId:   "right",
    });
    candleSeriesRef.current = cs;

    // Volume (separate price scale)
    const vs = chart.addSeries(HistogramSeries, {
      priceScaleId: "vol",
      priceFormat:  { type: "volume" },
      color:        "#252A35",
    });
    vs.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    volSeriesRef.current = vs;

    // EMA 9
    const e9 = chart.addSeries(LineSeries, {
      color: "#FF7A1A", lineWidth: 1, priceScaleId: "right",
      lastValueVisible: false, priceLineVisible: false,
    });
    ema9SeriesRef.current = e9;

    // EMA 21
    const e21 = chart.addSeries(LineSeries, {
      color: "#4E8CF5", lineWidth: 1, priceScaleId: "right",
      lastValueVisible: false, priceLineVisible: false,
    });
    ema21SeriesRef.current = e21;

    // RSI
    const rsi = chart.addSeries(LineSeries, {
      color: "#a78bfa", lineWidth: 1, priceScaleId: "rsi",
      lastValueVisible: false, priceLineVisible: false,
    });
    rsi.priceScale().applyOptions({ scaleMargins: { top: 0.72, bottom: 0.02 }, borderColor: "#252A35" });
    rsiSeriesRef.current = rsi;

    // RSI OB/OS lines
    const rsiOB = chart.addSeries(LineSeries, {
      color: "rgba(234,57,67,0.3)", lineWidth: 1, lineStyle: LineStyle.Dashed,
      priceScaleId: "rsi", lastValueVisible: false, priceLineVisible: false,
    });
    rsiObRef.current = rsiOB;

    const rsiOS = chart.addSeries(LineSeries, {
      color: "rgba(22,199,132,0.3)", lineWidth: 1, lineStyle: LineStyle.Dashed,
      priceScaleId: "rsi", lastValueVisible: false, priceLineVisible: false,
    });
    rsiOsRef.current = rsiOS;

    // Markers plugin (v5: attach to candlestick series)
    markersRef.current = createSeriesMarkers(cs, []);

    // ResizeObserver
    const ro = new ResizeObserver(() => {
      if (containerRef.current)
        chart.applyOptions({ width: containerRef.current.clientWidth });
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = candleSeriesRef.current = volSeriesRef.current =
        ema9SeriesRef.current = ema21SeriesRef.current = rsiSeriesRef.current =
        rsiObRef.current = rsiOsRef.current = markersRef.current = null;
    };
  }, []);

  // ── Load candle + indicator data ──────────────────────────────────────────
  useEffect(() => {
    if (!candleSeriesRef.current || !candles.length) return;

    // Candles
    candleSeriesRef.current.setData(candles.map((c) => ({
      time: toTime(c.timestamp),
      open: c.open, high: c.high, low: c.low, close: c.close,
    })));

    // Volume
    volSeriesRef.current?.setData(candles.map((c) => ({
      time:  toTime(c.timestamp),
      value: c.volume,
      color: c.close >= c.open ? "rgba(22,199,132,0.4)" : "rgba(234,57,67,0.4)",
    })));

    const closes = candles.map((c) => c.close);

    // EMA 9
    const ema9v = calcEMA(closes, 9);
    ema9SeriesRef.current?.setData(
      candles.flatMap((c, i) => ema9v[i] != null
        ? [{ time: toTime(c.timestamp), value: ema9v[i]! }] : [])
    );

    // EMA 21
    const ema21v = calcEMA(closes, 21);
    ema21SeriesRef.current?.setData(
      candles.flatMap((c, i) => ema21v[i] != null
        ? [{ time: toTime(c.timestamp), value: ema21v[i]! }] : [])
    );

    // RSI
    const rsiV = calcRSI(closes, 14);
    const rsiData = candles.flatMap((c, i) => rsiV[i] != null
      ? [{ time: toTime(c.timestamp), value: rsiV[i]! }] : []);
    rsiSeriesRef.current?.setData(rsiData);

    if (rsiData.length >= 2) {
      const f = rsiData[0].time, l = rsiData[rsiData.length - 1].time;
      rsiObRef.current?.setData([{ time: f, value: 70 }, { time: l, value: 70 }]);
      rsiOsRef.current?.setData([{ time: f, value: 30 }, { time: l, value: 30 }]);
    }

    chartRef.current?.timeScale().fitContent();
  }, [candles]);

  // ── Trade markers (v5 createSeriesMarkers) ────────────────────────────────
  useEffect(() => {
    if (!markersRef.current || !candles.length) return;

    const markers = trades.flatMap((t) => {
      const isBull = t.signal_direction === "BULLISH";
      const pnlStr = `${t.pnl_points >= 0 ? "+" : ""}${t.pnl_points.toFixed(1)} pts`;
      const entryMarker = [
        {
          time:     toTime(t.entry_time),
          position: isBull ? "belowBar" as const : "aboveBar" as const,
          color:    isBull ? "#16C784" : "#EA3943",
          shape:    isBull ? "arrowUp" as const : "arrowDown" as const,
          text:     isBull ? "BUY" : "SELL",
          size:     1.5,
        },
      ];
      const exitMarker = t.exit_bar_index < candles.length ? [{
          time:     toTime(t.exit_time),
          position: isBull ? "aboveBar" as const : "belowBar" as const,
          color:    t.is_profit ? "#16C784" : "#EA3943",
          shape:    "circle" as const,
          text:     `${pnlStr} · ${EXIT_LABELS[t.exit_reason] ?? t.exit_reason}`,
          size:     1,
        }] : [];
      return [...entryMarker, ...exitMarker];
    });

    // Sort ascending (required)
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    markersRef.current.setMarkers(markers);
  }, [trades, candles]);

  // ── Selected trade: entry + exit price lines ──────────────────────────────
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series || selectedTradeId == null) return;
    const t = trades.find((x) => x.trade_id === selectedTradeId);
    if (!t) return;

    const entry = series.createPriceLine({
      price: t.entry_price,
      color: t.signal_direction === "BULLISH" ? "#16C784" : "#EA3943",
      lineWidth: 1, lineStyle: LineStyle.Dashed,
      axisLabelVisible: true,
      title: `Entry ${fmt(t.entry_price)}`,
    });
    const exit = series.createPriceLine({
      price: t.exit_price,
      color: t.is_profit ? "#16C784" : "#EA3943",
      lineWidth: 1, lineStyle: LineStyle.Dotted,
      axisLabelVisible: true,
      title: `Exit ${fmt(t.exit_price)} · ${EXIT_LABELS[t.exit_reason]}`,
    });

    return () => {
      try { series.removePriceLine(entry); } catch {}
      try { series.removePriceLine(exit);  } catch {}
    };
  }, [selectedTradeId, trades]);

  // ── Scroll to trade ───────────────────────────────────────────────────────
  useEffect(() => {
    if (!scrollToTrade || !chartRef.current || !candles.length) return;
    const offset = -(candles.length - scrollToTrade.entry_bar_index - 20);
    chartRef.current.timeScale().scrollToPosition(offset, true);
  }, [scrollToTrade, candles.length]);

  // ── Crosshair → OHLC readout ──────────────────────────────────────────────
  useEffect(() => {
    if (!chartRef.current || !candles.length) return;
    const handler = (param: any) => {
      if (!param.time) { onCandleHover(null, null); return; }
      const t = param.time as number;
      const idx = candles.findIndex(
        (c) => Math.floor(new Date(c.timestamp).getTime() / 1000) === t
      );
      onCandleHover(idx >= 0 ? candles[idx] : null, idx >= 0 ? (signals[idx] ?? null) : null);
    };
    chartRef.current.subscribeCrosshairMove(handler);
    return () => { chartRef.current?.unsubscribeCrosshairMove(handler); };
  }, [candles, signals, onCandleHover]);

  // ── Chart click → highlight nearest trade ────────────────────────────────
  useEffect(() => {
    if (!chartRef.current || !trades.length) return;
    const handler = (param: any) => {
      if (!param.time) return;
      const ct = param.time as number;
      let best: ReplayTrade | null = null;
      let bestDiff = Infinity;
      for (const t of trades) {
        const eT = Math.floor(new Date(t.entry_time).getTime() / 1000);
        const xT = Math.floor(new Date(t.exit_time).getTime() / 1000);
        if (ct >= eT && ct <= xT) {
          const d = Math.abs(ct - eT);
          if (d < bestDiff) { bestDiff = d; best = t; }
        }
      }
      if (best) onTradeClick(best.trade_id);
    };
    chartRef.current.subscribeClick(handler);
    return () => { chartRef.current?.unsubscribeClick(handler); };
  }, [candles, trades, onTradeClick]);

  return (
    <div ref={containerRef} className="lw-chart-container" style={{ width: "100%", height: 480 }} />
  );
}

// ─── Trade Row ────────────────────────────────────────────────────────────────

function TradeRow({ trade, index, selected, onClick }: {
  trade: ReplayTrade; index: number; selected: boolean; onClick: () => void;
}) {
  return (
    <tr className={`bt-trade-row ${selected ? "bt-trade-row-selected" : ""}`} onClick={onClick}>
      <td style={{ color: "var(--c-text3)", fontSize: 10 }}>#{index + 1}</td>
      <td>
        <span className="bt-signal-pill" style={{
          background: trade.signal_direction === "BULLISH" ? "rgba(22,199,132,0.12)" : "rgba(234,57,67,0.12)",
          color: trade.signal_direction === "BULLISH" ? "var(--c-green)" : "var(--c-red)",
        }}>
          {trade.signal_direction === "BULLISH" ? <TrendingUp size={9} /> : <TrendingDown size={9} />}
          {trade.signal_direction === "BULLISH" ? "BUY" : "SELL"}
        </span>
      </td>
      <td style={{ fontFamily: "monospace", fontSize: 11 }}>{fmtTime(trade.entry_time)}</td>
      <td style={{ fontFamily: "monospace", fontSize: 11 }}>{fmt(trade.entry_price)}</td>
      <td style={{ fontFamily: "monospace", fontSize: 11 }}>{fmt(trade.exit_price)}</td>
      <td>
        <span className="bt-exit-pill" style={{ color: EXIT_COLORS[trade.exit_reason] ?? "var(--c-text3)" }}>
          {EXIT_LABELS[trade.exit_reason] ?? trade.exit_reason}
        </span>
      </td>
      <td>
        <span style={{
          color: trade.is_profit ? "var(--c-green)" : "var(--c-red)",
          fontWeight: 700, fontFamily: "monospace", fontSize: 12,
        }}>
          {trade.pnl_points >= 0 ? "+" : ""}{fmt(trade.pnl_points)} pts
        </span>
      </td>
      <td style={{ color: "var(--c-text3)", fontSize: 10 }}>{trade.bars_held}</td>
    </tr>
  );
}

// ─── Stat box ─────────────────────────────────────────────────────────────────

function Stat({ label, value, positive }: { label: string; value: string; positive?: boolean }) {
  return (
    <div className="bt-stat">
      <span>{label}</span>
      <strong className={positive === true ? "positive" : positive === false ? "negative" : ""}>
        {value}
      </strong>
    </div>
  );
}

// ─── Equity curve (SVG mini-chart) ────────────────────────────────────────────

function EquityCurve({ trades }: { trades: ReplayTrade[] }) {
  const W = 820, H = 72;
  const PAD = { l: 44, r: 8, t: 6, b: 16 };
  let running = 0;
  const pts = trades.map((t) => { running += t.pnl_points; return running; });
  const minV = Math.min(0, ...pts), maxV = Math.max(0, ...pts);
  const range = maxV - minV || 1;
  const cW = W - PAD.l - PAD.r, cH = H - PAD.t - PAD.b;
  const py = (v: number) => PAD.t + cH - ((v - minV) / range) * cH;
  const zY = py(0);
  const mapped = pts.map((v, i) => ({
    x: PAD.l + (i / Math.max(pts.length - 1, 1)) * cW,
    y: py(v),
  }));
  let line = `M${mapped[0].x},${mapped[0].y}`;
  for (let i = 1; i < mapped.length; i++) line += ` L${mapped[i].x},${mapped[i].y}`;
  const area = `${line} L${mapped[mapped.length - 1].x},${zY} L${mapped[0].x},${zY} Z`;
  const color = running >= 0 ? "#16C784" : "#EA3943";

  return (
    <div className="bt-equity-wrap">
      <div className="bt-equity-title">Equity Curve</div>
      <svg viewBox={`0 0 ${W} ${H}`} className="bt-equity-svg" preserveAspectRatio="none">
        <defs>
          <linearGradient id="eqGrad" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%"   stopColor={color} stopOpacity="0.25" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        <line x1={PAD.l} y1={zY} x2={W - PAD.r} y2={zY}
          stroke="#252A35" strokeWidth={0.5} strokeDasharray="3 3" />
        <path d={area} fill="url(#eqGrad)" />
        <path d={line} fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" />
        <text x={PAD.l - 3} y={PAD.t + 4}  textAnchor="end" fontSize={8} fill="#555C6E">{fmt(maxV, 0)}</text>
        <text x={PAD.l - 3} y={zY + 3}      textAnchor="end" fontSize={8} fill="#555C6E">0</text>
        <text x={W - PAD.r}  y={py(running) - 3} textAnchor="end" fontSize={9} fill={color} fontWeight="600">
          {running >= 0 ? "+" : ""}{fmt(running)} pts
        </text>
      </svg>
    </div>
  );
}

// ─── Config panel ─────────────────────────────────────────────────────────────

interface ReplayConfig {
  underlying: (typeof UNDERLYINGS)[number];
  replayDate: string;
  targetPoints: string;
  slPoints: string;
  debug: boolean;
  ignoreWindows: boolean;
  strategyId: string;
}

function PlaybookCard({ selectedName }: { selectedName?: string }) {
  const rows: [string, string][] = selectedName ? [
    ["Signal", "3m EMA 9/21 trend with EMA 9 reclaim"],
    ["Extra rules", "Applied as optional entry filters"],
    ["Stop / target", "1 × ATR stop · 1.5R target"],
    ["Exit", "Signal reversal or 15 bars"],
  ] : [
    ["Signal TF",    "3m  ·  Bias TF: 15m"],
    ["Entry score",  "4 / 4 (all conditions)"],
    ["SL / target",  "1.2 × ATR · 1.5R target"],
    ["Max bars",     "15 × 3m · exit on signal flip"],
    ["Windows",      "09:45–11:30  ·  13:45–14:45 IST"],
    ["Daily stop",   "2 consecutive losses or −2R cumulative"],
  ];
  return (
    <div style={{
      background: "rgba(78,140,245,0.07)", border: "1px solid rgba(78,140,245,0.2)",
      borderRadius: 8, padding: "10px 12px", fontSize: 11,
    }}>
      <div style={{ fontWeight: 700, fontSize: 11, color: "#4E8CF5", marginBottom: 8, letterSpacing: "0.03em" }}>
        {selectedName ? `Strategy: ${selectedName}` : "Built-in: Trend-aligned VWAP Pullback + FVG Sweep"}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 10px", color: "var(--c-text2)" }}>
        {rows.map(([k, v]) => (
          <>
            <span key={k + "_k"} style={{ color: "var(--c-text3)", whiteSpace: "nowrap" }}>{k}</span>
            <span key={k + "_v"}>{v}</span>
          </>
        ))}
      </div>
      {!selectedName && <div style={{ marginTop: 10, fontSize: 10, color: "var(--c-text3)", lineHeight: 1.5 }}>
        Requires 15m trend bias, two confluence zones, a sweep/reversal, and RSI confirmation together.
      </div>}
    </div>
  );
}

function ConfigPanel({ onRun, loading, availableDates, datesLoading, strategies }: {
  onRun: (cfg: ReplayConfig) => void;
  loading: boolean;
  availableDates: string[];
  datesLoading: boolean;
  strategies: StrategyResponse[];
}) {
  const [cfg, setCfg] = useState<ReplayConfig>({
    underlying: "NIFTY", replayDate: "latest",
    targetPoints: "", slPoints: "",
    debug: false, ignoreWindows: false,
    strategyId: "auto",
  });
  const set = <K extends keyof ReplayConfig>(k: K, v: ReplayConfig[K]) =>
    setCfg((p) => ({ ...p, [k]: v }));
  const effectiveStrategyId = cfg.strategyId === "auto"
    ? (strategies.length ? String(strategies[0].id) : "builtin")
    : cfg.strategyId;
  const selectedStrategy = strategies.find((strategy) => String(strategy.id) === effectiveStrategyId);

  useEffect(() => { set("replayDate", "latest"); }, [cfg.underlying]);

  return (
    <form className="bt-config-panel" onSubmit={(e) => { e.preventDefault(); onRun({ ...cfg, strategyId: effectiveStrategyId }); }}>
      <div className="bt-config-title"><Zap size={13} /> Replay Settings</div>

      {/* Symbol */}
      <div className="bt-cf-field">
        <label>Symbol</label>
        <div className="bt-toggle-group">
          {UNDERLYINGS.map((u) => (
            <button key={u} type="button"
              className={`bt-toggle ${cfg.underlying === u ? "active" : ""}`}
              onClick={() => set("underlying", u)}>{u}</button>
          ))}
        </div>
      </div>

      {/* Date */}
      <div className="bt-cf-field">
        <label>Strategy rules</label>
        <select className="bt-cf-select" value={effectiveStrategyId} onChange={(e) => set("strategyId", e.target.value)}>
          <option value="builtin">Built-in playbook</option>
          {strategies.map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
        </select>
      </div>

      {/* Date */}
      <div className="bt-cf-field">
        <label>
          Date
          {datesLoading && <RefreshCw size={9} className="sd-spin" style={{ marginLeft: 4 }} />}
        </label>
        <select className="bt-cf-select" value={cfg.replayDate}
          onChange={(e) => set("replayDate", e.target.value)}>
          <option value="latest">Latest available</option>
          {availableDates.map((d) => (
            <option key={d} value={d}>{fmtDate(d + "T00:00:00")}</option>
          ))}
        </select>
      </div>

      {/* Optional SL/TP overrides */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <div className="bt-cf-field">
          <label>Target pts <span style={{ color: "var(--c-text3)", fontWeight: 400 }}>(overrides 1.5R)</span></label>
          <input className="bt-cf-input" type="number" placeholder="1.5R ATR"
            value={cfg.targetPoints} onChange={(e) => set("targetPoints", e.target.value)} />
        </div>
        <div className="bt-cf-field">
          <label>SL pts <span style={{ color: "var(--c-text3)", fontWeight: 400 }}>(overrides 1.2×ATR)</span></label>
          <input className="bt-cf-input" type="number" placeholder="1.2×ATR"
            value={cfg.slPoints} onChange={(e) => set("slPoints", e.target.value)} />
        </div>
      </div>

      {/* Fixed playbook card */}
      <PlaybookCard selectedName={selectedStrategy?.name} />

      {/* Diagnostics toggles */}
      <div style={{
        borderTop: "1px solid var(--c-border)", paddingTop: 8, marginTop: 2,
        display: "flex", flexDirection: "column", gap: 4,
      }}>
        <div style={{ fontSize: 10, color: "var(--c-text3)", fontWeight: 600, letterSpacing: "0.04em", marginBottom: 2 }}>
          DIAGNOSTICS
        </div>
        <label className="bt-inline-label" style={{ fontSize: 11 }}>
          <input type="checkbox" checked={cfg.debug}
            onChange={(e) => set("debug", e.target.checked)} />
          Debug mode — log C1–C4 per bar
        </label>
        <label className="bt-inline-label" style={{ fontSize: 11 }}>
          <input type="checkbox" checked={cfg.ignoreWindows}
            onChange={(e) => set("ignoreWindows", e.target.checked)} />
          Ignore time windows
          <span style={{ color: "var(--c-text3)", marginLeft: 4 }}>(09:45–11:30 / 13:45–14:45 gate)</span>
        </label>
      </div>

      <button className="bt-run-btn" type="submit" disabled={loading}>
        {loading
          ? <><RefreshCw size={13} className="sd-spin" /> Running…</>
          : <><Play size={13} /> Run Replay</>}
      </button>
    </form>
  );
}

// ─── Debug panel ──────────────────────────────────────────────────────────────

function DebugPanel({
  debugLog,
  outlierIndices,
}: {
  debugLog: BarDebugEntry[];
  outlierIndices: number[];
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<"all" | "window" | "scored">("window");

  if (debugLog.length === 0 && outlierIndices.length === 0) return null;

  const rows = debugLog.filter((e) => {
    if (filter === "window") return e.in_window;
    if (filter === "scored") return e.bull_score > 0 || e.bear_score > 0;
    return true;
  });

  const C = ({ ok }: { ok: boolean }) => (
    <span style={{ color: ok ? "#16C784" : "#EA3943", fontWeight: 700 }}>{ok ? "✓" : "✗"}</span>
  );

  return (
    <div style={{
      marginTop: 12,
      border: "1px solid rgba(78,140,245,0.25)",
      borderRadius: 8,
      overflow: "hidden",
      fontSize: 11,
    }}>
      {/* Header */}
      <div
        style={{
          background: "rgba(78,140,245,0.08)",
          padding: "7px 12px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          cursor: "pointer",
        }}
        onClick={() => setOpen((p) => !p)}
      >
        <span style={{ fontWeight: 700, color: "#4E8CF5" }}>
          🔍 Debug Log — {debugLog.length} bars evaluated
          {outlierIndices.length > 0 && (
            <span style={{ marginLeft: 8, color: "#F5A623" }}>
              ⚠ {outlierIndices.length} outlier tick{outlierIndices.length > 1 ? "s" : ""} excluded
            </span>
          )}
        </span>
        <span style={{ color: "var(--c-text3)" }}>{open ? "▲ collapse" : "▼ expand"}</span>
      </div>

      {open && (
        <div style={{ padding: "8px 12px" }}>
          {/* Filter */}
          <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
            {(["all", "window", "scored"] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={`bt-toggle ${filter === f ? "active" : ""}`}
                style={{ fontSize: 10, padding: "3px 8px" }}
                onClick={() => setFilter(f)}
              >
                {f === "all" ? "All bars" : f === "window" ? "In window" : "Score > 0"}
              </button>
            ))}
            <span style={{ marginLeft: "auto", color: "var(--c-text3)", fontSize: 10, alignSelf: "center" }}>
              {rows.length} rows
            </span>
          </div>

          {/* Table */}
          <div style={{ overflowX: "auto", maxHeight: 320, overflowY: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 10 }}>
              <thead>
                <tr style={{ color: "var(--c-text3)", borderBottom: "1px solid var(--c-border)" }}>
                  <th style={{ textAlign: "left", padding: "3px 6px", whiteSpace: "nowrap" }}>Time (IST)</th>
                  <th style={{ padding: "3px 4px" }}>Win</th>
                  <th style={{ padding: "3px 4px" }}>C1↑</th>
                  <th style={{ padding: "3px 4px" }}>C1↓</th>
                  <th style={{ textAlign: "left", padding: "3px 4px" }}>C2 zones</th>
                  <th style={{ padding: "3px 4px" }}>C3↑</th>
                  <th style={{ padding: "3px 4px" }}>C3↓</th>
                  <th style={{ padding: "3px 4px" }}>C4↑</th>
                  <th style={{ padding: "3px 4px" }}>C4↓</th>
                  <th style={{ padding: "3px 4px" }}>B↑</th>
                  <th style={{ padding: "3px 4px" }}>B↓</th>
                  <th style={{ textAlign: "left", padding: "3px 4px", whiteSpace: "nowrap" }}>Signal / Skip</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr
                    key={e.bar_index}
                    style={{
                      borderBottom: "1px solid rgba(255,255,255,0.03)",
                      background: e.direction !== "NO_TRADE"
                        ? e.direction === "BULLISH" ? "rgba(22,199,132,0.07)" : "rgba(234,57,67,0.07)"
                        : e.is_outlier ? "rgba(245,166,35,0.07)" : undefined,
                    }}
                  >
                    <td style={{ padding: "3px 6px", fontFamily: "monospace", whiteSpace: "nowrap" }}>
                      {e.ist_time}
                      {e.is_outlier && <span style={{ color: "#F5A623", marginLeft: 4 }}>⚡</span>}
                    </td>
                    <td style={{ textAlign: "center" }}><C ok={e.in_window} /></td>
                    <td style={{ textAlign: "center" }}><C ok={e.c1_bull} /></td>
                    <td style={{ textAlign: "center" }}><C ok={e.c1_bear} /></td>
                    <td style={{ padding: "3px 4px", color: "var(--c-text2)" }}>
                      {e.c2_zones.join(",")||"—"}
                    </td>
                    <td style={{ textAlign: "center" }}><C ok={e.c3_bull} /></td>
                    <td style={{ textAlign: "center" }}><C ok={e.c3_bear} /></td>
                    <td style={{ textAlign: "center" }}><C ok={e.c4_bull} /></td>
                    <td style={{ textAlign: "center" }}><C ok={e.c4_bear} /></td>
                    <td style={{ textAlign: "center", fontWeight: 700, color: e.bull_score >= 4 ? "#16C784" : "var(--c-text2)" }}>
                      {e.bull_score}
                    </td>
                    <td style={{ textAlign: "center", fontWeight: 700, color: e.bear_score >= 4 ? "#EA3943" : "var(--c-text2)" }}>
                      {e.bear_score}
                    </td>
                    <td style={{ padding: "3px 4px", color: e.direction !== "NO_TRADE"
                      ? e.direction === "BULLISH" ? "#16C784" : "#EA3943"
                      : "var(--c-text3)" }}>
                      {e.direction !== "NO_TRADE" ? e.direction : (e.skip_reason || "—")}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={12} style={{ padding: 12, textAlign: "center", color: "var(--c-text3)" }}>
                      No bars match the current filter
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {outlierIndices.length > 0 && (
            <div style={{ marginTop: 8, color: "#F5A623", fontSize: 10 }}>
              ⚡ Outlier bar indices (excluded from ATR/VWAP): {outlierIndices.join(", ")}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function BacktestReplayPage() {
  const [result,        setResult]        = useState<ReplayResponse | null>(null);
  const [loading,       setLoading]       = useState(false);
  const [error,         setError]         = useState<string | null>(null);
  const [selTradeId,    setSelTradeId]    = useState<number | null>(null);
  const [selUnderly,    setSelUnderly]    = useState<typeof UNDERLYINGS[number]>("NIFTY");
  const [hoveredCandle, setHoveredCandle] = useState<ReplayCandle | null>(null);
  const [hoveredSignal, setHoveredSignal] = useState<ReplaySignal | null>(null);
  const [scrollToTrade, setScrollToTrade] = useState<ReplayTrade | null>(null);
  const [availDates,    setAvailDates]    = useState<string[]>([]);
  const [datesLoading,  setDatesLoading]  = useState(false);
  const [currentBar, setCurrentBar] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [strategies, setStrategies] = useState<StrategyResponse[]>([]);

  const trades     = result?.trades  ?? [];
  const candles    = result?.candles ?? [];
  const signals    = result?.signals ?? [];
  const selTrade   = trades.find((t) => t.trade_id === selTradeId) ?? null;
  const tradeIndex = selTrade ? trades.indexOf(selTrade) : -1;
  const visibleCandles = candles.slice(0, Math.min(currentBar + 1, candles.length));
  const visibleTrades = trades.filter((t) => t.entry_bar_index <= currentBar);
  const detectedSignals = signals.filter((signal) => signal.direction !== "NO_TRADE").length;

  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => setCurrentBar((bar) => {
      if (bar >= candles.length - 1) { setIsPlaying(false); return bar; }
      return bar + 1;
    }), 120);
    return () => window.clearInterval(timer);
  }, [isPlaying, candles.length]);

  useEffect(() => {
    setDatesLoading(true);
    fetchAvailableDates(selUnderly, 30)
      .then(setAvailDates)
      .catch(() => setAvailDates([]))
      .finally(() => setDatesLoading(false));
  }, [selUnderly]);

  useEffect(() => { fetchStrategies().then(setStrategies).catch(() => setStrategies([])); }, []);

  async function handleRun(cfg: ReplayConfig) {
    setError(null);
    setLoading(true);
    setSelUnderly(cfg.underlying);
    setSelTradeId(null);
    setScrollToTrade(null);
    setHoveredCandle(null);
    try {
      const req: ReplayRequest = {
        underlying:           cfg.underlying,
        replay_date:          cfg.replayDate,
        target_points:        cfg.targetPoints   ? Number(cfg.targetPoints)   : null,
        stoploss_points:      cfg.slPoints       ? Number(cfg.slPoints)       : null,
        debug:                cfg.debug,
        ignore_time_windows:  cfg.ignoreWindows,
      };
      const selected = strategies.find((strategy) => String(strategy.id) === cfg.strategyId);
      if (selected) {
        req.custom_strategy = true;
        const entryRules = selected.parameters.entry_rules;
        req.strategy_rules = Array.isArray(entryRules) ? entryRules as ReplayRequest["strategy_rules"] : [];
        req.rule_logic = selected.parameters.rule_logic === "OR" ? "OR" : "AND";
      }
      const data = await runReplay(req);
      setResult(data);
      setCurrentBar(0);
      setIsPlaying(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Replay failed");
    } finally {
      setLoading(false);
    }
  }

  const selectTrade = useCallback((id: number) => {
    const t = trades.find((x) => x.trade_id === id);
    setSelTradeId(id);
    if (t) setScrollToTrade(t);
  }, [trades]);

  // ← → keyboard navigation
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!trades.length) return;
      if (e.key === "ArrowRight") {
        const next = tradeIndex < trades.length - 1 ? trades[tradeIndex + 1] : trades[0];
        selectTrade(next.trade_id);
      } else if (e.key === "ArrowLeft") {
        const prev = tradeIndex > 0 ? trades[tradeIndex - 1] : trades[trades.length - 1];
        selectTrade(prev.trade_id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [trades, tradeIndex, selectTrade]);

  const handleCandleHover = useCallback((c: ReplayCandle | null, s: ReplaySignal | null) => {
    setHoveredCandle(c);
    setHoveredSignal(s);
  }, []);

  return (
    <div className="bt-page">
      {/* ── Header ── */}
      <div className="bt-page-header">
        <div>
          <h1 className="bt-page-title">Backtest Replay</h1>
          <p className="bt-page-sub">
            TradingView-quality chart · EMA 9/21 · RSI · Trade markers · Equity curve
          </p>
        </div>
        {result && (
          <div className="bt-header-badges">
            <span className="bt-badge">{result.underlying}</span>
            <span className="bt-badge">{fmtDate(result.replay_date + "T00:00:00")}</span>
            <span className="bt-badge bt-badge-accent">{result.timeframe}</span>
            <span className="bt-badge">{result.total_candles} bars</span>
            <span className="bt-badge" style={{
              background: `${DAY_TAG_COLORS[result.day_tag] ?? "#9499A5"}22`,
              color: DAY_TAG_COLORS[result.day_tag] ?? "#9499A5",
              textTransform: "capitalize",
            }}>
              {result.is_low_atr_day ? "⚠ low ATR" : result.day_tag}
            </span>
          </div>
        )}
      </div>

      <div className="bt-layout">

        {/* ── Left column ── */}
        <div className="bt-col-left">
          <ConfigPanel
            onRun={handleRun}
            loading={loading}
            availableDates={availDates}
            datesLoading={datesLoading}
            strategies={strategies}
          />

          {result && (
            <div className="bt-summary-box">
              <div className="bt-summary-title"><BarChart2 size={12} /> Results</div>

              <div className="bt-wr-row">
                <div style={{ position: "relative", width: 72, height: 72, flexShrink: 0 }}>
                  <svg viewBox="0 0 72 72" width={72} height={72}>
                    <circle cx={36} cy={36} r={29} fill="none" stroke="var(--c-border)" strokeWidth={8} />
                    <circle cx={36} cy={36} r={29} fill="none"
                      stroke={result.win_rate >= 50 ? "#16C784" : "#EA3943"}
                      strokeWidth={8} strokeLinecap="round"
                      strokeDasharray={`${2 * Math.PI * 29}`}
                      strokeDashoffset={`${2 * Math.PI * 29 * (1 - result.win_rate / 100)}`}
                      transform="rotate(-90 36 36)" />
                  </svg>
                  <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
                    <strong style={{ font: "700 14px 'Space Grotesk',sans-serif", color: "var(--c-heading)" }}>
                      {result.win_rate.toFixed(0)}%
                    </strong>
                    <span style={{ fontSize: 8, color: "var(--c-text3)" }}>Win</span>
                  </div>
                </div>
                <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 5 }}>
                  <Stat label="Trades" value={String(result.total_trades)} />
                  <Stat label="Wins"   value={String(result.winning_trades)} positive={true}  />
                  <Stat label="Losses" value={String(result.losing_trades)}  positive={false} />
                </div>
              </div>

              <div className="bt-summary-grid">
                <Stat label="Total P&L"
                  value={`${result.total_pnl >= 0 ? "+" : ""}${fmt(result.total_pnl)} pts`}
                  positive={result.total_pnl >= 0} />
                <Stat label="Profit Factor"
                  value={result.profit_factor > 0 ? fmt(result.profit_factor, 2) : "—"}
                  positive={result.profit_factor >= 1.3} />
                <Stat label="Avg Win"  value={result.avg_win  > 0 ? `+${fmt(result.avg_win)} pts`  : "—"} positive={true} />
                <Stat label="Avg Loss" value={result.avg_loss < 0 ? `${fmt(result.avg_loss)} pts` : "—"} positive={false} />
                <Stat label="Best"     value={`+${fmt(result.max_win)} pts`}  positive={true} />
                <Stat label="Worst"    value={`${fmt(result.max_loss)} pts`}  positive={false} />
                <Stat label="Max DD"   value={result.max_drawdown > 0 ? `-${fmt(result.max_drawdown)} pts` : "—"} positive={false} />
                <Stat label="Bars"     value={String(result.total_candles)} />
              </div>
              {trades.length > 0 && (
                <div className="bt-trade-stepper">
                  <button className="bt-pan-btn" title="Previous (←)"
                    onClick={() => {
                      const prev = tradeIndex > 0 ? trades[tradeIndex - 1] : trades[trades.length - 1];
                      selectTrade(prev.trade_id);
                    }}>
                    <ChevronLeft size={12} />
                  </button>
                  <span className="bt-stepper-label">
                    {selTrade ? `Trade ${tradeIndex + 1} / ${trades.length}` : `${trades.length} trades`}
                  </span>
                  <button className="bt-pan-btn" title="Next (→)"
                    onClick={() => {
                      const next = tradeIndex < trades.length - 1 ? trades[tradeIndex + 1] : trades[0];
                      selectTrade(next.trade_id);
                    }}>
                    <ChevronRight size={12} />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Selected trade detail card */}
          {selTrade && (
            <div className="bt-trade-card">
              <div className="bt-trade-card-header">
                <span style={{
                  color: selTrade.signal_direction === "BULLISH" ? "var(--c-green)" : "var(--c-red)",
                  display: "flex", alignItems: "center", gap: 4, fontWeight: 700, fontSize: 13,
                }}>
                  {selTrade.signal_direction === "BULLISH" ? <TrendingUp size={13}/> : <TrendingDown size={13}/>}
                  {selTrade.signal_direction === "BULLISH" ? "LONG" : "SHORT"}
                </span>
                <span className="bt-exit-pill" style={{ color: EXIT_COLORS[selTrade.exit_reason] }}>
                  {EXIT_LABELS[selTrade.exit_reason]}
                </span>
                <span style={{
                  fontWeight: 700, fontSize: 13,
                  color: selTrade.is_profit ? "var(--c-green)" : "var(--c-red)",
                }}>
                  {selTrade.pnl_points >= 0 ? "+" : ""}{fmt(selTrade.pnl_points)} pts
                </span>
              </div>
              <div className="bt-trade-card-grid">
                {[
                  ["Entry",    fmtTime(selTrade.entry_time),  `@ ${fmt(selTrade.entry_price)}`],
                  ["Exit",     fmtTime(selTrade.exit_time),   `@ ${fmt(selTrade.exit_price)}`],
                  ["MFE",      `+${fmt(selTrade.max_favorable)} pts`, ""],
                  ["MAE",      `-${fmt(selTrade.max_adverse)} pts`, ""],
                  ["Bars",     String(selTrade.bars_held),    ""],
                  ["RSI",      fmt(selTrade.rsi14, 1),        ""],
                  ["EMA 9",    fmt(selTrade.ema9),            ""],
                  ["EMA 21",   fmt(selTrade.ema21),           ""],
                  ["ATR",      fmt(selTrade.atr_at_entry),    ""],
                  ["VWAP",     fmt(selTrade.vwap_at_entry),   ""],
                ].map(([label, val, sub]) => (
                  <div className="bt-tci" key={label}>
                    <span>{label}</span>
                    <strong style={{
                      color: label === "MFE" ? "var(--c-green)" :
                             label === "MAE" ? "var(--c-red)" : undefined,
                    }}>{val}</strong>
                    {sub && <em>{sub}</em>}
                  </div>
                ))}
              </div>
              {selTrade.conditions_met.length > 0 && (
                <div style={{ marginTop: 8, fontSize: 9, color: "var(--c-text3)", lineHeight: 1.7 }}>
                  <span style={{ color: "var(--c-text2)", fontWeight: 600 }}>Checklist: </span>
                  {selTrade.conditions_met.join("  ·  ")}
                </div>
              )}
            </div>
          )}
        </div>

        {/* ── Right column ── */}
        <div className="bt-col-right">
          {error && (
            <div className="bt-error-banner"><AlertTriangle size={13} /> {error}</div>
          )}

          {!result && !loading && !error && (
            <div className="bt-empty-state">
              <BarChart2 size={36} />
              <p>Configure and run a replay</p>
              <span>Choose symbol, date and timeframe, then press Run Replay</span>
            </div>
          )}

          {loading && (
            <div className="bt-empty-state">
              <RefreshCw size={28} className="sd-spin" />
              <p>Running replay…</p>
              <span>Loading candles and computing signals bar-by-bar</span>
            </div>
          )}

          {result && !loading && (
            <>
              {/* Chart toolbar */}
              <div className="bt-chart-toolbar">
                <div className="bt-chart-info">
                  <span className="bt-chart-symbol">{result.underlying}</span>
                  <span className="bt-chart-tf">{result.timeframe}</span>
                  <span className="bt-legend-item" style={{ color: "#FF7A1A" }}>
                    <i style={{ display: "inline-block", width: 18, height: 2, background: "#FF7A1A", marginRight: 4, verticalAlign: "middle" }} />
                    EMA9
                  </span>
                  <span className="bt-legend-item" style={{ color: "#4E8CF5" }}>
                    <i style={{ display: "inline-block", width: 18, height: 2, background: "#4E8CF5", marginRight: 4, verticalAlign: "middle" }} />
                    EMA21
                  </span>
                  <span className="bt-legend-item" style={{ color: "#a78bfa" }}>
                    <i style={{ display: "inline-block", width: 18, height: 2, background: "#a78bfa", marginRight: 4, verticalAlign: "middle" }} />
                    RSI
                  </span>
                </div>

                {hoveredCandle && (
                  <div className="bt-chart-ohlc">
                    <span>O <b>{fmt(hoveredCandle.open)}</b></span>
                    <span>H <b style={{ color: "#16C784" }}>{fmt(hoveredCandle.high)}</b></span>
                    <span>L <b style={{ color: "#EA3943" }}>{fmt(hoveredCandle.low)}</b></span>
                    <span>C <b>{fmt(hoveredCandle.close)}</b></span>
                    {hoveredSignal && hoveredSignal.direction !== "NO_TRADE" && (
                      <span className="bt-chart-sig"
                        style={{ color: hoveredSignal.direction === "BULLISH" ? "#16C784" : "#EA3943" }}>
                        {hoveredSignal.direction} ({hoveredSignal.score})
                      </span>
                    )}
                  </div>
                )}

                <span className="bt-chart-hint">Scroll/pinch to zoom · Drag to pan · Click range to select trade · ← → to step</span>
              </div>

              {/* Chart */}
              <div className="bt-chart-wrap">
                <LWChart
                  candles={visibleCandles}
                  signals={signals.slice(0, visibleCandles.length)}
                  trades={visibleTrades}
                  selectedTradeId={selTradeId}
                  onCandleHover={handleCandleHover}
                  onTradeClick={selectTrade}
                  scrollToTrade={scrollToTrade}
                />
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 2px" }}>
                <button className="bt-pan-btn" title="Restart from first candle" onClick={() => { setIsPlaying(false); setCurrentBar(0); }}><RotateCcw size={13} /></button>
                <button className="bt-pan-btn" title={isPlaying ? "Pause playback" : "Play from current candle"} onClick={() => { if (currentBar >= candles.length - 1) setCurrentBar(0); setIsPlaying((p) => !p); }}>
                  {isPlaying ? <Pause size={13} /> : <Play size={13} />}
                </button>
                <input aria-label="Replay position" type="range" min={0} max={Math.max(0, candles.length - 1)} value={Math.min(currentBar, Math.max(0, candles.length - 1))} onChange={(e) => { setIsPlaying(false); setCurrentBar(Number(e.target.value)); }} style={{ flex: 1, accentColor: "#4E8CF5" }} />
                <span style={{ color: "var(--c-text3)", fontSize: 10, minWidth: 88, textAlign: "right" }}>{visibleCandles.length} / {candles.length} bars</span>
              </div>
              {visibleTrades.length > 0 && <div style={{ color: "var(--c-green)", fontSize: 11, paddingBottom: 6 }}>Trade available: {visibleTrades.length} signal{visibleTrades.length === 1 ? "" : "s"} reached · Current bar {visibleCandles.length ? fmtTime(visibleCandles[visibleCandles.length - 1].timestamp) : "—"}</div>}

              {/* Trade log */}
              <div className="bt-trade-log">
                <div className="bt-trade-log-header">
                  <div className="bt-tl-title">
                    <Clock size={12} /> Trade Log
                    <span className="bt-tl-count">{visibleTrades.length} trades so far</span>
                  </div>
                  <span style={{ fontSize: 10, color: "var(--c-text3)" }}>
                    Click row to jump · ← → keys to step
                  </span>
                </div>

                {visibleTrades.length === 0 ? (
                  <div className="bt-tl-empty">
                    <Crosshair size={18} />
                    <p>No trades reached yet</p>
                    <span>{result.strategy_mode === "ema_trend_pullback"
                      ? detectedSignals > 0
                        ? `${detectedSignals} EMA setup${detectedSignals === 1 ? " was" : "s were"} detected, but saved filters or risk limits blocked entries. Try removing extra filters.`
                        : "The EMA trend and pullback reclaim did not line up on this date. Try another date; the strategy waits for a 3m pullback reclaim."
                      : "The built-in playbook requires all four checklist conditions in a valid time window. Try a saved EMA trend/pullback strategy for more entry opportunities."}</span>
                  </div>
                ) : (
                  <div className="bt-tl-table-wrap">
                    <table className="ts-dt-table bt-tl-table">
                      <thead>
                        <tr>
                          <th>#</th><th>Direction</th><th>Entry Time</th>
                          <th>Entry</th><th>Exit</th><th>Reason</th><th>P&L</th><th>Bars</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleTrades.map((t, i) => (
                          <TradeRow
                            key={t.trade_id} trade={t} index={i}
                            selected={t.trade_id === selTradeId}
                            onClick={() => selectTrade(t.trade_id)}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {trades.length > 1 && <EquityCurve trades={trades} />}
              </div>

              {/* Debug panel — only shown when debug mode was on */}
              {result.debug_log.length > 0 || result.outlier_bar_indices.length > 0 ? (
                <DebugPanel
                  debugLog={result.debug_log}
                  outlierIndices={result.outlier_bar_indices}
                />
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
