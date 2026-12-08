export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeHeaderFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function parsePositiveInt(value: unknown, fieldName: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${fieldName} must be a positive integer.`);
  }
  return n;
}

export function parseNonNegativeNumber(value: unknown, fieldName: string, max = 1_000_000_000): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > max) {
    throw new Error(`${fieldName} must be a valid non-negative number.`);
  }
  return n;
}

export function parsePositiveNumber(value: unknown, fieldName: string, max = 1_000_000_000): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > max) {
    throw new Error(`${fieldName} must be a valid positive number.`);
  }
  return n;
}

export function cleanString(value: unknown, maxLength = 500): string {
  return String(value ?? '').trim().slice(0, maxLength);
}

export function isValidEmail(email: string): boolean {
  if (email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function generateDocNumber(prefix: string): string {
  const y = new Date().getFullYear();
  const tail = `${String(Date.now()).slice(-4)}${Math.floor(100 + Math.random() * 900)}`;
  return `${prefix}-${y}-${tail}`;
}

export function futureDateIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
