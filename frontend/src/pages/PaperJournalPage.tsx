import { useCallback, useEffect, useMemo, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { AlertTriangle, BookOpenCheck, CircleDollarSign, Clock3, Plus, RefreshCw, TrendingDown, TrendingUp } from "lucide-react";

const API = "http://localhost:8000/api/v1/paper-journal";

type TradeStatus = "OPEN" | "CLOSED";
interface PaperTrade {
  id: number;
  symbol: "NIFTY" | "SENSEX";
  side: "CE" | "PE";
  strike: number | null;
  expiry_date: string | null;
  quantity: number;
  entry_price: number;
  entry_time: string;
  exit_price: number | null;
  exit_time: string | null;
  fees: number;
  pnl: number | null;
  status: TradeStatus;
  setup: string;
  strategy: string;
  market_condition: string;
  reason: string;
  notes: string | null;
}
interface GroupSummary {
  name: string;
  trades: number;
  wins: number;
  losses: number;
  win_rate: number;
  net_pnl: number;
  average_pnl: number;
}
interface Summary {
  total_trades: number;
  open_trades: number;
  closed_trades: number;
  wins: number;
  losses: number;
  win_rate: number;
  net_pnl: number;
  by_setup: GroupSummary[];
  by_strategy: GroupSummary[];
  by_market_condition: GroupSummary[];
}
type Draft = {
  symbol: PaperTrade["symbol"];
  side: PaperTrade["side"];
  strike: string;
  expiry_date: string;
  quantity: string;
  entry_price: string;
  fees: string;
  setup: string;
  strategy: string;
  market_condition: string;
  reason: string;
  notes: string;
};

const emptyDraft: Draft = {
  symbol: "NIFTY", side: "CE", strike: "", expiry_date: "", quantity: "1", entry_price: "", fees: "0",
  setup: "Opening range retest", strategy: "Opening range scalping", market_condition: "Trend day", reason: "", notes: "",
};

function money(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value < 0 ? "−" : ""}₹${Math.abs(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function dateTime(value: string): string {
  return new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
}
async function parseResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.detail ?? `Request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

function Metric({ label, value, detail, color, icon }: { label: string; value: string; detail: string; color?: string; icon: ReactNode }) {
  return <section style={{ ...panel, padding: 16, display: "flex", alignItems: "flex-start", gap: 12 }}>
    <span style={{ color: color ?? "var(--c-accent)", background: "var(--c-hover)", borderRadius: 9, padding: 9, display: "grid", placeItems: "center" }}>{icon}</span>
    <div><div style={eyebrow}>{label}</div><div style={{ color: color ?? "var(--c-heading)", font: "700 22px 'Space Grotesk', sans-serif", marginTop: 4, fontVariantNumeric: "tabular-nums" }}>{value}</div><div style={{ color: "var(--c-text3)", fontSize: 10, marginTop: 3 }}>{detail}</div></div>
  </section>;
}

function Breakdown({ title, rows }: { title: string; rows: GroupSummary[] }) {
  return <section style={{ ...panel, padding: 16, minWidth: 0 }}>
    <h2 style={sectionTitle}>{title}</h2>
    {!rows.length ? <div style={muted}>Close a paper trade to see results here.</div> : <div style={{ overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 430, fontSize: 11 }}>
        <thead><tr>{["Group", "Trades", "Win rate", "Net P&L", "Avg / trade"].map((label) => <th key={label} style={th}>{label}</th>)}</tr></thead>
        <tbody>{rows.map((row) => <tr key={row.name}>
          <td style={{ ...td, textAlign: "left", color: "var(--c-heading)", fontWeight: 600 }}>{row.name}</td><td style={td}>{row.trades}</td><td style={td}>{row.win_rate.toFixed(1)}%</td><td style={{ ...td, color: row.net_pnl >= 0 ? "var(--c-green)" : "var(--c-red)" }}>{money(row.net_pnl)}</td><td style={td}>{money(row.average_pnl)}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </section>;
}

function CloseTrade({ trade, onClose, busy }: { trade: PaperTrade; onClose: (id: number, exitPrice: number, fees: number) => void; busy: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [exitPrice, setExitPrice] = useState("");
  const [fees, setFees] = useState("0");
  if (!expanded) return <button type="button" onClick={() => setExpanded(true)} style={smallButton}>Close trade</button>;
  return <div style={{ display: "flex", gap: 5, justifyContent: "flex-end", minWidth: 210 }}>
    <input aria-label="Exit premium" type="number" min="0.01" step="0.05" placeholder="Exit ₹" value={exitPrice} onChange={(event) => setExitPrice(event.target.value)} style={{ ...input, width: 85 }} />
    <input aria-label="Additional fees" type="number" min="0" step="0.01" placeholder="Fees" value={fees} onChange={(event) => setFees(event.target.value)} style={{ ...input, width: 70 }} />
    <button type="button" disabled={busy || !Number(exitPrice)} onClick={() => onClose(trade.id, Number(exitPrice), Number(fees) || 0)} style={primaryButton}>{busy ? "…" : "Save"}</button>
    <button type="button" onClick={() => setExpanded(false)} style={smallButton}>×</button>
  </div>;
}

export default function PaperJournalPage() {
  const [trades, setTrades] = useState<PaperTrade[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [view, setView] = useState<"ALL" | TradeStatus>("ALL");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [closingId, setClosingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [tradeRows, summaryRow] = await Promise.all([
        fetch(`${API}/trades?limit=500`).then(parseResponse<PaperTrade[]>),
        fetch(`${API}/summary`).then(parseResponse<Summary>),
      ]);
      setTrades(tradeRows);
      setSummary(summaryRow);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load journal data");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const filteredTrades = useMemo(() => view === "ALL" ? trades : trades.filter((trade) => trade.status === view), [trades, view]);
  const updateDraft = <K extends keyof Draft>(key: K, value: string) => setDraft((current) => ({ ...current, [key]: value as Draft[K] }));

  async function createTrade(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const body = {
        symbol: draft.symbol,
        side: draft.side,
        strike: draft.strike ? Number(draft.strike) : null,
        expiry_date: draft.expiry_date || null,
        quantity: Number(draft.quantity),
        entry_price: Number(draft.entry_price),
        fees: Number(draft.fees || 0),
        setup: draft.setup.trim(),
        strategy: draft.strategy.trim(),
        market_condition: draft.market_condition.trim(),
        reason: draft.reason.trim(),
        notes: draft.notes.trim() || null,
      };
      await fetch(`${API}/trades`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(parseResponse<PaperTrade>);
      setDraft(emptyDraft);
      setNotice("Paper trade recorded. No broker order was placed.");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save this paper trade");
    } finally {
      setSaving(false);
    }
  }

  async function closeTrade(id: number, exitPrice: number, fees: number) {
    setClosingId(id);
    setError(null);
    try {
      await fetch(`${API}/trades/${id}/close`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ exit_price: exitPrice, additional_fees: fees }),
      }).then(parseResponse<PaperTrade>);
      setNotice("Paper trade closed and P&L recorded.");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not close this paper trade");
    } finally {
      setClosingId(null);
    }
  }

  return <main style={{ padding: 20, minHeight: "100%", display: "flex", flexDirection: "column", gap: 16, color: "var(--c-text)" }}>
    <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
      <div>
        <div style={{ display: "flex", alignItems: "center", gap: 9 }}><BookOpenCheck size={20} color="var(--c-accent)" /><h1 style={{ margin: 0, color: "var(--c-heading)", font: "700 24px 'Space Grotesk', sans-serif" }}>Paper Trading Journal</h1><span style={tag}>SIMULATED</span></div>
        <p style={{ color: "var(--c-text2)", margin: "6px 0 0", fontSize: 12 }}>Record the setup and reason, then review what worked across market conditions. Nothing here reaches your broker.</p>
      </div>
      <button type="button" onClick={() => void refresh()} disabled={loading} style={smallButton}><RefreshCw size={13} /> Refresh</button>
    </header>

    {error && <div role="alert" style={messageError}><AlertTriangle size={15} />{error}</div>}
    {notice && <div role="status" style={messageSuccess}>{notice}</div>}

    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(165px, 1fr))", gap: 10 }}>
      <Metric label="Net realized P&L" value={money(summary?.net_pnl)} detail="Closed trades, after recorded fees" color={summary && summary.net_pnl < 0 ? "var(--c-red)" : "var(--c-green)"} icon={<CircleDollarSign size={18} />} />
      <Metric label="Win rate" value={summary ? `${summary.win_rate.toFixed(1)}%` : "—"} detail={`${summary?.wins ?? 0} wins · ${summary?.losses ?? 0} losses`} icon={<TrendingUp size={18} />} />
      <Metric label="Open trades" value={String(summary?.open_trades ?? "—")} detail="Paper positions not yet closed" icon={<Clock3 size={18} />} />
      <Metric label="Trades logged" value={String(summary?.total_trades ?? "—")} detail={`${summary?.closed_trades ?? 0} closed`} icon={<TrendingDown size={18} />} />
    </div>

    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 12 }}>
      <Breakdown title="Results by strategy" rows={summary?.by_strategy ?? []} />
      <Breakdown title="Results by market condition" rows={summary?.by_market_condition ?? []} />
    </div>

    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 380px), 1fr))", gap: 12, alignItems: "start" }}>
      <section style={{ ...panel, padding: 17 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}><div><div style={eyebrow}>New entry</div><h2 style={{ ...sectionTitle, marginTop: 4 }}>Log a paper trade</h2></div><Plus size={17} color="var(--c-accent)" /></div>
        <form onSubmit={createTrade} style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <label style={label}>Index<select value={draft.symbol} onChange={(event) => updateDraft("symbol", event.target.value)} style={field}><option value="NIFTY">NIFTY</option><option value="SENSEX">SENSEX</option></select></label>
            <label style={label}>Option side<select value={draft.side} onChange={(event) => updateDraft("side", event.target.value)} style={field}><option value="CE">CE · Call</option><option value="PE">PE · Put</option></select></label>
            <label style={label}>Strike (optional)<input type="number" min="0" step="1" value={draft.strike} onChange={(event) => updateDraft("strike", event.target.value)} placeholder="e.g. 24500" style={field} /></label>
            <label style={label}>Expiry (optional)<input type="date" value={draft.expiry_date} onChange={(event) => updateDraft("expiry_date", event.target.value)} style={field} /></label>
            <label style={label}>Quantity<input type="number" min="1" step="1" required value={draft.quantity} onChange={(event) => updateDraft("quantity", event.target.value)} style={field} /></label>
            <label style={label}>Entry premium (₹)<input type="number" min="0.01" step="0.05" required value={draft.entry_price} onChange={(event) => updateDraft("entry_price", event.target.value)} placeholder="0.00" style={field} /></label>
            <label style={label}>Entry fees (₹)<input type="number" min="0" step="0.01" value={draft.fees} onChange={(event) => updateDraft("fees", event.target.value)} style={field} /></label>
          <label style={label}>Strategy<input list="paper-strategies" required value={draft.strategy} onChange={(event) => updateDraft("strategy", event.target.value)} placeholder="Opening range scalping" style={field} /><datalist id="paper-strategies"><option value="Opening range scalping" /><option value="Trend continuation" /><option value="Mean reversion" /><option value="Momentum breakout" /><option value="Manual" /></datalist></label>
          <label style={label}>Setup<input list="paper-setups" required value={draft.setup} onChange={(event) => updateDraft("setup", event.target.value)} placeholder="Break and retest" style={field} /><datalist id="paper-setups"><option value="Opening range retest" /><option value="Breakout" /><option value="Breakdown" /><option value="Pullback" /><option value="Reversal" /><option value="Other" /></datalist></label>
          </div>
          <label style={label}>Market condition<input list="market-conditions" required value={draft.market_condition} onChange={(event) => updateDraft("market_condition", event.target.value)} placeholder="Trend day" style={field} /><datalist id="market-conditions"><option value="Trend day" /><option value="Range-bound" /><option value="High volatility" /><option value="Low volatility" /><option value="Expiry day" /><option value="News driven" /></datalist></label>
          <label style={label}>Why did you take this trade?<textarea required minLength={1} maxLength={4000} rows={3} value={draft.reason} onChange={(event) => updateDraft("reason", event.target.value)} placeholder="Write the evidence and your plan before entry…" style={{ ...field, resize: "vertical" }} /></label>
          <label style={label}>Notes (optional)<textarea maxLength={4000} rows={2} value={draft.notes} onChange={(event) => updateDraft("notes", event.target.value)} placeholder="Anything to review after exit" style={{ ...field, resize: "vertical" }} /></label>
          <button type="submit" disabled={saving} style={{ ...primaryButton, justifyContent: "center", padding: "10px 12px" }}>{saving ? "Saving…" : "Record paper entry"}</button>
        </form>
      </section>

      <section style={{ ...panel, padding: 17, minWidth: 0 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
          <div><div style={eyebrow}>Trade history</div><h2 style={{ ...sectionTitle, marginTop: 4 }}>Your journal</h2></div>
          <div style={{ display: "flex", gap: 4 }}>{(["ALL", "OPEN", "CLOSED"] as const).map((filter) => <button key={filter} type="button" onClick={() => setView(filter)} style={{ ...filterButton, color: view === filter ? "var(--c-heading)" : "var(--c-text2)", background: view === filter ? "var(--c-hover)" : "transparent" }}>{filter === "ALL" ? "All" : filter === "OPEN" ? "Open" : "Closed"}</button>)}</div>
        </div>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", minWidth: 780, borderCollapse: "collapse", fontSize: 10 }}>
            <thead><tr>{["Trade", "Entry", "Exit", "Qty", "P&L", "Setup / condition", "Reason", "Action"].map((heading) => <th key={heading} style={th}>{heading}</th>)}</tr></thead>
            <tbody>
              {filteredTrades.map((trade) => <tr key={trade.id}>
                <td style={{ ...td, textAlign: "left" }}><strong style={{ color: "var(--c-heading)" }}>{trade.symbol} {trade.side}</strong><div style={muted}>{trade.strike ? `${trade.strike} · ` : ""}{trade.status}</div></td>
                <td style={td}><strong>{money(trade.entry_price)}</strong><div style={muted}>{dateTime(trade.entry_time)}</div></td>
                <td style={td}>{trade.exit_price == null ? "—" : <><strong>{money(trade.exit_price)}</strong><div style={muted}>{trade.exit_time ? dateTime(trade.exit_time) : ""}</div></>}</td>
                <td style={td}>{trade.quantity}</td>
                <td style={{ ...td, color: trade.pnl == null ? "var(--c-text3)" : trade.pnl >= 0 ? "var(--c-green)" : "var(--c-red)", fontWeight: 700 }}>{money(trade.pnl)}<div style={muted}>Fees {money(trade.fees)}</div></td>
                <td style={{ ...td, textAlign: "left" }}><div style={{ color: "var(--c-heading)" }}>{trade.strategy}</div><div style={muted}>Setup: {trade.setup} · {trade.market_condition}</div></td>
                <td style={{ ...td, textAlign: "left", whiteSpace: "normal", minWidth: 145, maxWidth: 230 }}><details><summary style={{ color: "var(--c-accent-text)", cursor: "pointer" }}>Read reason</summary><div style={{ color: "var(--c-text2)", marginTop: 5, lineHeight: 1.45 }}>{trade.reason}{trade.notes ? <div style={{ marginTop: 5, color: "var(--c-text3)" }}>{trade.notes}</div> : null}</div></details></td>
                <td style={td}>{trade.status === "OPEN" ? <CloseTrade trade={trade} onClose={(id, price, fees) => void closeTrade(id, price, fees)} busy={closingId === trade.id} /> : <span style={muted}>Recorded</span>}</td>
              </tr>)}
              {!loading && !filteredTrades.length && <tr><td colSpan={8} style={{ ...td, textAlign: "center", padding: 30, color: "var(--c-text3)" }}>No {view === "ALL" ? "paper trades" : `${view.toLowerCase()} trades`} yet. Log your first entry to start the journal.</td></tr>}
              {loading && <tr><td colSpan={8} style={{ ...td, textAlign: "center", padding: 30, color: "var(--c-text3)" }}>Loading journal…</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
    <footer style={{ color: "var(--c-text3)", fontSize: 10 }}>P&L = (exit premium − entry premium) × quantity − fees. Results exclude taxes and slippage unless added to fees. Paper trades are simulations only.</footer>
  </main>;
}

const panel: CSSProperties = { background: "var(--c-panel)", border: "1px solid var(--c-border)", borderRadius: 12 };
const eyebrow: CSSProperties = { color: "var(--c-text3)", fontSize: 10, fontWeight: 700, letterSpacing: 0.7, textTransform: "uppercase" };
const sectionTitle: CSSProperties = { margin: 0, color: "var(--c-heading)", font: "600 15px 'Space Grotesk', sans-serif" };
const muted: CSSProperties = { color: "var(--c-text3)", fontSize: 9, marginTop: 3 };
const label: CSSProperties = { display: "grid", gap: 5, color: "var(--c-text2)", fontSize: 10, fontWeight: 600 };
const field: CSSProperties = { width: "100%", minWidth: 0, boxSizing: "border-box", border: "1px solid var(--c-border)", borderRadius: 7, background: "var(--c-input)", color: "var(--c-text)", padding: "8px 9px", font: "500 11px 'DM Sans', sans-serif" };
const th: CSSProperties = { color: "var(--c-text3)", textAlign: "right", padding: "8px 7px", borderBottom: "1px solid var(--c-border)", whiteSpace: "nowrap", fontWeight: 700 };
const td: CSSProperties = { color: "var(--c-text2)", textAlign: "right", verticalAlign: "top", padding: "10px 7px", borderBottom: "1px solid var(--c-border)", fontVariantNumeric: "tabular-nums" };
const smallButton: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 9px", border: "1px solid var(--c-border)", borderRadius: 7, background: "var(--c-panel)", color: "var(--c-text2)", cursor: "pointer", fontSize: 10, fontWeight: 700, whiteSpace: "nowrap" };
const primaryButton: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 9px", border: "1px solid var(--c-accent)", borderRadius: 7, background: "var(--c-accent)", color: "var(--c-accent-contrast, #fff)", cursor: "pointer", fontSize: 10, fontWeight: 700, whiteSpace: "nowrap" };
const filterButton: CSSProperties = { border: "1px solid var(--c-border)", borderRadius: 6, padding: "6px 9px", cursor: "pointer", fontSize: 10, fontWeight: 700 };
const messageError: CSSProperties = { display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", borderRadius: 8, background: "var(--c-red-bg)", color: "var(--c-red)", fontSize: 11 };
const messageSuccess: CSSProperties = { padding: "10px 12px", borderRadius: 8, background: "var(--c-green-bg)", color: "var(--c-green)", fontSize: 11 };
const tag: CSSProperties = { borderRadius: 5, padding: "4px 6px", background: "var(--c-blue-bg)", color: "var(--c-blue)", fontSize: 9, fontWeight: 800, letterSpacing: 0.4 };
