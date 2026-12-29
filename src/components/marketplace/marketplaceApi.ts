export interface MarketplaceCategory {
  id: string;
  slug: string;
  name: string;
  description?: string;
  icon_name?: string;
  product_count?: number;
}

export interface MarketplaceConfig {
  db_engine: 'postgres' | 'sqlite';
  settings: {
    commission_rate_pct: number;
    delivery_fee_flat: number;
    free_delivery_threshold: number;
    cod_enabled: boolean;
    cancellation_policy: string;
    delivery_policy: string;
    marketplace_notice: string;
  };
  payments: {
    razorpay_enabled: boolean;
    razorpay_key_id: string | null;
    cod_enabled: boolean;
  };
  admin_setup_required: boolean;
}

export interface ProductCertification {
  id: string;
  product_id: string;
  certification_type: string;
  certification_number?: string;
  issuing_authority: string;
  issue_date?: string;
  expiry_date?: string;
  verification_status: string;
  effective_status?: string;
  is_verified?: boolean;
  is_expired?: boolean;
  admin_review_notes?: string;
  rejection_reason?: string;
  docs_re_requested?: boolean;
  product_name?: string;
  farm_name?: string;
  farmer_name?: string;
  documents?: Array<{
    id: string;
    original_name: string;
    mime_type: string;
    size_bytes: number;
    url: string;
  }>;
}

export interface MarketplaceProduct {
  id: string;
  farmer_id: string;
  category_id: string;
  category_name: string;
  category_slug?: string;
  name: string;
  description: string;
  price_per_unit: number;
  unit_type: string;
  available_quantity: number;
  min_order_quantity: number;
  harvest_date?: string;
  expected_availability?: string;
  farm_location: string;
  farm_name: string;
  farmer_name: string;
  farm_state?: string;
  farm_district?: string;
  farming_method: string;
  storage_info?: string;
  delivery_availability: string;
  certification_claim?: string;
  listing_status: string;
  review_notes?: string;
  rejection_reason?: string;
  view_count: number;
  order_count: number;
  images: Array<{ id: string; url: string; original_name: string; is_primary: boolean }>;
  certifications: ProductCertification[];
  verified_certifications: ProductCertification[];
  is_verified_farm: boolean;
  is_admin_reviewed_product: boolean;
  has_verified_certification: boolean;
  avg_rating: number;
  review_count: number;
  reviews?: Array<{ id: string; rating: number; comment: string; created_at: string; reviewer_name: string }>;
  created_at: string;
}

export interface MarketplaceNotification {
  id: string;
  type: string;
  title: string;
  message: string;
  entity_type?: string;
  entity_id?: string;
  is_read: boolean;
  created_at: string;
}

export interface CartResponse {
  cart_id: string;
  items: Array<{
    id: string;
    product_id: string;
    quantity: number;
    name: string;
    price_per_unit: number;
    unit_type: string;
    available_quantity: number;
    min_order_quantity: number;
    line_total: number;
    is_available: boolean;
    farm_name: string;
    farm_location: string;
    image_url: string | null;
  }>;
  summary: {
    subtotal: number;
    delivery_fee: number;
    free_delivery_threshold: number;
    commission_rate_pct: number;
    total: number;
    item_count: number;
    has_unavailable: boolean;
  };
}

export function getAuthHeaders(isJson = true): Record<string, string> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('agrione_token') || '' : '';
  return {
    ...(isJson ? { 'Content-Type': 'application/json' } : {}),
    'X-Requested-With': 'AgriOne-Web',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export async function mpFetch<T = any>(
  url: string,
  options: RequestInit = {}
): Promise<{ ok: boolean; status: number; data: T }> {
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers: Record<string, string> = {
    ...getAuthHeaders(!isFormData),
    ...((options.headers as Record<string, string>) || {}),
  };
  const res = await fetch(url, {
    credentials: 'include',
    ...options,
    headers,
  });
  let data: any = {};
  try {
    data = await res.json();
  } catch {
    data = { success: false, error: `HTTP ${res.status}` };
  }
  return { ok: res.ok, status: res.status, data };
}

export function formatINR(amount: number | string | null | undefined): string {
  const num = Number(amount || 0);
  return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: num % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}

export function formatDateShort(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export const ORDER_STATUS_STEPS = [
  'PENDING',
  'CONFIRMED',
  'PROCESSING',
  'READY_FOR_DISPATCH',
  'SHIPPED',
  'DELIVERED',
];

export function statusColorClass(status: string): string {
  switch (status) {
    case 'APPROVED':
    case 'PAID':
    case 'DELIVERED':
    case 'CONFIRMED':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40';
    case 'PENDING':
    case 'PENDING_REVIEW':
    case 'UNDER_REVIEW':
    case 'COD_PENDING':
    case 'INITIATED':
    case 'PROCESSING':
    case 'READY_FOR_DISPATCH':
    case 'SHIPPED':
      return 'bg-amber-500/15 text-amber-300 border-amber-500/40';
    case 'REJECTED':
    case 'CANCELLED':
    case 'SUSPENDED':
    case 'FAILED':
    case 'EXPIRED':
      return 'bg-red-500/15 text-red-300 border-red-500/40';
    case 'DRAFT':
    case 'ARCHIVED':
    case 'OUT_OF_STOCK':
    case 'REFUNDED':
    default:
      return 'bg-zinc-500/15 text-zinc-300 border-zinc-500/40';
  }
}

export function loadRazorpayScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') return resolve(false);
    if ((window as any).Razorpay) return resolve(true);
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export async function openProtectedDocument(url: string, filename: string): Promise<string | null> {
  try {
    const token = localStorage.getItem('agrione_token') || '';
    const res = await fetch(url, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      return `Unable to open document (HTTP ${res.status}).`;
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename || 'document';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
    return null;
  } catch (err: any) {
    return err?.message || 'Failed to download document.';
  }
}
