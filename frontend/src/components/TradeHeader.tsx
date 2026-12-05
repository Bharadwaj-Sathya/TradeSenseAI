import { useEffect, useState } from "react";
import { Bell, ChevronDown, Menu, Moon, Search, Sun } from "lucide-react";

const tickers = [
  { name: "NIFTY 50", key: "NIFTY" },
  { name: "BANKNIFTY", key: "BANKNIFTY" },
  { name: "SENSEX", key: "SENSEX" },
] as const;

interface IndexData {
  symbol: string;
  price: number | null;
  previous_close: number | null;
  change: number | null;
  change_percent: number | null;
  status: string;
  timestamp: string | null;
}

interface IndexResponse {
  data: IndexData[];
}

interface TradeHeaderProps {
  dark: boolean;
  onToggleDark: () => void;
  onMenuOpen: () => void;
}

export default function TradeHeader({
  dark,
  onToggleDark,
  onMenuOpen,
}: TradeHeaderProps) {
  const [now, setNow] = useState(() => new Date());

  const [indices, setIndices] = useState<Record<string, IndexData>>({});

  /*
   * Market status
   * NSE/BSE regular session:
   * 09:15 - 15:30 IST
   */
  const getMarketStatus = () => {
    const currentTime = new Date();

    const indiaTime = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(currentTime);

    const hour = Number(indiaTime.find((part) => part.type === "hour")?.value);

    const minute = Number(
      indiaTime.find((part) => part.type === "minute")?.value,
    );

    const currentMinutes = hour * 60 + minute;

    const preOpenStart = 9 * 60; // 09:00
    const marketOpen = 9 * 60 + 15; // 09:15
    const marketClose = 15 * 60 + 30; // 15:30

    if (currentMinutes >= preOpenStart && currentMinutes < marketOpen) {
      return "PRE_OPEN";
    }

    if (currentMinutes >= marketOpen && currentMinutes < marketClose) {
      return "OPEN";
    }

    return "CLOSED";
  };

  const marketStatus = getMarketStatus();
  const hasFreshFeed = Object.values(indices).some((index) => {
    if (index.status !== "LIVE" || !index.timestamp) return false;
    const ageMs = Date.now() - new Date(index.timestamp).getTime();
    return ageMs >= -5000 && ageMs <= 90_000;
  });

  /*
   * Clock
   */
  useEffect(() => {
    const clock = window.setInterval(() => {
      setNow(new Date());
    }, 1000);

    return () => window.clearInterval(clock);
  }, []);

  /*
   * Fetch live index data
   */
  useEffect(() => {
    let cancelled = false;

    const fetchIndices = async () => {
      try {
        const response = await fetch(
          "http://localhost:8000/api/v1/candles/indices",
          {
            headers: {
              Accept: "*/*",
            },
          },
        );

        if (!response.ok) {
          throw new Error(`Index API returned ${response.status}`);
        }

        const result: IndexResponse = await response.json();

        if (cancelled) {
          return;
        }

        const mapped: Record<string, IndexData> = {};

        for (const index of result.data) {
          mapped[index.symbol] = index;
        }

        setIndices(mapped);
      } catch (error) {
        console.error("Failed to fetch index data:", error);
      }
    };

    fetchIndices();

    const interval = window.setInterval(() => {
      fetchIndices();
    }, 5000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, []);

  const dateLabel = now.toLocaleDateString("en-US", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });

  const timeLabel = now.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  return (
    <header
      className={`flex h-[62px] w-full shrink-0 items-center gap-0 border-b px-3 ${
        dark
          ? "border-[#1E222C] bg-[#13161C] text-[#9499A5]"
          : "border-[#E4E6EB] bg-white text-[#6B7280]"
      }`}
    >
      {/* Hamburger — visible on mobile, hidden on desktop where sidebar is always shown */}
      <button
        className={`mr-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-md transition lg:hidden ${
          dark
            ? "text-[#555C6E] hover:bg-[#1E222C] hover:text-[#E4E6EB]"
            : "text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#111827]"
        }`}
        onClick={onMenuOpen}
        aria-label="Open menu"
      >
        <Menu size={19} />
      </button>

      {/* Search */}
      <div
        className={`flex h-[38px] w-[320px] shrink-0 items-center rounded-lg border px-3 ${
          dark
            ? "border-[#252A35] bg-[#1E222C] text-[#555C6E]"
            : "border-[#E4E6EB] bg-[#F3F4F6] text-[#9CA3AF]"
        }`}
      >
        <Search size={14} className="mr-2 shrink-0 opacity-60" />
        <input
          className={`min-w-0 flex-1 bg-transparent text-[13px] outline-none ${
            dark ? "text-[#E4E6EB] placeholder:text-[#555C6E]" : "text-[#111827] placeholder:text-[#9CA3AF]"
          }`}
          placeholder="Search symbols, strategies..."
        />
        <kbd
          className={`ml-2 hidden whitespace-nowrap rounded px-1 py-0.5 text-[10px] lg:block ${
            dark ? "bg-[#252A35] text-[#555C6E]" : "bg-[#E4E6EB] text-[#9CA3AF]"
          }`}
        >
          ⌘K
        </kbd>
      </div>

      {/* ── Inline tickers ── */}
      <div className="flex min-w-0 flex-1 items-center overflow-hidden">
        {tickers.map(({ name, key }) => {
          const index = indices[key];
          const price = index?.price;
          const changePercent = index?.change_percent;
          const isNegative = changePercent !== null && changePercent !== undefined && changePercent < 0;

          return (
            <div
              key={name}
              className={`flex h-[34px] shrink-0 items-center border-r px-3 text-[11px] ${
                dark ? "border-[#1E222C]" : "border-[#E4E6EB]"
              }`}
            >
              <span className={`mr-2 whitespace-nowrap font-medium ${dark ? "text-[#555C6E]" : "text-[#9CA3AF]"}`}>
                {name}
              </span>
              <span className={`mr-2 whitespace-nowrap font-semibold tabular-nums ${dark ? "text-[#E4E6EB]" : "text-[#111827]"}`}>
                {price !== null && price !== undefined
                  ? price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                  : "--"}
              </span>
              <span className={`whitespace-nowrap font-semibold tabular-nums ${isNegative ? "text-[#EA3943]" : "text-[#16C784]"}`}>
                {changePercent !== null && changePercent !== undefined
                  ? `${changePercent >= 0 ? "+" : ""}${changePercent.toFixed(2)}%`
                  : "--"}
              </span>
            </div>
          );
        })}
      </div>

      {/* Date & time */}
      <time className={`ml-4 hidden shrink-0 whitespace-nowrap text-[11px] font-medium lg:block ${dark ? "text-[#555C6E]" : "text-[#9CA3AF]"}`}>
        {dateLabel}&nbsp; {timeLabel}
      </time>

      {/* Market status */}
      <div
        className={`ml-3 flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11px] font-semibold ${
          marketStatus === "OPEN" && hasFreshFeed ? "text-[#16C784]" : marketStatus === "PRE_OPEN" ? "text-[#F59E0B]" : marketStatus === "OPEN" ? "text-[#F59E0B]" : "text-[#EA3943]"
        }`}
      >
        <i className={`block h-1.5 w-1.5 rounded-full ${
          marketStatus === "OPEN" && hasFreshFeed ? "bg-[#16C784]" : marketStatus === "PRE_OPEN" ? "bg-[#F59E0B]" : marketStatus === "OPEN" ? "bg-[#F59E0B]" : "bg-[#EA3943]"
        }`} />
        {marketStatus === "OPEN" ? (hasFreshFeed ? "Feed Live" : "Feed Stale") : marketStatus === "PRE_OPEN" ? "Pre-Open" : "Closed"}
      </div>

      {/* Theme toggle */}
      <button
        className={`ml-4 flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition ${
          dark ? "text-[#555C6E] hover:bg-[#1E222C] hover:text-[#E4E6EB]" : "text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#111827]"
        }`}
        onClick={onToggleDark}
        aria-label="Toggle theme"
      >
        {dark ? <Sun size={15} /> : <Moon size={15} />}
      </button>

      {/* Notifications */}
      <button
        className={`relative ml-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition ${
          dark ? "text-[#555C6E] hover:bg-[#1E222C] hover:text-[#E4E6EB]" : "text-[#9CA3AF] hover:bg-[#F3F4F6] hover:text-[#111827]"
        }`}
        aria-label="Notifications"
      >
        <Bell size={16} />
        <b className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[#EA3943] px-1 text-[8px] font-bold leading-none text-white">
          3
        </b>
      </button>

      {/* Profile */}
      <div className="ml-2 flex shrink-0 items-center gap-2 pl-1">
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#FF7A1A] text-[11px] font-bold text-white">
          BS
        </span>
        <strong className={`hidden whitespace-nowrap text-[12px] font-medium xl:block ${dark ? "text-[#E4E6EB]" : "text-[#111827]"}`}>
          Bharadwaj
        </strong>
        <ChevronDown size={12} className={dark ? "text-[#555C6E]" : "text-[#9CA3AF]"} />
      </div>
    </header>
  );
}
