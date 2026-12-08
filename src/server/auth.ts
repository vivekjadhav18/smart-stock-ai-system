import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { db } from './db.ts';

// Runtime signing key: uses SESSION_SECRET if configured, or a secure random in-memory secret per server boot
const SESSION_SECRET = process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
  ? process.env.SESSION_SECRET
  : crypto.randomBytes(32).toString('hex');

const TOKEN_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

export type RoleName =
  | 'Administrator'
  | 'Inventory Manager'
  | 'Warehouse Employee'
  | 'Purchase Manager';

export interface AuthenticatedUser {
  id: number;
  email: string;
  full_name: string;
  role: RoleName;
  department: string;
  permissions: string[];
}

export interface AuthRequest extends Request {
  user?: AuthenticatedUser;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  if (!salt || !originalHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const originalBuf = Buffer.from(originalHex, 'hex');
    if (derived.length !== originalBuf.length) return false;
    return crypto.timingSafeEqual(derived, originalBuf);
  } catch {
    return false;
  }
}

export function signAuthToken(userId: number, email: string, role: string): string {
  const payload = {
    uid: userId,
    email,
    role,
    exp: Date.now() + TOKEN_TTL_MS,
    jti: crypto.randomBytes(8).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAuthToken(token: string): { uid: number; email: string; role: string; exp: number } | null {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      uid: number;
      email: string;
      role: string;
      exp: number;
    };
    if (!decoded.uid || typeof decoded.exp !== 'number' || decoded.exp < Date.now()) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function logAudit(params: {
  userId?: number | null;
  userEmail?: string;
  userRole?: string;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  details?: Record<string, unknown>;
  ipAddress?: string;
}): void {
  try {
    db.prepare(`
      INSERT INTO audit_logs (user_id, user_email, user_role, action, entity_type, entity_id, details_json, ip_address)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      params.userId ?? null,
      params.userEmail ?? '',
      params.userRole ?? '',
      params.action,
      params.entityType,
      params.entityId !== undefined && params.entityId !== null ? String(params.entityId) : '',
      JSON.stringify(params.details ?? {}),
      params.ipAddress ?? ''
    );
  } catch (err) {
    console.error('Audit log write failed:', err);
  }
}

export function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Missing Bearer token.' });
    return;
  }

  const token = authHeader.slice(7).trim();
  const payload = verifyAuthToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Invalid or expired session token. Please sign in again.' });
    return;
  }

  const row = db.prepare(`
    SELECT u.id, u.email, u.full_name, u.department, u.is_active, r.name AS role_name, r.permissions_json
    FROM users u
    JOIN roles r ON r.id = u.role_id
    WHERE u.id = ?
  `).get(payload.uid) as {
    id: number;
    email: string;
    full_name: string;
    department: string;
    is_active: number;
    role_name: RoleName;
    permissions_json: string;
  } | undefined;

  if (!row || row.is_active !== 1 || row.email.toLowerCase() !== String(payload.email || '').toLowerCase()) {
    res.status(401).json({ error: 'User account is inactive or session is invalid.' });
    return;
  }

  let permissions: string[] = [];
  try {
    permissions = JSON.parse(row.permissions_json) as string[];
  } catch {
    permissions = [];
  }

  req.user = {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    role: row.role_name,
    department: row.department,
    permissions,
  };

  next();
}

export function requireRoles(...allowedRoles: RoleName[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      logAudit({
        userId: req.user.id,
        userEmail: req.user.email,
        userRole: req.user.role,
        action: 'UNAUTHORIZED_ACCESS_ATTEMPT',
        entityType: 'ENDPOINT',
        entityId: `${req.method} ${req.originalUrl}`,
        details: { requiredRoles: allowedRoles, actualRole: req.user.role },
        ipAddress: req.ip || '',
      });
      res.status(403).json({
        error: `Access denied. Role '${req.user.role}' is not authorized for this action. Required: ${allowedRoles.join(' or ')}.`,
      });
      return;
    }

    next();
  };
}
