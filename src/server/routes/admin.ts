import { Router } from 'express';
import type { Response } from 'express';
import { db } from '../db.ts';
import { hashPassword, requireAuth, requireRoles, logAudit } from '../auth.ts';
import type { AuthRequest } from '../auth.ts';
import { getEmailIntegrationStatus } from '../services/email.ts';
import { cleanString, isValidEmail, parsePositiveInt } from '../validation.ts';

export const adminRouter = Router();

adminRouter.get('/notifications', requireAuth, (req: AuthRequest, res: Response) => {
  const rows = db.prepare(`
    SELECT * FROM notifications
    WHERE (target_role IS NULL OR target_role = ? OR ? = 'Administrator')
    ORDER BY is_read ASC, created_at DESC, id DESC
    LIMIT 40
  `).all(req.user!.role, req.user!.role);
  res.json({ notifications: rows });
});

adminRouter.post('/notifications/:id/read', requireAuth, (req: AuthRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid notification ID.' });
    return;
  }
  db.prepare(`
    UPDATE notifications
    SET is_read = 1
    WHERE id = ? AND (target_role IS NULL OR target_role = ? OR ? = 'Administrator')
  `).run(id, req.user!.role, req.user!.role);
  res.json({ ok: true });
});

adminRouter.get('/admin/roles', requireAuth, (_req: AuthRequest, res: Response) => {
  const roles = db.prepare('SELECT id, name, description, permissions_json FROM roles ORDER BY id ASC').all();
  res.json({ roles });
});

adminRouter.get('/admin/users', requireAuth, requireRoles('Administrator'), (_req: AuthRequest, res: Response) => {
  const users = db.prepare(`
    SELECT u.id, u.email, u.full_name, u.department, u.is_active, u.created_at,
           r.id AS role_id, r.name AS role_name
    FROM users u
    JOIN roles r ON r.id = u.role_id
    ORDER BY u.id ASC
  `).all();
  res.json({ users });
});

adminRouter.post('/admin/users', requireAuth, requireRoles('Administrator'), (req: AuthRequest, res: Response) => {
  try {
    const { email, full_name, password, role_id, department } = req.body as {
      email?: string;
      full_name?: string;
      password?: string;
      role_id?: number;
      department?: string;
    };

    const cleanEmail = cleanString(email, 254).toLowerCase();
    const cleanName = cleanString(full_name, 120);
    const parsedRoleId = parsePositiveInt(role_id, 'role_id');

    if (!isValidEmail(cleanEmail) || cleanName.length < 2 || !password || typeof password !== 'string' || password.length < 8) {
      res.status(400).json({ error: 'Valid email, name, role, and password (>= 8 chars) are required.' });
      return;
    }

    const roleExists = db.prepare('SELECT id FROM roles WHERE id = ?').get(parsedRoleId) as { id: number } | undefined;
    if (!roleExists) {
      res.status(400).json({ error: 'Selected role does not exist.' });
      return;
    }

    const hash = hashPassword(password);
    const info = db.prepare(`
      INSERT INTO users (email, full_name, password_hash, role_id, department)
      VALUES (?, ?, ?, ?, ?)
    `).run(cleanEmail, cleanName, hash, parsedRoleId, cleanString(department || 'Operations', 80));

    logAudit({
      userId: req.user!.id,
      userEmail: req.user!.email,
      userRole: req.user!.role,
      action: 'USER_CREATED',
      entityType: 'USER',
      entityId: Number(info.lastInsertRowid),
      details: { email: cleanEmail, role_id: parsedRoleId },
    });

    res.status(201).json({ id: Number(info.lastInsertRowid) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create user.';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'A user with this email already exists.' });
      return;
    }
    res.status(400).json({ error: msg });
  }
});

adminRouter.patch('/admin/users/:id', requireAuth, requireRoles('Administrator'), (req: AuthRequest, res: Response) => {
  try {
    const userId = parsePositiveInt(req.params.id, 'user id');
    const { role_id, is_active } = req.body as { role_id?: number; is_active?: boolean };

    const existing = db.prepare('SELECT id, email FROM users WHERE id = ?').get(userId) as { id: number; email: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    if (userId === req.user!.id && is_active === false) {
      res.status(400).json({ error: 'You cannot deactivate your own Administrator account.' });
      return;
    }

    if (role_id !== undefined) {
      const parsedRoleId = parsePositiveInt(role_id, 'role_id');
      db.prepare('UPDATE users SET role_id = ? WHERE id = ?').run(parsedRoleId, userId);
    }
    if (is_active !== undefined) {
      db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(is_active ? 1 : 0, userId);
    }

    logAudit({
      userId: req.user!.id,
      userEmail: req.user!.email,
      userRole: req.user!.role,
      action: 'USER_UPDATED',
      entityType: 'USER',
      entityId: userId,
      details: { role_id, is_active },
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update user.' });
  }
});

adminRouter.get('/admin/audit-logs', requireAuth, requireRoles('Administrator', 'Purchase Manager'), (req: AuthRequest, res: Response) => {
  const limit = Math.min(250, Math.max(20, Number(req.query.limit || 100) || 100));
  const logs = db.prepare(`
    SELECT * FROM audit_logs
    ORDER BY created_at DESC, id DESC
    LIMIT ?
  `).all(limit);
  res.json({ logs, emailIntegration: getEmailIntegrationStatus() });
});
