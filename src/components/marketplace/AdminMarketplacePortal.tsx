import React, { useState, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  Lock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  FileText,
  Download,
  Loader2,
  Settings,
  Users,
  Package,
  Award,
  ShoppingBag,
  ClipboardList,
  Plus,
} from 'lucide-react';
import {
  mpFetch,
  formatINR,
  formatDateShort,
  statusColorClass,
  openProtectedDocument,
} from './marketplaceApi';

interface AdminMarketplacePortalProps {
  notify: (type: 'success' | 'error' | 'info', msg: string) => void;
  onRefreshParent: () => void;
}

export const AdminMarketplacePortal: React.FC<AdminMarketplacePortalProps> = ({
  notify,
  onRefreshParent,
}) => {
  const [accessChecking, setAccessChecking] = useState(true);
  const [accessState, setAccessState] = useState<{
    is_admin: boolean;
    setup_available: boolean;
    has_passcode: boolean;
    has_env_admin: boolean;
  } | null>(null);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [tab, setTab] = useState<'overview' | 'farmers' | 'products' | 'certifications' | 'orders' | 'customers' | 'settings' | 'audit'>('overview');
  const [stats, setStats] = useState<any | null>(null);
  const [farmers, setFarmers] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [certs, setCerts] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [settings, setSettings] = useState<any>({
    commission_rate_pct: '5',
    delivery_fee_flat: '60',
    free_delivery_threshold: '1500',
    cod_enabled: 'true',
    cancellation_policy: '',
    delivery_policy: '',
    marketplace_notice: '',
  });
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryDesc, setNewCategoryDesc] = useState('');
  const [reviewNotesMap, setReviewNotesMap] = useState<Record<string, string>>({});

  const checkAccess = useCallback(async () => {
    setAccessChecking(true);
    const { ok, data } = await mpFetch('/api/admin/marketplace/access');
    if (ok && data.success) {
      setAccessState(data);
    }
    setAccessChecking(false);
  }, []);

  const loadAdminData = useCallback(async () => {
    const [dRes, fRes, pRes, cRes, oRes, uRes, sRes, lRes] = await Promise.all([
      mpFetch('/api/admin/marketplace/dashboard'),
      mpFetch('/api/admin/marketplace/farmers'),
      mpFetch('/api/admin/marketplace/products'),
      mpFetch('/api/admin/marketplace/certifications'),
      mpFetch('/api/admin/marketplace/orders'),
      mpFetch('/api/admin/marketplace/customers'),
      mpFetch('/api/admin/marketplace/settings'),
      mpFetch('/api/admin/marketplace/audit-logs'),
    ]);
    if (dRes.ok && dRes.data.success) setStats(dRes.data.stats);
    if (fRes.ok && fRes.data.success) setFarmers(fRes.data.farmers || []);
    if (pRes.ok && pRes.data.success) setProducts(pRes.data.products || []);
    if (cRes.ok && cRes.data.success) setCerts(cRes.data.certifications || []);
    if (oRes.ok && oRes.data.success) setOrders(oRes.data.orders || []);
    if (uRes.ok && uRes.data.success) setCustomers(uRes.data.customers || []);
    if (sRes.ok && sRes.data.success) setSettings(sRes.data.settings || {});
    if (lRes.ok && lRes.data.success) setLogs(lRes.data.logs || []);
  }, []);

  useEffect(() => {
    checkAccess();
  }, [checkAccess]);

  useEffect(() => {
    if (accessState?.is_admin) {
      loadAdminData();
    }
  }, [accessState?.is_admin, loadAdminData]);

  const handleAdminSetupOrUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthSubmitting(true);
    const { ok, data } = await mpFetch('/api/admin/marketplace/setup', {
      method: 'POST',
      body: JSON.stringify({ passcode: passcodeInput }),
    });
    setAuthSubmitting(false);
    if (ok && data.success) {
      notify('success', data.message || 'Administrator access granted.');
      setPasscodeInput('');
      await checkAccess();
      onRefreshParent();
    } else {
      notify('error', data.error || 'Admin verification failed.');
    }
  };

  const handleFarmerDecision = async (id: string, status: string) => {
    const note = reviewNotesMap[id] || '';
    const payload: any = { status, verification_notes: note };
    if (status === 'REJECTED') payload.rejection_reason = note || 'Application did not meet verification requirements.';
    if (status === 'REQUEST_DOCS') payload.additional_docs_requested = note || 'Please upload clearer identity and land ownership documents.';
    const { ok, data } = await mpFetch(`/api/admin/marketplace/farmers/${id}/verify`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    if (ok && data.success) {
      notify('success', `Farmer status updated: ${status}`);
      loadAdminData();
      onRefreshParent();
    } else {
      notify('error', data.error || 'Action failed.');
    }
  };

  const handleProductDecision = async (id: string, status: string) => {
    const note = reviewNotesMap[id] || '';
    const { ok, data } = await mpFetch(`/api/admin/marketplace/products/${id}/review`, {
      method: 'PUT',
      body: JSON.stringify({
        status,
        review_notes: note,
        rejection_reason: status === 'REJECTED' ? (note || 'Listing rejected during review.') : undefined,
      }),
    });
    if (ok && data.success) {
      notify('success', `Product ${status.toLowerCase()}.`);
      loadAdminData();
    } else {
      notify('error', data.error || 'Review failed.');
    }
  };

  const handleCertDecision = async (id: string, status: string) => {
    const note = reviewNotesMap[id] || '';
    const { ok, data } = await mpFetch(`/api/admin/marketplace/certifications/${id}/review`, {
      method: 'PUT',
      body: JSON.stringify({
        status,
        admin_review_notes: note,
        rejection_reason: status === 'REJECTED' ? (note || 'Certification could not be verified.') : undefined,
      }),
    });
    if (ok && data.success) {
      notify('success', `Certification updated: ${status}`);
      loadAdminData();
    } else {
      notify('error', data.error || 'Review failed.');
    }
  };

  const handleOrderStatusUpdate = async (id: string, status: string) => {
    const { ok, data } = await mpFetch(`/api/admin/marketplace/orders/${id}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status }),
    });
    if (ok && data.success) {
      notify('success', `Order updated to ${status}`);
      loadAdminData();
    } else {
      notify('error', data.error || 'Failed to update order.');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const { ok, data } = await mpFetch('/api/admin/marketplace/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
    if (ok && data.success) {
      setSettings(data.settings);
      notify('success', 'Marketplace settings saved.');
      onRefreshParent();
      loadAdminData();
    } else {
      notify('error', data.error || 'Failed to save settings.');
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCategoryName.trim()) return;
    const { ok, data } = await mpFetch('/api/admin/marketplace/categories', {
      method: 'POST',
      body: JSON.stringify({ name: newCategoryName, description: newCategoryDesc }),
    });
    if (ok && data.success) {
      notify('success', `Category "${data.name}" added.`);
      setNewCategoryName('');
      setNewCategoryDesc('');
      onRefreshParent();
    } else {
      notify('error', data.error || 'Could not create category.');
    }
  };

  if (accessChecking) {
    return (
      <div className="py-16 flex items-center justify-center text-emerald-400 gap-2 text-sm font-mono">
        <Loader2 className="w-5 h-5 animate-spin" /> Checking administrator access...
      </div>
    );
  }

  // First-Run Setup or Admin Passcode Gate
  if (!accessState?.is_admin) {
    return (
      <div className="max-w-md mx-auto py-8">
        <div className="rounded-3xl bg-[#071a10] border border-emerald-700/50 p-6 space-y-5 shadow-2xl">
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center">
            <Lock className="w-6 h-6 text-emerald-400" />
          </div>

          {accessState?.setup_available ? (
            <>
              <div className="space-y-1">
                <h3 className="text-lg font-extrabold text-white">Initialize Marketplace Admin</h3>
                <p className="text-xs text-emerald-200/75 leading-relaxed">
                  No administrator has been configured yet. Create a strong admin passcode (minimum 8 characters) to claim the initial marketplace administrator role. It will be hashed with <span className="font-mono text-emerald-300">scrypt</span> and locked after setup.
                </p>
              </div>
              <form onSubmit={handleAdminSetupOrUnlock} className="space-y-3">
                <input
                  required
                  minLength={8}
                  type="password"
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder="Choose admin passcode (min 8 chars)"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#041009] border border-emerald-800 text-sm text-white outline-none focus:border-emerald-400"
                />
                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs cursor-pointer"
                >
                  {authSubmitting ? 'Securing...' : 'Claim Initial Admin Access'}
                </button>
              </form>
            </>
          ) : accessState?.has_passcode ? (
            <>
              <div className="space-y-1">
                <h3 className="text-lg font-extrabold text-white">Administrator Unlock</h3>
                <p className="text-xs text-emerald-200/75">
                  Enter the server-configured marketplace administrator passcode to manage verifications, listings, certifications, and policies.
                </p>
              </div>
              <form onSubmit={handleAdminSetupOrUnlock} className="space-y-3">
                <input
                  required
                  type="password"
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder="Administrator passcode"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#041009] border border-emerald-800 text-sm text-white outline-none focus:border-emerald-400"
                />
                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs cursor-pointer"
                >
                  {authSubmitting ? 'Verifying...' : 'Unlock Admin Dashboard'}
                </button>
              </form>
            </>
          ) : (
            <div className="space-y-2">
              <h3 className="text-lg font-extrabold text-white">Administrator Access Required</h3>
              <p className="text-xs text-emerald-200/75">
                Only authorized marketplace administrators can access farmer verification, certification approval, and policy controls.
              </p>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Sub-navigation */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 border-b border-emerald-900/50">
        {[
          { id: 'overview', label: 'Overview', icon: ShieldCheck },
          { id: 'farmers', label: `Farmers (${farmers.length})`, icon: Users },
          { id: 'products', label: `Products (${products.length})`, icon: Package },
          { id: 'certifications', label: `Certifications (${certs.length})`, icon: Award },
          { id: 'orders', label: `Orders (${orders.length})`, icon: ShoppingBag },
          { id: 'customers', label: 'Customers', icon: Users },
          { id: 'settings', label: 'Settings', icon: Settings },
          { id: 'audit', label: 'Audit Log', icon: ClipboardList },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id as any)}
              className={`px-3 py-2 rounded-t-xl text-xs font-mono whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer border-b-2 transition-all ${
                tab === item.id
                  ? 'border-emerald-400 text-emerald-300 bg-emerald-500/10 font-bold'
                  : 'border-transparent text-zinc-400 hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* OVERVIEW */}
      {tab === 'overview' && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          {[
            { label: 'Total Users', value: stats?.total_customers ?? 0 },
            { label: 'Registered Farmers', value: stats?.registered_farmers ?? 0 },
            { label: 'Verified Farmers', value: stats?.verified_farmers ?? 0 },
            { label: 'Pending Farm Apps', value: stats?.pending_farm_applications ?? 0 },
            { label: 'Total Products', value: stats?.total_products ?? 0 },
            { label: 'Pending Products', value: stats?.pending_product_reviews ?? 0 },
            { label: 'Pending Certs', value: stats?.pending_certifications ?? 0 },
            { label: 'Expired Certs', value: stats?.expiring_or_expired_certs ?? 0 },
            { label: 'Total Orders', value: stats?.total_orders ?? 0 },
            { label: 'Total Sales', value: formatINR(stats?.total_sales ?? 0) },
          ].map((k) => (
            <div key={k.label} className="rounded-2xl bg-[#071a10] border border-emerald-900/50 p-4">
              <div className="text-[10px] font-mono uppercase tracking-wider text-emerald-400/80">{k.label}</div>
              <div className="text-2xl font-black font-mono text-white mt-1">{k.value}</div>
            </div>
          ))}
        </div>
      )}

      {/* FARMERS QUEUE */}
      {tab === 'farmers' && (
        <div className="space-y-4">
          {farmers.length === 0 ? (
            <div className="rounded-2xl bg-[#071a10] border border-emerald-900/50 p-10 text-center text-xs text-emerald-300/70">No farmer applications submitted yet.</div>
          ) : (
            farmers.map((f) => (
              <div key={f.id} className="rounded-2xl bg-[#071a10] border border-emerald-800/50 p-5 space-y-3 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-base font-bold text-white">{f.farm_name}</span>
                      <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusColorClass(f.verification_status)}`}>
                        {f.verification_status}
                      </span>
                      {f.is_suspended && <span className="px-2 py-0.5 rounded border text-[10px] font-mono bg-red-500/20 text-red-300 border-red-500/40">SUSPENDED</span>}
                    </div>
                    <div className="text-emerald-300/80 mt-0.5">
                      {f.full_name} • {f.email} • {f.mobile_number}
                    </div>
                    <div className="text-emerald-400/70 text-[11px]">
                      {f.farm_address}, {f.district}, {f.state} ({f.pin_code}) • {f.farm_size} {f.farm_size_unit} • {f.farming_methods} • {f.farming_experience_years} yrs exp
                    </div>
                  </div>
                </div>

                {/* Uploaded Documents */}
                <div className="flex flex-wrap gap-2">
                  {(f.documents || []).length === 0 ? (
                    <span className="text-[11px] text-amber-300/80 inline-flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" /> No documents uploaded yet</span>
                  ) : (
                    (f.documents || []).map((d: any) => (
                      <button
                        key={d.id}
                        onClick={() => openProtectedDocument(d.url, d.original_name)}
                        className="px-2.5 py-1.5 rounded-lg bg-[#041009] border border-emerald-800 text-[11px] text-emerald-300 hover:border-emerald-400 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Download className="w-3 h-3" /> {d.document_type}: {d.original_name}
                      </button>
                    ))
                  )}
                </div>

                <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-emerald-900/40">
                  <input
                    placeholder="Admin notes / rejection reason / requested documents..."
                    value={reviewNotesMap[f.id] || ''}
                    onChange={(e) => setReviewNotesMap((prev) => ({ ...prev, [f.id]: e.target.value }))}
                    className="flex-1 px-3 py-2 rounded-lg bg-[#041009] border border-emerald-900 text-xs text-white outline-none"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    <button onClick={() => handleFarmerDecision(f.id, 'APPROVED')} className="px-3 py-1.5 rounded-lg bg-emerald-500 text-black font-bold cursor-pointer inline-flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> Approve</button>
                    <button onClick={() => handleFarmerDecision(f.id, 'REQUEST_DOCS')} className="px-3 py-1.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-200 cursor-pointer">Request Docs</button>
                    <button onClick={() => handleFarmerDecision(f.id, 'REJECTED')} className="px-3 py-1.5 rounded-lg bg-red-950/60 border border-red-800 text-red-200 cursor-pointer inline-flex items-center gap-1"><XCircle className="w-3.5 h-3.5" /> Reject</button>
                    <button onClick={() => handleFarmerDecision(f.id, 'SUSPENDED')} className="px-3 py-1.5 rounded-lg bg-zinc-800 text-zinc-200 cursor-pointer">Suspend</button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* PRODUCTS QUEUE */}
      {tab === 'products' && (
        <div className="space-y-4">
          {products.length === 0 ? (
            <div className="rounded-2xl bg-[#071a10] border border-emerald-900/50 p-10 text-center text-xs text-emerald-300/70">No products submitted yet.</div>
          ) : (
            products.map((p) => (
              <div key={p.id} className="rounded-2xl bg-[#071a10] border border-emerald-800/50 p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-white text-sm">{p.name}</span>
                      <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusColorClass(p.listing_status)}`}>{p.listing_status}</span>
                    </div>
                    <div className="text-emerald-400/80 font-mono text-[11px]">
                      {p.farm_name} • {p.category_name} • {formatINR(p.price_per_unit)}/{p.unit_type} • Stock: {p.available_quantity}
                    </div>
                    <p className="text-emerald-100/75 mt-1">{p.description}</p>
                    {p.certification_claim && (
                      <div className="text-amber-300 text-[11px] mt-1">Claim: {p.certification_claim} (verify separately under Certifications tab)</div>
                    )}
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-emerald-900/40">
                  <input
                    placeholder="Review notes or rejection reason..."
                    value={reviewNotesMap[p.id] || ''}
                    onChange={(e) => setReviewNotesMap((prev) => ({ ...prev, [p.id]: e.target.value }))}
                    className="flex-1 px-3 py-2 rounded-lg bg-[#041009] border border-emerald-900 text-xs text-white outline-none"
                  />
                  <div className="flex gap-1.5">
                    <button onClick={() => handleProductDecision(p.id, 'APPROVED')} className="px-3 py-1.5 rounded-lg bg-emerald-500 text-black font-bold cursor-pointer">Approve</button>
                    <button onClick={() => handleProductDecision(p.id, 'REJECTED')} className="px-3 py-1.5 rounded-lg bg-red-950/60 border border-red-800 text-red-200 cursor-pointer">Reject</button>
                    <button onClick={() => handleProductDecision(p.id, 'ARCHIVED')} className="px-3 py-1.5 rounded-lg bg-zinc-800 text-zinc-200 cursor-pointer">Archive</button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* CERTIFICATIONS QUEUE */}
      {tab === 'certifications' && (
        <div className="space-y-4">
          {certs.length === 0 ? (
            <div className="rounded-2xl bg-[#071a10] border border-emerald-900/50 p-10 text-center text-xs text-emerald-300/70">No certification claims submitted yet.</div>
          ) : (
            certs.map((c) => (
              <div key={c.id} className="rounded-2xl bg-[#071a10] border border-emerald-800/50 p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-white">{c.certification_type}</span>
                      <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusColorClass(c.effective_status || c.verification_status)}`}>
                        {c.effective_status || c.verification_status}
                      </span>
                    </div>
                    <div className="text-emerald-300/80">
                      Product: {c.product_name} • Farm: {c.farm_name} • Authority: {c.issuing_authority}
                    </div>
                    <div className="text-[11px] font-mono text-emerald-500">
                      {c.certification_number ? `Cert #${c.certification_number} • ` : ''}
                      Issue: {formatDateShort(c.issue_date)} • Expiry: {formatDateShort(c.expiry_date)}
                      {c.is_expired && <span className="text-red-400 font-bold ml-2">EXPIRED</span>}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(c.documents || []).map((d: any) => (
                      <button
                        key={d.id}
                        onClick={() => openProtectedDocument(d.url, d.original_name)}
                        className="px-2.5 py-1.5 rounded-lg bg-[#041009] border border-emerald-800 text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <FileText className="w-3 h-3" /> {d.original_name}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row gap-2 pt-2 border-t border-emerald-900/40">
                  <input
                    placeholder="Admin notes or rejection reason..."
                    value={reviewNotesMap[c.id] || ''}
                    onChange={(e) => setReviewNotesMap((prev) => ({ ...prev, [c.id]: e.target.value }))}
                    className="flex-1 px-3 py-2 rounded-lg bg-[#041009] border border-emerald-900 text-xs text-white outline-none"
                  />
                  <div className="flex gap-1.5">
                    <button onClick={() => handleCertDecision(c.id, 'APPROVED')} className="px-3 py-1.5 rounded-lg bg-emerald-500 text-black font-bold cursor-pointer">Approve</button>
                    <button onClick={() => handleCertDecision(c.id, 'REQUEST_DOCS')} className="px-3 py-1.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-amber-200 cursor-pointer">Re-request Docs</button>
                    <button onClick={() => handleCertDecision(c.id, 'REJECTED')} className="px-3 py-1.5 rounded-lg bg-red-950/60 border border-red-800 text-red-200 cursor-pointer">Reject</button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* ORDERS */}
      {tab === 'orders' && (
        <div className="space-y-3">
          {orders.length === 0 ? (
            <div className="rounded-2xl bg-[#071a10] border border-emerald-900/50 p-10 text-center text-xs text-emerald-300/70">No marketplace orders yet.</div>
          ) : (
            orders.map((o) => (
              <div key={o.id} className="rounded-xl bg-[#071a10] border border-emerald-900/50 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-bold text-white">{o.order_number}</span>
                    <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusColorClass(o.order_status)}`}>{o.order_status}</span>
                    <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusColorClass(o.payment_status)}`}>{o.payment_method} • {o.payment_status}</span>
                  </div>
                  <div className="text-emerald-300/80 mt-0.5">
                    {o.customer_name} • {o.village_city}, {o.state} • {formatDateShort(o.created_at)}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-emerald-300 mr-2">{formatINR(o.total_amount)}</span>
                  <select
                    value={o.order_status}
                    onChange={(e) => handleOrderStatusUpdate(o.id, e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg bg-[#041009] border border-emerald-800 text-[11px] font-mono text-emerald-200"
                  >
                    {['PENDING', 'CONFIRMED', 'PROCESSING', 'READY_FOR_DISPATCH', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED'].map((st) => (
                      <option key={st} value={st}>{st}</option>
                    ))}
                  </select>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* CUSTOMERS */}
      {tab === 'customers' && (
        <div className="rounded-2xl bg-[#071a10] border border-emerald-900/50 overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="border-b border-emerald-900/50 text-emerald-400 font-mono text-[10px] uppercase">
              <tr>
                <th className="p-3">Name</th>
                <th className="p-3">Email</th>
                <th className="p-3">Role</th>
                <th className="p-3">Orders</th>
                <th className="p-3 text-right">Total Spent</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-emerald-900/30">
              {customers.map((c) => (
                <tr key={c.id}>
                  <td className="p-3 text-white font-medium">{c.name}</td>
                  <td className="p-3 text-emerald-200/80 font-mono">{c.email}</td>
                  <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[10px]">{c.role}</span></td>
                  <td className="p-3 font-mono text-emerald-100">{c.order_count}</td>
                  <td className="p-3 text-right font-mono text-emerald-300">{formatINR(c.total_spent)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* SETTINGS & CATEGORIES */}
      {tab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form onSubmit={handleSaveSettings} className="rounded-2xl bg-[#071a10] border border-emerald-800/50 p-5 space-y-4 text-xs">
            <h4 className="text-base font-bold text-white">Marketplace Policies & Fees</h4>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-emerald-400 font-mono text-[10px]">Commission Rate (%)</span>
                <input type="number" step="0.1" min="0" max="50" value={settings.commission_rate_pct || ''} onChange={(e) => setSettings({ ...settings, commission_rate_pct: e.target.value })} className="w-full px-3 py-2 rounded-xl bg-[#041009] border border-emerald-900 text-white" />
              </label>
              <label className="space-y-1">
                <span className="text-emerald-400 font-mono text-[10px]">Flat Delivery Fee (₹)</span>
                <input type="number" min="0" value={settings.delivery_fee_flat || ''} onChange={(e) => setSettings({ ...settings, delivery_fee_flat: e.target.value })} className="w-full px-3 py-2 rounded-xl bg-[#041009] border border-emerald-900 text-white" />
              </label>
              <label className="space-y-1 col-span-2">
                <span className="text-emerald-400 font-mono text-[10px]">Free Delivery Threshold (₹)</span>
                <input type="number" min="0" value={settings.free_delivery_threshold || ''} onChange={(e) => setSettings({ ...settings, free_delivery_threshold: e.target.value })} className="w-full px-3 py-2 rounded-xl bg-[#041009] border border-emerald-900 text-white" />
              </label>
            </div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={settings.cod_enabled === 'true'} onChange={(e) => setSettings({ ...settings, cod_enabled: e.target.checked ? 'true' : 'false' })} className="accent-emerald-500" />
              <span className="text-white">Enable Cash on Delivery (COD)</span>
            </label>
            <textarea rows={2} placeholder="Cancellation Policy" value={settings.cancellation_policy || ''} onChange={(e) => setSettings({ ...settings, cancellation_policy: e.target.value })} className="w-full px-3 py-2 rounded-xl bg-[#041009] border border-emerald-900 text-white" />
            <textarea rows={2} placeholder="Delivery Policy" value={settings.delivery_policy || ''} onChange={(e) => setSettings({ ...settings, delivery_policy: e.target.value })} className="w-full px-3 py-2 rounded-xl bg-[#041009] border border-emerald-900 text-white" />
            <button type="submit" className="px-4 py-2.5 rounded-xl bg-emerald-500 text-black font-bold cursor-pointer">Save Settings</button>
          </form>

          <form onSubmit={handleCreateCategory} className="rounded-2xl bg-[#071a10] border border-emerald-800/50 p-5 space-y-4 text-xs h-fit">
            <h4 className="text-base font-bold text-white">Add Marketplace Category</h4>
            <input required placeholder="Category Name" value={newCategoryName} onChange={(e) => setNewCategoryName(e.target.value)} className="w-full px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white" />
            <input placeholder="Short Description" value={newCategoryDesc} onChange={(e) => setNewCategoryDesc(e.target.value)} className="w-full px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white" />
            <button type="submit" className="px-4 py-2.5 rounded-xl bg-emerald-500 text-black font-bold inline-flex items-center gap-1.5 cursor-pointer">
              <Plus className="w-4 h-4" /> Add Category
            </button>
          </form>
        </div>
      )}

      {/* AUDIT LOG */}
      {tab === 'audit' && (
        <div className="space-y-2.5">
          {logs.length === 0 ? (
            <div className="rounded-2xl bg-[#071a10] border border-emerald-900/50 p-10 text-center text-xs text-emerald-300/70">No admin actions recorded yet.</div>
          ) : (
            logs.map((l) => (
              <div key={l.id} className="p-3.5 rounded-xl bg-[#071a10] border border-emerald-900/50 text-xs flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-mono font-bold text-emerald-300">{l.action_type}</span>
                  <span className="text-emerald-200/70"> on {l.target_type} ({l.target_id}) by {l.admin_name}</span>
                  {l.notes && <div className="text-[11px] text-zinc-400 mt-0.5">{l.notes}</div>}
                </div>
                <span className="text-[10px] font-mono text-emerald-500">{formatDateShort(l.created_at)}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
