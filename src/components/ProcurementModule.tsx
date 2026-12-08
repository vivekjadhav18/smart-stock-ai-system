import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, FileText, Mail, Plus, RefreshCw, Send, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { InventoryItem, PurchaseRequest, RfqRecord, Supplier, SupplierQuotation, User } from '../types';
import { StatusIndicator } from './StatusBadge';

interface ProcurementModuleProps {
  user: User;
  onDataChanged: () => void;
  onOpenApprovals: () => void;
}

export function ProcurementModule({ user, onDataChanged, onOpenApprovals }: ProcurementModuleProps) {
  const [requests, setRequests] = useState<PurchaseRequest[]>([]);
  const [rfqs, setRfqs] = useState<RfqRecord[]>([]);
  const [quotations, setQuotations] = useState<SupplierQuotation[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<InventoryItem[]>([]);
  const [emailConfig, setEmailConfig] = useState<{ configured: boolean; host: string; from: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Modals
  const [rfqTarget, setRfqTarget] = useState<PurchaseRequest | null>(null);
  const [rfqSupplierId, setRfqSupplierId] = useState<string>('');
  const [rfqDeliveryDate, setRfqDeliveryDate] = useState('');

  const [quoteTarget, setQuoteTarget] = useState<PurchaseRequest | null>(null);
  const [quoteSupplierId, setQuoteSupplierId] = useState('');
  const [quoteRfqId, setQuoteRfqId] = useState('');
  const [quoteQty, setQuoteQty] = useState('');
  const [quoteUnitPrice, setQuoteUnitPrice] = useState('');
  const [quoteTaxRate, setQuoteTaxRate] = useState('18');
  const [quoteLeadDays, setQuoteLeadDays] = useState('6');
  const [quoteNotes, setQuoteNotes] = useState('');

  const [proposalTarget, setProposalTarget] = useState<PurchaseRequest | null>(null);
  const [selectedQuoteId, setSelectedQuoteId] = useState<number | null>(null);
  const [proposalJustification, setProposalJustification] = useState('');

  const [showNewPrModal, setShowNewPrModal] = useState(false);
  const [newPrProductId, setNewPrProductId] = useState('');
  const [newPrQty, setNewPrQty] = useState('');
  const [newPrPriority, setNewPrPriority] = useState('HIGH');
  const [newPrReason, setNewPrReason] = useState('');

  const canOperateProcurement = ['Administrator', 'Inventory Manager'].includes(user.role);

  async function loadData() {
    setLoading(true);
    setError(null);
    try {
      const [procRes, supRes, invRes] = await Promise.all([
        apiRequest<{
          requests: PurchaseRequest[];
          rfqs: RfqRecord[];
          quotations: SupplierQuotation[];
          emailIntegration: { configured: boolean; host: string; from: string };
        }>('/procurement/overview'),
        apiRequest<{ suppliers: Supplier[] }>('/suppliers'),
        apiRequest<{ items: InventoryItem[] }>('/inventory'),
      ]);
      setRequests(procRes.requests);
      setRfqs(procRes.rfqs);
      setQuotations(procRes.quotations);
      setEmailConfig(procRes.emailIntegration);
      setSuppliers(supRes.suppliers);
      setProducts(invRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load procurement data.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, []);

  async function handleRunScan() {
    setError(null);
    try {
      const res = await apiRequest<{ createdCount: number; skippedDuplicates: number }>('/procurement/scan', {
        method: 'POST',
      });
      setBanner(
        `Automated stock scan complete: ${res.createdCount} new purchase request(s) generated, ${res.skippedDuplicates} duplicate request(s) prevented.`
      );
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scan failed.');
    }
  }

  async function handleSendRfq(e: FormEvent) {
    e.preventDefault();
    if (!rfqTarget) return;
    setError(null);
    try {
      const res = await apiRequest<{ rfqNumber: string; emailStatus: string; emailDetail: string }>(
        `/procurement/requests/${rfqTarget.id}/send-rfq`,
        {
          method: 'POST',
          body: JSON.stringify({
            supplier_id: Number(rfqSupplierId),
            requested_delivery_date: rfqDeliveryDate,
          }),
        }
      );
      setBanner(`RFQ ${res.rfqNumber} created (${res.emailStatus}). ${res.emailDetail}`);
      setRfqTarget(null);
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send RFQ.');
    }
  }

  async function handleRecordQuotation(e: FormEvent) {
    e.preventDefault();
    if (!quoteTarget) return;
    setError(null);
    try {
      const res = await apiRequest<{ quotation_number: string; total_price: number }>('/procurement/quotations', {
        method: 'POST',
        body: JSON.stringify({
          purchase_request_id: quoteTarget.id,
          rfq_id: quoteRfqId ? Number(quoteRfqId) : null,
          supplier_id: Number(quoteSupplierId),
          quoted_qty: Number(quoteQty),
          unit_price: Number(quoteUnitPrice),
          tax_rate: Number(quoteTaxRate),
          delivery_lead_days: Number(quoteLeadDays),
          notes: quoteNotes,
        }),
      });
      setBanner(`Recorded quotation ${res.quotation_number} ($${res.total_price.toFixed(2)} incl. tax).`);
      setQuoteTarget(null);
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record quotation.');
    }
  }

  async function handleSubmitProposal(e: FormEvent) {
    e.preventDefault();
    if (!proposalTarget || !selectedQuoteId) return;
    setError(null);
    try {
      await apiRequest(`/procurement/requests/${proposalTarget.id}/submit-proposal`, {
        method: 'POST',
        body: JSON.stringify({
          quotation_id: selectedQuoteId,
          justification: proposalJustification,
        }),
      });
      setBanner(
        `Purchase proposal for ${proposalTarget.request_number} sent to Purchase Manager for mandatory approval.`
      );
      setProposalTarget(null);
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit proposal.');
    }
  }

  async function handleCreateManualPr(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await apiRequest<{ request_number: string }>('/procurement/requests', {
        method: 'POST',
        body: JSON.stringify({
          product_id: Number(newPrProductId),
          requested_qty: Number(newPrQty),
          priority: newPrPriority,
          justification: newPrReason,
        }),
      });
      setBanner(`Created manual purchase request ${res.request_number}.`);
      setShowNewPrModal(false);
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create purchase request.');
    }
  }

  const pipelineCounts = {
    detected: requests.filter((r) => r.status === 'DETECTED').length,
    rfqSent: requests.filter((r) => r.status === 'RFQ_SENT').length,
    quoted: requests.filter((r) => r.status === 'QUOTED').length,
    pendingApproval: requests.filter((r) => r.status === 'PROPOSAL_PENDING').length,
    poIssued: requests.filter((r) => ['PO_ISSUED', 'COMPLETED'].includes(r.status)).length,
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Automated Supplier Procurement & RFQs</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Automatic shortage detection, supplier identification, RFQ dispatch, quotation comparison, and proposal preparation.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canOperateProcurement && (
            <>
              <button
                type="button"
                onClick={() => void handleRunScan()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Scan Low-Stock Materials</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const first = products[0];
                  setNewPrProductId(first ? String(first.id) : '');
                  setNewPrQty(first ? String(Math.max(10, first.recommended_qty)) : '100');
                  setNewPrReason('');
                  setShowNewPrModal(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>New Request</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Honest Email Integration Notice */}
      {emailConfig && (
        <div className="p-3.5 bg-white border border-slate-200 rounded-md flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-slate-700">
            <Mail className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
            <span>
              <strong>Supplier Email Integration:</strong>{' '}
              {emailConfig.configured
                ? `SMTP active via ${emailConfig.host} (${emailConfig.from})`
                : 'SMTP credentials not configured — RFQs and POs operate in honest Pending / Manual Communication state until SMTP environment variables are set.'}
            </span>
          </div>
          <span className="font-mono text-slate-500">Official POs require Purchase Manager Approval</span>
        </div>
      )}

      {/* 5-Stage Replenishment Pipeline Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[
          { step: '01. Detected', count: pipelineCounts.detected, sub: 'Shortage identified' },
          { step: '02. RFQ Sent', count: pipelineCounts.rfqSent, sub: 'Awaiting supplier quote' },
          { step: '03. Quoted', count: pipelineCounts.quoted, sub: 'Ready for proposal' },
          { step: '04. Pending Manager', count: pipelineCounts.pendingApproval, sub: 'Human approval gate' },
          { step: '05. PO Issued / Done', count: pipelineCounts.poIssued, sub: 'Authorized commitments' },
        ].map((stage) => (
          <div key={stage.step} className="p-3.5 bg-white border border-slate-200 rounded-md">
            <div className="text-xs font-medium text-slate-500">{stage.step}</div>
            <div className="text-xl font-semibold font-mono tabular-nums text-slate-900 mt-1">{stage.count}</div>
            <div className="text-[11px] text-slate-500 mt-0.5">{stage.sub}</div>
          </div>
        ))}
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

      {/* Active Purchase Requests Table */}
      <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Procurement Pipeline & Requests</h2>
          <span className="text-xs text-slate-500">Plastic Granules (PR-2026-0103) is ready to run end-to-end</span>
        </div>

        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading procurement pipeline...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2.5 px-4 font-medium">Request #</th>
                  <th className="py-2.5 px-4 font-medium">Material</th>
                  <th className="py-2.5 px-4 font-medium text-right">Stock / ROP</th>
                  <th className="py-2.5 px-4 font-medium text-right">Order Qty</th>
                  <th className="py-2.5 px-4 font-medium">Preferred Supplier</th>
                  <th className="py-2.5 px-4 font-medium">Stage Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Workflow Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {requests.map((pr) => {
                  const prQuotes = quotations.filter((q) => q.purchase_request_id === pr.id);
                  const canProceed = canOperateProcurement && !['PO_ISSUED', 'COMPLETED', 'CANCELLED'].includes(pr.status);
                  return (
                    <tr key={pr.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap">
                        <div>{pr.request_number}</div>
                        <div className="mt-0.5">
                          <StatusIndicator status={pr.priority} />
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">{pr.product_name}</div>
                        <div className="text-slate-500">{pr.sku} · Quotes logged: {prQuotes.length}</div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        <span className={pr.current_quantity <= 0 ? 'text-red-700 font-semibold' : 'text-slate-900'}>
                          {pr.current_quantity}
                        </span>{' '}
                        / {pr.reorder_point} {pr.unit}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">
                        {pr.requested_qty} {pr.unit}
                      </td>
                      <td className="py-3 px-4 text-slate-700">
                        {pr.preferred_supplier_name || 'Unassigned'}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <StatusIndicator status={pr.status} />
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {canProceed && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setRfqTarget(pr);
                                  setRfqSupplierId(pr.preferred_supplier_id ? String(pr.preferred_supplier_id) : String(suppliers[0]?.id || ''));
                                  const d = new Date();
                                  d.setDate(d.getDate() + pr.lead_time_days);
                                  setRfqDeliveryDate(d.toISOString().slice(0, 10));
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded cursor-pointer"
                              >
                                <Send className="w-3 h-3" />
                                <span>Send RFQ</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const linkedRfq = rfqs.find((r) => r.purchase_request_id === pr.id);
                                  setQuoteTarget(pr);
                                  setQuoteRfqId(linkedRfq ? String(linkedRfq.id) : '');
                                  setQuoteSupplierId(
                                    linkedRfq
                                      ? String(linkedRfq.supplier_id)
                                      : pr.preferred_supplier_id
                                        ? String(pr.preferred_supplier_id)
                                        : String(suppliers[0]?.id || '')
                                  );
                                  setQuoteQty(String(pr.requested_qty));
                                  setQuoteUnitPrice('');
                                  setQuoteLeadDays(String(pr.lead_time_days));
                                  setQuoteNotes('');
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-blue-50 text-blue-700 hover:bg-blue-100 rounded cursor-pointer"
                              >
                                <FileText className="w-3 h-3" />
                                <span>Add Quote</span>
                              </button>
                              {prQuotes.length > 0 && pr.status !== 'PROPOSAL_PENDING' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const sorted = [...prQuotes].sort((a, b) => a.total_price - b.total_price);
                                    setProposalTarget(pr);
                                    setSelectedQuoteId(sorted[0].id);
                                    setProposalJustification(pr.justification);
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-slate-900 text-white hover:bg-slate-800 rounded cursor-pointer"
                                >
                                  <CheckCircle2 className="w-3 h-3" />
                                  <span>Submit Proposal</span>
                                </button>
                              )}
                            </>
                          )}
                          {pr.status === 'PROPOSAL_PENDING' && (
                            <button
                              type="button"
                              onClick={onOpenApprovals}
                              className="px-2.5 py-1 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded cursor-pointer"
                            >
                              Open Manager Portal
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
        )}
      </div>

      {/* RFQs & Quotations Side-by-Side */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Dispatched RFQs</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2 px-3 font-medium">RFQ #</th>
                  <th className="py-2 px-3 font-medium">Supplier</th>
                  <th className="py-2 px-3 font-medium">Material</th>
                  <th className="py-2 px-3 font-medium">Email Status</th>
                  <th className="py-2 px-3 font-medium">Response</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rfqs.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2.5 px-3 font-mono text-slate-700">{r.rfq_number}</td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-900">{r.supplier_name}</div>
                      <div className="text-slate-500">{r.email_recipient}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      {r.product_name} ({r.required_qty} {r.unit})
                    </td>
                    <td className="py-2.5 px-3">
                      <StatusIndicator status={r.email_status} />
                    </td>
                    <td className="py-2.5 px-3 font-medium text-slate-700">{r.response_status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Supplier Quotations Comparison</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                  <th className="py-2 px-3 font-medium">Quote #</th>
                  <th className="py-2 px-3 font-medium">Supplier</th>
                  <th className="py-2 px-3 font-medium text-right">Unit Price</th>
                  <th className="py-2 px-3 font-medium text-right">Total (incl. tax)</th>
                  <th className="py-2 px-3 font-medium text-right">Lead Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {quotations.map((q) => (
                  <tr key={q.id} className={q.is_selected ? 'bg-emerald-50/40' : ''}>
                    <td className="py-2.5 px-3 font-mono text-slate-700">
                      {q.quotation_number}
                      {q.is_selected === 1 && <div className="text-[10px] text-emerald-700 font-sans font-semibold">Selected</div>}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-slate-900">{q.supplier_name}</div>
                      <div className="text-slate-500">{q.product_name}</div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">${q.unit_price.toFixed(2)}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-slate-900">
                      ${q.total_price.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">{q.delivery_lead_days}d</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Send RFQ Modal */}
      {rfqTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-md w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-semibold text-slate-900">Dispatch Supplier RFQ</h3>
              <button onClick={() => setRfqTarget(null)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSendRfq} className="space-y-3 text-xs">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                <div className="font-medium text-slate-900">{rfqTarget.product_name}</div>
                <div className="text-slate-600 mt-0.5">
                  Ref: {rfqTarget.request_number} · Required: {rfqTarget.requested_qty} {rfqTarget.unit}
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Target Supplier</label>
                <select
                  value={rfqSupplierId}
                  onChange={(e) => setRfqSupplierId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {suppliers.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      {s.company_name} ({s.email})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Requested Delivery Date</label>
                <input
                  type="date"
                  required
                  value={rfqDeliveryDate}
                  onChange={(e) => setRfqDeliveryDate(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setRfqTarget(null)} className="px-4 py-2 border border-slate-300 rounded-md cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-slate-900 text-white rounded-md font-medium cursor-pointer">
                  Generate & Send RFQ
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record Quotation Modal */}
      {quoteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-md w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-semibold text-slate-900">Record Supplier Quotation</h3>
              <button onClick={() => setQuoteTarget(null)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleRecordQuotation} className="space-y-3 text-xs">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                <div className="font-medium text-slate-900">{quoteTarget.product_name}</div>
                <div className="text-slate-600">PR: {quoteTarget.request_number}</div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Supplier</label>
                <select
                  value={quoteSupplierId}
                  onChange={(e) => setQuoteSupplierId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {suppliers.map((s) => (
                    <option key={s.id} value={String(s.id)}>
                      {s.company_name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Quoted Qty ({quoteTarget.unit})</label>
                  <input
                    type="number"
                    min="1"
                    step="any"
                    required
                    value={quoteQty}
                    onChange={(e) => setQuoteQty(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Unit Price ($)</label>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    required
                    placeholder="e.g. 1.78"
                    value={quoteUnitPrice}
                    onChange={(e) => setQuoteUnitPrice(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Tax Rate (%)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    required
                    value={quoteTaxRate}
                    onChange={(e) => setQuoteTaxRate(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Delivery Lead (Days)</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={quoteLeadDays}
                    onChange={(e) => setQuoteLeadDays(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Quotation Notes</label>
                <input
                  value={quoteNotes}
                  onChange={(e) => setQuoteNotes(e.target.value)}
                  placeholder="Payment terms, freight included, validity"
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setQuoteTarget(null)} className="px-4 py-2 border border-slate-300 rounded-md cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-slate-900 text-white rounded-md font-medium cursor-pointer">
                  Save Quotation
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Submit Proposal Modal */}
      {proposalTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-md w-full max-w-lg p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-semibold text-slate-900">Prepare Purchase Proposal for Manager</h3>
              <button onClick={() => setProposalTarget(null)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitProposal} className="space-y-3 text-xs">
              <div className="space-y-2">
                <div className="font-medium text-slate-700">Select Recommended Supplier Quotation</div>
                {quotations
                  .filter((q) => q.purchase_request_id === proposalTarget.id)
                  .map((q) => (
                    <label
                      key={q.id}
                      className={`flex items-center justify-between p-3 rounded-md border cursor-pointer ${
                        selectedQuoteId === q.id ? 'border-blue-600 bg-blue-50/50' : 'border-slate-200'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="selectedQuote"
                          checked={selectedQuoteId === q.id}
                          onChange={() => setSelectedQuoteId(q.id)}
                        />
                        <div>
                          <div className="font-semibold text-slate-900">{q.supplier_name}</div>
                          <div className="text-slate-500">
                            {q.quotation_number} · Lead {q.delivery_lead_days}d · ${q.unit_price.toFixed(2)}/{proposalTarget.unit}
                          </div>
                        </div>
                      </div>
                      <div className="font-mono font-semibold text-slate-900">${q.total_price.toFixed(2)}</div>
                    </label>
                  ))}
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Business Justification for Purchase Manager</label>
                <textarea
                  rows={3}
                  required
                  value={proposalJustification}
                  onChange={(e) => setProposalJustification(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setProposalTarget(null)} className="px-4 py-2 border border-slate-300 rounded-md cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-slate-900 text-white rounded-md font-medium cursor-pointer">
                  Submit for Mandatory Approval
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manual Purchase Request Modal */}
      {showNewPrModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-md w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-semibold text-slate-900">Create Manual Purchase Request</h3>
              <button onClick={() => setShowNewPrModal(false)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateManualPr} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Material</label>
                <select
                  value={newPrProductId}
                  onChange={(e) => {
                    setNewPrProductId(e.target.value);
                    const p = products.find((item) => String(item.id) === e.target.value);
                    if (p) setNewPrQty(String(Math.max(10, p.recommended_qty)));
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                >
                  {products.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name} ({p.current_quantity} {p.unit} on hand)
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Requested Qty</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={newPrQty}
                    onChange={(e) => setNewPrQty(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Priority</label>
                  <select
                    value={newPrPriority}
                    onChange={(e) => setNewPrPriority(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white"
                  >
                    <option value="LOW">Low</option>
                    <option value="MEDIUM">Medium</option>
                    <option value="HIGH">High</option>
                    <option value="CRITICAL">Critical</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Reason / Justification</label>
                <textarea
                  rows={2}
                  required
                  value={newPrReason}
                  onChange={(e) => setNewPrReason(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-md"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowNewPrModal(false)} className="px-4 py-2 border border-slate-300 rounded-md cursor-pointer">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-slate-900 text-white rounded-md font-medium cursor-pointer">
                  Create Request
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
