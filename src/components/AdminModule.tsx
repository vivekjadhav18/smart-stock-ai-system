import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Shield, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { User } from '../types';

export function AdminModule({ user }: { user: User }) {
  const [usersList, setUsersList] = useState<Array<Record<string, unknown>>>([]);
  const [rolesList, setRolesList] = useState<Array<Record<string, unknown>>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [emailStatus, setEmailStatus] = useState<{ configured: boolean; host: string; from: string } | null>(null);
  const [showAddUser, setShowAddUser] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [newName, setNewName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRoleId, setNewRoleId] = useState('3');
  const [newDept, setNewDept] = useState('Warehouse Operations');
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const isAdmin = user.role === 'Administrator';
  const canViewAudit = ['Administrator', 'Purchase Manager'].includes(user.role);

  async function loadAll() {
    setError(null);
    try {
      const rolesRes = await apiRequest<{ roles: Array<Record<string, unknown>> }>('/admin/roles');
      setRolesList(rolesRes.roles);

      if (isAdmin) {
        const uRes = await apiRequest<{ users: Array<Record<string, unknown>> }>('/admin/users');
        setUsersList(uRes.users);
      }
      if (canViewAudit) {
        const aRes = await apiRequest<{
          logs: Array<Record<string, unknown>>;
          emailIntegration: { configured: boolean; host: string; from: string };
        }>('/admin/audit-logs?limit=80');
        setAuditLogs(aRes.logs);
        setEmailStatus(aRes.emailIntegration);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load administration data.');
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          email: newEmail,
          full_name: newName,
          password: newPassword,
          role_id: Number(newRoleId),
          department: newDept,
        }),
      });
      setBanner(`User account ${newEmail} created.`);
      setShowAddUser(false);
      setNewEmail('');
      setNewName('');
      setNewPassword('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create user.');
    }
  }

  async function toggleUserActive(id: number, currentActive: number) {
    try {
      await apiRequest(`/admin/users/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: currentActive !== 1 }),
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Role Access Control & Security Audit Logs</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Backend-enforced role permissions, user accounts, SMTP integration diagnostics, and immutable event logs.
          </p>
        </div>
        {isAdmin && (
          <button
            type="button"
            onClick={() => setShowAddUser(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add User</span>
          </button>
        )}
      </div>

      {banner && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-900">{banner}</div>}
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">{error}</div>}

      {/* Role Permissions Matrix */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {rolesList.map((r) => (
          <div key={String(r.id)} className="p-4 bg-white border border-slate-200 rounded-md space-y-2">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
              <Shield className="w-4 h-4 text-blue-700" />
              <span>{String(r.name)}</span>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">{String(r.description)}</p>
          </div>
        ))}
      </div>

      {isAdmin && (
        <div className="bg-white border border-slate-200 rounded-md overflow-x-auto">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Plant User Directory</h2>
            {emailStatus && (
              <span className="text-xs text-slate-500">
                SMTP: {emailStatus.configured ? `Configured (${emailStatus.host})` : 'Pending / Manual mode'}
              </span>
            )}
          </div>
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2.5 px-4 font-medium">Name</th>
                <th className="py-2.5 px-4 font-medium">Email</th>
                <th className="py-2.5 px-4 font-medium">Role</th>
                <th className="py-2.5 px-4 font-medium">Department</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {usersList.map((u) => (
                <tr key={String(u.id)}>
                  <td className="py-2.5 px-4 font-medium text-slate-900">{String(u.full_name)}</td>
                  <td className="py-2.5 px-4 font-mono text-slate-600">{String(u.email)}</td>
                  <td className="py-2.5 px-4 font-medium text-blue-700">{String(u.role_name)}</td>
                  <td className="py-2.5 px-4 text-slate-600">{String(u.department)}</td>
                  <td className="py-2.5 px-4">{Number(u.is_active) === 1 ? 'Active' : 'Inactive'}</td>
                  <td className="py-2.5 px-4 text-right">
                    {Number(u.id) !== user.id && (
                      <button
                        type="button"
                        onClick={() => void toggleUserActive(Number(u.id), Number(u.is_active))}
                        className="text-xs text-slate-700 hover:underline cursor-pointer"
                      >
                        {Number(u.is_active) === 1 ? 'Deactivate' : 'Activate'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {canViewAudit && (
        <div className="bg-white border border-slate-200 rounded-md overflow-x-auto">
          <div className="px-4 py-3 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">Security & Procurement Audit Trail</h2>
          </div>
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="py-2 px-4 font-medium">Timestamp</th>
                <th className="py-2 px-4 font-medium">Actor</th>
                <th className="py-2 px-4 font-medium">Action</th>
                <th className="py-2 px-4 font-medium">Entity</th>
                <th className="py-2 px-4 font-medium">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditLogs.map((l) => (
                <tr key={String(l.id)}>
                  <td className="py-2 px-4 font-mono text-slate-500 whitespace-nowrap">{String(l.created_at).slice(0, 19)}</td>
                  <td className="py-2 px-4">
                    <div className="font-mono text-slate-800">{String(l.user_email || 'Anonymous')}</div>
                    <div className="text-[11px] text-slate-500">{String(l.user_role || '')}</div>
                  </td>
                  <td className={`py-2 px-4 font-mono font-medium ${String(l.action).includes('UNAUTHORIZED') || String(l.action).includes('FAILED') ? 'text-red-700' : 'text-slate-900'}`}>
                    {String(l.action)}
                  </td>
                  <td className="py-2 px-4 font-mono text-slate-600">
                    {String(l.entity_type)} {l.entity_id ? `#${String(l.entity_id)}` : ''}
                  </td>
                  <td className="py-2 px-4 font-mono text-slate-500 max-w-md truncate">{String(l.details_json)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showAddUser && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-md w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-semibold text-slate-900">Create User Account</h3>
              <button onClick={() => setShowAddUser(false)} className="p-1 text-slate-500 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <form onSubmit={handleCreateUser} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Full Name</label>
                <input required value={newName} onChange={(e) => setNewName(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Email</label>
                <input type="email" required value={newEmail} onChange={(e) => setNewEmail(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Role</label>
                <select value={newRoleId} onChange={(e) => setNewRoleId(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md bg-white">
                  {rolesList.map((r) => (
                    <option key={String(r.id)} value={String(r.id)}>
                      {String(r.name)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Department</label>
                <input value={newDept} onChange={(e) => setNewDept(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Password (min 8 chars)</label>
                <input type="password" required minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowAddUser(false)} className="px-4 py-2 border border-slate-300 rounded-md cursor-pointer">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-slate-900 text-white rounded-md font-medium cursor-pointer">Create User</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
