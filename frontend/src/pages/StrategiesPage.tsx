import { useEffect, useState } from "react";
import {
  BarChart2,
  Edit2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  TrendingUp,
  ToggleRight,
} from "lucide-react";
import {
  fetchStrategies,
  type StrategyResponse,
} from "../api/strategies";
import StrategyDialog from "../components/StrategyDialog";
import DataTable, { type Column } from "../components/ui/table";

// ─── Types ────────────────────────────────────────────────────────────────────

// ─── Strategy table view-model ───────────────────────────────────────────────

type StrategyStatus = "Active" | "Paused";

interface StrategyRow {
  id: number;
  name: string;
  description: string;
  status: StrategyStatus;
  strategy_type: string;
  timeframe: string;
  enabled: boolean;
  parameters: Record<string, unknown>;
  signalsToday: string;
  winRate: string;
  pnlToday: string;
}

interface PaperStrategyStats {
  name: string;
  trades: number;
  wins: number;
  losses: number;
  win_rate: number;
  net_pnl: number;
  average_pnl: number;
}

function toRow(s: StrategyResponse, stats: PaperStrategyStats[]): StrategyRow {
  const performance = stats.find((row) => row.name === s.name);
  return {
    id: s.id,
    name: s.name,
    description: s.description ?? "—",
    status: s.enabled ? "Active" : "Paused",
    strategy_type: s.strategy_type,
    timeframe: s.timeframe,
    enabled: s.enabled,
    parameters: s.parameters,
    signalsToday: performance ? String(performance.trades) : "0",
    winRate: performance ? `${performance.win_rate.toFixed(1)}%` : "—",
    pnlToday: performance ? `₹${performance.net_pnl.toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : "—",
  };
}

function strategyColumns(
  openEdit: (s: StrategyRow) => void,
): Column<StrategyRow>[] {
  return [
    {
      accessorKey: "name",
      header: "Strategy",
      size: "26%",
      cell: (val, row) => (
        <div className="stt-name">
          <strong>{val}</strong>
          <span>{row.description}</span>
        </div>
      ),
    },
    {
      accessorKey: "status",
      header: "Status",
      size: "9%",
      sortable: false,
      cell: (val) => <StatusPill status={val as StrategyStatus} />,
    },
    { accessorKey: "strategy_type", header: "Type", size: "10%" },
    { accessorKey: "timeframe", header: "Timeframe", size: "8%" },
    { accessorKey: "signalsToday", header: "Paper Trades", size: "8%", sortable: false },
    { accessorKey: "winRate", header: "Win Rate", size: "7%", sortable: false },
    {
      accessorKey: "pnlToday",
      header: "Paper P&L",
      size: "10%",
      sortable: false,
      cell: (_v, row) => <span className={row.pnlToday.startsWith("₹") && row.pnlToday.includes("-") ? "negative" : "positive"}>{row.pnlToday}</span>,
    },
    {
      accessorKey: "enabled",
      header: "Execution Data",
      size: "10%",
      sortable: false,
      cell: () => <span style={{ color: "var(--c-text3)", fontSize: 9 }}>Not recorded</span>,
    },
    {
      accessorKey: "id",
      header: "Actions",
      size: "7%",
      sortable: false,
      cell: (_v, row) => (
        <div className="strat-actions">
          <button
            className="strat-action-btn"
            onClick={(e) => {
              e.stopPropagation();
              openEdit(row);
            }}
            aria-label="Edit"
          >
            <Edit2 size={12} />
          </button>
          <button
            className="strat-action-btn"
            onClick={(e) => e.stopPropagation()}
            aria-label="More"
          >
            <MoreHorizontal size={12} />
          </button>
        </div>
      ),
    },
  ];
}

// Static presentation only; values below come from the database and paper journal.

const summaryCardConfig = [
  {
    label: "Active Strategies",
    icon: ToggleRight,
    iconBg: "#1E3A2C",
    iconColor: "#16C784",
  },
  {
    label: "Total Strategies",
    icon: BarChart2,
    iconBg: "#123d70",
    iconColor: "#55a6ff",
  },
  {
    label: "Strategies in Journal",
    icon: ToggleRight,
    iconBg: "#2b1f5c",
    iconColor: "#a78bfa",
  },
  {
    label: "Paper Journal P&L",
    icon: TrendingUp,
    iconBg: "#053d55",
    iconColor: "#16d0c2",
  },
];

const detailTabs = ["Overview", "Parameters", "Entry & Exit", "Performance", "Backtest"];
const filterTabs = ["All", "Active", "Paused"];

// ─── SummaryCard ──────────────────────────────────────────────────────────────

function SummaryCard({ label, value, sub, icon: Icon, iconBg, iconColor }: {
  label: string; value: string; sub: string;
  icon: typeof TrendingUp; iconBg: string; iconColor: string;
}) {
  return (
    <article className="metric-card strat-summary-card">
      <div className="metric-icon" style={{ background: iconBg, color: iconColor }}>
        <Icon size={17} />
      </div>
      <div className="metric-copy">
        <span>{label}</span>
        <strong>{value}</strong>
        <div className="metric-change" style={{ color: iconColor }}>{sub}</div>
      </div>
    </article>
  );
}

// ─── StatusPill ───────────────────────────────────────────────────────────────

function StatusPill({ status }: { status: StrategyStatus }) {
  const map: Record<StrategyStatus, { cls: string; label: string }> = {
    Active:   { cls: "status-pill status-active",   label: "● Active" },
    Paused:   { cls: "status-pill status-paused",   label: "⏸ Paused" },
  };
  const { cls, label } = map[status];
  return <span className={cls}>{label}</span>;
}

// ─── DetailPanel ─────────────────────────────────────────────────────────────

function DetailPanel({
  strategy,
  onEdit,
  paperStats,
}: {
  strategy: StrategyResponse;
  onEdit: (s: StrategyResponse) => void;
  paperStats?: PaperStrategyStats;
}) {
  const [activeTab, setActiveTab] = useState("Overview");
  const status: StrategyStatus = strategy.enabled ? "Active" : "Paused";

  return (
    <aside className="strategy-detail-panel">
      {/* Header */}
      <div className="sdp-header">
        <div className="sdp-title-row">
          <div className="sdp-icon"><TrendingUp size={18} /></div>
          <div className="sdp-title-text">
            <h3>{strategy.name}</h3>
            <p>{strategy.description ?? "No description provided"}</p>
          </div>
          <div className="sdp-status-badge">
            <i />
            {status}
          </div>
          <label className="sdp-toggle" aria-label="Toggle strategy">
            <input type="checkbox" checked={strategy.enabled} readOnly />
            <span />
          </label>
        </div>
        <div className="sdp-tabs">
          {detailTabs.map((tab) => (
            <button key={tab}
              className={`sdp-tab ${activeTab === tab ? "active" : ""}`}
              onClick={() => setActiveTab(tab)}>
              {tab}
            </button>
          ))}
        </div>
      </div>

      {/* Overview */}
      {activeTab === "Overview" && (
        <div className="sdp-body">
          <div className="sdp-meta-grid">
            {[
              ["Type", strategy.strategy_type],
              ["Timeframe", strategy.timeframe],
              ["Created", new Date(strategy.created_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })],
              ["Last Updated", new Date(strategy.updated_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })],
            ].map(([k, v]) => (
              <div className="sdp-meta-item" key={k}>
                <span>{k}</span>
                <strong>{v}</strong>
              </div>
            ))}
          </div>

          <div className="sdp-section">
            <h4>Description</h4>
            <p>{strategy.description ?? "No description provided."}</p>
          </div>

          {Object.keys(strategy.parameters).length > 0 && (
            <div className="sdp-section">
              <div className="sdp-section-header">
                <h4>Key Parameters</h4>
                <button className="sdp-edit-btn" onClick={() => onEdit(strategy)}>
                  <Edit2 size={11} /> Edit Parameters
                </button>
              </div>
              <div className="sdp-params-grid">
                {Object.entries(strategy.parameters).map(([k, v]) => (
                  <div className="sdp-param" key={k}>
                    <span>{k}</span>
                    <strong>{String(v)}</strong>
                  </div>
                ))}
              </div>
            </div>
          )}

          {Object.keys(strategy.parameters).length === 0 && (
            <div className="sdp-section">
              <div className="sdp-section-header">
                <h4>Key Parameters</h4>
                <button className="sdp-edit-btn" onClick={() => onEdit(strategy)}>
                  <Edit2 size={11} /> Edit Parameters
                </button>
              </div>
              <p style={{ color: "#3E4A5E", fontSize: 11 }}>
                No parameters configured yet.
              </p>
            </div>
          )}

          <div className="sdp-section">
            <h4>Paper performance</h4>
            {paperStats ? <div className="sdp-perf-stats">
              {[
                ["Win Rate", `${paperStats.win_rate.toFixed(1)}%`],
                ["Closed Trades", String(paperStats.trades)],
                ["Net P&L", `₹${paperStats.net_pnl.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`],
                ["Average P&L", `₹${paperStats.average_pnl.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`],
              ].map(([label, val]) => (
                <div className="sdp-perf-stat" key={label}>
                  <span>{label}</span>
                  <strong>{val}</strong>
                </div>
              ))}
            </div> : <p style={{ color: "var(--c-text3)", fontSize: 11 }}>No closed paper trades use this exact strategy name yet. Log it in the Paper Journal to build performance history.</p>}
          </div>
        </div>
      )}

      {activeTab !== "Overview" && (
        <div className="sdp-body sdp-placeholder">
          <p>{activeTab} content coming soon.</p>
        </div>
      )}
    </aside>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function StrategiesPage() {
  const [strategies, setStrategies] = useState<StrategyResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [paperStats, setPaperStats] = useState<PaperStrategyStats[]>([]);

  const [activeFilter, setActiveFilter] = useState("All");
  const [selectedId, setSelectedId] = useState<number | null>(null);

  // Dialog state
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<StrategyResponse | null>(null);

  // Load strategies from API
  const loadStrategies = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchStrategies();
      setStrategies(data);
      if (data.length > 0 && selectedId === null) {
        setSelectedId(data[0].id);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load strategies");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { loadStrategies(); }, []);

  useEffect(() => {
    fetch("http://localhost:8000/api/v1/paper-journal/summary")
      .then((response) => response.ok ? response.json() : Promise.reject(new Error(`Journal summary failed (${response.status})`)))
      .then((data: { by_strategy?: PaperStrategyStats[] }) => setPaperStats(data.by_strategy ?? []))
      .catch((error: unknown) => console.error("Could not load paper journal performance:", error));
  }, []);

  // When a strategy is saved (created or updated), refresh list
  const handleSaved = (saved: StrategyResponse) => {
    setStrategies((prev) => {
      const exists = prev.find((s) => s.id === saved.id);
      if (exists) return prev.map((s) => (s.id === saved.id ? saved : s));
      return [...prev, saved];
    });
    setSelectedId(saved.id);
  };

  const openCreate = () => {
    setEditTarget(null);
    setDialogOpen(true);
  };

  const openEdit = (s: StrategyResponse) => {
    setEditTarget(s);
    setDialogOpen(true);
  };

  const openEditById = (row: StrategyRow) => {
    const s = strategies.find((x) => x.id === row.id);
    if (s) openEdit(s);
  };

  // Derived state
  const statusOf = (s: StrategyResponse): StrategyStatus =>
    s.enabled ? "Active" : "Paused";

  const filtered = strategies.filter((s) => {
    const st = statusOf(s);
    return activeFilter === "All" || st === activeFilter;
  });

  const filteredRows = filtered.map((strategy) => toRow(strategy, paperStats));

  const selectedStrategy = strategies.find((s) => s.id === selectedId) ?? null;
  // Summary values derived from real data
  const activeCount = strategies.filter((s) => s.enabled).length;
  const totalCount = strategies.length;

  const summaryValues = [
    { value: `${activeCount} / ${totalCount}`, sub: `${activeCount} running` },
    { value: String(totalCount), sub: `${totalCount} configured` },
    { value: String(paperStats.filter((row) => row.trades > 0).length), sub: "Strategies with closed paper trades" },
    { value: `₹${paperStats.reduce((sum, row) => sum + row.net_pnl, 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`, sub: "Closed paper trades · after fees" },
  ];

  const filterCounts: Record<string, number> = {
    All: strategies.length,
    Active: strategies.filter((s) => s.enabled).length,
    Paused: strategies.filter((s) => !s.enabled).length,
  };

  return (
    <div className="strategies-page">

      {/* ── Page header ── */}
      <div className="strat-page-header">
        <div>
          <h1 className="strat-page-title">Strategies</h1>
          <p className="strat-page-sub">
            Build, configure and monitor your trading strategies
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button className="strat-refresh-btn" onClick={loadStrategies}
            disabled={loading} aria-label="Refresh">
            <RefreshCw size={14} className={loading ? "sd-spinner" : ""} />
          </button>
          <button className="strat-create-btn" onClick={openCreate}>
            <Plus size={15} /> Create Strategy
          </button>
        </div>
      </div>

      {/* ── Load error ── */}
      {loadError && (
        <div className="strat-load-error">
          ⚠ {loadError} —{" "}
          <button onClick={loadStrategies} style={{ color: "#55a6ff", background: "none", border: "none", cursor: "pointer", fontSize: "inherit" }}>
            retry
          </button>
        </div>
      )}

      {/* ── Summary cards ── */}
      <div className="metrics strat-summary-row">
        {summaryCardConfig.map((cfg, i) => (
          <SummaryCard
            key={cfg.label}
            {...cfg}
            value={summaryValues[i].value}
            sub={summaryValues[i].sub}
          />
        ))}
      </div>

      {/* ── Filter + search row + table ── */}
      <div className="strat-body">

        {/* Table with DataTable */}
        <div className="strat-table-wrap panel">
          <DataTable
            data={filteredRows}
            columns={strategyColumns(openEditById)}
            searchPlaceholder="Search strategies…"
            enablePagination={filteredRows.length > 10}
            pageSize={10}
            isLoading={loading}
            onRowClick={(row) => setSelectedId(row.id)}
            isRowSelected={(row) => row.id === selectedId}
            toolbarLeft={
              <div className="strat-filter-tabs">
                {filterTabs.map((label) => (
                  <button
                    key={label}
                    className={`strat-filter-tab ${activeFilter === label ? "active" : ""}`}
                    onClick={() => setActiveFilter(label)}
                  >
                    {label} ({filterCounts[label] ?? 0})
                  </button>
                ))}
              </div>
            }
            toolbarRight={
              <div style={{ display: "flex", gap: 6 }}>
                <button className="strat-select-btn">
                  All Types
                </button>
                <button className="strat-select-btn">
                  All Timeframes
                </button>
              </div>
            }
          />
        </div>

        {/* Detail panel */}
        {selectedStrategy && (
          <DetailPanel strategy={selectedStrategy} onEdit={openEdit} paperStats={paperStats.find((row) => row.name === selectedStrategy.name)} />
        )}
        {!selectedStrategy && !loading && (
          <div className="strategy-detail-panel sdp-empty-state">
            <p>Select a strategy to view details</p>
          </div>
        )}
      </div>

      {/* ── Dialog ── */}
      <StrategyDialog
        open={dialogOpen}
        strategy={editTarget}
        onClose={() => setDialogOpen(false)}
        onSaved={handleSaved}
      />
    </div>
  );
}
