import { useEffect, useState, type FormEvent } from 'react';
import { ArrowDownLeft, ArrowUpRight, Eye, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { Category, InventoryItem, StockTransaction, Supplier, User } from '../types';
import { StatusIndicator } from './StatusBadge';

interface InventoryModuleProps {
  user: User;
  onDataChanged: () => void;
}

export function InventoryModule({ user, onDataChanged }: InventoryModuleProps) {
  const [subTab, setSubTab] = useState<'catalog' | 'ledger'>('catalog');
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [transactions, setTransactions] = useState<StockTransaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [page, setPage] = useState(1);
  const pageSize = 8;

  // Modals
  const [showItemModal, setShowItemModal] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [showMoveModal, setShowMoveModal] = useState<InventoryItem | null>(null);
  const [detailData, setDetailData] = useState<{
    item: InventoryItem;
    batches: Array<Record<string, unknown>>;
    transactions: Array<Record<string, unknown>>;
    supplierOptions: Array<Record<string, unknown>>;
  } | null>(null);
  const [confirmDeactivate, setConfirmDeactivate] = useState<InventoryItem | null>(null);

  // Item form state
  const [formSku, setFormSku] = useState('');
  const [formName, setFormName] = useState('');
  const [formCategory, setFormCategory] = useState<number>(1);
  const [formUnit, setFormUnit] = useState('kg');
  const [formQty, setFormQty] = useState('0');
  const [formMin, setFormMin] = useState('50');
  const [formTarget, setFormTarget] = useState('300');
  const [formSafety, setFormSafety] = useState('40');
  const [formDaily, setFormDaily] = useState('10');
  const [formLead, setFormLead] = useState('5');
  const [formCost, setFormCost] = useState('10');
  const [formSupplier, setFormSupplier] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formPerishable, setFormPerishable] = useState(false);

  // Movement form state
  const [moveType, setMoveType] = useState<'STOCK_IN' | 'STOCK_OUT'>('STOCK_OUT');
  const [moveSubType, setMoveSubType] = useState('MANUFACTURING_CONSUMPTION');
  const [moveQty, setMoveQty] = useState('10');
  const [moveReason, setMoveReason] = useState('');
  const [moveRef, setMoveRef] = useState('');
  const [moveBatch, setMoveBatch] = useState('');
  const [moveExpiry, setMoveExpiry] = useState('');

  const canManageCatalog = ['Administrator', 'Inventory Manager'].includes(user.role);
  const canRecordMovement = ['Administrator', 'Inventory Manager', 'Warehouse Employee'].includes(user.role);

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [invRes, catRes, supRes, txRes] = await Promise.all([
        apiRequest<{ items: InventoryItem[] }>('/inventory'),
        apiRequest<{ categories: Category[] }>('/categories'),
        apiRequest<{ suppliers: Supplier[] }>('/suppliers'),
        apiRequest<{ transactions: StockTransaction[] }>('/stock-movements?limit=100'),
      ]);
      setItems(invRes.items);
      setCategories(catRes.categories);
      setSuppliers(supRes.suppliers);
      setTransactions(txRes.transactions);
      if (catRes.categories.length > 0 && !editingItem) {
        setFormCategory(catRes.categories[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load inventory.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  const filtered = items.filter((it) => {
    if (categoryFilter !== 'ALL' && String(it.category_id) !== categoryFilter) return false;
    if (statusFilter !== 'ALL' && it.stock_status !== statusFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      if (!it.name.toLowerCase().includes(q) && !it.sku.toLowerCase().includes(q) && !it.category_name.toLowerCase().includes(q)) {
        return false;
      }
    }
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const paginated = filtered.slice((page - 1) * pageSize, page * pageSize);

  function openAddModal() {
    setEditingItem(null);
    setFormSku(`MAT-${Math.floor(2000 + Math.random() * 7000)}`);
    setFormName('');
    setFormCategory(categories[0]?.id || 1);
    setFormUnit('kg');
    setFormQty('100');
    setFormMin('50');
    setFormTarget('400');
    setFormSafety('40');
    setFormDaily('12');
    setFormLead('6');
    setFormCost('15');
    setFormSupplier(suppliers[0] ? String(suppliers[0].id) : '');
    setFormDesc('');
    setFormPerishable(false);
    setShowItemModal(true);
  }

  function openEditModal(item: InventoryItem) {
    setEditingItem(item);
    setFormSku(item.sku);
    setFormName(item.name);
    setFormCategory(item.category_id);
    setFormUnit(item.unit);
    setFormQty(String(item.current_quantity));
    setFormMin(String(item.min_stock_level));
    setFormTarget(String(item.target_stock_level));
    setFormSafety(String(item.safety_stock));
    setFormDaily(String(item.avg_daily_consumption));
    setFormLead(String(item.lead_time_days));
    setFormCost(String(item.unit_cost));
    setFormSupplier(item.preferred_supplier_id ? String(item.preferred_supplier_id) : '');
    setFormDesc(item.description);
    setFormPerishable(item.is_perishable === 1);
    setShowItemModal(true);
  }

  async function handleSaveItem(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const payload = {
        sku: formSku,
        name: formName,
        category_id: Number(formCategory),
        unit: formUnit,
        current_quantity: Number(formQty),
        min_stock_level: Number(formMin),
        target_stock_level: Number(formTarget),
        safety_stock: Number(formSafety),
        avg_daily_consumption: Number(formDaily),
        lead_time_days: Number(formLead),
        unit_cost: Number(formCost),
        preferred_supplier_id: formSupplier ? Number(formSupplier) : null,
        description: formDesc,
        is_perishable: formPerishable,
      };
      if (editingItem) {
        await apiRequest(`/inventory/${editingItem.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setBanner(`Updated ${formName} and recalculated reorder threshold.`);
      } else {
        await apiRequest('/inventory', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setBanner(`Added ${formName} (${formSku}) to inventory.`);
      }
      setShowItemModal(false);
      await loadAll();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save material.');
    }
  }

  async function handleDeactivate(item: InventoryItem) {
    try {
      await apiRequest(`/inventory/${item.id}`, { method: 'DELETE' });
      setConfirmDeactivate(null);
      setBanner(`Deactivated ${item.name} safely.`);
      await loadAll();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to deactivate material.');
    }
  }

  async function handleRecordMovement(e: FormEvent) {
    e.preventDefault();
    if (!showMoveModal) return;
    setError(null);
    try {
      const res = await apiRequest<{
        transactionCode: string;
        previousStock: number;
        resultingStock: number;
        monitoring: { status: string; createdRequestId: number | null; existingActiveRequest: string | null };
      }>('/stock-movements', {
        method: 'POST',
        body: JSON.stringify({
          product_id: showMoveModal.id,
          transaction_type: moveType,
          sub_type: moveSubType,
          quantity: Number(moveQty),
          reason: moveReason,
          reference_id: moveRef,
          batch_number: moveBatch,
          expiry_date: moveExpiry || null,
        }),
      });

      let msg = `${res.transactionCode}: ${showMoveModal.name} updated from ${res.previousStock} to ${res.resultingStock} ${showMoveModal.unit}.`;
      if (res.monitoring.createdRequestId) {
        msg += ' Automated stock monitor triggered a new Purchase Request & RFQ.';
      } else if (res.monitoring.existingActiveRequest) {
        msg += ` Active procurement ${res.monitoring.existingActiveRequest} already tracks replenishment.`;
      }
      setBanner(msg);
      setShowMoveModal(null);
      await loadAll();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stock movement failed.');
    }
  }

  async function openDetail(id: number) {
    try {
      const res = await apiRequest<{
        item: InventoryItem;
        batches: Array<Record<string, unknown>>;
        transactions: Array<Record<string, unknown>>;
        supplierOptions: Array<Record<string, unknown>>;
      }>(`/inventory/${id}`);
      setDetailData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load material details.');
    }
  }

  const previewRop = Math.ceil(Number(formDaily || 0) * Number(formLead || 1) + Number(formSafety || 0));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Inventory & Stock Movements</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Track raw materials, reorder thresholds, FEFO batches, and real-time stock-in / stock-out transactions.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-md">
            <button
              type="button"
              onClick={() => setSubTab('catalog')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'catalog' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Materials ({items.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('ledger')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subTab === 'ledger' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Stock Ledger ({transactions.length})
            </button>
          </div>

          {canManageCatalog && (
            <button
              type="button"
              onClick={openAddModal}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Add Material</span>
            </button>
          )}
        </div>
      </div>

      {banner && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-900 flex items-center justify-between">
          <span>{banner}</span>
          <button onClick={() => setBanner(null)} className="text-emerald-700 hover:underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="p-3.5 bg-red-50 border border-red-200 rounded-md text-xs text-red-800 flex items-center justify-between">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="text-red-700 hover:underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {subTab === 'catalog' ? (
        <div className="bg-white border border-slate-200 rounded-md">
          {/* Filters Toolbar */}
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[240px] max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" aria-hidden="true" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search by SKU, material name, or category..."
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter by category"
                value={categoryFilter}
                onChange={(e) => {
                  setCategoryFilter(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-700"
              >
                <option value="ALL">All Categories</option>
                {categories.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by stock status"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white text-slate-700"
              >
                <option value="ALL">All Statuses</option>
                <option value="OUT_OF_STOCK">Out of Stock</option>
                <option value="LOW_STOCK">Low Stock</option>
                <option value="SUFFICIENT_STOCK">Sufficient Stock</option>
              </select>
            </div>
          </div>

          {/* Inventory Table */}
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading inventory records...</div>
          ) : paginated.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No materials match your search and filter criteria.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                    <th className="py-2.5 px-4 font-medium">SKU</th>
                    <th className="py-2.5 px-4 font-medium">Material</th>
                    <th className="py-2.5 px-4 font-medium text-right">On Hand</th>
                    <th className="py-2.5 px-4 font-medium text-right">Reorder Pt</th>
                    <th className="py-2.5 px-4 font-medium text-right">Incoming</th>
                    <th className="py-2.5 px-4 font-medium text-right">Unit Cost</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium">Preferred Supplier</th>
                    <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {paginated.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 font-mono text-slate-600 whitespace-nowrap">{item.sku}</td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">{item.name}</div>
                        <div className="text-slate-500 mt-0.5">
                          {item.category_name} · Lead {item.lead_time_days}d · Avg {item.avg_daily_consumption}/{item.unit}/d
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">
                        {item.current_quantity} {item.unit}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {item.reorder_point} {item.unit}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-blue-700 whitespace-nowrap">
                        {item.confirmed_incoming > 0 ? `+${item.confirmed_incoming}` : '—'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        ${item.unit_cost.toFixed(2)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <StatusIndicator status={item.stock_status} />
                        {item.active_pr && (
                          <div className="text-[11px] text-slate-500 mt-0.5 font-mono">{item.active_pr.request_number}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-700">{item.supplier_name || 'Unassigned'}</td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            title="View Details"
                            onClick={() => void openDetail(item.id)}
                            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          {canRecordMovement && (
                            <button
                              type="button"
                              onClick={() => {
                                setShowMoveModal(item);
                                setMoveType('STOCK_OUT');
                                setMoveSubType('MANUFACTURING_CONSUMPTION');
                                setMoveQty('10');
                                setMoveReason('');
                                setMoveRef('');
                                setMoveBatch('');
                                setMoveExpiry('');
                              }}
                              className="px-2 py-1 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded cursor-pointer"
                            >
                              Stock In/Out
                            </button>
                          )}
                          {canManageCatalog && (
                            <>
                              <button
                                type="button"
                                title="Edit Material"
                                onClick={() => openEditModal(item)}
                                className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                title="Deactivate Material"
                                onClick={() => setConfirmDeactivate(item)}
                                className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination */}
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span>
              Showing {paginated.length} of {filtered.length} material(s)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40 cursor-pointer"
              >
                Previous
              </button>
              <span className="font-mono tabular-nums">
                Page {page} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40 cursor-pointer"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* Stock Movement Ledger Tab */
        <div className="bg-white border border-slate-200 rounded-md overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="py-2.5 px-4 font-medium">Txn Code</th>
                <th className="py-2.5 px-4 font-medium">Timestamp</th>
                <th className="py-2.5 px-4 font-medium">Material</th>
                <th className="py-2.5 px-4 font-medium">Type</th>
                <th className="py-2.5 px-4 font-medium text-right">Qty</th>
                <th className="py-2.5 px-4 font-medium text-right">Prev Stock</th>
                <th className="py-2.5 px-4 font-medium text-right">Resulting</th>
                <th className="py-2.5 px-4 font-medium">Reason / Ref</th>
                <th className="py-2.5 px-4 font-medium">Employee</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {transactions.map((tx) => (
                <tr key={tx.id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono text-slate-600">{tx.transaction_code}</td>
                  <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap">{tx.created_at.slice(0, 16)}</td>
                  <td className="py-2.5 px-4 font-medium text-slate-900">
                    {tx.product_name} <span className="text-slate-400 font-mono">({tx.sku})</span>
                  </td>
                  <td className="py-2.5 px-4 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1 font-medium ${
                        tx.transaction_type === 'STOCK_IN' ? 'text-emerald-700' : 'text-blue-700'
                      }`}
                    >
                      {tx.transaction_type === 'STOCK_IN' ? (
                        <ArrowDownLeft className="w-3.5 h-3.5" />
                      ) : (
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      )}
                      {tx.transaction_type === 'STOCK_IN' ? 'Stock In' : 'Stock Out'} · {tx.sub_type.replace(/_/g, ' ')}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-medium">
                    {tx.transaction_type === 'STOCK_IN' ? '+' : '-'}
                    {tx.quantity} {tx.unit}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-500">{tx.previous_stock}</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums font-medium text-slate-900">{tx.resulting_stock}</td>
                  <td className="py-2.5 px-4 text-slate-600">
                    {tx.reason}
                    {tx.reference_id ? ` (${tx.reference_id})` : ''}
                  </td>
                  <td className="py-2.5 px-4 text-slate-600">{tx.performed_by_name || 'System'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Add / Edit Material Modal */}
      {showItemModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-md w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-semibold text-slate-900">
                {editingItem ? `Edit Material (${editingItem.sku})` : 'Add New Inventory Material'}
              </h3>
              <button onClick={() => setShowItemModal(false)} className="p-1 text-slate-500 hover:text-slate-800 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveItem} className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Material SKU</label>
                <input
                  required
                  disabled={Boolean(editingItem)}
                  value={formSku}
                  onChange={(e) => setFormSku(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Material Name</label>
                <input
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Category</label>
                <select
                  value={formCategory}
                  onChange={(e) => setFormCategory(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Unit of Measurement</label>
                <input
                  required
                  value={formUnit}
                  onChange={(e) => setFormUnit(e.target.value)}
                  placeholder="kg, liters, sheets, units"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              {!editingItem && (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Initial Quantity</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    required
                    value={formQty}
                    onChange={(e) => setFormQty(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                  />
                </div>
              )}
              <div>
                <label className="block font-medium text-slate-700 mb-1">Unit Purchase Cost ($)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={formCost}
                  onChange={(e) => setFormCost(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Minimum Stock Level</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  required
                  value={formMin}
                  onChange={(e) => setFormMin(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Target Stock Level</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  required
                  value={formTarget}
                  onChange={(e) => setFormTarget(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Safety Stock</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  required
                  value={formSafety}
                  onChange={(e) => setFormSafety(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Avg Daily Consumption</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  required
                  value={formDaily}
                  onChange={(e) => setFormDaily(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Supplier Lead Time (Days)</label>
                <input
                  type="number"
                  min="1"
                  required
                  value={formLead}
                  onChange={(e) => setFormLead(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Preferred Supplier</label>
                <select
                  value={formSupplier}
                  onChange={(e) => setFormSupplier(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  <option value="">Select Supplier</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      {s.company_name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">Specification / Description</label>
                <textarea
                  rows={2}
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="sm:col-span-2 flex items-center justify-between p-3 bg-slate-50 border border-slate-200 rounded-md">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formPerishable}
                    onChange={(e) => setFormPerishable(e.target.checked)}
                  />
                  <span className="font-medium text-slate-700">Track batch expiry dates (FEFO)</span>
                </label>
                <div className="text-slate-600">
                  Calculated Reorder Point:{' '}
                  <strong className="font-mono text-slate-900">
                    {previewRop} {formUnit}
                  </strong>
                </div>
              </div>
              <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowItemModal(false)}
                  className="px-4 py-2 border border-slate-300 rounded-md text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-slate-900 text-white rounded-md font-medium cursor-pointer">
                  {editingItem ? 'Save Changes' : 'Create Material'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Stock Movement Modal */}
      {showMoveModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-md w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Record Stock Movement</h3>
                <p className="text-xs text-slate-500">
                  {showMoveModal.name} · Current: {showMoveModal.current_quantity} {showMoveModal.unit}
                </p>
              </div>
              <button onClick={() => setShowMoveModal(null)} className="p-1 text-slate-500 hover:text-slate-800 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleRecordMovement} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMoveType('STOCK_IN');
                    setMoveSubType('PURCHASE_RECEIPT');
                  }}
                  className={`py-2 px-3 rounded-md border font-medium cursor-pointer ${
                    moveType === 'STOCK_IN'
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-800'
                      : 'border-slate-200 text-slate-600'
                  }`}
                >
                  Stock In (+)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoveType('STOCK_OUT');
                    setMoveSubType('MANUFACTURING_CONSUMPTION');
                  }}
                  className={`py-2 px-3 rounded-md border font-medium cursor-pointer ${
                    moveType === 'STOCK_OUT'
                      ? 'border-blue-600 bg-blue-50 text-blue-800'
                      : 'border-slate-200 text-slate-600'
                  }`}
                >
                  Stock Out (-)
                </button>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Transaction Reason Category</label>
                <select
                  value={moveSubType}
                  onChange={(e) => setMoveSubType(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {moveType === 'STOCK_IN' ? (
                    <>
                      <option value="PURCHASE_RECEIPT">Purchased Materials Received</option>
                      <option value="RETURN">Returned Materials</option>
                      <option value="ADJUSTMENT">Inventory Positive Adjustment</option>
                    </>
                  ) : (
                    <>
                      <option value="MANUFACTURING_CONSUMPTION">Consumed in Manufacturing</option>
                      <option value="TRANSFER">Materials Transferred</option>
                      <option value="DAMAGED">Damaged Materials</option>
                      <option value="DISCARDED">Discarded / Expired Materials</option>
                    </>
                  )}
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Quantity ({showMoveModal.unit})</label>
                <input
                  type="number"
                  min="0.01"
                  step="any"
                  required
                  value={moveQty}
                  onChange={(e) => setMoveQty(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                />
              </div>

              {moveType === 'STOCK_IN' && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Batch # (Optional)</label>
                    <input
                      value={moveBatch}
                      onChange={(e) => setMoveBatch(e.target.value)}
                      placeholder="Auto-generated"
                      className="w-full px-3 py-2 border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Expiry Date</label>
                    <input
                      type="date"
                      value={moveExpiry}
                      onChange={(e) => setMoveExpiry(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 mb-1">Job / Reference ID</label>
                <input
                  value={moveRef}
                  onChange={(e) => setMoveRef(e.target.value)}
                  placeholder="e.g., JOB-4092 or ADJ-01"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Description / Reason</label>
                <input
                  required
                  value={moveReason}
                  onChange={(e) => setMoveReason(e.target.value)}
                  placeholder="Specify shift, line, or inspection note"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowMoveModal(null)}
                  className="px-4 py-2 border border-slate-300 rounded-md text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-slate-900 text-white rounded-md font-medium cursor-pointer">
                  Confirm Transaction
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Detail View Modal */}
      {detailData && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-md w-full max-w-3xl max-h-[90vh] overflow-y-auto p-6 space-y-5">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <div className="text-xs font-mono text-slate-500">{detailData.item.sku}</div>
                <h3 className="text-lg font-semibold text-slate-900">{detailData.item.name}</h3>
                <p className="text-xs text-slate-600 mt-0.5">{detailData.item.description}</p>
              </div>
              <button onClick={() => setDetailData(null)} className="p-1 text-slate-500 hover:text-slate-800 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                <div className="text-slate-500">Available Stock</div>
                <div className="text-base font-semibold font-mono mt-1">
                  {detailData.item.current_quantity} {detailData.item.unit}
                </div>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                <div className="text-slate-500">Reorder Point</div>
                <div className="text-base font-semibold font-mono mt-1">
                  {detailData.item.reorder_point} {detailData.item.unit}
                </div>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                <div className="text-slate-500">Recommended Order</div>
                <div className="text-base font-semibold font-mono mt-1">
                  {detailData.item.recommended_qty} {detailData.item.unit}
                </div>
              </div>
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                <div className="text-slate-500">Status</div>
                <div className="mt-1.5">
                  <StatusIndicator status={detailData.item.stock_status} />
                </div>
              </div>
            </div>

            <div>
              <h4 className="text-xs font-semibold text-slate-900 mb-2">Active Batches (FEFO/FIFO Order)</h4>
              {detailData.batches.length === 0 ? (
                <div className="text-xs text-slate-500">No batch records logged yet.</div>
              ) : (
                <table className="w-full text-left text-xs border border-slate-200">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="py-2 px-3">Batch #</th>
                      <th className="py-2 px-3 text-right">Remaining</th>
                      <th className="py-2 px-3">Received</th>
                      <th className="py-2 px-3">Expiry</th>
                      <th className="py-2 px-3">State</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {detailData.batches.map((b) => (
                      <tr key={String(b.id)}>
                        <td className="py-2 px-3 font-mono">{String(b.batch_number)}</td>
                        <td className="py-2 px-3 text-right font-mono">
                          {String(b.remaining_quantity)} / {String(b.quantity)} {detailData.item.unit}
                        </td>
                        <td className="py-2 px-3 font-mono">{String(b.received_date)}</td>
                        <td className="py-2 px-3 font-mono">{b.expiry_date ? String(b.expiry_date) : 'Non-perishable'}</td>
                        <td className="py-2 px-3">{String(b.status)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div>
              <h4 className="text-xs font-semibold text-slate-900 mb-2">Recent Item Transactions</h4>
              <table className="w-full text-left text-xs border border-slate-200">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="py-2 px-3">Code</th>
                    <th className="py-2 px-3">Type</th>
                    <th className="py-2 px-3 text-right">Qty</th>
                    <th className="py-2 px-3 text-right">Resulting</th>
                    <th className="py-2 px-3">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {detailData.transactions.slice(0, 8).map((t) => (
                    <tr key={String(t.id)}>
                      <td className="py-2 px-3 font-mono">{String(t.transaction_code)}</td>
                      <td className="py-2 px-3">{String(t.transaction_type)}</td>
                      <td className="py-2 px-3 text-right font-mono">{String(t.quantity)}</td>
                      <td className="py-2 px-3 text-right font-mono">{String(t.resulting_stock)}</td>
                      <td className="py-2 px-3 text-slate-600">{String(t.reason)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Deactivate Confirmation Dialog */}
      {confirmDeactivate && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-md w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900">Confirm Material Deactivation</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Are you sure you want to deactivate <strong>{confirmDeactivate.name}</strong> ({confirmDeactivate.sku})? Historical transactions and purchase orders remain preserved for audit compliance.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeactivate(null)}
                className="px-4 py-2 text-xs border border-slate-300 rounded-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleDeactivate(confirmDeactivate)}
                className="px-4 py-2 text-xs font-medium bg-red-600 text-white rounded-md cursor-pointer"
              >
                Deactivate Material
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
