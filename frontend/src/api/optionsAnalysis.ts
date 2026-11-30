// ─── Types matching backend schemas ──────────────────────────────────────────

export interface IndicatorSnapshot {
  ema9: number | null;
  ema21: number | null;
  rsi14: number | null;
  momentum: number | null;
}

export interface OptionScanResponse {
  id: number;
  underlying: string;
  exchange: string;
  timeframe: string;
  signal_direction: string;   // BULLISH | BEARISH | NO_TRADE
  signal_score: number;
  underlying_price: number;
  option_type: string;        // CE | PE
  expiry_date: string;
  strike_price: number;
  strike_selection_reason: string;
  option_ltp: number | null;
  option_bid: number | null;
  option_ask: number | null;
  option_oi: number | null;
  option_volume: number | null;
  implied_volatility: number | null;
  indicators: IndicatorSnapshot;
  scanned_at: string;
  is_backtested: boolean;
  notes: string | null;
}

export interface BacktestResultResponse {
  id: number;
  scan_result_id: number;
  underlying: string;
  timeframe: string;
  backtest_start: string;
  backtest_end: string;
  entry_signal: string;
  entry_price: number;
  entry_time: string;
  exit_reason: string;       // TARGET | STOPLOSS | SIGNAL_REVERSAL | EOD | TIMEOUT
  exit_price: number;
  exit_time: string;
  pnl_points: number;
  pnl_percent: number;
  is_profit: boolean;
  target_points: number | null;
  stoploss_points: number | null;
  max_holding_bars: number | null;
  total_bars_held: number;
  signal_flipped_at: string | null;
  underlying_high: number | null;
  underlying_low: number | null;
  max_adverse_excursion: number | null;
  max_favorable_excursion: number | null;
  created_at: string;
}

export interface FullScanResponse {
  scan: OptionScanResponse;
  backtest: BacktestResultResponse | null;
  backtest_error: string | null;
}

export interface BacktestSummary {
  underlying: string;
  timeframe: string;
  total_trades: number;
  winning_trades: number;
  losing_trades: number;
  win_rate: number;
  avg_pnl_points: number;
  avg_pnl_percent: number;
  total_pnl_points: number;
  max_win: number;
  max_loss: number;
  avg_holding_bars: number;
}

export interface ScanRequest {
  underlying: string;
  timeframe: string;
  expiry_offset_weeks: number;
  strike_offset: number;
  lot_size: number;
  run_backtest: boolean;
}

export interface ManualBacktestRequest {
  scan_result_id: number;
  lookback_bars: number;
  target_points: number | null;
  stoploss_points: number | null;
  max_holding_bars: number;
  exit_on_signal_flip: boolean;
}

// ─── Base URL ─────────────────────────────────────────────────────────────────

const BASE = "http://localhost:8000/api/v1/options";

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      body?.detail ?? body?.message ?? `Request failed with status ${res.status}`
    );
  }
  return res.json() as Promise<T>;
}

// ─── API calls ────────────────────────────────────────────────────────────────

export async function runScan(req: ScanRequest): Promise<FullScanResponse> {
  const res = await fetch(`${BASE}/scan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  return handleResponse<FullScanResponse>(res);
}

export async function fetchRecentScans(params?: {
  underlying?: string;
  timeframe?: string;
  limit?: number;
}): Promise<OptionScanResponse[]> {
  const qs = new URLSearchParams();
  if (params?.underlying) qs.set("underlying", params.underlying);
  if (params?.timeframe)  qs.set("timeframe",  params.timeframe);
  if (params?.limit)      qs.set("limit",       String(params.limit));
  const res = await fetch(`${BASE}/scan/latest?${qs}`);
  return handleResponse<OptionScanResponse[]>(res);
}

export async function fetchScan(scanId: number): Promise<OptionScanResponse> {
  const res = await fetch(`${BASE}/scan/${scanId}`);
  return handleResponse<OptionScanResponse>(res);
}

export async function runManualBacktest(
  req: ManualBacktestRequest
): Promise<BacktestResultResponse> {
  const res = await fetch(`${BASE}/backtest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  return handleResponse<BacktestResultResponse>(res);
}

export async function fetchBacktestsForScan(
  scanId: number
): Promise<BacktestResultResponse[]> {
  const res = await fetch(`${BASE}/backtest/${scanId}`);
  return handleResponse<BacktestResultResponse[]>(res);
}

export async function fetchBacktestSummary(
  underlying: string,
  timeframe: string
): Promise<BacktestSummary> {
  const qs = new URLSearchParams({ underlying, timeframe });
  const res = await fetch(`${BASE}/summary?${qs}`);
  return handleResponse<BacktestSummary>(res);
}
