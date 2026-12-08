import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Recycle, Truck, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { InventoryItem, Supplier, User } from '../types';

interface WastageModuleProps {
  user: User;
  onDataChanged: () => void;
}

export function WastageModule({ user, onDataChanged }: WastageModuleProps) {
  const [records, setRecords] = useState<Array<Record<string, unknown>>>([]);
  const [batches, setBatches] = useState<Array<Record<string, unknown>>>([]);
  const [summary, setSummary] = useState<Array<Record<string, unknown>>>([]);
  const [products, setProducts] = useState<InventoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [productId, setProductId] = useState('');
  const [wasteType, setWasteType] = useState<'DAMAGED' | 'EXPIRED' | 'UNUSED' | 'DISCARDED'>('DAMAGED');
  const [qty, setQty] = useState('5');
  const [reason, setReason] = useState('');
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canReport = ['Administrator', 'Inventory Manager', 'Warehouse Employee'].includes(user.role);

  async function loadAll() {
    setLoading(true);
    try {
      const [wRes, invRes] = await Promise.all([
        apiRequest<{
          records: Array<Record<string, unknown>>;
          expiringBatches: Array<Record<string, unknown>>;
          summary: Array<Record<string, unknown>>;
        }>('/wastage'),
        apiRequest<{ items: InventoryItem[] }>('/inventory'),
      ]);
      setRecords(wRes.records);
      setBatches(wRes.expiringBatches);
      setSummary(wRes.summary);
      setProducts(invRes.items);
      if (invRes.items.length > 0 && !productId) setProductId(String(invRes.items[0].id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load wastage data.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/wastage', {
        method: 'POST',
        body: JSON.stringify({
          product_id: Number(productId),
          wastage_type: wasteType,
          quantity: Number(qty),
          reason,
          deduct_from_stock: true,
        }),
      });
      setBanner('Wastage incident recorded and inventory adjusted.');
      setShowModal(false);
      setReason('');
      await loadAll();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to report wastage.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Material Wastage & FEFO Expiry Control</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Monitor damaged, expired, unused, and discarded stock alongside First-Expired-First-Out (FEFO) batch alerts.
          </p>
        </div>
        {canReport && (
          <button
            type="button"
            onClick={() => setShowModal(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Report Wastage</span>
          </button>
        )}
      </div>

      {banner && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-900">{banner}</div>}
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">{error}</div>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {summary.map((s) => (
          <div key={String(s.wastage_type)} className="p-4 bg-white border border-slate-200 rounded-md">
            <div className="text-xs text-slate-500">{String(s.wastage_type)}</div>
            <div className="text-xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
              ${Number(s.total_cost).toFixed(2)}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              {String(s.total_qty)} units · {String(s.incidents)} incident(s)
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">FEFO Batch Expiry Priority Queue</h2>
            <Recycle className="w-4 h-4 text-amber-700" />
          </div>
          {loading ? (
            <div className="p-6 text-xs text-slate-500">Loading batches...</div>
          ) : batches.length === 0 ? (
            <div className="p-6 text-xs text-slate-500">No perishable batches currently tracked.</div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-2 px-3">Batch #</th>
                  <th className="py-2 px-3">Material</th>
                  <th className="py-2 px-3 text-right">Remaining</th>
                  <th className="py-2 px-3">Expiry</th>
                  <th className="py-2 px-3 text-right">Days Left</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {batches.map((b) => {
                  const days = Number(b.days_until_expiry);
                  return (
                    <tr key={String(b.id)}>
                      <td className="py-2.5 px-3 font-mono">{String(b.batch_number)}</td>
                      <td className="py-2.5 px-3 font-medium text-slate-900">{String(b.product_name)}</td>
                      <td className="py-2.5 px-3 text-right font-mono">
                        {String(b.remaining_quantity)} {String(b.unit)}
                      </td>
                      <td className="py-2.5 px-3 font-mono">{String(b.expiry_date)}</td>
                      <td className={`py-2.5 px-3 text-right font-mono font-semibold ${days <= 30 ? 'text-red-700' : 'text-slate-700'}`}>
                        {days}d
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Wastage Incident Ledger</h2>
          </div>
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2 px-3">Material</th>
                <th className="py-2 px-3">Type</th>
                <th className="py-2 px-3 text-right">Qty</th>
                <th className="py-2 px-3 text-right">Cost</th>
                <th className="py-2 px-3">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {records.map((r) => (
                <tr key={String(r.id)}>
                  <td className="py-2.5 px-3 font-medium text-slate-900">{String(r.product_name)}</td>
                  <td className="py-2.5 px-3 font-mono text-red-700">{String(r.wastage_type)}</td>
                  <td className="py-2.5 px-3 text-right font-mono">
                    {String(r.quantity)} {String(r.unit)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono">${Number(r.total_cost).toFixed(2)}</td>
                  <td className="py-2.5 px-3 text-slate-600">{String(r.reason)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-md w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-semibold text-slate-900">Report Material Wastage</h3>
              <button onClick={() => setShowModal(false)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Material</label>
                <select value={productId} onChange={(e) => setProductId(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white">
                  {products.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name} ({p.current_quantity} {p.unit} available)
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Wastage Type</label>
                  <select value={wasteType} onChange={(e) => setWasteType(e.target.value as typeof wasteType)} className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white">
                    <option value="DAMAGED">Damaged</option>
                    <option value="EXPIRED">Expired</option>
                    <option value="UNUSED">Unused</option>
                    <option value="DISCARDED">Discarded</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Quantity</label>
                  <input type="number" min="0.1" step="any" required value={qty} onChange={(e) => setQty(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono" />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Root Cause / Reason</label>
                <input required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Describe cause for corrective action" className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowModal(false)} className="px-4 py-2 border border-slate-300 rounded-md cursor-pointer">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-slate-900 text-white rounded-md font-medium cursor-pointer">Log Wastage & Deduct Stock</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export function SuppliersModule({ user }: { user: User }) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [catalog, setCatalog] = useState<Array<Record<string, unknown>>>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [terms, setTerms] = useState('Net 30');
  const [error, setError] = useState<string | null>(null);

  const canManage = ['Administrator', 'Inventory Manager'].includes(user.role);

  async function loadAll() {
    const res = await apiRequest<{ suppliers: Supplier[]; catalog: Array<Record<string, unknown>> }>('/suppliers');
    setSuppliers(res.suppliers);
    setCatalog(res.catalog);
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/suppliers', {
        method: 'POST',
        body: JSON.stringify({ company_name: companyName, contact_person: contactPerson, email, phone, address, payment_terms: terms }),
      });
      setShowAdd(false);
      setCompanyName('');
      setContactPerson('');
      setEmail('');
      setPhone('');
      setAddress('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add supplier.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Supplier Directory & Material Catalog</h1>
          <p className="text-sm text-slate-500 mt-0.5">Verified vendor registry used by the automated supplier identification engine.</p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Supplier</span>
          </button>
        )}
      </div>

      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">{error}</div>}

      <div className="bg-white border border-slate-200 rounded-md overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <th className="py-2.5 px-4 font-medium">Code</th>
              <th className="py-2.5 px-4 font-medium">Company & Contact</th>
              <th className="py-2.5 px-4 font-medium">Email & Phone</th>
              <th className="py-2.5 px-4 font-medium">Payment Terms</th>
              <th className="py-2.5 px-4 font-medium text-right">Materials</th>
              <th className="py-2.5 px-4 font-medium text-right">Rating</th>
              <th className="py-2.5 px-4 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {suppliers.map((s) => (
              <tr key={s.id} className="hover:bg-slate-50">
                <td className="py-3 px-4 font-mono text-slate-600">{s.supplier_code}</td>
                <td className="py-3 px-4">
                  <div className="font-medium text-slate-900 flex items-center gap-1.5">
                    <Truck className="w-3.5 h-3.5 text-slate-400" />
                    <span>{s.company_name}</span>
                  </div>
                  <div className="text-slate-500">{s.contact_person} · {s.address}</div>
                </td>
                <td className="py-3 px-4">
                  <div className="font-mono text-slate-700">{s.email}</div>
                  <div className="text-slate-500">{s.phone}</div>
                </td>
                <td className="py-3 px-4 text-slate-700">{s.payment_terms}</td>
                <td className="py-3 px-4 text-right font-mono">{s.supplied_count ?? 0}</td>
                <td className="py-3 px-4 text-right font-mono">{s.rating.toFixed(1)} / 5.0</td>
                <td className="py-3 px-4 font-medium text-emerald-700">{s.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="bg-white border border-slate-200 rounded-md overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">Supplier-Material Pricing & Lead Time Matrix</h2>
        </div>
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <th className="py-2 px-4 font-medium">SKU</th>
              <th className="py-2 px-4 font-medium">Material</th>
              <th className="py-2 px-4 font-medium">Supplier</th>
              <th className="py-2 px-4 font-medium text-right">Quoted Rate</th>
              <th className="py-2 px-4 font-medium text-right">Lead Time</th>
              <th className="py-2 px-4 font-medium">Preferred</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {catalog.map((c) => (
              <tr key={String(c.id)}>
                <td className="py-2 px-4 font-mono text-slate-600">{String(c.sku)}</td>
                <td className="py-2 px-4 font-medium text-slate-900">{String(c.product_name)}</td>
                <td className="py-2 px-4 text-slate-700">
                  {suppliers.find((s) => s.id === Number(c.supplier_id))?.company_name || `Supplier #${String(c.supplier_id)}`}
                </td>
                <td className="py-2 px-4 text-right font-mono">${Number(c.quoted_unit_price).toFixed(2)} / {String(c.unit)}</td>
                <td className="py-2 px-4 text-right font-mono">{String(c.lead_time_days)} days</td>
                <td className="py-2 px-4">{Number(c.is_preferred) === 1 ? 'Preferred' : 'Secondary'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {showAdd && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-md w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-semibold text-slate-900">Register New Supplier</h3>
              <button onClick={() => setShowAdd(false)} className="p-1 text-slate-500 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <form onSubmit={handleAdd} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Company Name</label>
                <input required value={companyName} onChange={(e) => setCompanyName(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Contact Person</label>
                  <input value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Payment Terms</label>
                  <input value={terms} onChange={(e) => setTerms(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Email</label>
                  <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Phone</label>
                  <input required value={phone} onChange={(e) => setPhone(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Address</label>
                <input required value={address} onChange={(e) => setAddress(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowAdd(false)} className="px-4 py-2 border border-slate-300 rounded-md cursor-pointer">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-slate-900 text-white rounded-md font-medium cursor-pointer">Save Supplier</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
