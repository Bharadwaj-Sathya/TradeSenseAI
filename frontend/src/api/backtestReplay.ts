const BASE = "http://localhost:8000/api/v1/backtest";

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.detail ?? body?.error ?? `Request failed: ${res.status}`);
  }
  return res.json() as Promise<T>;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ReplayCandle {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ReplaySignal {
  timeframe: string;
  direction: "BULLISH" | "BEARISH" | "NO_TRADE";
  score: number;
}

export interface ReplayTrade {
  trade_id: number;
  signal_direction: "BULLISH" | "BEARISH";
  timeframe: string;
  entry_bar_index: number;
  entry_time: string;
  entry_price: number;
  exit_bar_index: number;
  exit_time: string;
  exit_price: number;
  exit_reason: "TARGET" | "STOPLOSS" | "SIGNAL_REVERSAL" | "TIMEOUT" | "EOD";
  pnl_points: number;
  pnl_percent: number;
  is_profit: boolean;
  bars_held: number;
  max_favorable: number;
  max_adverse: number;
  ema9: number | null;
  ema21: number | null;
  rsi14: number | null;
  momentum: number | null;
}

export interface ReplayResponse {
  underlying: string;
  exchange: string;
  replay_date: string;
  timeframe: string;
  total_candles: number;
  market_open: string;
  market_close: string;
  candles: ReplayCandle[];
  signals: ReplaySignal[];
  trades: ReplayTrade[];
  total_trades: number;
  winning_trades: number;
  losing_trades: number;
  win_rate: number;
  total_pnl: number;
  max_win: number;
  max_loss: number;
}

export interface ReplayRequest {
  underlying: string;
  replay_date: string;
  timeframe: string;
  target_points: number | null;
  stoploss_points: number | null;
  max_holding_bars: number;
  exit_on_signal_flip: boolean;
  min_signal_score: number;
}

// ─── API ──────────────────────────────────────────────────────────────────────

export async function runReplay(req: ReplayRequest): Promise<ReplayResponse> {
  const res = await fetch(`${BASE}/replay`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  return handleResponse<ReplayResponse>(res);
}

export async function fetchAvailableDates(
  underlying: string,
  limit = 30
): Promise<string[]> {
  const qs = new URLSearchParams({ underlying, limit: String(limit) });
  const res = await fetch(`${BASE}/replay/dates?${qs}`);
  return handleResponse<string[]>(res);
}
