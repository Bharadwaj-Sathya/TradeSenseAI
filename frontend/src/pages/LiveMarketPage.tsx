import { useEffect, useState } from "react";
import { Wifi } from "lucide-react";
import DataTable, { type Column } from "../components/ui/table";

// ============================================
// TYPES
// ============================================

type SignalType = "BULLISH" | "BEARISH" | "NO_TRADE";

interface Signal {
  signal: SignalType;
  score: number;
}

interface MarketRow {
  index: string;
  oneMin: Signal;
  threeMin: Signal;
  fiveMin: Signal;
  fifteenMin: Signal;
  /** Flattened string columns used by search & filters */
  oneMinSignal: string;
  threeMinSignal: string;
  fiveMinSignal: string;
  fifteenMinSignal: string;
}

interface BackendSignal {
  timeframe: string;
  direction: SignalType;
  score: number;
  price?: number;
  timestamp?: string;
}

interface BackendMarketSignal {
  type: "market_signal";
  symbol: string;
  timestamp: string;
  signals: BackendSignal[];
}

// ============================================
// SAMPLE DATA
// ============================================

const emptySignal = (): Signal => ({
  signal: "NO_TRADE",
  score: 0,
});

const withFlattened = (row: Omit<MarketRow, "oneMinSignal" | "threeMinSignal" | "fiveMinSignal" | "fifteenMinSignal">): MarketRow => ({
  ...row,
  oneMinSignal: row.oneMin.signal,
  threeMinSignal: row.threeMin.signal,
  fiveMinSignal: row.fiveMin.signal,
  fifteenMinSignal: row.fifteenMin.signal,
});

const initialMarketData: MarketRow[] = [
  withFlattened({
    index: "NIFTY 50",
    oneMin: { signal: "BULLISH", score: 4 },
    threeMin: { signal: "BULLISH", score: 3 },
    fiveMin: { signal: "BULLISH", score: 3 },
    fifteenMin: { signal: "NO_TRADE", score: 2 },
  }),
  withFlattened({
    index: "SENSEX",
    oneMin: { signal: "BEARISH", score: -3 },
    threeMin: { signal: "BEARISH", score: -4 },
    fiveMin: { signal: "NO_TRADE", score: -2 },
    fifteenMin: { signal: "BEARISH", score: -3 },
  }),
];

// ============================================
// SIGNAL CELL
// ============================================

function SignalCell({ data }: { data: Signal }) {
  const { signal, score } = data;

  if (signal === "BULLISH") {
    return (
      <div className="flex items-center gap-2">
        <span className="h-2 w-2 rounded-full bg-green-500" />
        <span className="text-xs font-medium ts-pos">BULLISH</span>
        <span className="text-xs ts-dim">+{score}</span>
      </div>
    );
  }

  if (signal === "BEARISH") {
    return (
      <div className="flex items-center gap-2">
        <span className="h-2 w-2 rounded-full bg-red-500" />
        <span className="text-xs font-medium ts-neg">BEARISH</span>
        <span className="text-xs ts-dim">{score}</span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <span className="h-2 w-2 rounded-full bg-gray-500" />
      <span className="text-xs font-medium ts-mut">NO TRADE</span>
      <span className="text-xs ts-dim">{score}</span>
    </div>
  );
}

// ============================================
// CONVERT BACKEND SIGNALS
// ============================================

function convertBackendSignal(
  signals: BackendSignal[],
  timeframe: string,
): Signal {
  const signal = signals.find((item) => item.timeframe === timeframe);

  if (!signal) {
    return emptySignal();
  }

  return {
    signal: signal.direction,
    score: signal.score,
  };
}

// ============================================
// UPDATE MARKET ROW
// ============================================

function updateMarketRow(
  current: MarketRow | undefined,
  backendData: BackendMarketSignal,
): MarketRow {
  const signals = backendData.signals;

  return withFlattened({
    index: backendData.symbol,

    oneMin: convertBackendSignal(signals, "1m"),
    threeMin: convertBackendSignal(signals, "3m"),
    fiveMin: convertBackendSignal(signals, "5m"),
    fifteenMin: convertBackendSignal(signals, "15m"),
  });
}

// ============================================
// COLUMNS
// ============================================

const columns: Column<MarketRow>[] = [
  {
    accessorKey: "index",
    header: "Index",
    size: "20%",
    sortable: false,
    cell: (val) => (
      <div className="flex flex-col">
        <span className="text-xs font-semibold ts-text">{val}</span>
        <span className="mt-1 text-[9px] ts-dim">Market Index</span>
      </div>
    ),
  },
  {
    accessorKey: "oneMin",
    header: "1 Min",
    size: "20%",
    sortable: false,
    cell: (val) => <SignalCell data={val} />,
  },
  {
    accessorKey: "threeMin",
    header: "3 Min",
    size: "20%",
    sortable: false,
    cell: (val) => <SignalCell data={val} />,
  },
  {
    accessorKey: "fiveMin",
    header: "5 Min",
    size: "20%",
    sortable: false,
    cell: (val) => <SignalCell data={val} />,
  },
  {
    accessorKey: "fifteenMin",
    header: "15 Min",
    size: "20%",
    sortable: false,
    cell: (val) => <SignalCell data={val} />,
  },
];

const signalDirectionFilter = {
  accessorKey: "oneMinSignal" as keyof MarketRow,
  label: "1-Min Signal",
  options: [
    { label: "Bullish", value: "BULLISH" },
    { label: "Bearish", value: "BEARISH" },
    { label: "No Trade", value: "NO_TRADE" },
  ],
};

// ============================================
// LIVE MARKET PAGE
// ============================================

export default function LiveMarketPage() {
  const [marketData, setMarketData] = useState<MarketRow[]>(initialMarketData);

  const [loading, setLoading] = useState(false);

  const [connected, setConnected] = useState(false);

  // ============================================
  // WEBSOCKET
  // ============================================

  useEffect(() => {
    const wsUrl =
      window.location.protocol === "https:"
        ? "wss://localhost:8000/api/v1/ws/market"
        : "ws://localhost:8000/api/v1/ws/market";

    console.log("Connecting to market WebSocket:", wsUrl);

    const ws = new WebSocket(wsUrl);

    ws.onopen = () => {
      console.log("✅ Market WebSocket connected");

      setConnected(true);
      setLoading(false);
    };

    ws.onmessage = (event) => {
      console.log("📩 Market WebSocket message:", event.data);

      try {
        const data = JSON.parse(event.data);

        if (data.type !== "market_signal") {
          return;
        }

        setMarketData((currentData) => {
          const existingIndex = currentData.findIndex(
            (item) =>
              item.index === data.symbol ||
              (data.symbol === "NIFTY" && item.index === "NIFTY 50") ||
              (data.symbol === "BANKNIFTY" && item.index === "BANKNIFTY") ||
              (data.symbol === "SENSEX" && item.index === "SENSEX"),
          );

          const updatedRow = withFlattened({
            index: data.symbol === "NIFTY" ? "NIFTY 50" : data.symbol,

            oneMin: {
              signal: data.signals.find((s: any) => s.timeframe === "1m")?.direction ?? "NO_TRADE",
              score: data.signals.find((s: any) => s.timeframe === "1m")?.score ?? 0,
            },

            threeMin: {
              signal: data.signals.find((s: any) => s.timeframe === "3m")?.direction ?? "NO_TRADE",
              score: data.signals.find((s: any) => s.timeframe === "3m")?.score ?? 0,
            },

            fiveMin: {
              signal: data.signals.find((s: any) => s.timeframe === "5m")?.direction ?? "NO_TRADE",
              score: data.signals.find((s: any) => s.timeframe === "5m")?.score ?? 0,
            },

            fifteenMin: {
              signal: data.signals.find((s: any) => s.timeframe === "15m")?.direction ?? "NO_TRADE",
              score: data.signals.find((s: any) => s.timeframe === "15m")?.score ?? 0,
            },
          });

          if (existingIndex === -1) {
            return [...currentData, updatedRow];
          }

          const nextData = [...currentData];

          nextData[existingIndex] = updatedRow;

          return nextData;
        });
      } catch (error) {
        console.error("❌ Failed to parse market WebSocket message:", error);
      }
    };

    ws.onclose = (event) => {
      console.log("❌ Market WebSocket disconnected", {
        code: event.code,
        reason: event.reason,
      });

      setConnected(false);
    };

    ws.onerror = (error) => {
      console.error("❌ Market WebSocket error:", error);

      setConnected(false);
    };

    return () => {
      console.log("Closing market WebSocket");

      ws.close();
    };
  }, []);

  // ============================================
  // UI
  // ============================================

  return (
    <div className="live-market-page">
      {/* ========================================
          HEADER
      ======================================== */}

      <div className="flex items-start justify-between px-5 pb-4 pt-5">
        <div>
          <h1 className="lm-page-title">Live Market</h1>
          <p className="lm-page-sub">
            Real-time market signals powered by live WebSocket data.
          </p>
        </div>

        {/* Connection */}

        <div
          className={`flex items-center gap-2 text-xs ${
            connected ? "text-green-400" : "text-gray-500"
          }`}
        >
          <Wifi size={14} />
          <span>{connected ? "Live Connected" : "Disconnected"}</span>
        </div>
      </div>

      {/* ========================================
          TABLE CONTAINER
      ======================================== */}

      <div className="px-5">
        <DataTable
          data={marketData}
          columns={columns}
          searchPlaceholder="Search indices…"
          enablePagination={false}
          enableSorting={false}
          columnFilters={[signalDirectionFilter]}
          isLoading={loading}
        />
      </div>
    </div>
  );
}
