import { db } from '../db.ts';

export interface DailyConsumptionPoint {
  date: string;
  actual: number;
  movingAverage7d: number;
  regressionTrend: number;
}

export interface ForecastPoint {
  date: string;
  predicted: number;
  lowerBound: number;
  upperBound: number;
}

export interface ProductForecastResult {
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
  historicalSeries: DailyConsumptionPoint[];
  forecastSeries: ForecastPoint[];
}

function addDaysToIso(baseDate: Date, days: number): string {
  const d = new Date(baseDate);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export function generateProductForecast(productId: number): ProductForecastResult {
  const product = db.prepare(`
    SELECT id, sku, name, unit, current_quantity, reorder_point, safety_stock, target_stock_level, lead_time_days
    FROM products WHERE id = ? AND is_active = 1
  `).get(productId) as {
    id: number;
    sku: string;
    name: string;
    unit: string;
    current_quantity: number;
    reorder_point: number;
    safety_stock: number;
    target_stock_level: number;
    lead_time_days: number;
  } | undefined;

  if (!product) {
    throw new Error('Product not found for forecasting.');
  }

  const incomingRow = db.prepare(`
    SELECT COALESCE(SUM(MAX(0, poi.ordered_qty - poi.received_qty)), 0) AS incoming
    FROM purchase_order_items poi
    JOIN purchase_orders po ON po.id = poi.purchase_order_id
    WHERE poi.product_id = ?
      AND po.delivery_status NOT IN ('FULLY_RECEIVED', 'CANCELLED')
  `).get(productId) as { incoming: number } | undefined;
  const confirmedIncoming = Number(incomingRow?.incoming || 0);

  // Aggregate daily STOCK_OUT consumption over the past 60 days
  const rows = db.prepare(`
    SELECT substr(created_at, 1, 10) AS tx_date, SUM(quantity) AS total_qty
    FROM stock_transactions
    WHERE product_id = ?
      AND transaction_type = 'STOCK_OUT'
      AND sub_type IN ('MANUFACTURING_CONSUMPTION', 'TRANSFER')
      AND created_at >= datetime('now', '-60 days')
    GROUP BY substr(created_at, 1, 10)
    ORDER BY tx_date ASC
  `).all(productId) as Array<{ tx_date: string; total_qty: number }>;

  const n = rows.length;
  if (n < 7) {
    return {
      productId: product.id,
      productName: product.name,
      sku: product.sku,
      unit: product.unit,
      currentQuantity: product.current_quantity,
      reorderPoint: product.reorder_point,
      safetyStock: product.safety_stock,
      targetStockLevel: product.target_stock_level,
      confirmedIncoming,
      leadTimeDays: product.lead_time_days,
      status: 'INSUFFICIENT_DATA',
      message: `Only ${n} day(s) of historical consumption recorded. At least 7 distinct days of stock-out transactions are required before generating moving-average or regression forecasts.`,
      dataPointsCount: n,
      models: {
        movingAverage7d: 0,
        exponentialMovingAverage: 0,
        linearSlopePerDay: 0,
        linearIntercept: 0,
        rSquared: 0,
        rmse: 0,
        confidenceLabel: 'INSUFFICIENT',
        limitations: 'Insufficient historical observations (< 7 days). No synthetic or fabricated forecast generated.',
      },
      predictions: {
        next7DaysTotal: 0,
        next30DaysTotal: 0,
        estimatedDaysUntilReorder: null,
        estimatedDaysUntilStockout: null,
        estimatedReorderDate: null,
        estimatedStockoutDate: null,
        recommendedPurchaseQty: Math.max(0, Math.ceil(product.target_stock_level - product.current_quantity - confirmedIncoming)),
      },
      historicalSeries: rows.map((r) => ({
        date: r.tx_date,
        actual: Number(r.total_qty.toFixed(2)),
        movingAverage7d: Number(r.total_qty.toFixed(2)),
        regressionTrend: Number(r.total_qty.toFixed(2)),
      })),
      forecastSeries: [],
    };
  }

  // Ordinary Least Squares (OLS) Linear Regression: y = slope * x + intercept
  const yValues = rows.map((r) => Number(r.total_qty));
  const xValues = rows.map((_, idx) => idx);
  const meanX = xValues.reduce((a, b) => a + b, 0) / n;
  const meanY = yValues.reduce((a, b) => a + b, 0) / n;

  let ssXY = 0;
  let ssXX = 0;
  let ssTot = 0;
  for (let i = 0; i < n; i++) {
    const dx = xValues[i] - meanX;
    const dy = yValues[i] - meanY;
    ssXY += dx * dy;
    ssXX += dx * dx;
    ssTot += dy * dy;
  }

  const slope = ssXX === 0 ? 0 : ssXY / ssXX;
  const intercept = meanY - slope * meanX;

  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    const pred = Math.max(0, slope * xValues[i] + intercept);
    ssRes += (yValues[i] - pred) ** 2;
  }

  const rSquared = ssTot === 0 ? 1 : Math.max(0, Math.min(1, 1 - ssRes / ssTot));
  const rmse = Math.sqrt(ssRes / n);

  // 7-day Simple Moving Average (last 7 days)
  const last7 = yValues.slice(-7);
  const movingAverage7d = last7.reduce((a, b) => a + b, 0) / last7.length;

  // Exponential Moving Average (alpha = 0.25)
  const alpha = 0.25;
  let ema = yValues[0];
  for (let i = 1; i < n; i++) {
    ema = alpha * yValues[i] + (1 - alpha) * ema;
  }

  const historicalSeries: DailyConsumptionPoint[] = rows.map((r, i) => {
    const windowStart = Math.max(0, i - 6);
    const windowSlice = yValues.slice(windowStart, i + 1);
    const ma = windowSlice.reduce((a, b) => a + b, 0) / windowSlice.length;
    const reg = Math.max(0, slope * i + intercept);
    return {
      date: r.tx_date,
      actual: Number(r.total_qty.toFixed(2)),
      movingAverage7d: Number(ma.toFixed(2)),
      regressionTrend: Number(reg.toFixed(2)),
    };
  });

  // Forecast 30 days ahead blending 55% damped linear regression + 45% 7-day moving average
  const today = new Date();
  const forecastSeries: ForecastPoint[] = [];
  let next7DaysTotal = 0;
  let next30DaysTotal = 0;

  let simulatedStock = product.current_quantity + confirmedIncoming;
  let estimatedDaysUntilReorder: number | null = product.current_quantity <= product.reorder_point ? 0 : null;
  let estimatedDaysUntilStockout: number | null = product.current_quantity <= 0 ? 0 : null;

  for (let d = 1; d <= 30; d++) {
    const regPred = Math.max(0, slope * (n - 1 + d) + intercept);
    const blended = Math.max(0, 0.55 * regPred + 0.45 * movingAverage7d);
    const lower = Math.max(0, blended - 1.28 * rmse);
    const upper = blended + 1.28 * rmse;

    forecastSeries.push({
      date: addDaysToIso(today, d),
      predicted: Number(blended.toFixed(2)),
      lowerBound: Number(lower.toFixed(2)),
      upperBound: Number(upper.toFixed(2)),
    });

    if (d <= 7) next7DaysTotal += blended;
    next30DaysTotal += blended;

    simulatedStock -= blended;
    if (estimatedDaysUntilReorder === null && simulatedStock <= product.reorder_point) {
      estimatedDaysUntilReorder = d;
    }
    if (estimatedDaysUntilStockout === null && simulatedStock <= 0) {
      estimatedDaysUntilStockout = d;
    }
  }

  let confidenceLabel: 'HIGH' | 'MODERATE' | 'LOW' = 'LOW';
  if (n >= 21 && rSquared >= 0.35) confidenceLabel = 'HIGH';
  else if (n >= 14) confidenceLabel = 'MODERATE';

  const recommendedPurchaseQty = Math.max(
    0,
    Math.ceil(Math.max(product.target_stock_level, next30DaysTotal + product.safety_stock) - product.current_quantity - confirmedIncoming)
  );

  return {
    productId: product.id,
    productName: product.name,
    sku: product.sku,
    unit: product.unit,
    currentQuantity: product.current_quantity,
    reorderPoint: product.reorder_point,
    safetyStock: product.safety_stock,
    targetStockLevel: product.target_stock_level,
    confirmedIncoming,
    leadTimeDays: product.lead_time_days,
    status: 'READY',
    message: `Forecast computed from ${n} historical consumption day(s) using OLS Linear Regression and 7-day Moving Average.`,
    dataPointsCount: n,
    models: {
      movingAverage7d: Number(movingAverage7d.toFixed(2)),
      exponentialMovingAverage: Number(ema.toFixed(2)),
      linearSlopePerDay: Number(slope.toFixed(3)),
      linearIntercept: Number(intercept.toFixed(2)),
      rSquared: Number(rSquared.toFixed(3)),
      rmse: Number(rmse.toFixed(2)),
      confidenceLabel,
      limitations:
        n < 21
          ? `Based on ${n} days of history; seasonal shifts or sudden bulk production orders are not captured by linear models.`
          : 'Linear trend + moving average assumes steady shift schedules; sudden plant shutdowns or bulk OEM orders require manual target overrides.',
    },
    predictions: {
      next7DaysTotal: Number(next7DaysTotal.toFixed(1)),
      next30DaysTotal: Number(next30DaysTotal.toFixed(1)),
      estimatedDaysUntilReorder,
      estimatedDaysUntilStockout,
      estimatedReorderDate: estimatedDaysUntilReorder !== null ? addDaysToIso(today, estimatedDaysUntilReorder) : null,
      estimatedStockoutDate: estimatedDaysUntilStockout !== null ? addDaysToIso(today, estimatedDaysUntilStockout) : null,
      recommendedPurchaseQty,
    },
    historicalSeries,
    forecastSeries,
  };
}
