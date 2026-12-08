import { Router } from 'express';
import { authRouter } from './routes/auth.ts';
import { dashboardRouter } from './routes/dashboard.ts';
import { inventoryRouter } from './routes/inventory.ts';
import { suppliersRouter } from './routes/suppliers.ts';
import { procurementRouter } from './routes/procurement.ts';
import { approvalsRouter } from './routes/approvals.ts';
import { analyticsRouter } from './routes/analytics.ts';
import { adminRouter } from './routes/admin.ts';

export const apiRouter = Router();

apiRouter.use(authRouter);
apiRouter.use(dashboardRouter);
apiRouter.use(inventoryRouter);
apiRouter.use(suppliersRouter);
apiRouter.use(procurementRouter);
apiRouter.use(approvalsRouter);
apiRouter.use(analyticsRouter);
apiRouter.use(adminRouter);
