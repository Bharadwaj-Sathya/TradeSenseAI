import {
  Activity,
  ArrowDownRight,
  BarChart3,
  BriefcaseBusiness,
  ListFilter,
  Target,
  TrendingUp,
  WalletCards,
} from "lucide-react";
import { type ComponentType } from "react";
import afternoonBackground from "../assets/afternoon-bg.png";
import eveningBackground from "../assets/evening-bg.png";
import morningBackground from "../assets/morning-bg.png";
import { useEffect, useState } from "react";
import DataTable, { type Column } from "../components/ui/table";

interface MarketWatchRow {
  symbol: string;
  ltp: string;
  change: string;
  changeDirection: "up" | "down";
}

interface StrategyRow {
  name: string;
  status: string;
  signalsToday: string;
  pnlToday: string;
  pnlNote: string;
  winRate: string;
}

interface SignalRow {
  time: string;
  symbol: string;
  signal: "BUY" | "SELL";
  strategy: string;
  price: string;
}

const marketWatchData: MarketWatchRow[] = [
  { symbol: "NIFTY 50", ltp: "25,482.30", change: "+0.82%", changeDirection: "up" },
  { symbol: "BANKNIFTY", ltp: "57,214.65", change: "+1.11%", changeDirection: "up" },
  { symbol: "SENSEX", ltp: "83,421.12", change: "+0.63%", changeDirection: "up" },
  { symbol: "INDIA VIX", ltp: "11.24", change: "-2.18%", changeDirection: "down" },
];

const activeStrategiesData: StrategyRow[] = [
  { name: "VWAP Trend Following", status: "Active", signalsToday: "12", pnlToday: "+₹620", pnlNote: "(+2.4%)", winRate: "75%" },
  { name: "Opening Range Breakout", status: "Active", signalsToday: "8", pnlToday: "+₹410", pnlNote: "(+1.8%)", winRate: "62%" },
  { name: "Momentum Breakout", status: "Active", signalsToday: "15", pnlToday: "+₹980", pnlNote: "(+3.1%)", winRate: "73%" },
  { name: "EMA Trend Strategy", status: "Active", signalsToday: "6", pnlToday: "+₹230", pnlNote: "(+1.1%)", winRate: "67%" },
];

const recentSignalsData: SignalRow[] = [
  { time: "09:52", symbol: "RELIANCE", signal: "BUY", strategy: "VWAP", price: "₹2,842.10" },
  { time: "09:47", symbol: "HDFCBANK", signal: "SELL", strategy: "ORB", price: "₹1,642.50" },
  { time: "09:41", symbol: "INFY", signal: "BUY", strategy: "Momentum", price: "₹1,521.30" },
  { time: "09:36", symbol: "TCS", signal: "SELL", strategy: "EMA", price: "₹4,312.20" },
  { time: "09:28", symbol: "ICICIBANK", signal: "BUY", strategy: "VWAP", price: "₹1,186.75" },
];

function Sparkline({ down = false }: { down?: boolean }) {
  return (
    <svg
      className={`sparkline ${down ? "sparkline-down" : ""}`}
      viewBox="0 0 80 28"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polyline
        points={
          down
            ? "1,5 12,15 24,12 34,22 46,16 56,23 67,17 79,24"
            : "1,22 10,17 18,20 28,11 37,15 47,8 56,10 66,3 79,5"
        }
      />
    </svg>
  );
}

function MetricCard({
  icon: Icon,
  label,
  value,
  change,
  note,
  chart,
  tone = "green",
  ringProgress,
  ringColor = "#38d4b2",
}: {
  icon: ComponentType<{ size?: number }>;
  label: string;
  value: string;
  change: string;
  note?: string;
  chart?: boolean;
  tone?: string;
  ringProgress?: number;
  ringColor?: string;
}) {
  const hasRing = typeof ringProgress === "number";
  const radius = 32;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = hasRing
    ? circumference - (ringProgress / 100) * circumference
    : circumference;

  return (
    <article className={`metric-card ${hasRing ? "metric-card-with-ring" : ""}`}>
      <div className={`metric-icon ${tone}`}>
        <Icon size={17} />
      </div>
      <div className="metric-copy">
        <span>{label}</span>
        {!hasRing && <strong>{value}</strong>}
        <div className="metric-change">
          {change} {note && <small>{note}</small>}
        </div>
      </div>
      {hasRing ? (
        <div className="metric-ring" aria-label={`${label}: ${value}`}>
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle className="metric-ring-bg" cx="50" cy="50" r={radius} />
            <circle
              className="metric-ring-progress"
              cx="50"
              cy="50"
              r={radius}
              style={{
                stroke: ringColor,
                strokeDasharray: circumference,
                strokeDashoffset: dashOffset,
              }}
            />
          </svg>
          <div className="metric-ring-inner">
            <span>{value}</span>
          </div>
        </div>
      ) : (
        chart && <Sparkline />
      )}
    </article>
  );
}

function LayersIcon(props: React.ComponentProps<typeof Activity>) {
  return (
    <svg
      {...props}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="m12 2 9 5-9 5-9-5 9-5Z" />
      <path d="m3 12 9 5 9-5" />
      <path d="m3 17 9 5 9-5" />
    </svg>
  );
}

function PanelTitle({ title, action }: { title: string; action?: string }) {
  return (
    <div className="panel-title">
      <h2>{title}</h2>
      {action && <button>{action}</button>}
    </div>
  );
}

// Column definitions — defined outside the component to avoid re-creation on render
const marketWatchColumns: Column<MarketWatchRow>[] = [
  { accessorKey: "symbol", header: "Symbol", size: "35%" },
  { accessorKey: "ltp", header: "LTP", size: "25%", sortable: false },
  {
    accessorKey: "change",
    header: "Change",
    size: "25%",
    sortable: false,
    cell: (val, row) => (
      <span className={row.changeDirection === "down" ? "negative" : "positive"}>{val}</span>
    ),
  },
  {
    accessorKey: "changeDirection",
    header: "Chart",
    size: "15%",
    sortable: false,
    cell: (_val, row) => <Sparkline down={row.changeDirection === "down"} />,
  },
];

const activeStrategiesColumns: Column<StrategyRow>[] = [
  { accessorKey: "name", header: "Strategy", size: "32%" },
  {
    accessorKey: "status",
    header: "Status",
    size: "14%",
    sortable: false,
    cell: () => <span className="status-pill">● Active</span>,
  },
  { accessorKey: "signalsToday", header: "Signals Today", size: "14%" },
  {
    accessorKey: "pnlToday",
    header: "P&L Today",
    size: "20%",
    sortable: false,
    cell: (val, row) => (
      <span className="positive">{val} <small>{row.pnlNote}</small></span>
    ),
  },
  { accessorKey: "winRate", header: "Win Rate", size: "14%" },
];

const recentSignalsColumns: Column<SignalRow>[] = [
  { accessorKey: "time", header: "Time", size: "12%" },
  { accessorKey: "symbol", header: "Symbol", size: "20%" },
  {
    accessorKey: "signal",
    header: "Signal",
    size: "14%",
    sortable: false,
    cell: (val) => (
      <span className={`signal-pill ${(val as string).toLowerCase()}`}>{val}</span>
    ),
  },
  { accessorKey: "strategy", header: "Strategy", size: "24%" },
  { accessorKey: "price", header: "Price", size: "20%", sortable: false },
];

export default function HomePage() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const clock = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(clock);
  }, []);

  const currentHour = now.getHours();
  const timeOfDay =
    currentHour >= 5 && currentHour < 12
      ? "morning"
      : currentHour >= 12 && currentHour < 18
        ? "afternoon"
        : currentHour >= 18
          ? "evening"
          : "night";

  const welcomeBackground = {
    morning: morningBackground,
    afternoon: afternoonBackground,
    evening: eveningBackground,
  }[timeOfDay as "morning" | "afternoon" | "evening"];

  const greeting =
    currentHour < 5
      ? "Good night"
      : timeOfDay === "morning"
        ? "Good morning"
        : timeOfDay === "afternoon"
          ? "Good afternoon"
          : "Good evening";

  return (
    <div className="dashboard-content">
      <section
        className={`welcome time-welcome ${timeOfDay}-welcome`}
        style={
          welcomeBackground
            ? {
                backgroundImage: `linear-gradient(90deg, rgba(15, 42, 73, .92) 0%, rgba(15, 42, 73, .55) 52%, rgba(15, 42, 73, .12) 100%), url(${welcomeBackground})`,
              }
            : undefined
        }
      >
        <div>
          <h1>
            {greeting}, Bharadwaj <span>👋</span>
          </h1>
          <p>
            Your trading system is running smoothly. Here's your overview for
            today.
          </p>
        </div>
        <blockquote>
          <span>"Better decisions</span>
          <span>A brighter portfolio."</span>
        </blockquote>
      </section>

      <section className="metrics">
        <MetricCard
          icon={WalletCards}
          label="Portfolio Value"
          value="₹42,350"
          change="+₹2,350"
          note="(+5.86%)"
          chart
        />
        <MetricCard
          icon={BarChart3}
          label="Today's P&L"
          value="+₹1,240"
          change="+3.18%"
          chart
          tone="teal"
        />
        <MetricCard
          icon={Target}
          label="Win Rate"
          value="68.4%"
          change="17 / 25 trades"
          tone="blue"
          ringProgress={68.4}
          ringColor="#FF7A1A"
        />
        <MetricCard
          icon={LayersIcon}
          label="Active Strategies"
          value="4 / 8"
          change="● All Running"
          tone="blue"
        />
        <MetricCard
          icon={BriefcaseBusiness}
          label="Open Positions"
          value="3"
          change="1 Long   2 Short"
          tone="gold"
        />
      </section>

      <div className="dashboard-grid">
        <section className="panel equity-panel">
          <PanelTitle
            title="Equity Curve"
            action="1D   1W   1M   3M   1Y   All"
          />
          <div className="chart-wrap">
            <svg viewBox="0 0 620 160" preserveAspectRatio="none">
              <defs>
                <linearGradient id="area" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0" stopColor="#16C784" stopOpacity=".3" />
                  <stop offset="1" stopColor="#16C784" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path
                className="chart-area"
                d="M0 126 L28 123 47 126 72 119 95 115 118 110 140 99 162 103 188 91 210 83 232 88 256 73 280 81 302 68 326 61 347 65 369 53 390 60 414 54 440 61 462 51 486 47 510 55 534 42 557 45 580 32 620 40 L620 160 0 160Z"
              />
              <polyline
                className="chart-line"
                points="0,126 28,123 47,126 72,119 95,115 118,110 140,99 162,103 188,91 210,83 232,88 256,73 280,81 302,68 326,61 347,65 369,53 390,60 414,54 440,61 462,51 486,47 510,55 534,42 557,45 580,32 620,40"
              />
            </svg>
            <div className="chart-tooltip">
              <strong>₹42,350</strong>
              <span>+5.86%</span>
            </div>
            <div className="axis">
              <span>Aug 16</span>
              <span>Aug 23</span>
              <span>Aug 30</span>
              <span>Sep 6</span>
              <span>Sep 13</span>
            </div>
          </div>
          <div className="equity-stats">
            <span>
              Total Return <b>+5.86%</b>
            </span>
            <span>
              Max Drawdown <b className="negative">-2.14%</b>
            </span>
            <span>
              Sharpe Ratio <b>1.42</b>
            </span>
            <span>
              Total Trades <b>128</b>
            </span>
          </div>
        </section>

        <section className="panel market-panel">
          <PanelTitle title="Market Watch" action="View All →" />
          <DataTable
            data={marketWatchData}
            columns={marketWatchColumns}
            enableSearch={false}
            enablePagination={false}
            enableSorting={false}
          />
        </section>

        <section className="panel strategies-panel">
          <PanelTitle title="Active Strategies" action="View All →" />
          <DataTable
            data={activeStrategiesData}
            columns={activeStrategiesColumns}
            enableSearch={false}
            enablePagination={false}
          />
        </section>

        <section className="panel signals-panel">
          <PanelTitle title="Recent Signals" action="View All →" />
          <DataTable
            data={recentSignalsData}
            columns={recentSignalsColumns}
            enableSearch={false}
            enablePagination={false}
            enableSorting={false}
          />
        </section>

        <section className="panel summary-panel">
          <PanelTitle title="Performance Summary" />
          <div className="summary-items">
            <div className="summary-item">
              <div className="summary-icon"><TrendingUp size={16} /></div>
              <div><strong>+5.86%</strong><span>Total Return</span></div>
            </div>
            <div className="summary-item">
              <div className="summary-icon red"><ArrowDownRight size={16} /></div>
              <div><strong className="negative">-2.14%</strong><span>Max Drawdown</span></div>
            </div>
            <div className="summary-item">
              <div className="summary-icon"><BarChart3 size={16} /></div>
              <div><strong>1.42</strong><span>Sharpe Ratio</span></div>
            </div>
            <div className="summary-item">
              <div className="summary-icon"><ListFilter size={16} /></div>
              <div><strong>128</strong><span>Total Trades</span></div>
            </div>
          </div>
        </section>

        <section className="panel news-panel">
          <PanelTitle title="News & Insights" action="View All →" />
          <ul className="news-list">
            <li>
              <time>09:30</time>Gens, Puts opens higher amid positive global cues
            </li>
            <li>
              <time>08:45</time>FIIs turn net buyers, add ₹3,200 cr in cash market
            </li>
            <li>
              <time>08:15</time>India VIX falls 2.1% - volatility eases
            </li>
            <li>
              <time>07:30</time>RBI signals steady rate outlook in latest meeting
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
