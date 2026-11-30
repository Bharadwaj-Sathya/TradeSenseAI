import { useEffect, useId, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart2,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Crosshair,
  RefreshCw,
  Search,
  TrendingDown,
  TrendingUp,
  XCircle,
  Zap,
} from "lucide-react";
import {
  fetchBacktestSummary,
  fetchBacktestsForScan,
  fetchRecentScans,
  runManualBacktest,
  runScan,
  type BacktestResultResponse,
  type BacktestSummary,
  type FullScanResponse,
  type ManualBacktestRequest,
  type OptionScanResponse,
  type ScanRequest,
} from "../api/optionsAnalysis";

// ─── Constants ────────────────────────────────────────────────────────────────

const UNDERLYINGS = ["NIFTY", "BANKNIFTY", "SENSEX"] as const;
const TIMEFRAMES  = ["1m", "3m", "5m", "15m"] as const;
const EXIT_REASONS: Record<string, { label: string; color: string }> = {
  TARGET:          { label: "Target Hit",      color: "var(--c-green)" },
  STOPLOSS:        { label: "Stop Loss",        color: "var(--c-red)"   },
  SIGNAL_REVERSAL: { label: "Signal Flip",      color: "var(--c-gold)"  },
  TIMEOUT:         { label: "Timeout",          color: "var(--c-blue)"  },
  EOD:             { label: "End of Data",       color: "var(--c-text3)" },
};

// ─── Small helpers ────────────────────────────────────────────────────────────

function fmt(n: number | null | undefined, decimals = 2): string {
  if (n == null) return "—";
  return n.toLocaleString("en-IN", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "2-digit",
  });
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function fmtDateTime(iso: string): string {
  return `${fmtDate(iso)} ${fmtTime(iso)}`;
}

// ─── Signal badge ─────────────────────────────────────────────────────────────

function SignalBadge({ direction, score }: { direction: string; score: number }) {
  if (direction === "BULLISH") {
    return (
      <span className="opt-signal-badge opt-signal-bull">
        <TrendingUp size={10} /> BULLISH ({score})
      </span>
    );
  }
  if (direction === "BEARISH") {
    return (
      <span className="opt-signal-badge opt-signal-bear">
        <TrendingDown size={10} /> BEARISH ({score})
      </span>
    );
  }
  return (
    <span className="opt-signal-badge opt-signal-none">
      NO TRADE ({score})
    </span>
  );
}

// ─── Option type badge ────────────────────────────────────────────────────────

function OptionBadge({ type }: { type: string }) {
  const isCE = type === "CE";
  return (
    <span className={`opt-type-badge ${isCE ? "opt-type-ce" : "opt-type-pe"}`}>
      {type}
    </span>
  );
}

// ─── Exit reason badge ────────────────────────────────────────────────────────

function ExitBadge({ reason }: { reason: string }) {
  const cfg = EXIT_REASONS[reason] ?? { label: reason, color: "var(--c-text3)" };
  return (
    <span className="opt-exit-badge" style={{ color: cfg.color, borderColor: cfg.color }}>
      {cfg.label}
    </span>
  );
}

// ─── Sparkline (mini P&L line) ────────────────────────────────────────────────

function MiniSparkline({ value }: { value: number }) {
  const uid = useId().replace(/:/g, "");
  const color = value >= 0 ? "var(--c-green)" : "var(--c-red)";
  const pts = Array.from({ length: 8 }, (_, i) => {
    const progress = i / 7;
    const jitter = Math.sin(i * 2.1 + Math.abs(value)) * 3;
    return value >= 0
      ? 20 - progress * 14 - jitter + 10
      : 6 + progress * 14 + jitter;
  });
  const max = Math.max(...pts); const min = Math.min(...pts);
  const W = 60; const H = 24;
  const mapped = pts.map((v, i) => ({
    x: (i / 7) * W,
    y: H - ((v - min) / (max - min || 1)) * (H - 4) - 2,
  }));
  let d = `M${mapped[0].x},${mapped[0].y}`;
  for (let i = 1; i < mapped.length; i++) {
    const prev = mapped[i - 1];
    const cur = mapped[i];
    d += ` C${prev.x + 7},${prev.y} ${cur.x - 7},${cur.y} ${cur.x},${cur.y}`;
  }
  const area = `${d} L${mapped[mapped.length - 1].x},${H} L0,${H} Z`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ display: "block" }}>
      <defs>
        <linearGradient id={`sg-${uid}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.3" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#sg-${uid})`} />
      <path d={d} fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

// ─── Indicator row ────────────────────────────────────────────────────────────

function IndicatorRow({
  label, value, suffix = "", highlight,
}: {
  label: string; value: number | null; suffix?: string; highlight?: boolean;
}) {
  return (
    <div className="opt-ind-row">
      <span>{label}</span>
      <strong style={{ color: highlight ? "var(--c-accent-text)" : undefined }}>
        {value != null ? `${fmt(value, 4)}${suffix}` : "—"}
      </strong>
    </div>
  );
}

// ─── Scan Result Card ─────────────────────────────────────────────────────────

function ScanCard({
  scan,
  selected,
  onClick,
}: {
  scan: OptionScanResponse;
  selected: boolean;
  onClick: () => void;
}) {
  const isNoTrade = scan.signal_direction === "NO_TRADE";
  return (
    <article
      className={`opt-scan-card ${selected ? "opt-scan-card-selected" : ""}`}
      onClick={onClick}
    >
      <div className="opt-scan-card-top">
        <div className="opt-scan-card-symbol">
          <strong>{scan.underlying}</strong>
          <span>{scan.timeframe}</span>
        </div>
        <SignalBadge direction={scan.signal_direction} score={scan.signal_score} />
      </div>

      {!isNoTrade && (
        <>
          <div className="opt-scan-card-strike">
            <OptionBadge type={scan.option_type} />
            <span className="opt-scan-strike">{fmt(scan.strike_price, 0)}</span>
            <span className="opt-scan-reason">{scan.strike_selection_reason}</span>
          </div>

          <div className="opt-scan-card-quote">
            <div>
              <span>LTP</span>
              <strong>{scan.option_ltp != null ? fmt(scan.option_ltp) : "—"}</strong>
            </div>
            <div>
              <span>OI</span>
              <strong>{scan.option_oi != null ? (scan.option_oi / 1000).toFixed(1) + "K" : "—"}</strong>
            </div>
            <div>
              <span>IV</span>
              <strong>{scan.implied_volatility != null ? fmt(scan.implied_volatility, 1) + "%" : "—"}</strong>
            </div>
          </div>
        </>
      )}

      {isNoTrade && (
        <p className="opt-scan-notrade">No trade signal — holding</p>
      )}

      <div className="opt-scan-card-footer">
        <Clock size={9} />
        {fmtDateTime(scan.scanned_at)}
        {scan.is_backtested && (
          <span className="opt-scan-bt-badge">
            <CheckCircle2 size={9} /> Backtested
          </span>
        )}
      </div>
    </article>
  );
}

// ─── Backtest Result Row ──────────────────────────────────────────────────────

function BacktestRow({
  bt,
  selected,
  onClick,
}: {
  bt: BacktestResultResponse;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <tr
      className={`opt-bt-row ${selected ? "opt-bt-row-selected" : ""}`}
      onClick={onClick}
      style={{ cursor: "pointer" }}
    >
      <td>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span className={bt.is_profit ? "positive" : "negative"}>
            {bt.is_profit ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
          </span>
          <span style={{ fontSize: 11, color: "var(--c-text2)" }}>
            {fmtDateTime(bt.entry_time)}
          </span>
        </div>
      </td>
      <td>
        <SignalBadge direction={bt.entry_signal} score={0} />
      </td>
      <td style={{ fontFamily: "monospace", fontSize: 12 }}>
        {fmt(bt.entry_price, 2)}
      </td>
      <td style={{ fontFamily: "monospace", fontSize: 12 }}>
        {fmt(bt.exit_price, 2)}
      </td>
      <td>
        <ExitBadge reason={bt.exit_reason} />
      </td>
      <td>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <MiniSparkline value={bt.pnl_points} />
          <span
            className={bt.is_profit ? "positive" : "negative"}
            style={{ fontWeight: 700, fontFamily: "monospace", fontSize: 12 }}
          >
            {bt.pnl_points >= 0 ? "+" : ""}
            {fmt(bt.pnl_points)} pts
          </span>
        </div>
      </td>
      <td style={{ color: "var(--c-text3)", fontSize: 11 }}>
        {bt.total_bars_held} bars
      </td>
    </tr>
  );
}

// ─── Summary Stat Box ─────────────────────────────────────────────────────────

function StatBox({
  label, value, sub, positive,
}: {
  label: string; value: string; sub?: string; positive?: boolean;
}) {
  return (
    <div className="opt-stat-box">
      <span>{label}</span>
      <strong
        className={
          positive === true ? "positive" : positive === false ? "negative" : ""
        }
      >
        {value}
      </strong>
      {sub && <em>{sub}</em>}
    </div>
  );
}

// ─── Scan Form ────────────────────────────────────────────────────────────────

interface ScanFormValues {
  underlying: (typeof UNDERLYINGS)[number];
  timeframe: (typeof TIMEFRAMES)[number];
  expiry_offset_weeks: number;
  strike_offset: number;
  lot_size: number;
  run_backtest: boolean;
}

function ScanForm({
  onResult,
  loading,
  setLoading,
}: {
  onResult: (r: FullScanResponse) => void;
  loading: boolean;
  setLoading: (v: boolean) => void;
}) {
  const [form, setForm] = useState<ScanFormValues>({
    underlying: "NIFTY",
    timeframe: "5m",
    expiry_offset_weeks: 0,
    strike_offset: 0,
    lot_size: 1,
    run_backtest: true,
  });
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof ScanFormValues>(k: K, v: ScanFormValues[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const req: ScanRequest = {
        underlying: form.underlying,
        timeframe: form.timeframe,
        expiry_offset_weeks: form.expiry_offset_weeks,
        strike_offset: form.strike_offset,
        lot_size: form.lot_size,
        run_backtest: form.run_backtest,
      };
      const result = await runScan(req);
      onResult(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Scan failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <form className="opt-scan-form" onSubmit={submit}>
      <div className="opt-sf-title">
        <Crosshair size={14} />
        Find Trade
      </div>

      {/* Underlying */}
      <div className="opt-sf-field">
        <label>Underlying</label>
        <div className="opt-sf-toggle-group">
          {UNDERLYINGS.map((u) => (
            <button
              key={u}
              type="button"
              className={`opt-sf-toggle ${form.underlying === u ? "active" : ""}`}
              onClick={() => set("underlying", u)}
            >
              {u}
            </button>
          ))}
        </div>
      </div>

      {/* Timeframe */}
      <div className="opt-sf-field">
        <label>Timeframe</label>
        <div className="opt-sf-toggle-group">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              className={`opt-sf-toggle ${form.timeframe === tf ? "active" : ""}`}
              onClick={() => set("timeframe", tf)}
            >
              {tf}
            </button>
          ))}
        </div>
      </div>

      {/* Expiry */}
      <div className="opt-sf-field">
        <label>
          Expiry
          <em>weeks out</em>
        </label>
        <div className="opt-sf-toggle-group">
          {[0, 1, 2, 3].map((n) => (
            <button
              key={n}
              type="button"
              className={`opt-sf-toggle ${form.expiry_offset_weeks === n ? "active" : ""}`}
              onClick={() => set("expiry_offset_weeks", n)}
            >
              {n === 0 ? "Current" : `+${n}W`}
            </button>
          ))}
        </div>
      </div>

      {/* Strike offset */}
      <div className="opt-sf-field">
        <label>
          Strike
          <em>from ATM</em>
        </label>
        <div className="opt-sf-toggle-group">
          {[-2, -1, 0, 1, 2].map((n) => (
            <button
              key={n}
              type="button"
              className={`opt-sf-toggle ${form.strike_offset === n ? "active" : ""}`}
              onClick={() => set("strike_offset", n)}
            >
              {n === 0 ? "ATM" : n > 0 ? `OTM ${n}` : `ITM ${Math.abs(n)}`}
            </button>
          ))}
        </div>
      </div>

      {/* Lot size */}
      <div className="opt-sf-field">
        <label>Lots</label>
        <input
          className="opt-sf-input"
          type="number"
          min={1}
          max={50}
          value={form.lot_size}
          onChange={(e) => set("lot_size", Number(e.target.value))}
        />
      </div>

      {/* Backtest toggle */}
      <div className="opt-sf-toggle-row">
        <label className="opt-sf-label-inline">
          <input
            type="checkbox"
            checked={form.run_backtest}
            onChange={(e) => set("run_backtest", e.target.checked)}
          />
          Auto-backtest
        </label>
        <span className="opt-sf-hint">Run backtest after scan</span>
      </div>

      {error && (
        <div className="opt-sf-error">
          <AlertTriangle size={12} /> {error}
        </div>
      )}

      <button className="opt-sf-submit" type="submit" disabled={loading}>
        {loading ? (
          <>
            <RefreshCw size={13} className="sd-spin" /> Scanning…
          </>
        ) : (
          <>
            <Search size={13} /> Scan for Trade
          </>
        )}
      </button>
    </form>
  );
}

// ─── Backtest Config Form ─────────────────────────────────────────────────────

function BacktestForm({
  scanId,
  onResult,
}: {
  scanId: number;
  onResult: (r: BacktestResultResponse) => void;
}) {
  const [form, setForm] = useState({
    lookback_bars: 100,
    target_points: "",
    stoploss_points: "",
    max_holding_bars: 30,
    exit_on_signal_flip: true,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const req: ManualBacktestRequest = {
        scan_result_id: scanId,
        lookback_bars: form.lookback_bars,
        target_points: form.target_points ? Number(form.target_points) : null,
        stoploss_points: form.stoploss_points ? Number(form.stoploss_points) : null,
        max_holding_bars: form.max_holding_bars,
        exit_on_signal_flip: form.exit_on_signal_flip,
      };
      const result = await runManualBacktest(req);
      onResult(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Backtest failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <form className="opt-bt-form" onSubmit={submit}>
      <div className="opt-bt-form-title">
        <BarChart2 size={12} /> Backtest Parameters
      </div>

      <div className="opt-bt-form-grid">
        <div className="opt-sf-field">
          <label>Target Points</label>
          <input
            className="opt-sf-input"
            type="number"
            placeholder="None"
            value={form.target_points}
            onChange={(e) => set("target_points", e.target.value)}
          />
        </div>
        <div className="opt-sf-field">
          <label>Stoploss Points</label>
          <input
            className="opt-sf-input"
            type="number"
            placeholder="None"
            value={form.stoploss_points}
            onChange={(e) => set("stoploss_points", e.target.value)}
          />
        </div>
        <div className="opt-sf-field">
          <label>Max Bars</label>
          <input
            className="opt-sf-input"
            type="number"
            min={1}
            max={300}
            value={form.max_holding_bars}
            onChange={(e) => set("max_holding_bars", Number(e.target.value))}
          />
        </div>
        <div className="opt-sf-field">
          <label>Lookback</label>
          <input
            className="opt-sf-input"
            type="number"
            min={10}
            max={500}
            value={form.lookback_bars}
            onChange={(e) => set("lookback_bars", Number(e.target.value))}
          />
        </div>
      </div>

      <div className="opt-sf-toggle-row" style={{ marginTop: 6 }}>
        <label className="opt-sf-label-inline">
          <input
            type="checkbox"
            checked={form.exit_on_signal_flip}
            onChange={(e) => set("exit_on_signal_flip", e.target.checked)}
          />
          Exit on signal flip
        </label>
      </div>

      {error && (
        <div className="opt-sf-error">
          <AlertTriangle size={12} /> {error}
        </div>
      )}

      <button className="opt-bt-run-btn" type="submit" disabled={loading}>
        {loading ? (
          <><RefreshCw size={12} className="sd-spin" /> Running…</>
        ) : (
          <><Zap size={12} /> Run Backtest</>
        )}
      </button>
    </form>
  );
}

// ─── Scan Detail Panel ────────────────────────────────────────────────────────

function ScanDetailPanel({
  scan,
  backtests,
  onBacktestAdded,
}: {
  scan: OptionScanResponse;
  backtests: BacktestResultResponse[];
  onBacktestAdded: (bt: BacktestResultResponse) => void;
}) {
  const [selectedBtId, setSelectedBtId] = useState<number | null>(
    backtests[0]?.id ?? null
  );
  const selectedBt = backtests.find((b) => b.id === selectedBtId) ?? null;
  const isNoTrade = scan.signal_direction === "NO_TRADE";

  return (
    <div className="opt-detail-panel">
      {/* ── Header ── */}
      <div className="opt-dp-header">
        <div className="opt-dp-hl">
          <div className="opt-dp-icon">
            <Crosshair size={16} />
          </div>
          <div>
            <div className="opt-dp-title">
              {scan.underlying}{" "}
              {!isNoTrade && (
                <>
                  <OptionBadge type={scan.option_type} />{" "}
                  <span className="opt-dp-strike">{fmt(scan.strike_price, 0)}</span>
                </>
              )}
            </div>
            <div className="opt-dp-sub">
              {scan.timeframe} · {fmtDateTime(scan.scanned_at)}
            </div>
          </div>
        </div>
        <SignalBadge direction={scan.signal_direction} score={scan.signal_score} />
      </div>

      {/* ── Option quote ── */}
      {!isNoTrade && (
        <div className="opt-dp-quote-row">
          <div className="opt-dp-q">
            <span>Underlying</span>
            <strong>{fmt(scan.underlying_price)}</strong>
          </div>
          <div className="opt-dp-q">
            <span>Strike</span>
            <strong>{fmt(scan.strike_price, 0)}</strong>
          </div>
          <div className="opt-dp-q">
            <span>Expiry</span>
            <strong>{fmtDate(scan.expiry_date)}</strong>
          </div>
          <div className="opt-dp-q">
            <span>LTP</span>
            <strong>{scan.option_ltp != null ? fmt(scan.option_ltp) : "—"}</strong>
          </div>
          <div className="opt-dp-q">
            <span>Bid / Ask</span>
            <strong>
              {scan.option_bid != null ? fmt(scan.option_bid) : "—"} /{" "}
              {scan.option_ask != null ? fmt(scan.option_ask) : "—"}
            </strong>
          </div>
          <div className="opt-dp-q">
            <span>OI</span>
            <strong>
              {scan.option_oi != null
                ? (scan.option_oi / 100000).toFixed(2) + "L"
                : "—"}
            </strong>
          </div>
          <div className="opt-dp-q">
            <span>IV</span>
            <strong>
              {scan.implied_volatility != null
                ? fmt(scan.implied_volatility, 1) + "%"
                : "—"}
            </strong>
          </div>
        </div>
      )}

      {/* ── Indicators ── */}
      <div className="opt-dp-section">
        <h4>Indicators at Scan Time</h4>
        <div className="opt-ind-grid">
          <IndicatorRow label="EMA 9" value={scan.indicators.ema9} />
          <IndicatorRow label="EMA 21" value={scan.indicators.ema21} />
          <IndicatorRow
            label="RSI 14"
            value={scan.indicators.rsi14}
            highlight={
              scan.indicators.rsi14 != null &&
              (scan.indicators.rsi14 > 55 || scan.indicators.rsi14 < 45)
            }
          />
          <IndicatorRow label="Momentum" value={scan.indicators.momentum} suffix=" pts" />
        </div>
      </div>

      {/* ── Backtest section ── */}
      {!isNoTrade && (
        <div className="opt-dp-section">
          <h4>
            Backtests
            <span className="opt-bt-count">{backtests.length}</span>
          </h4>

          {/* Add new backtest */}
          <BacktestForm
            scanId={scan.id}
            onResult={(bt) => {
              onBacktestAdded(bt);
              setSelectedBtId(bt.id);
            }}
          />

          {/* Backtest list */}
          {backtests.length > 0 && (
            <div className="opt-bt-table-wrap">
              <table className="ts-dt-table opt-bt-table">
                <thead>
                  <tr>
                    <th>Entry Time</th>
                    <th>Signal</th>
                    <th>Entry</th>
                    <th>Exit</th>
                    <th>Reason</th>
                    <th>P&L</th>
                    <th>Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {backtests.map((bt) => (
                    <BacktestRow
                      key={bt.id}
                      bt={bt}
                      selected={bt.id === selectedBtId}
                      onClick={() => setSelectedBtId(bt.id === selectedBtId ? null : bt.id)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Selected backtest detail */}
          {selectedBt && (
            <div className="opt-bt-detail">
              <div className="opt-bt-detail-grid">
                <StatBox
                  label="P&L (points)"
                  value={`${selectedBt.pnl_points >= 0 ? "+" : ""}${fmt(selectedBt.pnl_points)}`}
                  positive={selectedBt.is_profit}
                />
                <StatBox
                  label="P&L (%)"
                  value={`${selectedBt.pnl_percent >= 0 ? "+" : ""}${fmt(selectedBt.pnl_percent, 2)}%`}
                  positive={selectedBt.is_profit}
                />
                <StatBox
                  label="Max Favourable"
                  value={selectedBt.max_favorable_excursion != null ? `+${fmt(selectedBt.max_favorable_excursion)}` : "—"}
                  positive={true}
                />
                <StatBox
                  label="Max Adverse"
                  value={selectedBt.max_adverse_excursion != null ? `-${fmt(selectedBt.max_adverse_excursion)}` : "—"}
                  positive={false}
                />
                <StatBox label="High" value={fmt(selectedBt.underlying_high)} />
                <StatBox label="Low"  value={fmt(selectedBt.underlying_low)}  />
                <StatBox label="Bars Held" value={String(selectedBt.total_bars_held)} />
                <StatBox
                  label="Exit"
                  value={EXIT_REASONS[selectedBt.exit_reason]?.label ?? selectedBt.exit_reason}
                />
              </div>
              {selectedBt.signal_flipped_at && (
                <div className="opt-bt-flip-note">
                  <AlertTriangle size={11} /> Signal flipped at{" "}
                  {fmtDateTime(selectedBt.signal_flipped_at)}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Summary Panel ────────────────────────────────────────────────────────────

function SummaryPanel({ underlying, timeframe }: { underlying: string; timeframe: string }) {
  const [summary, setSummary] = useState<BacktestSummary | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!underlying || !timeframe) return;
    setLoading(true);
    fetchBacktestSummary(underlying, timeframe)
      .then(setSummary)
      .catch(() => setSummary(null))
      .finally(() => setLoading(false));
  }, [underlying, timeframe]);

  if (loading) {
    return (
      <div className="opt-summary-panel">
        <div className="ts-dt-state">
          <RefreshCw size={14} className="sd-spin" /> Loading summary…
        </div>
      </div>
    );
  }

  if (!summary || summary.total_trades === 0) {
    return (
      <div className="opt-summary-panel opt-summary-empty">
        <BarChart2 size={22} />
        <p>No backtest data yet for {underlying} {timeframe}</p>
        <span>Run scans with backtesting enabled to see stats here.</span>
      </div>
    );
  }

  const winRate = Number(summary.win_rate);

  return (
    <div className="opt-summary-panel">
      <div className="opt-summary-title">
        <BarChart2 size={13} />
        Strategy Stats — {summary.underlying} {summary.timeframe}
      </div>

      {/* Win-rate ring */}
      <div className="opt-summary-ring-row">
        <div className="opt-wr-ring">
          <svg viewBox="0 0 80 80" width={80} height={80}>
            <circle
              cx={40} cy={40} r={32}
              fill="none" stroke="var(--c-border)" strokeWidth={8}
            />
            <circle
              cx={40} cy={40} r={32}
              fill="none"
              stroke={winRate >= 50 ? "var(--c-green)" : "var(--c-red)"}
              strokeWidth={8}
              strokeLinecap="round"
              strokeDasharray={`${2 * Math.PI * 32}`}
              strokeDashoffset={`${2 * Math.PI * 32 * (1 - winRate / 100)}`}
              transform="rotate(-90 40 40)"
            />
          </svg>
          <div className="opt-wr-inner">
            <strong>{winRate.toFixed(0)}%</strong>
            <span>Win Rate</span>
          </div>
        </div>

        <div className="opt-summary-mini-stats">
          <StatBox
            label="Total Trades"
            value={String(summary.total_trades)}
          />
          <StatBox
            label="Wins"
            value={String(summary.winning_trades)}
            positive={true}
          />
          <StatBox
            label="Losses"
            value={String(summary.losing_trades)}
            positive={false}
          />
        </div>
      </div>

      <div className="opt-summary-stats-grid">
        <StatBox
          label="Total P&L (pts)"
          value={`${summary.total_pnl_points >= 0 ? "+" : ""}${fmt(summary.total_pnl_points)}`}
          positive={summary.total_pnl_points >= 0}
        />
        <StatBox
          label="Avg P&L (pts)"
          value={`${summary.avg_pnl_points >= 0 ? "+" : ""}${fmt(summary.avg_pnl_points)}`}
          positive={summary.avg_pnl_points >= 0}
        />
        <StatBox label="Best Trade" value={`+${fmt(summary.max_win)}`} positive={true} />
        <StatBox label="Worst Trade" value={`${fmt(summary.max_loss)}`} positive={false} />
        <StatBox label="Avg Hold" value={`${fmt(summary.avg_holding_bars, 1)} bars`} />
        <StatBox
          label="Avg P&L %"
          value={`${summary.avg_pnl_percent >= 0 ? "+" : ""}${fmt(summary.avg_pnl_percent, 2)}%`}
          positive={summary.avg_pnl_percent >= 0}
        />
      </div>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function OptionsPage() {
  const [scans, setScans] = useState<OptionScanResponse[]>([]);
  const [backtestsMap, setBacktestsMap] = useState<
    Record<number, BacktestResultResponse[]>
  >({});
  const [selectedScanId, setSelectedScanId] = useState<number | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [scanLoading, setScanLoading] = useState(false);
  const [filterUnderlying, setFilterUnderlying] = useState<string>("ALL");
  const [filterTimeframe, setFilterTimeframe] = useState<string>("ALL");
  const [filterSignal, setFilterSignal] = useState<string>("ALL");
  const [activeTab, setActiveTab] = useState<"scans" | "summary">("scans");

  const selectedScan = scans.find((s) => s.id === selectedScanId) ?? null;
  const selectedBacktests = selectedScanId ? (backtestsMap[selectedScanId] ?? []) : [];

  // ── Load recent scans ──
  const loadScans = async () => {
    setListLoading(true);
    setListError(null);
    try {
      const data = await fetchRecentScans({ limit: 100 });
      setScans(data);
      if (data.length > 0 && selectedScanId === null) {
        selectScan(data[0]);
      }
    } catch (err) {
      setListError(err instanceof Error ? err.message : "Failed to load scans");
    } finally {
      setListLoading(false);
    }
  };

  useEffect(() => {
    loadScans();
  }, []);

  // ── Select a scan and load its backtests ──
  const selectScan = async (scan: OptionScanResponse) => {
    setSelectedScanId(scan.id);
    if (!backtestsMap[scan.id]) {
      try {
        const bts = await fetchBacktestsForScan(scan.id);
        setBacktestsMap((prev) => ({ ...prev, [scan.id]: bts }));
      } catch {
        setBacktestsMap((prev) => ({ ...prev, [scan.id]: [] }));
      }
    }
  };

  // ── Handle new scan result ──
  const handleScanResult = async (result: FullScanResponse) => {
    const newScan = result.scan;
    setScans((prev) => [newScan, ...prev]);

    const bts: BacktestResultResponse[] = [];
    if (result.backtest) bts.push(result.backtest);
    setBacktestsMap((prev) => ({ ...prev, [newScan.id]: bts }));

    setSelectedScanId(newScan.id);
  };

  // ── Handle new backtest added manually ──
  const handleBacktestAdded = (bt: BacktestResultResponse) => {
    const scanId = bt.scan_result_id;
    setBacktestsMap((prev) => ({
      ...prev,
      [scanId]: [bt, ...(prev[scanId] ?? [])],
    }));
    // Mark the scan as backtested
    setScans((prev) =>
      prev.map((s) => (s.id === scanId ? { ...s, is_backtested: true } : s))
    );
  };

  // ── Filtered scans ──
  const filteredScans = scans.filter((s) => {
    if (filterUnderlying !== "ALL" && s.underlying !== filterUnderlying)
      return false;
    if (filterTimeframe !== "ALL" && s.timeframe !== filterTimeframe)
      return false;
    if (filterSignal !== "ALL" && s.signal_direction !== filterSignal)
      return false;
    return true;
  });

  return (
    <div className="opt-page">
      {/* ─ Page header ─ */}
      <div className="opt-page-header">
        <div>
          <h1 className="opt-page-title">Options Scanner</h1>
          <p className="opt-page-sub">
            Live signal → strike selection → backtest in one flow
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button
            className="strat-refresh-btn"
            onClick={loadScans}
            disabled={listLoading}
            aria-label="Refresh"
          >
            <RefreshCw size={14} className={listLoading ? "sd-spin" : ""} />
          </button>
        </div>
      </div>

      {/* ─ Main 3-column layout ─ */}
      <div className="opt-layout">

        {/* ── Column 1: Scan form ── */}
        <div className="opt-col-left">
          <ScanForm
            onResult={handleScanResult}
            loading={scanLoading}
            setLoading={setScanLoading}
          />

          {/* Summary panel below the form */}
          <SummaryPanel
            underlying={filterUnderlying === "ALL" ? "NIFTY" : filterUnderlying}
            timeframe={filterTimeframe === "ALL" ? "5m" : filterTimeframe}
          />
        </div>

        {/* ── Column 2: Scan list ── */}
        <div className="opt-col-mid">
          {/* Tabs + filters */}
          <div className="opt-list-header">
            <div className="opt-list-tabs">
              <button
                className={`opt-list-tab ${activeTab === "scans" ? "active" : ""}`}
                onClick={() => setActiveTab("scans")}
              >
                Scans
                <span className="opt-list-tab-count">{filteredScans.length}</span>
              </button>
            </div>

            <div className="opt-list-filters">
              <select
                className="opt-filter-select"
                value={filterUnderlying}
                onChange={(e) => setFilterUnderlying(e.target.value)}
              >
                <option value="ALL">All</option>
                {UNDERLYINGS.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>

              <select
                className="opt-filter-select"
                value={filterTimeframe}
                onChange={(e) => setFilterTimeframe(e.target.value)}
              >
                <option value="ALL">All TF</option>
                {TIMEFRAMES.map((tf) => (
                  <option key={tf} value={tf}>{tf}</option>
                ))}
              </select>

              <select
                className="opt-filter-select"
                value={filterSignal}
                onChange={(e) => setFilterSignal(e.target.value)}
              >
                <option value="ALL">All Signals</option>
                <option value="BULLISH">Bullish</option>
                <option value="BEARISH">Bearish</option>
                <option value="NO_TRADE">No Trade</option>
              </select>
            </div>
          </div>

          {listError && (
            <div className="opt-list-error">
              <AlertTriangle size={12} /> {listError}
            </div>
          )}

          {listLoading && scans.length === 0 ? (
            <div className="opt-list-loading">
              <RefreshCw size={18} className="sd-spin" />
              Loading scans…
            </div>
          ) : filteredScans.length === 0 ? (
            <div className="opt-list-empty">
              <Crosshair size={24} />
              <p>No scans yet</p>
              <span>Use the form to run your first scan</span>
            </div>
          ) : (
            <div className="opt-scan-list">
              {filteredScans.map((scan) => (
                <ScanCard
                  key={scan.id}
                  scan={scan}
                  selected={scan.id === selectedScanId}
                  onClick={() => selectScan(scan)}
                />
              ))}
            </div>
          )}
        </div>

        {/* ── Column 3: Scan detail ── */}
        <div className="opt-col-right">
          {selectedScan ? (
            <ScanDetailPanel
              scan={selectedScan}
              backtests={selectedBacktests}
              onBacktestAdded={handleBacktestAdded}
            />
          ) : (
            <div className="opt-detail-empty">
              <Crosshair size={28} />
              <p>Select a scan to see details</p>
              <span>Run a scan or click any item in the list</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
