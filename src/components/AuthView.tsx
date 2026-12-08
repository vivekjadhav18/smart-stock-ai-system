import { useState, type FormEvent } from 'react';
import { ShieldCheck, Lock, ArrowRight, CheckCircle2, Building2 } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';
import type { User } from '../types';

interface AuthViewProps {
  initialized: boolean;
  onAuthenticated: (user: User) => void;
}

const DEMO_ROLES = [
  { role: 'Administrator', email: 'admin@smartstock.local', desc: 'Users, settings, inventory & audit logs' },
  { role: 'Inventory Manager', email: 'inventory@smartstock.local', desc: 'Stock monitoring, RFQs, quotations & proposals' },
  { role: 'Warehouse Employee', email: 'warehouse@smartstock.local', desc: 'Stock movements, goods receipt & wastage' },
  { role: 'Purchase Manager', email: 'purchase.head@smartstock.local', desc: 'Approve/reject proposals & authorize official POs' },
];

export function AuthView({ initialized, onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<'bootstrap' | 'login'>(initialized ? 'login' : 'bootstrap');
  const [email, setEmail] = useState(initialized ? 'purchase.head@smartstock.local' : 'admin@smartstock.local');
  const [fullName, setFullName] = useState('Ananya Rao');
  const [password, setPassword] = useState('');
  const [createDemoTeam, setCreateDemoTeam] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'bootstrap') {
        const res = await apiRequest<{ token: string; user: User }>('/auth/bootstrap', {
          method: 'POST',
          body: JSON.stringify({ email, fullName, password, createDemoTeam }),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } else {
        const res = await apiRequest<{ token: string; user: User }>('/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen grid lg:grid-cols-12 bg-slate-50">
      {/* Left Industrial Context Panel */}
      <div className="hidden lg:flex lg:col-span-6 relative bg-slate-900 overflow-hidden items-stretch">
        {!imageFailed ? (
          <img
            src="/src/assets/images/smartstock_warehouse_hero_1796703021159.jpg"
            alt="Automated industrial manufacturing warehouse"
            referrerPolicy="no-referrer"
            onError={() => setImageFailed(true)}
            className="absolute inset-0 w-full h-full object-cover opacity-55"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-slate-900 via-slate-800 to-slate-950" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/55 to-slate-950/35" />

        <div className="relative z-10 flex flex-col justify-between p-12 text-white w-full">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-md bg-blue-600 flex items-center justify-center">
              <Building2 className="w-5 h-5 text-white" aria-hidden="true" />
            </div>
            <span className="text-xl font-semibold tracking-tight font-display">SmartStock AI</span>
          </div>

          <div className="max-w-lg space-y-6">
            <h1 className="text-4xl font-semibold tracking-tight leading-tight text-balance">
              Autonomous replenishment with mandatory human purchase control.
            </h1>
            <p className="text-slate-300 text-base leading-relaxed">
              Detect material shortages in real time, dispatch supplier RFQs, compare quotations, forecast demand, and enforce Purchase Manager authorization before any capital is committed.
            </p>
            <div className="grid grid-cols-2 gap-6 pt-4 border-t border-white/15 text-sm">
              <div>
                <div className="font-semibold text-white">Human-in-the-Loop POs</div>
                <div className="text-slate-300 text-xs mt-1">Zero unauthorized orders</div>
              </div>
              <div>
                <div className="font-semibold text-white">Persistent SQLite Ledger</div>
                <div className="text-slate-300 text-xs mt-1">18 normalized tables & audit trail</div>
              </div>
            </div>
          </div>

          <div className="text-xs text-slate-300">
            Campus & Industries: Building Smarter Ecosystems
          </div>
        </div>
      </div>

      {/* Right Authentication Form Panel */}
      <div className="lg:col-span-6 flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-md space-y-8">
          <div className="space-y-2">
            <div className="lg:hidden flex items-center gap-2 text-slate-900 font-semibold text-lg mb-4">
              <Building2 className="w-5 h-5 text-blue-600" aria-hidden="true" />
              <span>SmartStock AI</span>
            </div>
            <h2 className="text-2xl font-semibold tracking-tight text-slate-900">
              {mode === 'bootstrap' ? 'Initialize Manufacturing Workspace' : 'Sign in to SmartStock AI'}
            </h2>
            <p className="text-sm text-slate-600">
              {mode === 'bootstrap'
                ? 'Set your workspace password to claim the Administrator account and provision the demonstration plant.'
                : 'Enter your assigned plant credentials. Role permissions are verified server-side.'}
            </p>
          </div>

          {error && (
            <div role="alert" className="p-3.5 rounded-md bg-red-50 border border-red-200 text-sm text-red-800">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'bootstrap' && (
              <div>
                <label htmlFor="fullName" className="block text-sm font-medium text-slate-700 mb-1.5">
                  Administrator Full Name
                </label>
                <input
                  id="fullName"
                  type="text"
                  autoComplete="name"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                  placeholder="Ananya Rao"
                />
              </div>
            )}

            <div>
              <label htmlFor="email" className="block text-sm font-medium text-slate-700 mb-1.5">
                Work Email
              </label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                placeholder="name@smartstock.local"
              />
            </div>

            <div>
              <label htmlFor="password" className="block text-sm font-medium text-slate-700 mb-1.5">
                {mode === 'bootstrap' ? 'Set Workspace Password (min 8 chars)' : 'Password'}
              </label>
              <div className="relative">
                <input
                  id="password"
                  type="password"
                  autoComplete={mode === 'bootstrap' ? 'new-password' : 'current-password'}
                  required
                  minLength={mode === 'bootstrap' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 pr-10"
                  placeholder={mode === 'bootstrap' ? 'Choose a workspace password' : 'Enter your password'}
                />
                <Lock className="w-4 h-4 text-slate-500 absolute right-3 top-3" aria-hidden="true" />
              </div>
            </div>

            {mode === 'bootstrap' && (
              <label className="flex items-start gap-2.5 p-3 rounded-md border border-slate-200 bg-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={createDemoTeam}
                  onChange={(e) => setCreateDemoTeam(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  <strong>Provision 4 Role Accounts & 12-Material Manufacturing Dataset</strong>
                  <br />
                  Creates Inventory Manager, Warehouse Employee, and Purchase Manager accounts with your chosen password so you can verify role separation and the end-to-end procurement workflow immediately.
                </span>
              </label>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-md transition-colors cursor-pointer"
            >
              <span>{loading ? 'Processing...' : mode === 'bootstrap' ? 'Initialize Workspace & Sign In' : 'Sign In'}</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </form>

          {mode === 'login' && (
            <div className="pt-6 border-t border-slate-200 space-y-3">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-600">
                <ShieldCheck className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                <span>Quick-select Role Account Email (uses your workspace password)</span>
              </div>
              <div className="grid grid-cols-1 gap-2">
                {DEMO_ROLES.map((item) => (
                  <button
                    key={item.email}
                    type="button"
                    onClick={() => setEmail(item.email)}
                    className={`text-left px-3 py-2 rounded-md border text-xs transition-colors cursor-pointer ${
                      email === item.email
                        ? 'border-blue-600 bg-blue-50/70 text-slate-900'
                        : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">{item.role}</span>
                      <span className="font-mono text-slate-600">{item.email}</span>
                    </div>
                    <div className="text-slate-600 mt-0.5">{item.desc}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {initialized && mode === 'bootstrap' && (
            <button
              type="button"
              onClick={() => setMode('login')}
              className="text-xs text-blue-700 hover:underline"
            >
              Already initialized? Switch to Sign In
            </button>
          )}

          {!initialized && (
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" aria-hidden="true" />
              <span>Passwords are salted and hashed server-side using scrypt.</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
