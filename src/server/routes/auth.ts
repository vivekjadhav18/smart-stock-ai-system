import { Router } from 'express';
import type { Response } from 'express';
import { db } from '../db.ts';
import { hashPassword, verifyPassword, signAuthToken, requireAuth, logAudit } from '../auth.ts';
import type { AuthRequest, RoleName } from '../auth.ts';
import { bootstrapWorkspaceUsers } from '../seed.ts';
import { getEmailIntegrationStatus } from '../services/email.ts';
import { createRateLimiter } from '../middleware/security.ts';
import { cleanString, isValidEmail } from '../validation.ts';

export const authRouter = Router();

const authRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 25,
  message: 'Too many authentication attempts. Please wait a minute before trying again.',
});

authRouter.get('/health', (_req, res: Response) => {
  res.json({ ok: true, service: 'SmartStock AI' });
});

authRouter.get('/auth/status', (_req, res: Response) => {
  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
  const hasUsers = countRow.cnt > 0;
  res.json({
    initialized: hasUsers,
    hasUsers,
    emailIntegration: getEmailIntegrationStatus(),
  });
});

authRouter.post('/auth/bootstrap', authRateLimiter, (req, res: Response) => {
  try {
    const { email, fullName, password, createDemoTeam } = req.body as {
      email?: string;
      fullName?: string;
      password?: string;
      createDemoTeam?: boolean;
    };

    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    if (countRow.cnt > 0) {
      res.status(409).json({ error: 'Workspace is already initialized. Please sign in with your account.' });
      return;
    }

    const cleanEmail = cleanString(email, 254).toLowerCase();
    const cleanName = cleanString(fullName, 120);
    if (!isValidEmail(cleanEmail) || cleanName.length < 2) {
      res.status(400).json({ error: 'Valid administrator email and full name are required.' });
      return;
    }
    if (!password || typeof password !== 'string' || password.length < 8 || password.length > 256) {
      res.status(400).json({ error: 'Workspace password must be between 8 and 256 characters.' });
      return;
    }

    bootstrapWorkspaceUsers(cleanEmail, cleanName, password, createDemoTeam !== false);

    const userRow = db.prepare(`
      SELECT u.id, u.email, u.full_name, u.department, r.name AS role_name, r.permissions_json
      FROM users u JOIN roles r ON r.id = u.role_id
      WHERE u.email = ?
    `).get(cleanEmail) as {
      id: number;
      email: string;
      full_name: string;
      department: string;
      role_name: RoleName;
      permissions_json: string;
    };

    const token = signAuthToken(userRow.id, userRow.email, userRow.role_name);
    logAudit({
      userId: userRow.id,
      userEmail: userRow.email,
      userRole: userRow.role_name,
      action: 'WORKSPACE_INITIALIZED',
      entityType: 'USER',
      entityId: userRow.id,
      details: { createDemoTeam: createDemoTeam !== false },
    });

    res.status(201).json({
      token,
      user: {
        id: userRow.id,
        email: userRow.email,
        full_name: userRow.full_name,
        role: userRow.role_name,
        department: userRow.department,
        permissions: JSON.parse(userRow.permissions_json) as string[],
      },
    });
  } catch (err) {
    console.error('Bootstrap error:', err);
    res.status(500).json({ error: 'Workspace setup failed.' });
  }
});

authRouter.post('/auth/login', authRateLimiter, (req, res: Response) => {
  try {
    const { email, password } = req.body as { email?: string; password?: string };
    const cleanEmail = cleanString(email, 254).toLowerCase();
    if (!cleanEmail || !password || typeof password !== 'string') {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const row = db.prepare(`
      SELECT u.id, u.email, u.full_name, u.password_hash, u.department, u.is_active,
             r.name AS role_name, r.permissions_json
      FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE LOWER(u.email) = LOWER(?)
    `).get(cleanEmail) as {
      id: number;
      email: string;
      full_name: string;
      password_hash: string;
      department: string;
      is_active: number;
      role_name: RoleName;
      permissions_json: string;
    } | undefined;

    if (!row || !verifyPassword(password, row.password_hash)) {
      logAudit({
        userEmail: cleanEmail,
        action: 'LOGIN_FAILED',
        entityType: 'AUTH',
        details: { reason: 'Invalid credentials' },
        ipAddress: req.ip || '',
      });
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (row.is_active !== 1) {
      res.status(403).json({ error: 'Account is deactivated. Contact your Administrator.' });
      return;
    }

    const token = signAuthToken(row.id, row.email, row.role_name);
    logAudit({
      userId: row.id,
      userEmail: row.email,
      userRole: row.role_name,
      action: 'LOGIN_SUCCESS',
      entityType: 'AUTH',
      entityId: row.id,
      ipAddress: req.ip || '',
    });

    res.json({
      token,
      user: {
        id: row.id,
        email: row.email,
        full_name: row.full_name,
        role: row.role_name,
        department: row.department,
        permissions: JSON.parse(row.permissions_json) as string[],
      },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Authentication failed.' });
  }
});

authRouter.get('/auth/me', requireAuth, (req: AuthRequest, res: Response) => {
  res.json({ user: req.user });
});
