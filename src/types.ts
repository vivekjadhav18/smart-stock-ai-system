export type RoleName =
  | 'Administrator'
  | 'Inventory Manager'
  | 'Warehouse Employee'
  | 'Purchase Manager';

export interface User {
  id: number;
  email: string;
  full_name: string;
  role: RoleName;
  department: string;
  permissions: string[];
}

export interface Category {
  id: number;
  name: string;
  description: string;
}

export interface Supplier {
  id: number;
  supplier_code: string;
  company_name: string;
  contact_person: string;
  email: string;
  phone: string;
  address: string;
  payment_terms: string;
  status: 'ACTIVE' | 'INACTIVE' | 'PREFERRED';
  rating: number;
  supplied_count?: number;
  order_count?: number;
}

export interface InventoryItem {
  id: number;
  sku: string;
  name: string;
  category_id: number;
  category_name: string;
  description: string;
  unit: string;
  current_quantity: number;
  min_stock_level: number;
  target_stock_level: number;
  safety_stock: number;
  reorder_point: number;
  avg_daily_consumption: number;
  preferred_supplier_id: number | null;
  supplier_name: string | null;
  supplier_email: string | null;
  unit_cost: number;
  lead_time_days: number;
  is_perishable: number;
  is_active: number;
  stock_status: 'OUT_OF_STOCK' | 'LOW_STOCK' | 'SUFFICIENT_STOCK';
  confirmed_incoming: number;
  recommended_qty: number;
  active_pr: { id: number; request_number: string; status: string } | null;
}

export interface StockTransaction {
  id: number;
  transaction_code: string;
  product_id: number;
  sku: string;
  product_name: string;
  unit: string;
  transaction_type: 'STOCK_IN' | 'STOCK_OUT';
  sub_type: string;
  quantity: number;
  previous_stock: number;
  resulting_stock: number;
  unit_cost: number;
  reference_id: string;
  reason: string;
  performed_by_name: string | null;
  created_at: string;
}

export interface PurchaseRequest {
  id: number;
  request_number: string;
  product_id: number;
  sku: string;
  product_name: string;
  unit: string;
  current_quantity: number;
  reorder_point: number;
  target_stock_level: number;
  avg_daily_consumption: number;
  lead_time_days: number;
  requested_qty: number;
  recommended_qty: number;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  status: string;
  trigger_source: string;
  justification: string;
  preferred_supplier_id: number | null;
  preferred_supplier_name: string | null;
  preferred_supplier_email: string | null;
  created_at: string;
  updated_at: string;
}

export interface RfqRecord {
  id: number;
  rfq_number: string;
  purchase_request_id: number;
  supplier_id: number;
  supplier_name: string;
  product_id: number;
  product_name: string;
  sku: string;
  unit: string;
  required_qty: number;
  material_spec: string;
  requested_delivery_date: string;
  email_recipient: string;
  email_status: 'SENT' | 'PENDING_MANUAL' | 'FAILED';
  response_status: 'AWAITING' | 'QUOTED' | 'DECLINED';
  sent_at: string;
}

export interface SupplierQuotation {
  id: number;
  quotation_number: string;
  rfq_id: number | null;
  purchase_request_id: number;
  supplier_id: number;
  supplier_name: string;
  supplier_email: string;
  product_id: number;
  product_name: string;
  sku: string;
  unit: string;
  quoted_qty: number;
  unit_price: number;
  tax_rate: number;
  total_price: number;
  delivery_lead_days: number;
  valid_until: string;
  notes: string;
  is_selected: number;
  entered_by_name: string | null;
  created_at: string;
}

export interface PurchaseOrder {
  id: number;
  po_number: string;
  purchase_request_id: number;
  request_number: string;
  supplier_id: number;
  supplier_name: string;
  supplier_email: string;
  approved_by_name: string;
  approved_by_email: string;
  approved_at: string;
  total_amount: number;
  tax_amount: number;
  grand_total: number;
  expected_delivery_date: string;
  delivery_status: string;
  email_status: string;
  product_id: number;
  sku: string;
  product_name: string;
  unit: string;
  ordered_qty: number;
  received_qty: number;
  unit_price: number;
}

export interface GoodsReceipt {
  id: number;
  receipt_number: string;
  purchase_order_id: number;
  product_name: string;
  unit: string;
  batch_number: string;
  received_qty: number;
  verified_qty: number;
  damaged_qty: number;
  expiry_date: string | null;
  notes: string;
  received_by_name: string;
  received_at: string;
}

export interface DashboardData {
  kpis: {
    totalItems: number;
    totalValue: number;
    availableUnits: number;
    lowStockCount: number;
    outOfStockCount: number;
    pendingRequests: number;
    pendingApprovals: number;
    approvedPOs: number;
    incomingDeliveries: number;
    totalWastageCost: number;
    totalWastageQty: number;
  };
  charts: {
    movementTrend: Array<{ day: string; stockIn: number; stockOut: number }>;
    consumptionByMaterial: Array<{ name: string; consumed: number; value: number }>;
    valueByCategory: Array<{ category: string; value: number; count: number }>;
    lowStockDistribution: Array<{ id: number; sku: string; name: string; current_quantity: number; reorder_point: number; unit: string; status: string }>;
    purchasingTrend: Array<{ month: string; orders: number; spend: number }>;
    wastageByType: Array<{ type: string; quantity: number; cost: number }>;
  };
}

export interface ForecastResponse {
  productId: number;
  productName: string;
  sku: string;
  unit: string;
  currentQuantity: number;
  reorderPoint: number;
  safetyStock: number;
  targetStockLevel: number;
  confirmedIncoming: number;
  leadTimeDays: number;
  status: 'READY' | 'INSUFFICIENT_DATA';
  message: string;
  dataPointsCount: number;
  models: {
    movingAverage7d: number;
    exponentialMovingAverage: number;
    linearSlopePerDay: number;
    linearIntercept: number;
    rSquared: number;
    rmse: number;
    confidenceLabel: 'HIGH' | 'MODERATE' | 'LOW' | 'INSUFFICIENT';
    limitations: string;
  };
  predictions: {
    next7DaysTotal: number;
    next30DaysTotal: number;
    estimatedDaysUntilReorder: number | null;
    estimatedDaysUntilStockout: number | null;
    estimatedReorderDate: string | null;
    estimatedStockoutDate: string | null;
    recommendedPurchaseQty: number;
  };
  historicalSeries: Array<{
    date: string;
    actual: number;
    movingAverage7d: number;
    regressionTrend: number;
  }>;
  forecastSeries: Array<{
    date: string;
    predicted: number;
    lowerBound: number;
    upperBound: number;
  }>;
}

export interface NotificationItem {
  id: number;
  target_role: string | null;
  title: string;
  message: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  entity_type: string;
  entity_id: number | null;
  is_read: number;
  created_at: string;
}
