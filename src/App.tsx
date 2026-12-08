import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Bot,
  Boxes,
  Building2,
  ClipboardCheck,
  LayoutDashboard,
  LogOut,
  Menu,
  Recycle,
  Shield,
  ShoppingCart,
  TrendingUp,
  Truck,
  X,
} from 'lucide-react';
import { apiRequest, setAuthToken } from './lib/api';
import type { NotificationItem, User } from './types';
import { AuthView } from './components/AuthView';

const DashboardModule = lazy(() =>
  import('./components/DashboardModule').then((m) => ({ default: m.DashboardModule }))
);
const InventoryModule = lazy(() =>
  import('./components/InventoryModule').then((m) => ({ default: m.InventoryModule }))
);
const ProcurementModule = lazy(() =>
  import('./components/ProcurementModule').then((m) => ({ default: m.ProcurementModule }))
);
const ApprovalsAndOrdersModule = lazy(() =>
  import('./components/ApprovalsAndOrdersModule').then((m) => ({ default: m.ApprovalsAndOrdersModule }))
);
const ForecastingModule = lazy(() =>
  import('./components/ForecastingModule').then((m) => ({ default: m.ForecastingModule }))
);
const WastageModule = lazy(() =>
  import('./components/WastageAndSuppliersModule').then((m) => ({ default: m.WastageModule }))
);
const SuppliersModule = lazy(() =>
  import('./components/WastageAndSuppliersModule').then((m) => ({ default: m.SuppliersModule }))
);
const AiAssistantModule = lazy(() =>
  import('./components/AiAssistantModule').then((m) => ({ default: m.AiAssistantModule }))
);
const AdminModule = lazy(() =>
  import('./components/AdminModule').then((m) => ({ default: m.AdminModule }))
);

interface NavItem {
  id: string;
  label: string;
  icon: typeof LayoutDashboard;
  roles?: string[];
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Overview', icon: LayoutDashboard },
  { id: 'inventory', label: 'Inventory & Stock', icon: Boxes },
  { id: 'procurement', label: 'Procurement & RFQs', icon: ShoppingCart },
  { id: 'approvals', label: 'Approvals & POs', icon: ClipboardCheck },
  { id: 'forecasting', label: 'Demand Forecasting', icon: TrendingUp },
  { id: 'wastage', label: 'Wastage & Expiry', icon: Recycle },
  { id: 'suppliers', label: 'Suppliers', icon: Truck },
  { id: 'ai', label: 'AI Analyst', icon: Bot },
  { id: 'admin', label: 'Admin & Audit', icon: Shield, roles: ['Administrator', 'Purchase Manager'] },
];

function ModuleFallback() {
  return (
    <div role="status" aria-live="polite" className="p-8 bg-white border border-slate-200 rounded-md text-sm text-slate-600">
      Loading workspace module...
    </div>
  );
}

export default function App() {
  const [authStatusLoading, setAuthStatusLoading] = useState(true);
  const [initialized, setInitialized] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [activeTab, setActiveTab] = useState('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [showNotifications, setShowNotifications] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    async function checkStatus() {
      try {
        const res = await apiRequest<{ initialized: boolean }>('/auth/status');
        setInitialized(res.initialized);
      } catch {
        setInitialized(false);
      } finally {
        setAuthStatusLoading(false);
      }
    }
    void checkStatus();
  }, []);

  const loadNotifications = useCallback(async () => {
    if (!user) return;
    try {
      const res = await apiRequest<{ notifications: NotificationItem[] }>('/notifications');
      setNotifications(res.notifications);
    } catch {
      // Non-blocking notification refresh
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      void loadNotifications();
    }
  }, [user, refreshTick, loadNotifications]);

  useEffect(() => {
    function handleEscape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (showNotifications) setShowNotifications(false);
        if (mobileMenuOpen) setMobileMenuOpen(false);
      }
    }
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [showNotifications, mobileMenuOpen]);

  function handleSignOut() {
    setAuthToken(null);
    setUser(null);
    setNotifications([]);
    setShowNotifications(false);
    setMobileMenuOpen(false);
    setActiveTab('dashboard');
    setInitialized(true);
  }

  async function markNotificationRead(id: number) {
    try {
      await apiRequest(`/notifications/${id}/read`, { method: 'POST' });
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: 1 } : n)));
    } catch {
      // Ignore
    }
  }

  if (authStatusLoading) {
    return (
      <div role="status" aria-live="polite" className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-600">
        Loading SmartStock AI...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthView
        initialized={initialized}
        onAuthenticated={(loggedInUser) => {
          setInitialized(true);
          setUser(loggedInUser);
        }}
      />
    );
  }

  const unreadCount = notifications.filter((n) => n.is_read === 0).length;
  const visibleNav = NAV_ITEMS.filter((item) => !item.roles || item.roles.includes(user.role));
  const currentNavLabel = visibleNav.find((n) => n.id === activeTab)?.label || 'Overview';

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2 focus:bg-slate-900 focus:text-white focus:rounded-md focus:text-xs focus:font-medium"
      >
        Skip to main content
      </a>

      {/* Desktop Dark Navy Sidebar */}
      <aside aria-label="Workspace sidebar" className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-slate-900 text-slate-100 border-r border-slate-800">
        <div className="h-14 px-5 flex items-center gap-2.5 border-b border-slate-800">
          <div className="w-7 h-7 rounded bg-blue-600 flex items-center justify-center shrink-0">
            <Building2 className="w-4 h-4 text-white" aria-hidden="true" />
          </div>
          <span className="font-display font-semibold text-base tracking-tight text-white whitespace-nowrap">
            SmartStock AI
          </span>
        </div>

        <nav aria-label="Primary navigation" className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-200 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800 text-xs space-y-3">
          <div>
            <div className="font-medium text-white truncate">{user.full_name}</div>
            <div className="text-slate-300 truncate">{user.role}</div>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-100 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Sign Out / Switch Role</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div className="fixed inset-0 bg-slate-950/60" aria-hidden="true" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-64 max-w-full bg-slate-900 text-slate-100 flex flex-col z-10">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-800">
              <span className="font-display font-semibold text-base text-white">SmartStock AI</span>
              <button
                type="button"
                aria-label="Close navigation menu"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-200 hover:text-white rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <nav aria-label="Mobile navigation" className="flex-1 px-3 py-4 space-y-1">
              {visibleNav.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-xs font-medium rounded-md ${
                      active ? 'bg-blue-600 text-white' : 'text-slate-200 hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-800">
              <button
                type="button"
                onClick={handleSignOut}
                className="w-full py-2 text-xs font-medium bg-slate-800 text-slate-100 rounded-md"
              >
                Sign Out ({user.role})
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Top Header Bar */}
        <header className="h-14 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-700 hover:text-slate-900 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-600 truncate">
              <span className="font-medium text-slate-700">SmartStock AI</span>
              <span aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 truncate">{currentNavLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0 relative">
            <span className="hidden sm:inline text-xs text-slate-700">
              {user.full_name} · <strong className="text-slate-900">{user.role}</strong>
            </span>

            <button
              type="button"
              aria-label={`Toggle alerts and notifications (${unreadCount} unread)`}
              aria-expanded={showNotifications}
              aria-controls="notifications-popover"
              onClick={() => setShowNotifications((s) => !s)}
              className="relative p-2 text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <Bell className="w-4 h-4" aria-hidden="true" />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 px-1 min-w-[16px] h-4 bg-red-600 text-white text-[10px] font-mono rounded flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </button>

            {showNotifications && (
              <div
                id="notifications-popover"
                role="region"
                aria-label="Operational alerts"
                className="absolute right-0 top-12 w-80 sm:w-96 bg-white border border-slate-200 rounded-md shadow-lg z-40 max-h-96 overflow-y-auto"
              >
                <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">Operational Alerts ({unreadCount} unread)</span>
                  <button
                    type="button"
                    onClick={() => setShowNotifications(false)}
                    className="text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    Close
                  </button>
                </div>
                {notifications.length === 0 ? (
                  <div className="p-4 text-xs text-slate-600 text-center">No alerts for your role.</div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {notifications.map((n) => (
                      <div key={n.id} className={`p-3 text-xs ${n.is_read === 0 ? 'bg-blue-50/40' : ''}`}>
                        <div className="flex items-start justify-between gap-2">
                          <span className={`font-semibold ${n.severity === 'CRITICAL' ? 'text-red-700' : 'text-slate-900'}`}>
                            {n.title}
                          </span>
                          {n.is_read === 0 && (
                            <button
                              type="button"
                              onClick={() => void markNotificationRead(n.id)}
                              className="text-[11px] text-blue-700 hover:underline shrink-0 cursor-pointer"
                            >
                              Mark read
                            </button>
                          )}
                        </div>
                        <p className="text-slate-700 mt-1">{n.message}</p>
                        <div className="text-[10px] font-mono text-slate-600 mt-1">{n.created_at.slice(0, 16)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </header>

        {/* Active Module Viewport */}
        <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto focus:outline-none">
          <Suspense fallback={<ModuleFallback />}>
            {activeTab === 'dashboard' && <DashboardModule onNavigate={setActiveTab} />}
            {activeTab === 'inventory' && (
              <InventoryModule user={user} onDataChanged={() => setRefreshTick((t) => t + 1)} />
            )}
            {activeTab === 'procurement' && (
              <ProcurementModule
                user={user}
                onDataChanged={() => setRefreshTick((t) => t + 1)}
                onOpenApprovals={() => setActiveTab('approvals')}
              />
            )}
            {activeTab === 'approvals' && (
              <ApprovalsAndOrdersModule user={user} onDataChanged={() => setRefreshTick((t) => t + 1)} />
            )}
            {activeTab === 'forecasting' && <ForecastingModule />}
            {activeTab === 'wastage' && (
              <WastageModule user={user} onDataChanged={() => setRefreshTick((t) => t + 1)} />
            )}
            {activeTab === 'suppliers' && <SuppliersModule user={user} />}
            {activeTab === 'ai' && <AiAssistantModule />}
            {activeTab === 'admin' && <AdminModule user={user} />}
          </Suspense>
        </main>
      </div>
    </div>
  );
}
