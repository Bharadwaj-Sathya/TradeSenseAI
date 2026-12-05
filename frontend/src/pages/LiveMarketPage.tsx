import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Activity, AlertTriangle, Wifi, WifiOff } from "lucide-react";

const BASE_URL = "http://localhost:8000/api/v1";
const WS_URL = "ws://localhost:8000/api/v1/ws/market";

type SymbolKey = "NIFTY" | "SENSEX";
type GreekName = "theta" | "vega" | "gamma";
type Timeframe = "1m" | "5m" | "15m" | "30m" | "1h";

interface GreekValues {
  iv: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
}

interface OptionQuote {
  strike: number;
  right: "CE" | "PE";
  ltp: number | null;
  bid: number | null;
  ask: number | null;
  mid: number | null;
  spread_percent: number | null;
  open_interest: number | null;
  volume: number | null;
  quote_timestamp: string | null;
  fresh: boolean;
  liquidity_risks: string[];
  iv: number | null;
  greeks: GreekValues | null;
}

interface Factor {
  name: string;
  effect: "Helps" | "Neutral" | "Hurts";
  reading: string;
}

interface Snapshot {
  type: "decision_desk_snapshot";
  symbol: SymbolKey;
  display_name: string;
  timestamp: string;
  connection: string;
  market_status: "OPEN" | "CLOSED";
  spot: number | null;
  spot_timestamp: string | null;
  spot_age_seconds: number | null;
  expiry_date: string | null;
  time_to_expiry_minutes: number | null;
  futures: { price: number | null; timestamp: string | null } | null;
  india_vix: {
    value: number | null;
    previous_close: number | null;
    change_points: number | null;
    falling: boolean | null;
    timestamp: string | null;
    is_proxy: boolean;
  } | null;
  vix_is_proxy: boolean;
  expected_move: number | null;
  atm_strike: number | null;
  atm_straddle: number | null;
  options: OptionQuote[];
  instrument?: { expiry_source: string; strike_step: number | null; option_stock_code: string };
  greeks: {
    theta: { ce: number | null; pe: number | null } | null;
    gamma: { ce: number | null; pe: number | null; combined: number | null } | null;
    vega: { ce: number | null; pe: number | null } | null;
    theta_burn_percent: number | null;
  };
  structure: {
    state: string;
    direction: "up" | "down" | null;
    opening_range: { high: number; low: number } | null;
    fvg: { direction: "up" | "down"; low: number; high: number } | null;
    closed_candle_count?: number;
  };
  factors: Factor[];
  decision: "Wait" | "Consider CE" | "Consider PE" | "High risk" | "No signal";
  why: string[];
  what_to_do: string;
  what_would_change: string;
  data_quality: { stale: boolean; missing: string[]; errors: string[] };
  thresholds?: { vix_falling_points: number; theta_burn_high_risk_percent: number; max_spread_percent: number; minimum_option_volume: number; stale_data_seconds: number };
}

interface ChartPoint {
  timestamp: number;
  ceTheta: number | null;
  peTheta: number | null;
  ceVega: number | null;
  peVega: number | null;
  ceGamma: number | null;
  peGamma: number | null;
}

type GreekChartKey = Exclude<keyof ChartPoint, "timestamp">;

const INDEXES: Record<SymbolKey, { name: string; color: string }> = {
  NIFTY: { name: "NIFTY 50", color: "#16C784" },
  SENSEX: { name: "SENSEX", color: "#4E8CF5" },
};

const TIMEFRAMES: Record<Timeframe, { label: string; ms: number }> = {
  "1m": { label: "1 Min", ms: 60_000 },
  "5m": { label: "5 Min", ms: 300_000 },
  "15m": { label: "15 Min", ms: 900_000 },
  "30m": { label: "30 Min", ms: 1_800_000 },
  "1h": { label: "1 Hour", ms: 3_600_000 },
};

const GREEKS: Record<GreekName, { label: string; ceKey: GreekChartKey; peKey: GreekChartKey; digits: number }> = {
  theta: { label: "Theta", ceKey: "ceTheta", peKey: "peTheta", digits: 3 },
  vega: { label: "Vega", ceKey: "ceVega", peKey: "peVega", digits: 3 },
  gamma: { label: "Gamma", ceKey: "ceGamma", peKey: "peGamma", digits: 6 },
};

function timeLabel(timestamp: number, withSeconds = false): string {
  return new Date(timestamp).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" } : {}),
    hour12: false,
    timeZone: "Asia/Kolkata",
  });
}

function toChartPoint(snapshot: Snapshot): ChartPoint {
  return {
    timestamp: new Date(snapshot.timestamp).getTime(),
    ceTheta: snapshot.greeks.theta?.ce ?? null,
    peTheta: snapshot.greeks.theta?.pe ?? null,
    ceVega: snapshot.greeks.vega?.ce ?? null,
    peVega: snapshot.greeks.vega?.pe ?? null,
    ceGamma: snapshot.greeks.gamma?.ce ?? null,
    peGamma: snapshot.greeks.gamma?.pe ?? null,
  };
}

function mergeSnapshots(current: Snapshot[], incoming: Snapshot[]): Snapshot[] {
  const keyed = new Map<string, Snapshot>();
  [...current, ...incoming].forEach((item) => keyed.set(`${item.symbol}:${item.timestamp}`, item));
  return [...keyed.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

function aggregate(points: ChartPoint[], timeframe: Timeframe): ChartPoint[] {
  if (timeframe === "1m") return points;
  const buckets = new Map<number, ChartPoint[]>();
  points.forEach((point) => {
    const bucket = Math.floor(point.timestamp / TIMEFRAMES[timeframe].ms) * TIMEFRAMES[timeframe].ms;
    buckets.set(bucket, [...(buckets.get(bucket) ?? []), point]);
  });
  const keys: GreekChartKey[] = ["ceTheta", "peTheta", "ceVega", "peVega", "ceGamma", "peGamma"];
  return [...buckets.entries()].map(([timestamp, rows]) => {
    const output: ChartPoint = {
      timestamp,
      ceTheta: null,
      peTheta: null,
      ceVega: null,
      peVega: null,
      ceGamma: null,
      peGamma: null,
    };
    keys.forEach((key) => {
      const values = rows.map((row) => row[key]).filter((value): value is number => typeof value === "number");
      output[key] = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    });
    return output;
  }).sort((a, b) => a.timestamp - b.timestamp);
}

function fmt(value: number | null | undefined, digits = 2): string {
  return value == null || !Number.isFinite(value) ? "—" : value.toLocaleString("en-IN", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

function fmtDuration(minutes: number | null): string {
  if (minutes == null || !Number.isFinite(minutes)) return "—";
  if (minutes <= 0) return "Expired";
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days) return `${days}d ${hours % 24}h`;
  return `${hours}h ${Math.floor(minutes % 60)}m`;
}

function Card({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return <section style={{ background: "var(--c-panel)", border: "1px solid var(--c-border)", borderRadius: 12, ...style }}>{children}</section>;
}

function SectionTitle({ eyebrow, title, right }: { eyebrow?: string; title: string; right?: ReactNode }) {
  return <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 14 }}>
    <div>{eyebrow && <div style={{ color: "var(--c-text3)", fontSize: 10, fontWeight: 700, letterSpacing: 1.1, textTransform: "uppercase", marginBottom: 4 }}>{eyebrow}</div>}
      <h2 style={{ margin: 0, color: "var(--c-heading)", font: "600 16px 'Space Grotesk', sans-serif" }}>{title}</h2></div>
    {right}
  </div>;
}

function MetricCard({ title, value, unit, what, reading, action, detail, color }: {
  title: string; value: string; unit?: string; what: string; reading: string; action: string; detail: string; color: string;
}) {
  return <Card style={{ padding: 16, minWidth: 0 }}>
    <div style={{ display: "flex", alignItems: "center", gap: 8, color: "var(--c-text2)", fontSize: 12, fontWeight: 700 }}>
      <span style={{ width: 7, height: 7, borderRadius: "50%", background: color }} />{title}
    </div>
    <div style={{ margin: "12px 0 14px", color: "var(--c-heading)", font: "700 25px 'Space Grotesk', sans-serif", fontVariantNumeric: "tabular-nums" }}>{value}
      {unit && <span style={{ color: "var(--c-text2)", font: "500 12px 'DM Sans', sans-serif", marginLeft: 5 }}>{unit}</span>}
    </div>
    <div style={{ borderTop: "1px solid var(--c-border)", paddingTop: 10, display: "grid", gap: 8 }}>
      <div><div style={{ color: "var(--c-text3)", fontSize: 10, textTransform: "uppercase", letterSpacing: 0.6 }}>What it is</div><div style={{ color: "var(--c-text2)", fontSize: 11, lineHeight: 1.45, marginTop: 3 }}>{what}</div></div>
      <div><div style={{ color: "var(--c-text3)", fontSize: 10, textTransform: "uppercase", letterSpacing: 0.6 }}>Now</div><div style={{ color: "var(--c-text)", fontSize: 11, lineHeight: 1.45, marginTop: 3 }}>{reading}</div></div>
      <div><div style={{ color: "var(--c-text3)", fontSize: 10, textTransform: "uppercase", letterSpacing: 0.6 }}>Action</div><div style={{ color: "var(--c-text)", fontSize: 11, lineHeight: 1.45, marginTop: 3 }}>{action}</div></div>
    </div>
    <details style={detailStyle}>
      <summary style={detailSummary}>Calculation and thresholds</summary>
      <div style={detailBody}>{detail}</div>
    </details>
  </Card>;
}

function CustomTooltip({ active, payload, label, greek }: { active?: boolean; payload?: any[]; label?: number | string; greek: GreekName }) {
  if (!active || !payload?.length) return null;
  return <div style={{ background: "var(--c-raised)", border: "1px solid var(--c-border)", borderRadius: 8, padding: "9px 11px", fontSize: 11 }}>
    <div style={{ color: "var(--c-text2)", marginBottom: 5 }}>{timeLabel(Number(label), true)}</div>
    {payload.map((entry: any) => <div key={entry.dataKey} style={{ color: entry.color, marginTop: 3 }}>{entry.name} {GREEKS[greek].label}: {fmt(entry.value, GREEKS[greek].digits)}</div>)}
  </div>;
}

export default function LiveMarketPage() {
  const [symbol, setSymbol] = useState<SymbolKey>("NIFTY");
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [socketConnected, setSocketConnected] = useState(false);
  const [greek, setGreek] = useState<GreekName>("theta");
  const [timeframe, setTimeframe] = useState<Timeframe>("1m");
  const [side, setSide] = useState<"CE" | "PE">("CE");
  const [whatIfMove, setWhatIfMove] = useState(100);
  const [holdingHours, setHoldingHours] = useState(1);
  const [volChange, setVolChange] = useState(1);

  useEffect(() => {
    let cancelled = false;
    fetch(`${BASE_URL}/live-market/decision-desk/${symbol}/today`)
      .then((response) => {
        if (!response.ok) throw new Error(`Decision Desk history failed (${response.status})`);
        return response.json();
      })
      .then((rows: Snapshot[]) => {
        if (!cancelled) {
          setSnapshots((current) => mergeSnapshots(current, rows));
          setHistoryError(null);
        }
      })
      .catch((error) => {
        console.error("Could not load Decision Desk snapshots:", error);
        if (!cancelled) setHistoryError("Saved market history is unavailable. Apply the additive database migrations and check the backend connection.");
      });
    return () => { cancelled = true; };
  }, [symbol]);

  useEffect(() => {
    let reconnectTimer: number | undefined;
    let stopped = false;
    let socket: WebSocket | undefined;
    const connect = () => {
      socket = new WebSocket(WS_URL);
      socket.onopen = () => setSocketConnected(true);
      socket.onclose = () => {
        setSocketConnected(false);
        if (!stopped) reconnectTimer = window.setTimeout(connect, 3000);
      };
      socket.onerror = () => setSocketConnected(false);
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data) as Snapshot;
          if (message.type === "decision_desk_snapshot" && (message.symbol === "NIFTY" || message.symbol === "SENSEX")) {
            setSnapshots((current) => mergeSnapshots(current, [message]));
          }
        } catch (error) {
          console.error("Invalid market update", error);
        }
      };
    };
    connect();
    return () => {
      stopped = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      socket?.close();
    };
  }, []);

  const symbolSnapshots = useMemo(() => snapshots.filter((item) => item.symbol === symbol), [snapshots, symbol]);
  const current = symbolSnapshots[symbolSnapshots.length - 1];
  const index = INDEXES[symbol];
  const chartData = useMemo(() => aggregate(symbolSnapshots.map(toChartPoint), timeframe), [symbolSnapshots, timeframe]);
  const latestGreek = GREEKS[greek];
  const selectedOption = current?.options.find((option) => option.strike === current.atm_strike && option.right === side);
  const selectedGreeks = selectedOption?.greeks;
  const timeFraction = holdingHours / 24;
  const whatIf = selectedGreeks
    ? selectedGreeks.delta * whatIfMove
      + 0.5 * selectedGreeks.gamma * whatIfMove ** 2
      + selectedGreeks.theta * timeFraction
      + selectedGreeks.vega * volChange
    : null;
  const vixReading = current?.india_vix;
  const thetaBurn = current?.greeks.theta_burn_percent;
  const spotFresh = current?.market_status === "OPEN" && !current?.data_quality.stale;

  const verdictColors: Record<Snapshot["decision"], { color: string; bg: string; icon: string }> = {
    "Consider CE": { color: "var(--c-green)", bg: "var(--c-green-bg)", icon: "↑" },
    "Consider PE": { color: "var(--c-red)", bg: "var(--c-red-bg)", icon: "↓" },
    "High risk": { color: "var(--c-gold)", bg: "var(--c-gold-bg)", icon: "!" },
    Wait: { color: "var(--c-blue)", bg: "var(--c-blue-bg)", icon: "·" },
    "No signal": { color: "var(--c-text2)", bg: "var(--c-hover)", icon: "—" },
  };
  const verdict = current?.decision ?? "No signal";
  const verdictStyle = verdictColors[verdict];

  const vixAction = !vixReading?.value
    ? "Wait for a fresh India VIX quote."
    : vixReading.falling
      ? "Be cautious: falling VIX weakens breakout follow-through."
      : "Use VIX as context; it does not choose CE or PE by itself.";
  const thetaAction = thetaBurn == null
    ? "Wait for a valid ATM option mid."
    : thetaBurn > 25
      ? "High decay: avoid paying up for a long option."
      : "Compare the premium and expected holding time before entry.";
  const structureAction = current?.structure.state === "confirmed_breakout"
    ? `Retest confirmed ${current.structure.direction === "up" ? "above" : "below"} the opening range.`
    : current?.structure.state === "false_breakout"
      ? "Avoid chasing the failed range break."
      : "Wait for a closed break and directional retest.";

  return <div className="decision-desk-page" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 18, minHeight: "100%", color: "var(--c-text)" }}>
    <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
      <div>
        <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
          <Activity size={19} color="var(--c-accent)" />
          <h1 style={{ margin: 0, color: "var(--c-heading)", font: "700 24px 'Space Grotesk', sans-serif" }}>Decision Desk</h1>
          <span style={{ color: "var(--c-text3)", fontSize: 11 }}>OPTIONS SCALPING</span>
        </div>
        <p style={{ margin: "6px 0 0", color: "var(--c-text2)", fontSize: 12 }}>Live market context and rule-based readings. This desk does not place orders.</p>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 4, padding: 4, borderRadius: 9, border: "1px solid var(--c-border)", background: "var(--c-panel)" }}>
          {(["NIFTY", "SENSEX"] as SymbolKey[]).map((key) => <button key={key} onClick={() => setSymbol(key)} style={{ padding: "8px 13px", borderRadius: 6, color: symbol === key ? "var(--c-heading)" : "var(--c-text2)", background: symbol === key ? "var(--c-hover)" : "transparent", fontSize: 12, fontWeight: 700 }}>{INDEXES[key].name}</button>)}
        </div>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 7, border: "1px solid var(--c-border)", borderRadius: 8, padding: "9px 12px", color: spotFresh ? "var(--c-green)" : "var(--c-text2)", background: "var(--c-panel)", fontSize: 11, fontWeight: 700 }}>
          {socketConnected ? <Wifi size={14} /> : <WifiOff size={14} />}
          {current?.market_status === "OPEN" ? (spotFresh ? "Market live" : "Feed stale") : "Market closed"}
        </span>
      </div>
    </div>

    <Card style={{ padding: 20, borderColor: verdictStyle.color, background: `linear-gradient(120deg, ${verdictStyle.bg}, var(--c-panel) 62%)` }}>
      <div style={{ display: "grid", gridTemplateColumns: "minmax(230px, 0.8fr) minmax(360px, 2fr)", gap: 22, alignItems: "center" }}>
        <div>
          <div style={{ color: "var(--c-text2)", fontSize: 10, fontWeight: 700, letterSpacing: 1, textTransform: "uppercase" }}>Current reading</div>
          <div style={{ display: "flex", alignItems: "center", gap: 11, marginTop: 7 }}>
            <span style={{ display: "grid", placeItems: "center", width: 38, height: 38, borderRadius: 10, background: verdictStyle.bg, color: verdictStyle.color, fontSize: 24, fontWeight: 800 }}>{verdictStyle.icon}</span>
            <div style={{ color: verdictStyle.color, font: "700 28px 'Space Grotesk', sans-serif" }}>{verdict}</div>
          </div>
          <div style={{ color: "var(--c-text2)", fontSize: 11, marginTop: 8 }}>{current ? `Updated ${timeLabel(new Date(current.timestamp).getTime(), true)} IST` : "Waiting for the first market snapshot"}</div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(155px, 1fr))", gap: 10 }}>
          {(current?.factors ?? ["VIX", "Theta", "Gamma", "Structure"].map((name) => ({ name, effect: "Neutral" as const, reading: "Waiting for market data." }))).map((factor) => {
            const color = factor.effect === "Helps" ? "var(--c-green)" : factor.effect === "Hurts" ? "var(--c-red)" : "var(--c-text2)";
            return <div key={factor.name} style={{ padding: "11px 12px", border: "1px solid var(--c-border)", background: "var(--c-raised)", borderRadius: 9 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}><span style={{ color: "var(--c-heading)", fontSize: 11, fontWeight: 700 }}>{factor.name}</span><span style={{ color, fontSize: 9, fontWeight: 800, textTransform: "uppercase" }}>{factor.effect}</span></div>
              <div style={{ color: "var(--c-text2)", fontSize: 10, lineHeight: 1.4, marginTop: 7 }}>{factor.reading}</div>
            </div>;
          })}
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12, borderTop: "1px solid var(--c-border)", paddingTop: 14, marginTop: 17 }}>
        <div><div style={{ color: "var(--c-text3)", fontSize: 10, textTransform: "uppercase" }}>Why</div><div style={{ color: "var(--c-text)", fontSize: 11, lineHeight: 1.45, marginTop: 4 }}>{current?.why[0] ?? "Waiting for data from Breeze."}</div></div>
        <div><div style={{ color: "var(--c-text3)", fontSize: 10, textTransform: "uppercase" }}>What to do</div><div style={{ color: "var(--c-text)", fontSize: 11, lineHeight: 1.45, marginTop: 4 }}>{current?.what_to_do ?? "Wait for fresh spot, futures and option data."}</div></div>
        <div><div style={{ color: "var(--c-text3)", fontSize: 10, textTransform: "uppercase" }}>What changes the reading</div><div style={{ color: "var(--c-text)", fontSize: 11, lineHeight: 1.45, marginTop: 4 }}>{current?.what_would_change ?? "A fresh market snapshot and a closed-candle structure setup."}</div></div>
      </div>
    </Card>

    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
      {[
        { label: "Spot", value: fmt(current?.spot), sub: current?.market_status ?? "Waiting" },
        { label: "Expected 1-day move", value: current?.expected_move == null ? "—" : `±${fmt(current.expected_move)}`, sub: "Spot × India VIX / √252" },
        { label: "ATM straddle", value: fmt(current?.atm_straddle), sub: current?.atm_strike == null ? "ATM unavailable" : `ATM ${fmt(current.atm_strike, 0)} · CE + PE mid` },
        { label: "Time to expiry", value: fmtDuration(current?.time_to_expiry_minutes ?? null), sub: current?.expiry_date ? `Expiry ${current.expiry_date}` : "Expiry unavailable" },
      ].map((item) => <Card key={item.label} style={{ padding: 15 }}>
        <div style={{ color: "var(--c-text2)", fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.5 }}>{item.label}</div>
        <div style={{ color: "var(--c-heading)", font: "700 21px 'Space Grotesk', sans-serif", marginTop: 7, fontVariantNumeric: "tabular-nums" }}>{item.value}</div>
        <div style={{ color: "var(--c-text3)", fontSize: 10, marginTop: 4 }}>{item.sub}</div>
      </Card>)}
    </div>

    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 10 }}>
      <MetricCard title="India VIX" color="var(--c-gold)" value={fmt(vixReading?.value)} unit={current?.vix_is_proxy ? "proxy" : ""}
        what="Expected 30-day volatility priced by NIFTY options. A reference for how wide moves may be."
        reading={!vixReading?.value ? "No fresh VIX quote." : `${vixReading.change_points == null ? "Day change unavailable" : `${vixReading.change_points >= 0 ? "+" : ""}${fmt(vixReading.change_points)} points today`}${current?.vix_is_proxy ? ". Using NIFTY VIX as a SENSEX proxy." : "."}`}
        action={vixAction} detail={`Expected move = spot × VIX ÷ 100 ÷ √252, shown as a one-day estimate. VIX is falling only when it is more than ${fmt(current?.thresholds?.vix_falling_points ?? 0.3, 1)} points below previous close. The decision rule considers a confirmed range retest only when VIX has not fallen beyond that threshold. VIX describes implied volatility, not direction.`} />
      <MetricCard title="Theta" color="var(--c-accent)" value={fmt(current?.greeks.theta?.ce)} unit="CE / day"
        what="Estimated option premium decay for one calendar day, from Black‑76."
        reading={thetaBurn == null ? "ATM decay cannot be estimated yet." : `Worst ATM theta burn is ${fmt(thetaBurn, 1)}% of premium per day.`}
        action={thetaAction} detail={`Theta is calculated with Black‑76 after solving implied volatility from the ATM option bid/ask midpoint using futures price. It is per calendar day. Theta burn = |theta| ÷ option midpoint × 100. Above ${fmt(current?.thresholds?.theta_burn_high_risk_percent ?? 25, 0)}% is High risk. Intraday theta scaling is a rough estimate.`} />
      <MetricCard title="Gamma" color="var(--c-blue)" value={fmt(current?.greeks.gamma?.combined, 6)} unit="CE + PE"
        what="How quickly option delta changes for a one-point futures move."
        reading={current?.greeks.gamma?.combined == null ? "Waiting for valid option mids." : "Higher gamma makes the option react faster as the underlying moves."}
        action={structureAction} detail="Black‑76 gamma estimates how much delta changes for a one-point futures move. This card adds ATM CE and PE gamma. Higher gamma means faster delta changes, which can amplify gains and losses. Gamma is informational and has no standalone decision threshold." />
      <MetricCard title="Vega" color="#A78BFA" value={fmt(current?.greeks.vega?.ce)} unit="CE / 1 vol point"
        what="Estimated premium change for a one-point change in implied volatility."
        reading={current?.greeks.vega?.ce == null ? "Waiting for valid option mids." : "Vega is positive for long options; volatility changes can move premium even if spot stalls."}
        action="Check VIX direction and avoid relying on a spot move alone." detail="Vega is from Black‑76 and is scaled per one volatility point (for example, IV moving from 20% to 21%). Long options generally gain premium when IV rises and lose premium when it falls. This estimate holds other inputs constant." />
    </div>

    <details style={{ ...detailStyle, padding: "13px 16px", background: "var(--c-panel)", border: "1px solid var(--c-border)", borderRadius: 10 }}>
      <summary style={detailSummary}>How price structure is measured</summary>
      <div style={detailBody}>The opening range uses the first 15 minutes. Only closed 5-minute candles count. A breakout or breakdown needs a close outside that range, then a retest that closes in the breakout direction. A close back inside within the next 3 candles marks a false breakout. Fair value gaps are three-candle wick gaps. Defaults are configurable in the backend rules file.</div>
    </details>

    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.55fr) minmax(320px, 0.85fr)", gap: 12, alignItems: "start" }}>
      <Card style={{ padding: 16, minWidth: 0 }}>
        <SectionTitle eyebrow={`${index.name} · ATM ${fmt(current?.atm_strike, 0)}`} title="CE vs PE Greeks" right={<div style={{ color: "var(--c-text2)", fontSize: 10 }}>Breeze snapshots · 1 minute</div>} />
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          <div style={{ display: "flex", gap: 4 }}>
            {(Object.keys(GREEKS) as GreekName[]).map((key) => <button key={key} onClick={() => setGreek(key)} style={{ padding: "6px 10px", border: "1px solid var(--c-border)", borderRadius: 6, color: greek === key ? "var(--c-heading)" : "var(--c-text2)", background: greek === key ? "var(--c-hover)" : "transparent", fontSize: 10, fontWeight: 700 }}>{GREEKS[key].label}</button>)}
          </div>
          <div style={{ display: "flex", gap: 4, marginLeft: "auto" }}>
            {(Object.keys(TIMEFRAMES) as Timeframe[]).map((key) => <button key={key} onClick={() => setTimeframe(key)} style={{ padding: "6px 8px", border: "1px solid var(--c-border)", borderRadius: 6, color: timeframe === key ? "var(--c-heading)" : "var(--c-text2)", background: timeframe === key ? "var(--c-hover)" : "transparent", fontSize: 10 }}>{TIMEFRAMES[key].label}</button>)}
          </div>
        </div>
        {!chartData.length ? <div style={{ height: 260, display: "grid", placeItems: "center", color: "var(--c-text3)", fontSize: 12 }}>Waiting for today's snapshots.</div> :
          <ResponsiveContainer width="100%" height={260}>
            <LineChart data={chartData} margin={{ top: 8, right: 10, left: 2, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--c-border)" />
              <XAxis dataKey="timestamp" tickFormatter={(value) => timeLabel(Number(value))} minTickGap={30} stroke="var(--c-text3)" tick={{ fill: "var(--c-text2)", fontSize: 10 }} />
              <YAxis stroke="var(--c-text3)" tick={{ fill: "var(--c-text2)", fontSize: 10 }} tickFormatter={(value) => fmt(Number(value), latestGreek.digits)} width={68} />
              <Tooltip content={<CustomTooltip greek={greek} />} />
              <Legend wrapperStyle={{ color: "var(--c-text2)", fontSize: 11 }} />
              <Line type="monotone" dataKey={latestGreek.ceKey} name="CE" stroke="var(--c-accent)" strokeWidth={2} dot={false} connectNulls />
              <Line type="monotone" dataKey={latestGreek.peKey} name="PE" stroke="var(--c-blue)" strokeWidth={2} dot={false} connectNulls />
            </LineChart>
          </ResponsiveContainer>}
      </Card>

      <Card style={{ padding: 16 }}>
        <SectionTitle eyebrow="Quick sensitivity" title="What-if calculator" />
        <label style={fieldLabel}>Option side</label>
        <div style={{ display: "flex", gap: 6, margin: "6px 0 13px" }}>
          {(["CE", "PE"] as const).map((value) => <button key={value} onClick={() => setSide(value)} style={{ flex: 1, padding: 8, borderRadius: 6, border: "1px solid var(--c-border)", background: side === value ? "var(--c-hover)" : "transparent", color: side === value ? "var(--c-heading)" : "var(--c-text2)", fontWeight: 700 }}>{value}</button>)}
        </div>
        <label style={fieldLabel}>Index / futures move (points)</label>
        <input type="number" value={whatIfMove} onChange={(event) => setWhatIfMove(Number(event.target.value))} style={numberInput} />
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 9, marginTop: 11 }}>
          <div><label style={fieldLabel}>Holding time (hours)</label><input type="number" min={0} step={0.25} value={holdingHours} onChange={(event) => setHoldingHours(Number(event.target.value))} style={numberInput} /></div>
          <div><label style={fieldLabel}>Volatility change (points)</label><input type="number" step={0.25} value={volChange} onChange={(event) => setVolChange(Number(event.target.value))} style={numberInput} /></div>
        </div>
        <div style={{ padding: 12, background: "var(--c-hover)", borderRadius: 8, marginTop: 14 }}>
          <div style={{ color: "var(--c-text2)", fontSize: 10 }}>ESTIMATED OPTION PREMIUM CHANGE</div>
          <div style={{ color: whatIf == null ? "var(--c-text3)" : whatIf >= 0 ? "var(--c-green)" : "var(--c-red)", font: "700 22px 'Space Grotesk', sans-serif", marginTop: 4 }}>{whatIf == null ? "—" : `${whatIf >= 0 ? "+" : ""}${fmt(whatIf)}`}</div>
        </div>
        <p style={{ color: "var(--c-text3)", fontSize: 10, lineHeight: 1.45, margin: "10px 0 0" }}>
          Formula: delta×move + ½ gamma×move² + vega×vol change + theta×time. Intraday theta uses calendar-day scaling and is a rough estimate. Uses futures Greeks; index move is treated as a similar futures move.
        </p>
      </Card>
    </div>

    <Card style={{ padding: 16 }}>
      <SectionTitle eyebrow="Instrument master expiry · five strikes per side" title="ATM option ladder" right={current?.instrument?.strike_step ? <span style={{ color: "var(--c-text2)", fontSize: 10 }}>Master strike interval {fmt(current.instrument.strike_step, 2)}</span> : undefined} />
      <div style={{ color: "var(--c-text3)", fontSize: 10, margin: "-5px 0 10px" }}>Wide spread: above {fmt(current?.thresholds?.max_spread_percent ?? 5, 1)}% of midpoint · low volume: below {fmt(current?.thresholds?.minimum_option_volume ?? 1000, 0)} reported units · stale: older than {fmt(current?.thresholds?.stale_data_seconds ?? 90, 0)} seconds.</div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 980, fontSize: 10 }}>
          <thead><tr>{["Strike", "CE LTP", "Bid / Ask", "CE spread", "CE OI", "CE volume / risk", "PE LTP", "Bid / Ask", "PE spread", "PE OI", "PE volume / risk"].map((heading) => <th key={heading} style={tableHead}>{heading}</th>)}</tr></thead>
          <tbody>
            {[...new Set(current?.options.map((option) => option.strike) ?? [])].sort((a, b) => a - b).map((strike) => {
              const ce = current?.options.find((option) => option.strike === strike && option.right === "CE");
              const pe = current?.options.find((option) => option.strike === strike && option.right === "PE");
              return <tr key={strike} style={{ background: strike === current?.atm_strike ? "var(--c-hover)" : "transparent" }}>
                <td style={{ ...tableCell, color: strike === current?.atm_strike ? "var(--c-accent-text)" : "var(--c-heading)", fontWeight: 700 }}>{fmt(strike, 0)}{strike === current?.atm_strike ? " · ATM" : ""}</td>
                <td style={tableCell}>{fmt(ce?.ltp)}</td><td style={tableCell}>{fmt(ce?.bid)} / {fmt(ce?.ask)}</td><td style={riskCell((ce?.spread_percent ?? 0) > (current?.thresholds?.max_spread_percent ?? 5))}>{ce?.spread_percent == null ? "—" : `${fmt(ce.spread_percent, 1)}%`}</td><td style={tableCell}>{fmt(ce?.open_interest, 0)}</td><td style={riskCell(Boolean(ce?.liquidity_risks?.length))}>{fmt(ce?.volume, 0)}{ce?.liquidity_risks?.length ? ` · ${ce.liquidity_risks.join(", ")}` : ""}</td>
                <td style={tableCell}>{fmt(pe?.ltp)}</td><td style={tableCell}>{fmt(pe?.bid)} / {fmt(pe?.ask)}</td><td style={riskCell((pe?.spread_percent ?? 0) > (current?.thresholds?.max_spread_percent ?? 5))}>{pe?.spread_percent == null ? "—" : `${fmt(pe.spread_percent, 1)}%`}</td><td style={tableCell}>{fmt(pe?.open_interest, 0)}</td><td style={riskCell(Boolean(pe?.liquidity_risks?.length))}>{fmt(pe?.volume, 0)}{pe?.liquidity_risks?.length ? ` · ${pe.liquidity_risks.join(", ")}` : ""}</td>
              </tr>;
            })}
            {!current?.options.length && <tr><td colSpan={11} style={{ ...tableCell, padding: 20, textAlign: "center", color: "var(--c-text3)" }}>Waiting for Breeze option-chain data.</td></tr>}
          </tbody>
        </table>
      </div>
    </Card>

    {historyError && <div style={{ padding: "12px 14px", borderRadius: 8, background: "var(--c-red-bg)", color: "var(--c-red)", fontSize: 11, display: "flex", alignItems: "center", gap: 8 }}><AlertTriangle size={15} />{historyError}</div>}
    {current?.data_quality.missing.length ? <div style={{ padding: "12px 14px", borderRadius: 8, background: "var(--c-gold-bg)", color: "var(--c-gold)", fontSize: 11 }}><strong>Missing/stale:</strong> {current.data_quality.missing.join(" · ")}</div> : null}
    <div style={{ color: "var(--c-text3)", fontSize: 10, display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
      <span>{current?.vix_is_proxy ? "SENSEX uses NIFTY India VIX as a proxy." : "VIX reading is based on the NIFTY options volatility index."} Signals use closed candles and configured rules; they are informational.</span>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>{socketConnected ? <Wifi size={12} /> : <WifiOff size={12} />}{socketConnected ? "WebSocket connected" : "Reconnecting to market stream"}</span>
    </div>
  </div>;
}

const fieldLabel: CSSProperties = { display: "block", color: "var(--c-text2)", fontSize: 10, fontWeight: 600 };
const numberInput: CSSProperties = { width: "100%", boxSizing: "border-box", marginTop: 5, padding: "8px 9px", border: "1px solid var(--c-border)", borderRadius: 6, background: "var(--c-input)", color: "var(--c-text)", fontSize: 12 };
const tableHead: CSSProperties = { padding: "8px 7px", textAlign: "right", color: "var(--c-text3)", fontWeight: 700, borderBottom: "1px solid var(--c-border)", whiteSpace: "nowrap" };
const tableCell: CSSProperties = { padding: "9px 7px", textAlign: "right", color: "var(--c-text2)", borderBottom: "1px solid var(--c-border)", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" };
const riskCell = (risky: boolean): CSSProperties => ({ ...tableCell, color: risky ? "var(--c-gold)" : tableCell.color });
const detailStyle: CSSProperties = { borderTop: "1px solid var(--c-border)", marginTop: 12, paddingTop: 10, color: "var(--c-text2)" };
const detailSummary: CSSProperties = { color: "var(--c-accent-text)", cursor: "pointer", fontSize: 10, fontWeight: 700 };
const detailBody: CSSProperties = { color: "var(--c-text2)", fontSize: 10, lineHeight: 1.55, marginTop: 8 };
