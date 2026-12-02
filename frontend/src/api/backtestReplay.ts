const BASE = "http://localhost:8000/api/v1/backtest";

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.detail ?? body?.error ?? `Request failed: ${res.status}`);
  }
  return res.json() as Promise<T>;
}

// ─── Types ────────────────────────────────────────────────────────────────────

/** Auto-detected day classification — recorded for analysis but does NOT change parameters. */
export type DayTag = "trend" | "range" | "gap" | "expiry" | "low_atr" | "normal";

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
  exit_reason: "TARGET" | "STOPLOSS" | "SIGNAL_REVERSAL" | "TIMEOUT" | "EOD" | "DAILY_STOP";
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
  conditions_met: string[];
  atr_at_entry: number;
  vwap_at_entry: number;
}

export interface ReplayResponse {
  underlying: string;
  exchange: string;
  replay_date: string;

  // Fixed playbook metadata
  playbook: string;
  strategy_mode: "ema_trend_pullback" | "built_in_playbook";
  timeframe: string;
  day_tag: DayTag;
  is_low_atr_day: boolean;

  // Fixed parameters used
  min_score: number;
  max_bars: number;
  atr_sl_mult: number;
  r_target: number;

  total_candles: number;
  market_open: string;
  market_close: string;
  candles: ReplayCandle[];
  signals: ReplaySignal[];
  trades: ReplayTrade[];

  // Summary stats
  total_trades: number;
  winning_trades: number;
  losing_trades: number;
  win_rate: number;
  profit_factor: number;
  avg_win: number;
  avg_loss: number;
  total_pnl: number;
  max_win: number;
  max_loss: number;
  max_drawdown: number;
  debug_log: BarDebugEntry[];
  outlier_bar_indices: number[];
}

/** Only underlying, date, and optional SL/TP overrides — everything else is fixed. */
export interface ReplayRequest {
  underlying: string;
  replay_date: string;
  target_points: number | null;
  stoploss_points: number | null;
  debug: boolean;
  ignore_time_windows: boolean;
  strategy_rules?: { indicator: string; operator: string; value: number }[];
  rule_logic?: "AND" | "OR";
  custom_strategy?: boolean;
}

export interface BarDebugEntry {
  bar_index: number;
  ist_time: string;
  in_window: boolean;
  c1_bull: boolean;
  c1_bear: boolean;
  c2_zones: string[];
  c3_bull: boolean;
  c3_bear: boolean;
  c4_bull: boolean;
  c4_bear: boolean;
  bull_score: number;
  bear_score: number;
  direction: "BULLISH" | "BEARISH" | "NO_TRADE";
  skip_reason: string;
  atr: number;
  vwap: number;
  is_outlier: boolean;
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
  limit = 30,
): Promise<string[]> {
  const qs = new URLSearchParams({ underlying, limit: String(limit) });
  const res = await fetch(`${BASE}/replay/dates?${qs}`);
  return handleResponse<string[]>(res);
}
