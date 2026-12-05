import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { Activity, BriefcaseBusiness, Clock3, RefreshCw, ShieldCheck, TrendingUp, Wifi, WifiOff } from "lucide-react";
import { Link } from "react-router-dom";
import { fetchStrategies, type StrategyResponse } from "../api/strategies";
import morningBackground from "../assets/morning-bg.png";
import afternoonBackground from "../assets/afternoon-bg.png";
import eveningBackground from "../assets/evening-bg.png";

const API = "http://localhost:8000/api/v1";
const WS = "ws://localhost:8000/api/v1/ws/market";

interface Snapshot {
  type: string;
  symbol: "NIFTY" | "SENSEX";
  timestamp: string;
  market_status: "OPEN" | "CLOSED";
  spot: number | null;
  decision: string;
  india_vix: { value: number | null; change_points: number | null; falling: boolean | null } | null;
  data_quality: { stale: boolean; missing: string[] };
}
interface PaperTrade {
  id: number;
  status: "OPEN" | "CLOSED";
  entry_time: string;
  exit_time: string | null;
  pnl: number | null;
}
interface PaperSummary {
  total_trades: number;
  open_trades: number;
  closed_trades: number;
  wins: number;
  losses: number;
  win_rate: number;
  net_pnl: number;
}

function fmt(value: number | null | undefined, digits = 2): string {
  return value == null || !Number.isFinite(value) ? "—" : value.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function rupees(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value < 0 ? "−" : ""}₹${Math.abs(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function timeLabel(value: string): string {
  return new Date(value).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}
function isFresh(snapshot: Snapshot | undefined): boolean {
  if (!snapshot || snapshot.market_status !== "OPEN" || snapshot.data_quality.stale) return false;
  const age = Date.now() - new Date(snapshot.timestamp).getTime();
  return age >= -5000 && age <= 90_000;
}
async function responseJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response.json() as Promise<T>;
}

function Metric({ label, value, detail, icon: Icon, tone = "var(--c-accent)" }: { label: string; value: string; detail: string; icon: typeof Activity; tone?: string }) {
  return <article style={{ ...panel, padding: 16, display: "flex", gap: 12, alignItems: "flex-start" }}>
    <span style={{ display: "grid", placeItems: "center", borderRadius: 9, padding: 9, color: tone, background: "var(--c-hover)" }}><Icon size={18} /></span>
    <div style={{ minWidth: 0 }}><div style={eyebrow}>{label}</div><strong style={{ display: "block", color: tone === "var(--c-accent)" ? "var(--c-heading)" : tone, font: "700 22px 'Space Grotesk', sans-serif", marginTop: 4, fontVariantNumeric: "tabular-nums" }}>{value}</strong><div style={muted}>{detail}</div></div>
  </article>;
}

function CumulativeChart({ trades }: { trades: PaperTrade[] }) {
  const closed = trades.filter((trade) => trade.status === "CLOSED" && trade.pnl != null && trade.exit_time).sort((a, b) => (a.exit_time ?? "").localeCompare(b.exit_time ?? ""));
  if (!closed.length) return <div style={{ height: 205, display: "grid", placeItems: "center", color: "var(--c-text3)", fontSize: 12, textAlign: "center", padding: 20 }}>No closed paper trades in the journal yet.<br />Your cumulative P&amp;L curve will appear here.</div>;

  let running = 0;
  const values = [0, ...closed.map((trade) => (running += trade.pnl ?? 0))];
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const points = values.map((value, index) => {
    const x = (index / Math.max(values.length - 1, 1)) * 620;
    const y = 150 - ((value - min) / span) * 130;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  const area = `0,160 ${points} 620,160`;
  const positive = values[values.length - 1] >= 0;
  const color = positive ? "var(--c-green)" : "var(--c-red)";
  return <div>
    <svg viewBox="0 0 620 165" preserveAspectRatio="none" style={{ width: "100%", height: 205, display: "block" }} aria-label="Cumulative paper trade P&L chart">
      <line x1="0" x2="620" y1={150 - ((0 - min) / span) * 130} y2={150 - ((0 - min) / span) * 130} stroke="var(--c-border)" strokeDasharray="4 5" />
      <polygon points={area} fill={color} opacity="0.09" />
      <polyline points={points} fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
    <div style={{ display: "flex", justifyContent: "space-between", color: "var(--c-text3)", fontSize: 10 }}><span>First recorded exit</span><span>{closed.length} closed trades · cumulative {rupees(values.at(-1))}</span><span>Latest exit</span></div>
  </div>;
}

export default function HomePage() {
  const [now, setNow] = useState(() => new Date());
  const [snapshots, setSnapshots] = useState<Snapshot[]>([]);
  const [strategies, setStrategies] = useState<StrategyResponse[]>([]);
  const [trades, setTrades] = useState<PaperTrade[]>([]);
  const [paperSummary, setPaperSummary] = useState<PaperSummary | null>(null);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<string[]>([]);

  const refresh = useCallback(async () => {
    const outcomes = await Promise.allSettled([
      Promise.all([
        fetch(`${API}/live-market/decision-desk/NIFTY/today`).then(responseJson<Snapshot[]>),
        fetch(`${API}/live-market/decision-desk/SENSEX/today`).then(responseJson<Snapshot[]>),
      ]),
      fetchStrategies(),
      fetch(`${API}/paper-journal/trades?limit=2000`).then(responseJson<PaperTrade[]>),
      fetch(`${API}/paper-journal/summary`).then(responseJson<PaperSummary>),
    ]);
    const nextErrors: string[] = [];
    const history = outcomes[0];
    if (history.status === "fulfilled") setSnapshots((current) => mergeSnapshots(current, [...history.value[0], ...history.value[1]]));
    else nextErrors.push("Live market history unavailable");
    if (outcomes[1].status === "fulfilled") setStrategies(outcomes[1].value);
    else nextErrors.push("Strategy records unavailable");
    if (outcomes[2].status === "fulfilled") setTrades(outcomes[2].value);
    else nextErrors.push("Paper journal trades unavailable");
    if (outcomes[3].status === "fulfilled") setPaperSummary(outcomes[3].value);
    else nextErrors.push("Paper journal summary unavailable");
    setErrors(nextErrors);
    setLoading(false);
  }, []);

  useEffect(() => {
    const clock = window.setInterval(() => setNow(new Date()), 1000);
    const refreshTimer = window.setInterval(() => void refresh(), 60_000);
    void refresh();
    return () => { window.clearInterval(clock); window.clearInterval(refreshTimer); };
  }, [refresh]);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let socket: WebSocket | undefined;
    const connect = () => {
      socket = new WebSocket(WS);
      socket.onopen = () => setConnected(true);
      socket.onclose = () => { setConnected(false); if (!stopped) timer = window.setTimeout(connect, 3000); };
      socket.onerror = () => setConnected(false);
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data) as Snapshot;
          if (message.type === "decision_desk_snapshot" && (message.symbol === "NIFTY" || message.symbol === "SENSEX")) {
            setSnapshots((current) => mergeSnapshots(current, [message]));
          }
        } catch (error) { console.error("Invalid market snapshot", error); }
      };
    };
    connect();
    return () => { stopped = true; if (timer) window.clearTimeout(timer); socket?.close(); };
  }, []);

  const sortedSnapshots = useMemo(() => [...snapshots].sort((a, b) => a.timestamp.localeCompare(b.timestamp)), [snapshots]);
  const latest = useMemo(() => ({
    NIFTY: [...sortedSnapshots].reverse().find((item) => item.symbol === "NIFTY"),
    SENSEX: [...sortedSnapshots].reverse().find((item) => item.symbol === "SENSEX"),
  }), [sortedSnapshots]);
  const recentReadings = useMemo(() => [...sortedSnapshots].reverse().slice(0, 6), [sortedSnapshots]);
  const activeStrategies = strategies.filter((strategy) => strategy.enabled).length;
  const currentHour = Number(new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false }).format(now));
  const timeOfDay = currentHour >= 5 && currentHour < 12 ? "morning" : currentHour < 17 ? "afternoon" : "evening";
  const greeting = timeOfDay === "morning" ? "Good morning" : timeOfDay === "afternoon" ? "Good afternoon" : "Good evening";
  const welcomeBackground = timeOfDay === "morning" ? morningBackground : timeOfDay === "afternoon" ? afternoonBackground : eveningBackground;
  const marketRows = [
    { name: "NIFTY 50", snapshot: latest.NIFTY },
    { name: "SENSEX", snapshot: latest.SENSEX },
  ];
  const allFresh = isFresh(latest.NIFTY) || isFresh(latest.SENSEX);

  return <main style={{ padding: 20, display: "flex", flexDirection: "column", gap: 14, color: "var(--c-text)", minHeight: "100%" }}>
    <section style={{ ...panel, padding: "20px 22px", minHeight: 96, backgroundImage: `linear-gradient(90deg, rgba(8, 17, 33, .86) 0%, rgba(8, 17, 33, .65) 52%, rgba(8, 17, 33, .25) 100%), url(${welcomeBackground})`, backgroundSize: "cover", backgroundPosition: "center", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 18, flexWrap: "wrap" }}>
      <div><div style={{ ...eyebrow, color: "rgba(255,255,255,.78)" }}>TRADESENSE AI · LIVE WORKSPACE</div><h1 style={{ margin: "7px 0 4px", color: "#FFFFFF", textShadow: "0 2px 8px rgba(0,0,0,.4)", font: "700 26px 'Space Grotesk', sans-serif" }}>{greeting}</h1><p style={{ margin: 0, color: "rgba(255,255,255,.9)", textShadow: "0 1px 5px rgba(0,0,0,.35)", fontSize: 12 }}>Dashboard figures come from the live market feed and saved paper journal.</p></div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ ...statusBadge, color: connected ? "var(--c-green)" : "var(--c-text2)" }}>{connected ? <Wifi size={13} /> : <WifiOff size={13} />}{connected ? "Market stream connected" : "Market stream disconnected"}</span>
        <span style={statusBadge}><Clock3 size={13} />{timeLabel(now.toISOString())} IST</span>
        <button onClick={() => void refresh()} style={iconButton} aria-label="Refresh dashboard"><RefreshCw size={14} /></button>
      </div>
    </section>

    {errors.length > 0 && <div role="status" style={errorBanner}><ShieldCheck size={15} />Some database or feed sections could not load: {errors.join(" · ")}. Empty sections below are not sample data.</div>}

    <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
      <Metric label="Paper P&L" value={rupees(paperSummary?.net_pnl)} detail="Closed journal trades · after recorded fees" icon={TrendingUp} tone={paperSummary && paperSummary.net_pnl < 0 ? "var(--c-red)" : "var(--c-green)"} />
      <Metric label="Paper win rate" value={paperSummary ? `${fmt(paperSummary.win_rate, 1)}%` : "—"} detail={`${paperSummary?.wins ?? 0} wins / ${paperSummary?.closed_trades ?? 0} closed trades`} icon={Activity} tone="var(--c-blue)" />
      <Metric label="Active strategies" value={loading ? "…" : `${activeStrategies} / ${strategies.length}`} detail="Saved strategy configurations" icon={ShieldCheck} />
      <Metric label="Open paper trades" value={paperSummary ? String(paperSummary.open_trades) : "—"} detail="From your paper journal" icon={BriefcaseBusiness} />
    </section>

    <section style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.45fr) minmax(280px, 0.8fr)", gap: 12, alignItems: "start" }}>
      <section style={{ ...panel, padding: 16, minWidth: 0 }}>
        <div style={sectionHeading}><div><div style={eyebrow}>DATABASE · REALIZED PAPER TRADES</div><h2 style={title}>Cumulative paper P&amp;L</h2></div><Link to="/paper-journal" style={textLink}>Open journal →</Link></div>
        <CumulativeChart trades={trades} />
      </section>
      <section style={{ ...panel, padding: 16 }}>
        <div style={sectionHeading}><div><div style={eyebrow}>BREEZE DECISION DESK</div><h2 style={title}>Market watch</h2></div><Link to="/live-market" style={textLink}>Details →</Link></div>
        <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
          {marketRows.map(({ name, snapshot }) => <div key={name} style={marketRow}>
            <div><strong style={{ color: "var(--c-heading)", fontSize: 12 }}>{name}</strong><div style={muted}>{snapshot ? `${isFresh(snapshot) ? "Live" : "Saved reading / stale"} · ${timeLabel(snapshot.timestamp)} IST` : "No saved reading"}</div></div>
            <strong style={{ color: "var(--c-heading)", fontVariantNumeric: "tabular-nums" }}>{fmt(snapshot?.spot)}</strong>
          </div>)}
          <div style={marketRow}><div><strong style={{ color: "var(--c-heading)", fontSize: 12 }}>India VIX</strong><div style={muted}>NIFTY options volatility index</div></div><div style={{ textAlign: "right" }}><strong style={{ color: "var(--c-heading)" }}>{fmt(latest.NIFTY?.india_vix?.value)}</strong><div style={{ ...muted, color: latest.NIFTY?.india_vix?.change_points != null && latest.NIFTY.india_vix.change_points < 0 ? "var(--c-green)" : "var(--c-text3)" }}>{latest.NIFTY?.india_vix?.change_points == null ? "—" : `${latest.NIFTY.india_vix.change_points >= 0 ? "+" : ""}${fmt(latest.NIFTY.india_vix.change_points)} points`}</div></div></div>
        </div>
        <div style={{ ...muted, marginTop: 10 }}>{allFresh ? "At least one index has a fresh open-market reading." : "No fresh open-market index reading is available right now."}</div>
      </section>
    </section>

    <section style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.3fr) minmax(280px, 0.7fr)", gap: 12, alignItems: "start" }}>
      <section style={{ ...panel, padding: 16, minWidth: 0 }}>
        <div style={sectionHeading}><div><div style={eyebrow}>SAVED ONCE PER MINUTE</div><h2 style={title}>Recent Decision Desk readings</h2></div><span style={{ ...statusBadge, color: connected ? "var(--c-green)" : "var(--c-text2)" }}>{connected ? <Wifi size={12} /> : <WifiOff size={12} />}{connected ? "Live updates" : "Saved history"}</span></div>
        {!recentReadings.length ? <Empty message="No saved readings are available yet. The backend will show them here after its Decision Desk service stores its first snapshot." /> : <div style={{ display: "grid", gap: 7, marginTop: 12 }}>
          {recentReadings.map((item) => <div key={`${item.symbol}:${item.timestamp}`} style={readingRow}>
            <div><strong style={{ color: "var(--c-heading)", fontSize: 11 }}>{item.symbol}</strong><span style={muted}> · {timeLabel(item.timestamp)} IST</span><div style={muted}>Spot {fmt(item.spot)}{item.data_quality.missing.length ? ` · ${item.data_quality.missing.length} input gaps` : " · inputs complete"}</div></div>
            <span style={{ ...decisionBadge, color: item.decision === "Consider CE" ? "var(--c-green)" : item.decision === "Consider PE" ? "var(--c-red)" : item.decision === "High risk" ? "var(--c-gold)" : "var(--c-text2)" }}>{item.decision}</span>
          </div>)}
        </div>}
      </section>
      <section style={{ ...panel, padding: 16, minWidth: 0 }}>
        <div style={sectionHeading}><div><div style={eyebrow}>DATABASE</div><h2 style={title}>Saved strategies</h2></div><Link to="/strategies" style={textLink}>Manage →</Link></div>
        {loading ? <Empty message="Loading saved strategies…" /> : strategies.length === 0 ? <Empty message="No strategies are stored yet. Create one to see it on your dashboard." /> : <div style={{ display: "grid", gap: 8, marginTop: 12 }}>
          {strategies.slice(0, 6).map((strategy) => <div key={strategy.id} style={strategyRow}>
            <div><strong style={{ color: "var(--c-heading)", fontSize: 11 }}>{strategy.name}</strong><div style={muted}>{strategy.strategy_type} · {strategy.timeframe}</div></div>
            <span style={{ ...decisionBadge, color: strategy.enabled ? "var(--c-green)" : "var(--c-text3)" }}>{strategy.enabled ? "Enabled" : "Paused"}</span>
          </div>)}
        </div>}
      </section>
    </section>

    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, color: "var(--c-text3)", fontSize: 10, flexWrap: "wrap" }}><span>Only live Breeze readings and records returned by the backend are shown. No portfolio broker account is connected to these metrics.</span><span>{connected ? "WebSocket connected" : "WebSocket reconnecting"} · database refresh every 60 seconds</span></div>
  </main>;
}

function mergeSnapshots(current: Snapshot[], incoming: Snapshot[]): Snapshot[] {
  const items = new Map<string, Snapshot>();
  [...current, ...incoming].forEach((snapshot) => items.set(`${snapshot.symbol}:${snapshot.timestamp}`, snapshot));
  return [...items.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}
function Empty({ message }: { message: string }) { return <div style={{ padding: "20px 8px", color: "var(--c-text3)", fontSize: 11, lineHeight: 1.5 }}>{message}</div>; }

const panel: CSSProperties = { border: "1px solid var(--c-border)", borderRadius: 12, background: "var(--c-panel)" };
const eyebrow: CSSProperties = { color: "var(--c-text3)", fontSize: 9, fontWeight: 800, letterSpacing: 0.9 };
const title: CSSProperties = { color: "var(--c-heading)", font: "600 15px 'Space Grotesk', sans-serif", margin: "4px 0 0" };
const muted: CSSProperties = { color: "var(--c-text3)", fontSize: 9, marginTop: 4 };
const sectionHeading: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 };
const statusBadge: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 9px", border: "1px solid rgba(255,255,255,.32)", borderRadius: 7, color: "#FFFFFF", background: "rgba(8,17,33,.52)", backdropFilter: "blur(8px)", fontSize: 10, fontWeight: 700, whiteSpace: "nowrap" };
const textLink: CSSProperties = { color: "var(--c-accent-text)", fontSize: 10, textDecoration: "none", fontWeight: 700, whiteSpace: "nowrap" };
const marketRow: CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, borderBottom: "1px solid var(--c-border)", padding: "9px 2px" };
const readingRow: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "9px 10px", border: "1px solid var(--c-border)", borderRadius: 8, background: "var(--c-raised)" };
const strategyRow: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "9px 2px", borderBottom: "1px solid var(--c-border)" };
const decisionBadge: CSSProperties = { fontSize: 9, fontWeight: 800, padding: "5px 7px", borderRadius: 6, background: "var(--c-hover)", whiteSpace: "nowrap" };
const iconButton: CSSProperties = { display: "grid", placeItems: "center", padding: 8, border: "1px solid rgba(255,255,255,.32)", borderRadius: 7, background: "rgba(8,17,33,.52)", color: "#FFFFFF", backdropFilter: "blur(8px)", cursor: "pointer" };
const errorBanner: CSSProperties = { display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", borderRadius: 8, background: "var(--c-gold-bg)", color: "var(--c-gold)", fontSize: 10 };
