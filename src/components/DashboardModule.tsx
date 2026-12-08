import { useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { DashboardData } from '../types';
import { StatusIndicator } from './StatusBadge';

interface DashboardModuleProps {
  onNavigate: (tab: string) => void;
}

const CHART_COLORS = ['#0f172a', '#2563eb', '#16a34a', '#d97706', '#64748b'];

export function DashboardModule({ onNavigate }: DashboardModuleProps) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadDashboard() {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<DashboardData>('/dashboard');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadDashboard();
  }, []);

  const kpiCards = useMemo(() => {
    if (!data) return [];
    const { kpis } = data;
    return [
      { label: 'Total Inventory Items', value: kpis.totalItems.toLocaleString(), sub: 'Active SKUs', action: () => onNavigate('inventory') },
      { label: 'Total Inventory Value', value: `$${kpis.totalValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, sub: 'On-hand valuation', action: () => onNavigate('inventory') },
      { label: 'Available Stock Units', value: kpis.availableUnits.toLocaleString(), sub: 'Across all warehouses', action: () => onNavigate('inventory') },
      { label: 'Low-Stock Materials', value: String(kpis.lowStockCount), sub: 'At or below reorder point', highlight: kpis.lowStockCount > 0 ? 'text-amber-700' : 'text-slate-900', action: () => onNavigate('inventory') },
      { label: 'Out-of-Stock Materials', value: String(kpis.outOfStockCount), sub: 'Zero quantity remaining', highlight: kpis.outOfStockCount > 0 ? 'text-red-700' : 'text-slate-900', action: () => onNavigate('procurement') },
      { label: 'Pending Purchase Requests', value: String(kpis.pendingRequests), sub: 'In RFQ / quotation cycle', action: () => onNavigate('procurement') },
      { label: 'Pending Manager Approvals', value: String(kpis.pendingApprovals), sub: 'Awaiting authorization', highlight: kpis.pendingApprovals > 0 ? 'text-blue-700' : 'text-slate-900', action: () => onNavigate('approvals') },
      { label: 'Approved Purchase Orders', value: String(kpis.approvedPOs), sub: 'Authorized commitments', action: () => onNavigate('approvals') },
      { label: 'Incoming Deliveries', value: String(kpis.incomingDeliveries), sub: 'Open PO shipments', action: () => onNavigate('approvals') },
      { label: 'Material Wastage', value: `$${kpis.totalWastageCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`, sub: `${kpis.totalWastageQty} units logged`, action: () => onNavigate('wastage') },
    ];
  }, [data, onNavigate]);

  if (loading) {
    return (
      <div role="status" aria-label="Loading dashboard metrics" className="space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          {Array.from({ length: 10 }).map((_, idx) => (
            <div key={idx} className="h-24 bg-white border border-slate-200 rounded-md animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="h-80 bg-white border border-slate-200 rounded-md animate-pulse" />
          <div className="h-80 bg-white border border-slate-200 rounded-md animate-pulse" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div role="alert" className="p-6 bg-white border border-red-200 rounded-md text-sm text-red-700 flex items-center justify-between">
        <span>{error || 'Unable to load dashboard.'}</span>
        <button
          type="button"
          onClick={() => void loadDashboard()}
          className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-md cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  const { kpis, charts } = data;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Operations & Procurement Overview</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Live metrics computed directly from inventory ledger, procurement workflows, and wastage records.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={() => void loadDashboard()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Refresh Data</span>
          </button>
          <button
            onClick={() => onNavigate('approvals')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>Review Approvals ({kpis.pendingApprovals})</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 10-Metric Enterprise KPI Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        {kpiCards.map((card) => (
          <button
            key={card.label}
            type="button"
            onClick={card.action}
            className="text-left p-4 bg-white border border-slate-200 rounded-md hover:border-slate-300 transition-colors cursor-pointer"
          >
            <div className="text-xs font-medium text-slate-500 truncate">{card.label}</div>
            <div className={`text-2xl font-semibold font-mono tabular-nums mt-1.5 ${card.highlight || 'text-slate-900'}`}>
              {card.value}
            </div>
            <div className="text-xs text-slate-500 mt-1 truncate">{card.sub}</div>
          </button>
        ))}
      </div>

      {/* Row 1 Charts: Stock-In vs Stock-Out + Top Consumed Materials */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-5 bg-white border border-slate-200 rounded-md">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Stock-In vs. Stock-Out (Last 30 Days)</h2>
              <p className="text-xs text-slate-500">Daily aggregate material movement quantities</p>
            </div>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={charts.movementTrend} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={(v: string) => v.slice(5)} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip contentStyle={{ fontSize: 12, borderRadius: 6, borderColor: '#cbd5e1' }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Area type="monotone" dataKey="stockIn" name="Stock In" stroke="#16a34a" fill="#16a34a" fillOpacity={0.12} strokeWidth={2} />
                <Area type="monotone" dataKey="stockOut" name="Stock Out" stroke="#2563eb" fill="#2563eb" fillOpacity={0.12} strokeWidth={2} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="p-5 bg-white border border-slate-200 rounded-md">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-slate-900">Monthly Stock Consumption by Material</h2>
            <p className="text-xs text-slate-500">Highest-velocity materials over the last 30 days</p>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.consumptionByMaterial} layout="vertical" margin={{ top: 4, right: 16, left: 20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis type="number" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={150}
                  tick={{ fontSize: 11, fill: '#334155' }}
                  tickFormatter={(v: string) => (v.length > 22 ? `${v.slice(0, 20)}...` : v)}
                />
                <Tooltip contentStyle={{ fontSize: 12, borderRadius: 6, borderColor: '#cbd5e1' }} />
                <Bar dataKey="consumed" name="Consumed Units" fill="#0f172a" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Row 2 Charts: Inventory Value by Category + Low-Stock Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-5 bg-white border border-slate-200 rounded-md">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-slate-900">Inventory Value by Category</h2>
            <p className="text-xs text-slate-500">Current on-hand capital allocation ($)</p>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.valueByCategory} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="category"
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  tickFormatter={(v: string) => (v.length > 14 ? `${v.slice(0, 12)}...` : v)}
                />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip
                  formatter={(value: unknown) => [`$${Number(value).toLocaleString()}`, 'Inventory Value']}
                  contentStyle={{ fontSize: 12, borderRadius: 6, borderColor: '#cbd5e1' }}
                />
                <Bar dataKey="value" name="Valuation ($)" radius={[4, 4, 0, 0]}>
                  {charts.valueByCategory.map((_, idx) => (
                    <Cell key={idx} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="p-5 bg-white border border-slate-200 rounded-md flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Low-Stock & Out-of-Stock Distribution</h2>
              <p className="text-xs text-slate-500">Materials currently requiring replenishment attention</p>
            </div>
            <button
              onClick={() => onNavigate('procurement')}
              className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
            >
              Open Procurement
            </button>
          </div>
          {charts.lowStockDistribution.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-sm text-slate-500 py-10">
              All active inventory items are above their reorder points.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600">
                    <th scope="col" className="py-2 pr-3 font-medium">SKU</th>
                    <th scope="col" className="py-2 pr-3 font-medium">Material</th>
                    <th scope="col" className="py-2 pr-3 font-medium text-right">Current</th>
                    <th scope="col" className="py-2 pr-3 font-medium text-right">Reorder Pt</th>
                    <th scope="col" className="py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {charts.lowStockDistribution.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50">
                      <td className="py-2.5 pr-3 font-mono text-slate-600">{item.sku}</td>
                      <td className="py-2.5 pr-3 font-medium text-slate-900">{item.name}</td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-900">
                        {item.current_quantity} {item.unit}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-600">
                        {item.reorder_point} {item.unit}
                      </td>
                      <td className="py-2.5">
                        <StatusIndicator status={item.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Row 3 Charts: Monthly Purchasing Trends + Material Wastage Trends */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-5 bg-white border border-slate-200 rounded-md">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-slate-900">Monthly Purchasing Trends</h2>
            <p className="text-xs text-slate-500">Authorized Purchase Order spend by month ($)</p>
          </div>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.purchasingTrend} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip
                  formatter={(value: unknown) => [`$${Number(value).toLocaleString()}`, 'PO Spend']}
                  contentStyle={{ fontSize: 12, borderRadius: 6, borderColor: '#cbd5e1' }}
                />
                <Bar dataKey="spend" name="PO Spend ($)" fill="#2563eb" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="p-5 bg-white border border-slate-200 rounded-md">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-slate-900">Material Wastage Trends</h2>
            <p className="text-xs text-slate-500">Logged wastage cost ($) by incident category</p>
          </div>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.wastageByType} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="type" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip
                  formatter={(value: unknown) => [`$${Number(value).toLocaleString()}`, 'Wastage Cost']}
                  contentStyle={{ fontSize: 12, borderRadius: 6, borderColor: '#cbd5e1' }}
                />
                <Bar dataKey="cost" name="Wastage Cost ($)" fill="#dc2626" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
}
