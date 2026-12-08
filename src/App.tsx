import { useEffect, useState } from 'react';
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
import { DashboardModule } from './components/DashboardModule';
import { InventoryModule } from './components/InventoryModule';
import { ProcurementModule } from './components/ProcurementModule';
import { ApprovalsAndOrdersModule } from './components/ApprovalsAndOrdersModule';
import { ForecastingModule } from './components/ForecastingModule';
import { SuppliersModule, WastageModule } from './components/WastageAndSuppliersModule';
import { AiAssistantModule } from './components/AiAssistantModule';
import { AdminModule } from './components/AdminModule';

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

  async function loadNotifications() {
    if (!user) return;
    try {
      const res = await apiRequest<{ notifications: NotificationItem[] }>('/notifications');
      setNotifications(res.notifications);
    } catch {
      // Non-blocking notification refresh
    }
  }

  useEffect(() => {
    if (user) {
      void loadNotifications();
    }
  }, [user, refreshTick]);

  function handleSignOut() {
    setAuthToken(null);
    setUser(null);
    setNotifications([]);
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
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">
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
      {/* Desktop Dark Navy Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-slate-900 text-slate-100 border-r border-slate-800">
        <div className="h-14 px-5 flex items-center gap-2.5 border-b border-slate-800">
          <div className="w-7 h-7 rounded bg-blue-600 flex items-center justify-center shrink-0">
            <Building2 className="w-4 h-4 text-white" aria-hidden="true" />
          </div>
          <span className="font-display font-semibold text-base tracking-tight text-white whitespace-nowrap">
            SmartStock AI
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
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
            <div className="text-slate-400 truncate">{user.role}</div>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Sign Out / Switch Role</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-950/60" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-64 max-w-full bg-slate-900 text-slate-100 flex flex-col z-10">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-800">
              <span className="font-display font-semibold text-base text-white">SmartStock AI</span>
              <button onClick={() => setMobileMenuOpen(false)} className="p-1.5 text-slate-300">
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1">
              {visibleNav.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-xs font-medium rounded-md ${
                      active ? 'bg-blue-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-800">
              <button
                type="button"
                onClick={handleSignOut}
                className="w-full py-2 text-xs font-medium bg-slate-800 text-slate-200 rounded-md"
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
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-500 truncate">
              <span className="font-medium text-slate-700">SmartStock AI</span>
              <span aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 truncate">{currentNavLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0 relative">
            <span className="hidden sm:inline text-xs text-slate-600">
              {user.full_name} · <strong className="text-slate-900">{user.role}</strong>
            </span>

            <button
              type="button"
              aria-label="Toggle alerts and notifications"
              onClick={() => setShowNotifications((s) => !s)}
              className="relative p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 px-1 min-w-[16px] h-4 bg-red-600 text-white text-[10px] font-mono rounded flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </button>

            {showNotifications && (
              <div className="absolute right-0 top-12 w-80 sm:w-96 bg-white border border-slate-200 rounded-md shadow-lg z-40 max-h-96 overflow-y-auto">
                <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900">Operational Alerts ({unreadCount} unread)</span>
                  <button onClick={() => setShowNotifications(false)} className="text-xs text-slate-500 hover:text-slate-900 cursor-pointer">
                    Close
                  </button>
                </div>
                {notifications.length === 0 ? (
                  <div className="p-4 text-xs text-slate-500 text-center">No alerts for your role.</div>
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
                        <p className="text-slate-600 mt-1">{n.message}</p>
                        <div className="text-[10px] font-mono text-slate-400 mt-1">{n.created_at.slice(0, 16)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </header>

        {/* Active Module Viewport */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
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
        </main>
      </div>
    </div>
  );
}
