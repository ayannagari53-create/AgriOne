import React, { useState, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  Upload,
  Plus,
  Package,
  Award,
  Truck,
  FileText,
  Trash2,
  Edit3,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  Image as ImageIcon,
  X,
  Download,
} from 'lucide-react';
import {
  MarketplaceCategory,
  MarketplaceProduct,
  ProductCertification,
  mpFetch,
  formatINR,
  formatDateShort,
  statusColorClass,
  openProtectedDocument,
} from './marketplaceApi';
import { VerificationBadges } from './VerificationBadges';
import { AuthUser } from '../AuthPage';
import { FarmProfileData } from '../FarmerOnboardingModal';

interface FarmerSellerPortalProps {
  categories: MarketplaceCategory[];
  authUser?: AuthUser | null;
  currentFarm?: FarmProfileData | null;
  notify: (type: 'success' | 'error' | 'info', msg: string) => void;
  onRefreshParent: () => void;
}

const DOC_TYPES = [
  { value: 'IDENTITY', label: 'Identity Verification Document' },
  { value: 'LAND_OWNERSHIP', label: 'Land Ownership / Lease Document' },
  { value: 'FARMER_REGISTRATION', label: 'Farmer Registration / Kisan Card' },
  { value: 'FARM_PHOTO', label: 'Farm Photograph (Public)' },
  { value: 'OTHER', label: 'Other Supporting Document' },
];

const UNIT_TYPES = ['kg', 'gram', 'quintal', 'ton', 'litre', 'ml', 'packet', 'bundle', 'dozen', 'bag', 'box', 'piece'];

const CERT_TYPES = [
  'Organic Certification (NPOP / PGS-India)',
  'Natural Farming Claim',
  'Chemical-Free Claim',
  'GAP / Quality Certification',
  'GI Tag / Origin Certification',
  'Other Agricultural Certification',
];

export const FarmerSellerPortal: React.FC<FarmerSellerPortalProps> = ({
  categories,
  authUser,
  currentFarm,
  notify,
  onRefreshParent,
}) => {
  const [subTab, setSubTab] = useState<'overview' | 'products' | 'certifications' | 'orders' | 'profile'>('overview');
  const [loading, setLoading] = useState(true);
  const [farmer, setFarmer] = useState<any | null>(null);
  const [documents, setDocuments] = useState<any[]>([]);
  const [stats, setStats] = useState<any | null>(null);
  const [products, setProducts] = useState<MarketplaceProduct[]>([]);
  const [certs, setCerts] = useState<ProductCertification[]>([]);
  const [sellerOrders, setSellerOrders] = useState<any[]>([]);

  // Registration Form
  const [regForm, setRegForm] = useState({
    full_name: authUser?.name || '',
    email: authUser?.email || '',
    mobile_number: '',
    farm_name: currentFarm?.name || '',
    farm_address: currentFarm?.location_name || '',
    state: currentFarm?.state || '',
    district: currentFarm?.district || '',
    village: currentFarm?.village || '',
    pin_code: '',
    latitude: currentFarm?.latitude ? String(currentFarm.latitude) : '',
    longitude: currentFarm?.longitude ? String(currentFarm.longitude) : '',
    farm_size: currentFarm?.acreage ? String(currentFarm.acreage) : '',
    farm_size_unit: 'acres',
    primary_activities: currentFarm?.primary_crop || '',
    farming_experience_years: '5',
    farming_methods: 'Conventional',
    farm_description: '',
  });
  const [regSaving, setRegSaving] = useState(false);

  // Document Upload
  const [docType, setDocType] = useState('IDENTITY');
  const [docUploading, setDocUploading] = useState(false);

  // Product Form Modal
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<MarketplaceProduct | null>(null);
  const [productForm, setProductForm] = useState({
    category_id: categories[0]?.id || '',
    name: '',
    description: '',
    price_per_unit: '',
    unit_type: 'kg',
    available_quantity: '',
    min_order_quantity: '1',
    harvest_date: '',
    expected_availability: '',
    farm_location: '',
    farming_method: 'Conventional',
    storage_info: '',
    delivery_availability: 'Regional Delivery Available',
    certification_claim: '',
    save_as_draft: false,
  });
  const [productSaving, setProductSaving] = useState(false);
  const [imageUploadingFor, setImageUploadingFor] = useState<string | null>(null);

  // Certification Modal
  const [certForm, setCertForm] = useState({
    product_id: '',
    certification_type: CERT_TYPES[0],
    certification_number: '',
    issuing_authority: '',
    issue_date: '',
    expiry_date: '',
  });
  const [certFile, setCertFile] = useState<File | null>(null);
  const [certSaving, setCertSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    const [profRes, dashRes, prodRes, certRes, ordRes] = await Promise.all([
      mpFetch('/api/marketplace/farmers/profile'),
      mpFetch('/api/marketplace/seller/dashboard'),
      mpFetch('/api/marketplace/seller/products'),
      mpFetch('/api/marketplace/certifications'),
      mpFetch('/api/marketplace/seller/orders'),
    ]);

    if (profRes.ok && profRes.data.success) {
      setFarmer(profRes.data.farmer);
      setDocuments(profRes.data.documents || []);
      if (profRes.data.farmer) {
        const f = profRes.data.farmer;
        setRegForm({
          full_name: f.full_name || '',
          email: f.email || '',
          mobile_number: f.mobile_number || '',
          farm_name: f.farm_name || '',
          farm_address: f.farm_address || '',
          state: f.state || '',
          district: f.district || '',
          village: f.village || '',
          pin_code: f.pin_code || '',
          latitude: f.latitude !== null && f.latitude !== undefined ? String(f.latitude) : '',
          longitude: f.longitude !== null && f.longitude !== undefined ? String(f.longitude) : '',
          farm_size: String(f.farm_size || ''),
          farm_size_unit: f.farm_size_unit || 'acres',
          primary_activities: f.primary_activities || '',
          farming_experience_years: String(f.farming_experience_years || 0),
          farming_methods: f.farming_methods || 'Conventional',
          farm_description: f.farm_description || '',
        });
      }
    }
    if (dashRes.ok && dashRes.data.success) setStats(dashRes.data.stats);
    if (prodRes.ok && prodRes.data.success) {
      setProducts(prodRes.data.products || []);
      if (!certForm.product_id && prodRes.data.products?.[0]?.id) {
        setCertForm((prev) => ({ ...prev, product_id: prodRes.data.products[0].id }));
      }
    }
    if (certRes.ok && certRes.data.success) setCerts(certRes.data.certifications || []);
    if (ordRes.ok && ordRes.data.success) setSellerOrders(ordRes.data.seller_orders || []);
    setLoading(false);
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegSaving(true);
    const { ok, data } = await mpFetch('/api/marketplace/farmers/register', {
      method: 'POST',
      body: JSON.stringify(regForm),
    });
    setRegSaving(false);
    if (ok && data.success) {
      notify('success', data.message || 'Farmer registration saved.');
      loadAll();
      onRefreshParent();
    } else {
      notify('error', data.error || 'Could not submit farmer registration.');
    }
  };

  const handleDocumentUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setDocUploading(true);
    const fd = new FormData();
    fd.append('document_type', docType);
    fd.append('file', file);
    const { ok, data } = await mpFetch('/api/marketplace/farmers/documents', {
      method: 'POST',
      body: fd,
    });
    setDocUploading(false);
    e.target.value = '';
    if (ok && data.success) {
      notify('success', 'Verification document uploaded securely.');
      loadAll();
    } else {
      notify('error', data.error || 'Upload failed.');
    }
  };

  const handleDeleteDoc = async (docId: string) => {
    const { ok } = await mpFetch(`/api/marketplace/farmers/documents/${docId}`, { method: 'DELETE' });
    if (ok) {
      notify('success', 'Document removed.');
      loadAll();
    }
  };

  const openCreateProduct = () => {
    setEditingProduct(null);
    setProductForm({
      category_id: categories[0]?.id || '',
      name: '',
      description: '',
      price_per_unit: '',
      unit_type: 'kg',
      available_quantity: '',
      min_order_quantity: '1',
      harvest_date: '',
      expected_availability: '',
      farm_location: farmer ? `${farmer.district}, ${farmer.state}` : '',
      farming_method: farmer?.farming_methods || 'Conventional',
      storage_info: '',
      delivery_availability: 'Regional Delivery Available',
      certification_claim: '',
      save_as_draft: false,
    });
    setProductModalOpen(true);
  };

  const openEditProduct = (p: MarketplaceProduct) => {
    setEditingProduct(p);
    setProductForm({
      category_id: p.category_id,
      name: p.name,
      description: p.description,
      price_per_unit: String(p.price_per_unit),
      unit_type: p.unit_type,
      available_quantity: String(p.available_quantity),
      min_order_quantity: String(p.min_order_quantity),
      harvest_date: p.harvest_date || '',
      expected_availability: p.expected_availability || '',
      farm_location: p.farm_location,
      farming_method: p.farming_method,
      storage_info: p.storage_info || '',
      delivery_availability: p.delivery_availability,
      certification_claim: p.certification_claim || '',
      save_as_draft: p.listing_status === 'DRAFT',
    });
    setProductModalOpen(true);
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setProductSaving(true);
    const url = editingProduct
      ? `/api/marketplace/products/${editingProduct.id}`
      : '/api/marketplace/products';
    const method = editingProduct ? 'PUT' : 'POST';
    const payload = editingProduct
      ? { ...productForm, listing_status: productForm.save_as_draft ? undefined : editingProduct.listing_status === 'DRAFT' || editingProduct.listing_status === 'REJECTED' ? 'PENDING_REVIEW' : editingProduct.listing_status }
      : productForm;
    const { ok, data } = await mpFetch(url, { method, body: JSON.stringify(payload) });
    setProductSaving(false);
    if (ok && data.success) {
      notify('success', data.message || 'Product saved.');
      setProductModalOpen(false);
      loadAll();
    } else {
      notify('error', data.error || 'Could not save product.');
    }
  };

  const handleDeleteProduct = async (id: string) => {
    const { ok, data } = await mpFetch(`/api/marketplace/products/${id}`, { method: 'DELETE' });
    if (ok && data.success) {
      notify('success', data.message || 'Product removed.');
      loadAll();
    } else {
      notify('error', data.error || 'Failed to delete product.');
    }
  };

  const handleUploadProductImages = async (productId: string, files: FileList | null) => {
    if (!files || !files.length) return;
    setImageUploadingFor(productId);
    const fd = new FormData();
    Array.from(files).slice(0, 6).forEach((f) => fd.append('images', f));
    const { ok, data } = await mpFetch(`/api/marketplace/products/${productId}/images`, {
      method: 'POST',
      body: fd,
    });
    setImageUploadingFor(null);
    if (ok && data.success) {
      notify('success', `Uploaded ${data.images.length} product image(s).`);
      loadAll();
    } else {
      notify('error', data.error || 'Image upload failed.');
    }
  };

  const handleSubmitCertification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!certForm.product_id) {
      notify('error', 'Please select a product first.');
      return;
    }
    setCertSaving(true);
    const fd = new FormData();
    Object.entries(certForm).forEach(([k, v]) => fd.append(k, v));
    if (certFile) fd.append('document', certFile);
    const { ok, data } = await mpFetch('/api/marketplace/certifications', {
      method: 'POST',
      body: fd,
    });
    setCertSaving(false);
    if (ok && data.success) {
      notify('success', data.message || 'Certification submitted for admin review.');
      setCertForm((prev) => ({ ...prev, certification_number: '', issuing_authority: '', issue_date: '', expiry_date: '' }));
      setCertFile(null);
      loadAll();
    } else {
      notify('error', data.error || 'Failed to submit certification.');
    }
  };

  const handleSellerOrderStatus = async (sellerOrderId: string, status: string) => {
    const { ok, data } = await mpFetch(`/api/marketplace/seller/orders/${sellerOrderId}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status }),
    });
    if (ok && data.success) {
      notify('success', `Order updated to ${status.replace(/_/g, ' ')}.`);
      loadAll();
    } else {
      notify('error', data.error || 'Status update failed.');
    }
  };

  if (loading) {
    return (
      <div className="py-16 flex items-center justify-center text-emerald-400 gap-2 text-sm font-mono">
        <Loader2 className="w-5 h-5 animate-spin" /> Loading Farmer Seller Portal...
      </div>
    );
  }

  const isVerifiedSeller = farmer?.verification_status === 'APPROVED' && !farmer?.is_suspended;

  // Render Registration Form directly if not yet registered
  const renderRegistrationForm = (title: string) => (
    <form onSubmit={handleRegisterSubmit} className="rounded-2xl bg-[#071a10] border border-emerald-800/50 p-6 space-y-5">
      <div>
        <h3 className="text-lg font-bold text-white">{title}</h3>
        <p className="text-xs text-emerald-200/70 mt-1">
          All farmer applications start in <span className="font-mono text-amber-300">PENDING</span> status and are manually verified by an administrator before seller publishing unlocks.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 text-xs">
        <input required placeholder="Full Name *" value={regForm.full_name} onChange={(e) => setRegForm({ ...regForm, full_name: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
        <input required type="email" placeholder="Email Address *" value={regForm.email} onChange={(e) => setRegForm({ ...regForm, email: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
        <input required placeholder="Mobile Number *" value={regForm.mobile_number} onChange={(e) => setRegForm({ ...regForm, mobile_number: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
        <input required placeholder="Farm Name *" value={regForm.farm_name} onChange={(e) => setRegForm({ ...regForm, farm_name: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
        <input required placeholder="State *" value={regForm.state} onChange={(e) => setRegForm({ ...regForm, state: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
        <input required placeholder="District *" value={regForm.district} onChange={(e) => setRegForm({ ...regForm, district: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
        <input placeholder="Village" value={regForm.village} onChange={(e) => setRegForm({ ...regForm, village: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
        <input required placeholder="PIN Code *" value={regForm.pin_code} onChange={(e) => setRegForm({ ...regForm, pin_code: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
        <div className="flex gap-2">
          <input required type="number" step="0.01" min="0.01" placeholder="Farm Size *" value={regForm.farm_size} onChange={(e) => setRegForm({ ...regForm, farm_size: e.target.value })} className="w-2/3 px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
          <select value={regForm.farm_size_unit} onChange={(e) => setRegForm({ ...regForm, farm_size_unit: e.target.value })} className="w-1/3 px-2 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-emerald-200 outline-none">
            <option value="acres">Acres</option>
            <option value="hectares">Hectares</option>
            <option value="bigha">Bigha</option>
            <option value="guntha">Guntha</option>
          </select>
        </div>
        <input placeholder="GPS Latitude" value={regForm.latitude} onChange={(e) => setRegForm({ ...regForm, latitude: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
        <input placeholder="GPS Longitude" value={regForm.longitude} onChange={(e) => setRegForm({ ...regForm, longitude: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
        <input type="number" min="0" placeholder="Experience (Years)" value={regForm.farming_experience_years} onChange={(e) => setRegForm({ ...regForm, farming_experience_years: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
        <input required placeholder="Primary Agricultural Activities *" value={regForm.primary_activities} onChange={(e) => setRegForm({ ...regForm, primary_activities: e.target.value })} className="sm:col-span-2 px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
        <select value={regForm.farming_methods} onChange={(e) => setRegForm({ ...regForm, farming_methods: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-emerald-200 outline-none">
          <option value="Conventional">Conventional</option>
          <option value="Organic">Organic</option>
          <option value="Natural Farming">Natural Farming</option>
          <option value="Regenerative">Regenerative</option>
          <option value="Hydroponic">Hydroponic</option>
          <option value="Mixed">Mixed</option>
        </select>
        <input required placeholder="Full Farm Address *" value={regForm.farm_address} onChange={(e) => setRegForm({ ...regForm, farm_address: e.target.value })} className="sm:col-span-2 lg:col-span-3 px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
        <textarea rows={3} placeholder="Farm Description (crops grown, irrigation practices, heritage...)" value={regForm.farm_description} onChange={(e) => setRegForm({ ...regForm, farm_description: e.target.value })} className="sm:col-span-2 lg:col-span-3 px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
      </div>

      <button
        type="submit"
        disabled={regSaving}
        className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs inline-flex items-center gap-2 cursor-pointer"
      >
        {regSaving && <Loader2 className="w-4 h-4 animate-spin" />}
        <span>{farmer ? 'Update / Resubmit Application' : 'Submit Farmer Registration'}</span>
      </button>
    </form>
  );

  if (!farmer) {
    return (
      <div className="space-y-6">
        {renderRegistrationForm('Register as a Verified Farm Seller')}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Farmer Verification Status Banner */}
      <div className="rounded-2xl bg-[#071a10] border border-emerald-800/60 p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h3 className="text-lg font-extrabold text-white">{farmer.farm_name}</h3>
            {isVerifiedSeller ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[11px] font-mono font-bold">
                <ShieldCheck className="w-3.5 h-3.5" /> VERIFIED FARMER
              </span>
            ) : (
              <span className={`px-2.5 py-0.5 rounded-md border text-[11px] font-mono font-bold ${statusColorClass(farmer.verification_status)}`}>
                {farmer.verification_status.replace(/_/g, ' ')}
              </span>
            )}
          </div>
          <p className="text-xs text-emerald-300/75">
            {farmer.full_name} • {farmer.district}, {farmer.state} • {farmer.farm_size} {farmer.farm_size_unit}
          </p>
          {farmer.rejection_reason && (
            <div className="text-xs text-red-300 mt-1 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5" /> Rejection Reason: {farmer.rejection_reason}
            </div>
          )}
          {farmer.additional_docs_requested && (
            <div className="text-xs text-amber-300 mt-1 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" /> Additional Documents Requested: {farmer.additional_docs_requested}
            </div>
          )}
        </div>

        {/* Sub Navigation */}
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'overview', label: 'Overview' },
            { id: 'products', label: `Products (${products.length})` },
            { id: 'certifications', label: `Certifications (${certs.length})` },
            { id: 'orders', label: `Orders (${sellerOrders.length})` },
            { id: 'profile', label: 'Docs & Profile' },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setSubTab(t.id as any)}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono cursor-pointer transition-all ${
                subTab === t.id
                  ? 'bg-emerald-500 text-black font-bold'
                  : 'bg-[#041009] text-emerald-300 border border-emerald-900 hover:border-emerald-600'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* OVERVIEW */}
      {subTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { label: 'Total Products', value: stats?.total_products ?? 0 },
              { label: 'Active Products', value: stats?.active_products ?? 0 },
              { label: 'Pending Review', value: stats?.pending_products ?? 0 },
              { label: 'Available Inventory', value: `${stats?.available_inventory ?? 0} units` },
              { label: 'Total Orders', value: stats?.total_orders ?? 0 },
              { label: 'Pending Orders', value: stats?.pending_orders ?? 0 },
              { label: 'Completed Orders', value: stats?.completed_orders ?? 0 },
              { label: 'Net Revenue', value: formatINR(stats?.total_revenue ?? 0) },
            ].map((kpi) => (
              <div key={kpi.label} className="rounded-2xl bg-[#071a10] border border-emerald-900/50 p-4">
                <div className="text-[10px] font-mono uppercase tracking-wider text-emerald-400/80">{kpi.label}</div>
                <div className="text-2xl font-black font-mono text-white mt-1">{kpi.value}</div>
              </div>
            ))}
          </div>

          {!isVerifiedSeller && (
            <div className="rounded-2xl bg-amber-950/30 border border-amber-700/50 p-5 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-100 space-y-1">
                <div className="font-bold">Verification Required Before Publishing Products</div>
                <p>Your farm is currently <span className="font-mono font-bold">{farmer.verification_status}</span>. Upload your identity, land ownership, or registration documents in <button onClick={() => setSubTab('profile')} className="underline text-amber-300 cursor-pointer">Docs & Profile</button> and wait for admin approval.</p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* PRODUCTS */}
      {subTab === 'products' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="text-base font-bold text-white">Your Product Listings</h4>
            <button
              disabled={!isVerifiedSeller}
              onClick={openCreateProduct}
              className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-black font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Add Product
            </button>
          </div>

          {products.length === 0 ? (
            <div className="rounded-2xl bg-[#071a10] border border-emerald-900/50 p-10 text-center text-xs text-emerald-300/70">
              {isVerifiedSeller ? 'No products created yet. Click "Add Product" to submit your first listing for review.' : 'Complete admin verification to start adding products.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {products.map((p) => (
                <div key={p.id} className="rounded-2xl bg-[#071a10] border border-emerald-800/50 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h5 className="font-bold text-white">{p.name}</h5>
                        <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusColorClass(p.listing_status)}`}>
                          {p.listing_status.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <div className="text-[11px] text-emerald-400/80 font-mono mt-0.5">
                        {formatINR(p.price_per_unit)}/{p.unit_type} • Stock: {p.available_quantity} {p.unit_type} • Views: {p.view_count} • Orders: {p.order_count}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button onClick={() => openEditProduct(p)} className="p-1.5 rounded-lg bg-[#041009] border border-emerald-800 text-emerald-300 hover:text-white cursor-pointer" title="Edit">
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button onClick={() => handleDeleteProduct(p.id)} className="p-1.5 rounded-lg bg-red-950/40 border border-red-900 text-red-300 hover:text-red-100 cursor-pointer" title="Delete / Archive">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <VerificationBadges
                    compact
                    isVerifiedFarm={p.is_verified_farm}
                    isAdminReviewedProduct={p.is_admin_reviewed_product}
                    hasVerifiedCertification={p.has_verified_certification}
                    certificationClaim={p.certification_claim}
                  />

                  {p.rejection_reason && (
                    <div className="text-[11px] text-red-300 bg-red-950/30 border border-red-900/50 rounded-lg p-2">
                      Admin Feedback: {p.rejection_reason}
                    </div>
                  )}

                  {/* Product Images */}
                  <div className="flex items-center gap-2 flex-wrap pt-2 border-t border-emerald-900/40">
                    {p.images.map((img) => (
                      <img key={img.id} src={img.url} alt="" className="w-12 h-12 rounded-lg object-cover border border-emerald-900" />
                    ))}
                    <label className="px-2.5 py-2 rounded-lg bg-[#041009] border border-dashed border-emerald-700 text-[10px] font-mono text-emerald-300 hover:border-emerald-400 cursor-pointer inline-flex items-center gap-1">
                      {imageUploadingFor === p.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <ImageIcon className="w-3 h-3" />}
                      <span>Upload Photos</span>
                      <input type="file" multiple accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => handleUploadProductImages(p.id, e.target.files)} />
                    </label>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* CERTIFICATIONS */}
      {subTab === 'certifications' && (
        <div className="space-y-6">
          <form onSubmit={handleSubmitCertification} className="rounded-2xl bg-[#071a10] border border-emerald-800/50 p-5 space-y-4">
            <div>
              <h4 className="text-base font-bold text-white">Submit Product Certification Claim</h4>
              <p className="text-xs text-emerald-300/70">Unverified products are never represented as organic or certified until documents are approved by an admin.</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
              <select required value={certForm.product_id} onChange={(e) => setCertForm({ ...certForm, product_id: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-emerald-100 outline-none">
                <option value="">Select Product *</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
              <select value={certForm.certification_type} onChange={(e) => setCertForm({ ...certForm, certification_type: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-emerald-100 outline-none">
                {CERT_TYPES.map((ct) => <option key={ct} value={ct}>{ct}</option>)}
              </select>
              <input placeholder="Certification Number" value={certForm.certification_number} onChange={(e) => setCertForm({ ...certForm, certification_number: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input required placeholder="Issuing Authority *" value={certForm.issuing_authority} onChange={(e) => setCertForm({ ...certForm, issuing_authority: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input type="date" value={certForm.issue_date} onChange={(e) => setCertForm({ ...certForm, issue_date: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-emerald-200 outline-none" />
              <input type="date" value={certForm.expiry_date} onChange={(e) => setCertForm({ ...certForm, expiry_date: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-emerald-200 outline-none" />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="px-3 py-2 rounded-xl bg-[#041009] border border-emerald-800 text-xs text-emerald-300 cursor-pointer inline-flex items-center gap-2">
                <Upload className="w-3.5 h-3.5" />
                <span>{certFile ? certFile.name : 'Attach Certificate (PDF/JPG/PNG/WebP)'}</span>
                <input type="file" accept=".pdf,image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => setCertFile(e.target.files?.[0] || null)} />
              </label>
              <button type="submit" disabled={certSaving || products.length === 0} className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-black font-bold text-xs cursor-pointer">
                {certSaving ? 'Submitting...' : 'Submit for Verification'}
              </button>
            </div>
          </form>

          <div className="space-y-3">
            {certs.map((c) => (
              <div key={c.id} className="rounded-xl bg-[#071a10] border border-emerald-900/50 p-4 flex flex-wrap items-start justify-between gap-3 text-xs">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Award className="w-4 h-4 text-emerald-400" />
                    <span className="font-bold text-white">{c.certification_type}</span>
                    <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusColorClass(c.effective_status || c.verification_status)}`}>
                      {c.effective_status || c.verification_status}
                    </span>
                  </div>
                  <div className="text-emerald-300/80">Product: {c.product_name} • Authority: {c.issuing_authority}</div>
                  <div className="text-[11px] font-mono text-emerald-500">
                    {c.certification_number ? `#${c.certification_number} • ` : ''}
                    Valid: {formatDateShort(c.issue_date)} → {formatDateShort(c.expiry_date)}
                  </div>
                  {c.rejection_reason && <div className="text-red-300">Reason: {c.rejection_reason}</div>}
                  {c.admin_review_notes && <div className="text-emerald-200/80">Notes: {c.admin_review_notes}</div>}
                </div>
                <div className="flex flex-col gap-1.5">
                  {(c.documents || []).map((d) => (
                    <button
                      key={d.id}
                      onClick={() => openProtectedDocument(d.url, d.original_name)}
                      className="px-2.5 py-1 rounded bg-[#041009] border border-emerald-800 text-[11px] text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3 h-3" /> {d.original_name}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* INCOMING SELLER ORDERS */}
      {subTab === 'orders' && (
        <div className="space-y-4">
          {sellerOrders.length === 0 ? (
            <div className="rounded-2xl bg-[#071a10] border border-emerald-900/50 p-10 text-center text-xs text-emerald-300/70">
              No incoming customer orders yet.
            </div>
          ) : (
            sellerOrders.map((so) => (
              <div key={so.id} className="rounded-2xl bg-[#071a10] border border-emerald-800/50 p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-900/40 pb-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-white">{so.seller_order_number}</span>
                      <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusColorClass(so.status)}`}>{so.status}</span>
                      <span className="text-[10px] font-mono text-emerald-400">{so.payment_method} ({so.payment_status})</span>
                    </div>
                    <div className="text-[11px] text-emerald-300/80 mt-0.5">
                      {so.customer_name} • {so.mobile_number} • {so.delivery_address}, {so.village_city}, {so.district}, {so.state} - {so.pin_code}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[10px] text-emerald-500 font-mono">Seller Payout</div>
                    <div className="text-base font-black font-mono text-emerald-300">{formatINR(so.seller_payout_amount)}</div>
                  </div>
                </div>
                <div className="space-y-1">
                  {(so.items || []).map((it: any) => (
                    <div key={it.id} className="flex justify-between">
                      <span className="text-emerald-100">{it.product_name} × {it.quantity} {it.unit_type}</span>
                      <span className="font-mono text-emerald-300">{formatINR(it.line_total)}</span>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2 pt-2 border-t border-emerald-900/40">
                  {so.status === 'PENDING' && (
                    <>
                      <button onClick={() => handleSellerOrderStatus(so.id, 'CONFIRMED')} className="px-3 py-1.5 rounded-lg bg-emerald-500 text-black font-bold cursor-pointer">Accept Order</button>
                      <button onClick={() => handleSellerOrderStatus(so.id, 'CANCELLED')} className="px-3 py-1.5 rounded-lg bg-red-950/60 border border-red-800 text-red-200 cursor-pointer">Reject</button>
                    </>
                  )}
                  {so.status === 'CONFIRMED' && (
                    <button onClick={() => handleSellerOrderStatus(so.id, 'PROCESSING')} className="px-3 py-1.5 rounded-lg bg-emerald-500 text-black font-bold cursor-pointer">Start Preparing</button>
                  )}
                  {so.status === 'PROCESSING' && (
                    <button onClick={() => handleSellerOrderStatus(so.id, 'READY_FOR_DISPATCH')} className="px-3 py-1.5 rounded-lg bg-emerald-500 text-black font-bold cursor-pointer">Mark Ready for Dispatch</button>
                  )}
                  {so.status === 'READY_FOR_DISPATCH' && (
                    <button onClick={() => handleSellerOrderStatus(so.id, 'SHIPPED')} className="px-3 py-1.5 rounded-lg bg-emerald-500 text-black font-bold cursor-pointer inline-flex items-center gap-1"><Truck className="w-3.5 h-3.5" /> Mark Shipped</button>
                  )}
                  {so.status === 'SHIPPED' && (
                    <button onClick={() => handleSellerOrderStatus(so.id, 'DELIVERED')} className="px-3 py-1.5 rounded-lg bg-emerald-500 text-black font-bold cursor-pointer inline-flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> Mark Delivered</button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* DOCS & PROFILE */}
      {subTab === 'profile' && (
        <div className="space-y-6">
          <div className="rounded-2xl bg-[#071a10] border border-emerald-800/50 p-5 space-y-4">
            <h4 className="text-base font-bold text-white">Verification Documents & Farm Photos</h4>
            <div className="flex flex-wrap items-center gap-3">
              <select value={docType} onChange={(e) => setDocType(e.target.value)} className="px-3 py-2 rounded-xl bg-[#041009] border border-emerald-900 text-xs text-emerald-200 outline-none">
                {DOC_TYPES.map((dt) => <option key={dt.value} value={dt.value}>{dt.label}</option>)}
              </select>
              <label className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs inline-flex items-center gap-2 cursor-pointer">
                {docUploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                <span>Upload Document</span>
                <input type="file" accept=".pdf,image/jpeg,image/png,image/webp" className="hidden" onChange={handleDocumentUpload} />
              </label>
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {documents.map((d) => (
                <div key={d.id} className="p-3 rounded-xl bg-[#041009] border border-emerald-900/50 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-mono text-[10px] text-emerald-400">{d.document_type}</div>
                    <div className="text-white truncate">{d.original_name}</div>
                    <div className="text-[10px] text-emerald-500/70">{Math.round((d.size_bytes || 0) / 1024)} KB</div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => openProtectedDocument(d.url, d.original_name)}
                      className="p-1.5 rounded bg-emerald-950/60 text-emerald-300 cursor-pointer"
                      title="Download / View"
                    >
                      <FileText className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handleDeleteDoc(d.id)}
                      className="p-1.5 rounded bg-red-950/50 text-red-300 cursor-pointer"
                      title="Delete"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
          {renderRegistrationForm('Update Farm Registration Details')}
        </div>
      )}

      {/* Product Create/Edit Modal */}
      {productModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleSaveProduct} className="bg-[#06180d] border border-emerald-700/60 rounded-3xl max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-emerald-900/50 pb-3">
              <h3 className="text-lg font-bold text-white">{editingProduct ? 'Edit Product' : 'Add New Product'}</h3>
              <button type="button" onClick={() => setProductModalOpen(false)} className="text-emerald-400 hover:text-white cursor-pointer"><X className="w-5 h-5" /></button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <select required value={productForm.category_id} onChange={(e) => setProductForm({ ...productForm, category_id: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-emerald-100 outline-none">
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <input required placeholder="Product Name *" value={productForm.name} onChange={(e) => setProductForm({ ...productForm, name: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <textarea required rows={3} placeholder="Product Description *" value={productForm.description} onChange={(e) => setProductForm({ ...productForm, description: e.target.value })} className="sm:col-span-2 px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input required type="number" step="0.01" min="0.01" placeholder="Price per Unit (₹) *" value={productForm.price_per_unit} onChange={(e) => setProductForm({ ...productForm, price_per_unit: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <select value={productForm.unit_type} onChange={(e) => setProductForm({ ...productForm, unit_type: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-emerald-100 outline-none">
                {UNIT_TYPES.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
              <input required type="number" step="0.01" min="0" placeholder="Available Quantity *" value={productForm.available_quantity} onChange={(e) => setProductForm({ ...productForm, available_quantity: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input required type="number" step="0.01" min="0.01" placeholder="Minimum Order Qty" value={productForm.min_order_quantity} onChange={(e) => setProductForm({ ...productForm, min_order_quantity: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input type="date" placeholder="Harvest Date" value={productForm.harvest_date} onChange={(e) => setProductForm({ ...productForm, harvest_date: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-emerald-200 outline-none" />
              <input placeholder="Expected Availability" value={productForm.expected_availability} onChange={(e) => setProductForm({ ...productForm, expected_availability: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input placeholder="Farm Location" value={productForm.farm_location} onChange={(e) => setProductForm({ ...productForm, farm_location: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input placeholder="Farming Method" value={productForm.farming_method} onChange={(e) => setProductForm({ ...productForm, farming_method: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input placeholder="Storage Information" value={productForm.storage_info} onChange={(e) => setProductForm({ ...productForm, storage_info: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input placeholder="Delivery Availability" value={productForm.delivery_availability} onChange={(e) => setProductForm({ ...productForm, delivery_availability: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input placeholder="Certification Claim (optional, requires separate verification)" value={productForm.certification_claim} onChange={(e) => setProductForm({ ...productForm, certification_claim: e.target.value })} className="sm:col-span-2 px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
            </div>
            {!editingProduct && (
              <label className="flex items-center gap-2 text-xs text-emerald-200 cursor-pointer">
                <input type="checkbox" checked={productForm.save_as_draft} onChange={(e) => setProductForm({ ...productForm, save_as_draft: e.target.checked })} className="accent-emerald-500" />
                Save as draft instead of submitting for admin review
              </label>
            )}
            <button type="submit" disabled={productSaving} className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs cursor-pointer">
              {productSaving ? 'Saving...' : editingProduct ? 'Save Changes' : productForm.save_as_draft ? 'Save Draft' : 'Submit for Admin Review'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
