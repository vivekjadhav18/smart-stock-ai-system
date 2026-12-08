import { AlertCircle, AlertTriangle, CheckCircle2, Clock, FileCheck2, Info, XCircle } from 'lucide-react';

interface StatusIndicatorProps {
  status: string;
}

const STATUS_MAP: Record<string, { label: string; colorClass: string; Icon: typeof CheckCircle2 }> = {
  SUFFICIENT_STOCK: { label: 'Sufficient Stock', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  LOW_STOCK: { label: 'Low Stock', colorClass: 'text-amber-700', Icon: AlertTriangle },
  OUT_OF_STOCK: { label: 'Out of Stock', colorClass: 'text-red-700', Icon: XCircle },

  DETECTED: { label: 'Shortage Detected', colorClass: 'text-amber-700', Icon: AlertTriangle },
  RFQ_SENT: { label: 'RFQ Sent', colorClass: 'text-blue-700', Icon: Clock },
  QUOTED: { label: 'Quotation Logged', colorClass: 'text-blue-700', Icon: FileCheck2 },
  PROPOSAL_PENDING: { label: 'Awaiting Manager Approval', colorClass: 'text-amber-700', Icon: AlertCircle },
  APPROVED: { label: 'Approved', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  REJECTED: { label: 'Rejected', colorClass: 'text-red-700', Icon: XCircle },
  MODIFICATION_REQUESTED: { label: 'Modification Requested', colorClass: 'text-amber-700', Icon: AlertTriangle },
  PO_ISSUED: { label: 'PO Authorized', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  COMPLETED: { label: 'Completed', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  CANCELLED: { label: 'Cancelled', colorClass: 'text-slate-500', Icon: XCircle },

  PO_CREATED: { label: 'PO Created', colorClass: 'text-blue-700', Icon: FileCheck2 },
  PO_SENT: { label: 'PO Sent', colorClass: 'text-blue-700', Icon: Clock },
  SUPPLIER_CONFIRMED: { label: 'Supplier Confirmed', colorClass: 'text-blue-700', Icon: CheckCircle2 },
  DISPATCHED: { label: 'In Transit', colorClass: 'text-blue-700', Icon: Clock },
  PARTIALLY_RECEIVED: { label: 'Partially Received', colorClass: 'text-amber-700', Icon: AlertTriangle },
  FULLY_RECEIVED: { label: 'Fully Received', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  DELAYED: { label: 'Delayed', colorClass: 'text-red-700', Icon: AlertCircle },

  SENT: { label: 'Email Sent', colorClass: 'text-emerald-700', Icon: CheckCircle2 },
  PENDING_MANUAL: { label: 'Pending / Manual Email', colorClass: 'text-amber-700', Icon: Info },
  FAILED: { label: 'Delivery Failed', colorClass: 'text-red-700', Icon: XCircle },

  CRITICAL: { label: 'Critical', colorClass: 'text-red-700', Icon: AlertCircle },
  HIGH: { label: 'High', colorClass: 'text-amber-700', Icon: AlertTriangle },
  MEDIUM: { label: 'Medium', colorClass: 'text-blue-700', Icon: Info },
  LOW: { label: 'Low', colorClass: 'text-slate-600', Icon: Info },
};

export function StatusIndicator({ status }: StatusIndicatorProps) {
  const entry = STATUS_MAP[status] || {
    label: status.replace(/_/g, ' '),
    colorClass: 'text-slate-700',
    Icon: Info,
  };
  const { label, colorClass, Icon } = entry;

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${colorClass}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
