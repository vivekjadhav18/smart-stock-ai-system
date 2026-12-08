import { useEffect, useMemo, useState } from 'react';
import {
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  Area,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, TrendingUp } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { ForecastResponse, InventoryItem } from '../types';

export function ForecastingModule() {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [forecast, setForecast] = useState<ForecastResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function init() {
      try {
        const res = await apiRequest<{ items: InventoryItem[] }>('/inventory');
        setItems(res.items);
        if (res.items.length > 0) {
          setSelectedId(res.items[0].id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load inventory list.');
      }
    }
    void init();
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    async function loadForecast() {
      setLoading(true);
      setError(null);
      try {
        const res = await apiRequest<ForecastResponse>(`/forecasting/${selectedId}`);
        setForecast(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Forecast calculation failed.');
      } finally {
        setLoading(false);
      }
    }
    void loadForecast();
  }, [selectedId]);

  const combinedSeries = useMemo(() => {
    if (!forecast) return [];
    return [
      ...forecast.historicalSeries.map((h) => ({
        date: h.date,
        actual: h.actual,
        movingAverage: h.movingAverage7d,
        trend: h.regressionTrend,
        predicted: null as number | null,
        upper: null as number | null,
      })),
      ...forecast.forecastSeries.map((f) => ({
        date: f.date,
        actual: null as number | null,
        movingAverage: null as number | null,
        trend: null as number | null,
        predicted: f.predicted,
        upper: f.upperBound,
      })),
    ];
  }, [forecast]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">AI Demand Forecasting & Shortage Prediction</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            7-day Moving Average, Exponential Smoothing, and Ordinary Least Squares (OLS) Linear Regression over actual stock-out history.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="forecast-product" className="text-xs font-medium text-slate-600">
            Select Material:
          </label>
          <select
            id="forecast-product"
            value={selectedId ?? ''}
            onChange={(e) => setSelectedId(Number(e.target.value))}
            className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-900 min-w-[260px]"
          >
            {items.map((it) => (
              <option key={it.id} value={it.id}>
                {it.sku} — {it.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-4 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
          {error}
        </div>
      )}

      {loading || !forecast ? (
        <div role="status" aria-label="Calculating demand forecast" className="h-96 bg-white border border-slate-200 rounded-md animate-pulse" />
      ) : forecast.status === 'INSUFFICIENT_DATA' ? (
        <div className="p-6 bg-white border border-amber-200 rounded-md space-y-3">
          <div className="flex items-center gap-2 text-amber-800 font-semibold text-sm">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Insufficient Historical Consumption Data ({forecast.dataPointsCount} day(s) recorded)</span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">{forecast.message}</p>
          <div className="text-xs text-slate-500">
            Deterministic fallback recommended purchase quantity (based on target stock level):{' '}
            <strong className="font-mono text-slate-900">
              {forecast.predictions.recommendedPurchaseQty} {forecast.unit}
            </strong>
          </div>
        </div>
      ) : (
        <>
          {/* Prediction KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="p-4 bg-white border border-slate-200 rounded-md">
              <div className="text-xs text-slate-500">Next 7 Days Demand</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
                {forecast.predictions.next7DaysTotal} {forecast.unit}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">7d SMA: {forecast.models.movingAverage7d}/day</div>
            </div>
            <div className="p-4 bg-white border border-slate-200 rounded-md">
              <div className="text-xs text-slate-500">Next 30 Days Demand</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
                {forecast.predictions.next30DaysTotal} {forecast.unit}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Slope: {forecast.models.linearSlopePerDay >= 0 ? '+' : ''}{forecast.models.linearSlopePerDay}/day</div>
            </div>
            <div className="p-4 bg-white border border-slate-200 rounded-md">
              <div className="text-xs text-slate-500">Expected Reorder Date</div>
              <div className="text-lg font-semibold font-mono tabular-nums text-amber-700 mt-1">
                {forecast.predictions.estimatedReorderDate || '> 30 days'}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {forecast.predictions.estimatedDaysUntilReorder !== null
                  ? `In ${forecast.predictions.estimatedDaysUntilReorder} day(s)`
                  : 'Sufficient for 30d'}
              </div>
            </div>
            <div className="p-4 bg-white border border-slate-200 rounded-md">
              <div className="text-xs text-slate-500">Projected Stockout Date</div>
              <div className="text-lg font-semibold font-mono tabular-nums text-red-700 mt-1">
                {forecast.predictions.estimatedStockoutDate || '> 30 days'}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Incl. {forecast.confirmedIncoming} {forecast.unit} incoming
              </div>
            </div>
            <div className="p-4 bg-white border border-slate-200 rounded-md">
              <div className="text-xs text-slate-500">Suggested Order Qty</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-blue-700 mt-1">
                {forecast.predictions.recommendedPurchaseQty} {forecast.unit}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Confidence: {forecast.models.confidenceLabel}</div>
            </div>
          </div>

          {/* Chart */}
          <div className="p-5 bg-white border border-slate-200 rounded-md">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Actual vs. Predicted Consumption — {forecast.productName}
                </h2>
                <p className="text-xs text-slate-500">
                  {forecast.dataPointsCount} observed days · R² = {forecast.models.rSquared} · RMSE = {forecast.models.rmse} {forecast.unit}
                </p>
              </div>
              <div className="inline-flex items-center gap-1.5 text-xs text-slate-600 font-mono">
                <TrendingUp className="w-3.5 h-3.5 text-blue-700" />
                <span>Confidence: {forecast.models.confidenceLabel}</span>
              </div>
            </div>
            <div className="h-80">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={combinedSeries} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={(v: string) => v.slice(5)} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip contentStyle={{ fontSize: 12, borderRadius: 6, borderColor: '#cbd5e1' }} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Area type="monotone" dataKey="upper" name="Upper Confidence Bound" stroke="none" fill="#2563eb" fillOpacity={0.1} />
                  <Line type="monotone" dataKey="actual" name="Actual Consumption" stroke="#0f172a" strokeWidth={2} dot={{ r: 2 }} connectNulls={false} />
                  <Line type="monotone" dataKey="movingAverage" name="7-Day Moving Avg" stroke="#16a34a" strokeWidth={1.5} strokeDasharray="4 4" dot={false} connectNulls={false} />
                  <Line type="monotone" dataKey="predicted" name="30-Day Forecast" stroke="#2563eb" strokeWidth={2} dot={false} connectNulls={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Model Limitations */}
          <div className="p-4 bg-white border border-slate-200 rounded-md text-xs text-slate-600">
            <strong className="text-slate-900">Model Diagnostics & Limitations:</strong> {forecast.models.limitations}
          </div>
        </>
      )}
    </div>
  );
}
