import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, Download, PackageCheck, ShieldAlert, X, XCircle } from 'lucide-react';
import { apiRequest, downloadProtectedFile } from '../lib/api';
import type { GoodsReceipt, PurchaseOrder, PurchaseRequest, SupplierQuotation, User } from '../types';
import { StatusIndicator } from './StatusBadge';

interface ApprovalsAndOrdersModuleProps {
  user: User;
  onDataChanged: () => void;
}

export function ApprovalsAndOrdersModule({ user, onDataChanged }: ApprovalsAndOrdersModuleProps) {
  const [requests, setRequests] = useState<PurchaseRequest[]>([]);
  const [quotations, setQuotations] = useState<SupplierQuotation[]>([]);
  const [approvalHistory, setApprovalHistory] = useState<Array<Record<string, unknown>>>([]);
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [receipts, setReceipts] = useState<GoodsReceipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Manager Decision Modal
  const [decisionModal, setDecisionModal] = useState<{
    request: PurchaseRequest;
    action: 'APPROVED' | 'REJECTED' | 'MODIFICATION_REQUESTED';
  } | null>(null);
  const [decisionComment, setDecisionComment] = useState('');

  // Goods Receipt Modal
  const [receivePo, setReceivePo] = useState<PurchaseOrder | null>(null);
  const [verifiedQty, setVerifiedQty] = useState('');
  const [damagedQty, setDamagedQty] = useState('0');
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [receiptNotes, setReceiptNotes] = useState('');

  const canAuthorizeApproval = ['Purchase Manager', 'Administrator'].includes(user.role);
  const canReceiveGoods = ['Administrator', 'Inventory Manager', 'Warehouse Employee'].includes(user.role);

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [procRes, poRes] = await Promise.all([
        apiRequest<{
          requests: PurchaseRequest[];
          quotations: SupplierQuotation[];
          approvalHistory: Array<Record<string, unknown>>;
        }>('/procurement/overview'),
        apiRequest<{ orders: PurchaseOrder[]; receipts: GoodsReceipt[] }>('/purchase-orders'),
      ]);
      setRequests(procRes.requests);
      setQuotations(procRes.quotations);
      setApprovalHistory(procRes.approvalHistory);
      setOrders(poRes.orders);
      setReceipts(poRes.receipts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load approvals and purchase orders.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function submitDecision(e: FormEvent) {
    e.preventDefault();
    if (!decisionModal) return;
    setError(null);
    try {
      const res = await apiRequest<{ ok: boolean; decision: string; poNumber?: string | null; emailDetail?: string }>(
        `/approvals/${decisionModal.request.id}/decide`,
        {
          method: 'POST',
          body: JSON.stringify({
            decision: decisionModal.action,
            comments: decisionComment,
          }),
        }
      );

      if (res.poNumber) {
        setBanner(
          `Approved ${decisionModal.request.request_number}. Official Purchase Order ${res.poNumber} generated. ${res.emailDetail || ''}`
        );
      } else {
        setBanner(`Decision '${res.decision}' recorded for ${decisionModal.request.request_number}.`);
      }
      setDecisionModal(null);
      setDecisionComment('');
      await loadAll();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval action failed.');
    }
  }

  async function updatePoStatus(poId: number, status: string) {
    setError(null);
    try {
      await apiRequest(`/purchase-orders/${poId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ delivery_status: status }),
      });
      setBanner(`Delivery status updated to ${status}.`);
      await loadAll();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update failed.');
    }
  }

  async function handleReceiveGoods(e: FormEvent) {
    e.preventDefault();
    if (!receivePo) return;
    setError(null);
    try {
      const res = await apiRequest<{ receiptNumber: string; newPoStatus: string; newStockLevel: number | null }>(
        `/purchase-orders/${receivePo.id}/receive`,
        {
          method: 'POST',
          body: JSON.stringify({
            verified_qty: Number(verifiedQty),
            damaged_qty: Number(damagedQty),
            batch_number: batchNumber,
            expiry_date: expiryDate || null,
            notes: receiptNotes,
          }),
        }
      );
      setBanner(
        `Goods Receipt ${res.receiptNumber} recorded (${res.newPoStatus}). ${
          res.newStockLevel !== null ? `Physical stock updated to ${res.newStockLevel} ${receivePo.unit}.` : ''
        }`
      );
      setReceivePo(null);
      await loadAll();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Goods receipt failed.');
    }
  }

  const pendingApprovals = requests.filter((r) => r.status === 'PROPOSAL_PENDING');
  const highPriorityPending = pendingApprovals.filter((r) => ['HIGH', 'CRITICAL'].includes(r.priority)).length;
  const totalEstimatedSpend = pendingApprovals.reduce((sum, r) => {
    const selected = quotations.find((q) => q.purchase_request_id === r.id && q.is_selected === 1);
    return sum + (selected ? selected.total_price : 0);
  }, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Manager Approval Portal & Purchase Orders</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Mandatory Purchase Manager authorization gate before any official Purchase Order or supplier commitment is issued.
          </p>
        </div>
        {!canAuthorizeApproval && (
          <div className="inline-flex items-center gap-2 px-3 py-2 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900">
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Signed in as {user.role}. Only Purchase Manager or Administrator can authorize POs.</span>
          </div>
        )}
      </div>

      {/* Portal KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 bg-white border border-slate-200 rounded-md">
          <div className="text-xs text-slate-500">Pending Proposals</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-1">{pendingApprovals.length}</div>
        </div>
        <div className="p-4 bg-white border border-slate-200 rounded-md">
          <div className="text-xs text-slate-500">High-Priority Requests</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-amber-700 mt-1">{highPriorityPending}</div>
        </div>
        <div className="p-4 bg-white border border-slate-200 rounded-md">
          <div className="text-xs text-slate-500">Pending Approval Spend</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
            ${totalEstimatedSpend.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
        </div>
        <div className="p-4 bg-white border border-slate-200 rounded-md">
          <div className="text-xs text-slate-500">Authorized Purchase Orders</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-emerald-700 mt-1">{orders.length}</div>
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

      {/* Pending Manager Approvals */}
      <div className="space-y-4">
        <h2 className="text-sm font-semibold text-slate-900">Purchase Proposals Awaiting Manager Decision</h2>
        {loading ? (
          <div className="p-6 bg-white border border-slate-200 rounded-md text-sm text-slate-500">Loading proposals...</div>
        ) : pendingApprovals.length === 0 ? (
          <div className="p-8 bg-white border border-slate-200 rounded-md text-center text-sm text-slate-500">
            No purchase proposals currently awaiting manager authorization.
          </div>
        ) : (
          pendingApprovals.map((pr) => {
            const allQuotes = quotations.filter((q) => q.purchase_request_id === pr.id);
            const selected = allQuotes.find((q) => q.is_selected === 1) || allQuotes[0];
            const prHistory = approvalHistory.filter((h) => h.purchase_request_id === pr.id);

            return (
              <div key={pr.id} className="p-5 bg-white border border-slate-200 rounded-md space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-slate-500 font-mono">
                      <span>{pr.request_number}</span>
                      <span>·</span>
                      <StatusIndicator status={pr.priority} />
                    </div>
                    <h3 className="text-base font-semibold text-slate-900 mt-1">
                      {pr.product_name} ({pr.sku})
                    </h3>
                    <p className="text-xs text-slate-600 mt-1 max-w-3xl">{pr.justification}</p>
                  </div>

                  {selected && (
                    <div className="text-right">
                      <div className="text-xs text-slate-500">Estimated Total (incl. {selected.tax_rate}% tax)</div>
                      <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
                        ${selected.total_price.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                      </div>
                      <div className="text-xs text-slate-500">
                        Supplier: {selected.supplier_name} · Lead {selected.delivery_lead_days} days
                      </div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                  <div>
                    <div className="text-slate-500">Current Stock</div>
                    <div className="font-mono font-semibold text-amber-700 mt-0.5">
                      {pr.current_quantity} {pr.unit}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Reorder Point</div>
                    <div className="font-mono font-medium text-slate-900 mt-0.5">
                      {pr.reorder_point} {pr.unit}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Recommended Qty</div>
                    <div className="font-mono font-medium text-slate-900 mt-0.5">
                      {pr.recommended_qty} {pr.unit}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Daily Consumption</div>
                    <div className="font-mono font-medium text-slate-900 mt-0.5">
                      {pr.avg_daily_consumption} {pr.unit}/day
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Quoted Unit Rate</div>
                    <div className="font-mono font-medium text-slate-900 mt-0.5">
                      {selected ? `$${selected.unit_price.toFixed(2)}/${pr.unit}` : '—'}
                    </div>
                  </div>
                </div>

                {allQuotes.length > 1 && (
                  <div className="pt-2">
                    <div className="text-xs font-medium text-slate-700 mb-1.5">Supplier Quotation Comparison</div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs border border-slate-200">
                        <thead className="bg-slate-50 text-slate-600">
                          <tr>
                            <th className="py-1.5 px-3">Quote #</th>
                            <th className="py-1.5 px-3">Supplier</th>
                            <th className="py-1.5 px-3 text-right">Unit Price</th>
                            <th className="py-1.5 px-3 text-right">Total</th>
                            <th className="py-1.5 px-3 text-right">Lead Time</th>
                            <th className="py-1.5 px-3">Selection</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {allQuotes.map((q) => (
                            <tr key={q.id} className={q.is_selected ? 'bg-emerald-50/50' : ''}>
                              <td className="py-1.5 px-3 font-mono">{q.quotation_number}</td>
                              <td className="py-1.5 px-3 font-medium">{q.supplier_name}</td>
                              <td className="py-1.5 px-3 text-right font-mono">${q.unit_price.toFixed(2)}</td>
                              <td className="py-1.5 px-3 text-right font-mono">${q.total_price.toFixed(2)}</td>
                              <td className="py-1.5 px-3 text-right font-mono">{q.delivery_lead_days}d</td>
                              <td className="py-1.5 px-3">{q.is_selected ? 'Recommended' : 'Alternate'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {prHistory.length > 0 && (
                  <div className="text-xs text-slate-500">
                    Prior approval notes: {prHistory.map((h) => `${String(h.decision)} by ${String(h.manager_name)}`).join(' · ')}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={!canAuthorizeApproval}
                    onClick={() => {
                      setDecisionModal({ request: pr, action: 'MODIFICATION_REQUESTED' });
                      setDecisionComment('');
                    }}
                    className="px-3.5 py-2 text-xs font-medium border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-45 rounded-md cursor-pointer"
                  >
                    Request Modification
                  </button>
                  <button
                    type="button"
                    disabled={!canAuthorizeApproval}
                    onClick={() => {
                      setDecisionModal({ request: pr, action: 'REJECTED' });
                      setDecisionComment('');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-red-300 text-red-700 hover:bg-red-50 disabled:opacity-45 rounded-md cursor-pointer"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>Reject</span>
                  </button>
                  <button
                    type="button"
                    disabled={!canAuthorizeApproval}
                    onClick={() => {
                      setDecisionModal({ request: pr, action: 'APPROVED' });
                      setDecisionComment('Approved for official PO issuance.');
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-45 rounded-md cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Approve & Issue Official PO</span>
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Authorized Purchase Orders & Delivery Tracking */}
      <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Official Purchase Orders & Delivery Tracking</h2>
            <p className="text-xs text-slate-500">Every PO carries a verified Purchase Manager signature and timestamp. Physical inventory updates only upon Goods Receipt verification.</p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="py-2.5 px-4 font-medium">PO Number</th>
                <th className="py-2.5 px-4 font-medium">Material & Qty</th>
                <th className="py-2.5 px-4 font-medium">Supplier</th>
                <th className="py-2.5 px-4 font-medium text-right">Grand Total</th>
                <th className="py-2.5 px-4 font-medium">Approved By</th>
                <th className="py-2.5 px-4 font-medium">Delivery Status</th>
                <th className="py-2.5 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {orders.map((po) => {
                const remaining = Math.max(0, po.ordered_qty - po.received_qty);
                const isClosed = ['FULLY_RECEIVED', 'CANCELLED'].includes(po.delivery_status);
                return (
                  <tr key={po.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-mono font-medium text-slate-900 whitespace-nowrap">
                      <div>{po.po_number}</div>
                      <div className="text-[11px] text-slate-500">Due {po.expected_delivery_date}</div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{po.product_name}</div>
                      <div className="text-slate-500 font-mono">
                        Received {po.received_qty} / {po.ordered_qty} {po.unit}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-slate-700">{po.supplier_name}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900">
                      ${po.grand_total.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </td>
                    <td className="py-3 px-4 text-slate-600">
                      <div>{po.approved_by_name}</div>
                      <div className="text-[11px] font-mono text-slate-400">{po.approved_at.slice(0, 10)}</div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="space-y-1">
                        <StatusIndicator status={po.delivery_status} />
                        {!isClosed && (
                          <select
                            aria-label={`Update delivery status for ${po.po_number}`}
                            value={po.delivery_status}
                            onChange={(e) => void updatePoStatus(po.id, e.target.value)}
                            className="block mt-1 px-2 py-1 text-[11px] border border-slate-300 rounded bg-white"
                          >
                            <option value="PO_CREATED">PO Created</option>
                            <option value="PO_SENT">PO Sent</option>
                            <option value="SUPPLIER_CONFIRMED">Supplier Confirmed</option>
                            <option value="DISPATCHED">Dispatched</option>
                            <option value="DELAYED">Delayed</option>
                            {canAuthorizeApproval && (
                              <option value="CANCELLED">Cancelled</option>
                            )}
                          </select>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void downloadProtectedFile(`/purchase-orders/${po.id}/document`, `${po.po_number}.html`)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium border border-slate-300 text-slate-700 hover:bg-slate-50 rounded cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          <span>PO Doc</span>
                        </button>
                        {canReceiveGoods && !isClosed && remaining > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setReceivePo(po);
                              setVerifiedQty(String(remaining));
                              setDamagedQty('0');
                              setBatchNumber('');
                              setExpiryDate('');
                              setReceiptNotes('');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium bg-slate-900 text-white hover:bg-slate-800 rounded cursor-pointer"
                          >
                            <PackageCheck className="w-3 h-3" />
                            <span>Receive Goods</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Goods Receipts */}
      {receipts.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Verified Goods Receipts (GRN)</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2 px-4 font-medium">Receipt #</th>
                  <th className="py-2 px-4 font-medium">Material</th>
                  <th className="py-2 px-4 font-medium">Batch #</th>
                  <th className="py-2 px-4 font-medium text-right">Verified</th>
                  <th className="py-2 px-4 font-medium text-right">Damaged</th>
                  <th className="py-2 px-4 font-medium">Verified By</th>
                  <th className="py-2 px-4 font-medium">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {receipts.map((gr) => (
                  <tr key={gr.id}>
                    <td className="py-2.5 px-4 font-mono text-slate-700">{gr.receipt_number}</td>
                    <td className="py-2.5 px-4 font-medium text-slate-900">{gr.product_name}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">{gr.batch_number}</td>
                    <td className="py-2.5 px-4 text-right font-mono text-emerald-700">
                      {gr.verified_qty} {gr.unit}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono text-red-700">{gr.damaged_qty}</td>
                    <td className="py-2.5 px-4 text-slate-600">{gr.received_by_name}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-500">{gr.received_at.slice(0, 16)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Manager Decision Modal */}
      {decisionModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-md w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-semibold text-slate-900">
                {decisionModal.action === 'APPROVED'
                  ? 'Confirm Purchase Order Authorization'
                  : decisionModal.action === 'REJECTED'
                    ? 'Reject Purchase Proposal'
                    : 'Request Proposal Modification'}
              </h3>
              <button onClick={() => setDecisionModal(null)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={submitDecision} className="space-y-3 text-xs">
              <p className="text-slate-600">
                Request <strong>{decisionModal.request.request_number}</strong> · {decisionModal.request.product_name} (
                {decisionModal.request.requested_qty} {decisionModal.request.unit})
              </p>
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  {decisionModal.action === 'REJECTED' ? 'Mandatory Rejection Reason' : 'Manager Comments'}
                </label>
                <textarea
                  rows={3}
                  required={decisionModal.action !== 'APPROVED'}
                  value={decisionComment}
                  onChange={(e) => setDecisionComment(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setDecisionModal(null)} className="px-4 py-2 border border-slate-300 rounded-md cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  className={`px-4 py-2 text-white rounded-md font-medium cursor-pointer ${
                    decisionModal.action === 'REJECTED' ? 'bg-red-600' : 'bg-slate-900'
                  }`}
                >
                  Confirm Decision
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Goods Receipt Modal */}
      {receivePo && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-md w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Verify & Receive Delivery</h3>
                <p className="text-xs text-slate-500">
                  {receivePo.po_number} · Remaining: {receivePo.ordered_qty - receivePo.received_qty} {receivePo.unit}
                </p>
              </div>
              <button onClick={() => setReceivePo(null)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleReceiveGoods} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Verified Good Qty ({receivePo.unit})</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    required
                    value={verifiedQty}
                    onChange={(e) => setVerifiedQty(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Damaged on Arrival</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    required
                    value={damagedQty}
                    onChange={(e) => setDamagedQty(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Batch Number</label>
                  <input
                    value={batchNumber}
                    onChange={(e) => setBatchNumber(e.target.value)}
                    placeholder="Auto-generated if blank"
                    className="w-full px-3 py-2 border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Expiry Date (if applicable)</label>
                  <input
                    type="date"
                    value={expiryDate}
                    onChange={(e) => setExpiryDate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Inspection Notes</label>
                <input
                  value={receiptNotes}
                  onChange={(e) => setReceiptNotes(e.target.value)}
                  placeholder="Quality check passed, stored in bay..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setReceivePo(null)} className="px-4 py-2 border border-slate-300 rounded-md cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-slate-900 text-white rounded-md font-medium cursor-pointer">
                  Confirm Receipt & Update Stock
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
