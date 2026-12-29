import React, { useState, useEffect, useCallback } from 'react';
import {
  Search,
  ShoppingCart,
  ShieldCheck,
  MapPin,
  Star,
  Filter,
  Package,
  Award,
  X,
  Plus,
  Minus,
  Trash2,
  CreditCard,
  Truck,
  CheckCircle2,
  Clock,
  FileText,
  Printer,
  Sprout,
  AlertCircle,
  Loader2,
  ArrowRight,
} from 'lucide-react';
import {
  MarketplaceCategory,
  MarketplaceConfig,
  MarketplaceProduct,
  CartResponse,
  mpFetch,
  formatINR,
  formatDateShort,
  statusColorClass,
  ORDER_STATUS_STEPS,
  loadRazorpayScript,
} from './marketplaceApi';
import { VerificationBadges } from './VerificationBadges';
import { AuthUser } from '../AuthPage';

interface CustomerMarketplaceProps {
  config: MarketplaceConfig | null;
  categories: MarketplaceCategory[];
  authUser?: AuthUser | null;
  onCartCountChange: (count: number) => void;
  onOpenFarmerPortal: () => void;
  cartDrawerOpen: boolean;
  setCartDrawerOpen: (open: boolean) => void;
  showOrdersTab: boolean;
  setShowOrdersTab: (show: boolean) => void;
  notify: (type: 'success' | 'error' | 'info', msg: string) => void;
}

export const CustomerMarketplace: React.FC<CustomerMarketplaceProps> = ({
  config,
  categories,
  authUser,
  onCartCountChange,
  onOpenFarmerPortal,
  cartDrawerOpen,
  setCartDrawerOpen,
  showOrdersTab,
  setShowOrdersTab,
  notify,
}) => {
  const [products, setProducts] = useState<MarketplaceProduct[]>([]);
  const [verifiedFarmers, setVerifiedFarmers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters & Sorting
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [showFilters, setShowFilters] = useState(false);
  const [locationFilter, setLocationFilter] = useState('');
  const [farmingMethodFilter, setFarmingMethodFilter] = useState('all');
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [inStockOnly, setInStockOnly] = useState(false);
  const [certifiedOnly, setCertifiedOnly] = useState(false);
  const [sortBy, setSortBy] = useState('newest');

  // Product detail modal
  const [selectedProduct, setSelectedProduct] = useState<MarketplaceProduct | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [activeImageIdx, setActiveImageIdx] = useState(0);
  const [detailQty, setDetailQty] = useState(1);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);

  // Cart & Checkout
  const [cart, setCart] = useState<CartResponse | null>(null);
  const [cartLoading, setCartLoading] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [buyNowItem, setBuyNowItem] = useState<{ product: MarketplaceProduct; quantity: number } | null>(null);
  const [checkoutSubmitting, setCheckoutSubmitting] = useState(false);
  const [addressForm, setAddressForm] = useState({
    customer_name: authUser?.name || '',
    mobile_number: '',
    delivery_address: '',
    village_city: '',
    district: '',
    state: '',
    pin_code: '',
    delivery_instructions: '',
    payment_method: config?.payments.razorpay_enabled ? 'RAZORPAY' : 'COD',
  });

  // Orders & Invoice
  const [orders, setOrders] = useState<any[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [invoiceOrder, setInvoiceOrder] = useState<any | null>(null);

  useEffect(() => {
    if (config) {
      setAddressForm((prev) => ({
        ...prev,
        customer_name: prev.customer_name || authUser?.name || '',
        payment_method: config.payments.razorpay_enabled ? 'RAZORPAY' : config.payments.cod_enabled ? 'COD' : 'RAZORPAY',
      }));
    }
  }, [config, authUser]);

  const fetchProducts = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (searchQuery.trim()) params.set('q', searchQuery.trim());
    if (selectedCategory !== 'all') params.set('category', selectedCategory);
    if (locationFilter.trim()) params.set('location', locationFilter.trim());
    if (farmingMethodFilter !== 'all') params.set('farming_method', farmingMethodFilter);
    if (minPrice) params.set('min_price', minPrice);
    if (maxPrice) params.set('max_price', maxPrice);
    if (inStockOnly) params.set('availability', 'in_stock');
    if (certifiedOnly) params.set('certified_only', 'true');
    params.set('sort', sortBy);

    const { ok, data } = await mpFetch(`/api/marketplace/products?${params.toString()}`);
    if (ok && data.success) {
      setProducts(data.products || []);
    }
    setLoading(false);
  }, [searchQuery, selectedCategory, locationFilter, farmingMethodFilter, minPrice, maxPrice, inStockOnly, certifiedOnly, sortBy]);

  const fetchVerifiedFarmers = useCallback(async () => {
    const { ok, data } = await mpFetch('/api/marketplace/farmers/verified');
    if (ok && data.success) setVerifiedFarmers(data.farmers || []);
  }, []);

  const fetchCart = useCallback(async () => {
    setCartLoading(true);
    const { ok, data } = await mpFetch('/api/marketplace/cart');
    if (ok && data.success) {
      setCart(data);
      onCartCountChange(data.summary?.item_count || 0);
    }
    setCartLoading(false);
  }, [onCartCountChange]);

  const fetchOrders = useCallback(async () => {
    setOrdersLoading(true);
    const { ok, data } = await mpFetch('/api/marketplace/orders');
    if (ok && data.success) {
      setOrders(data.orders || []);
    }
    setOrdersLoading(false);
  }, []);

  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  useEffect(() => {
    fetchVerifiedFarmers();
    fetchCart();
  }, [fetchVerifiedFarmers, fetchCart]);

  useEffect(() => {
    if (showOrdersTab) fetchOrders();
  }, [showOrdersTab, fetchOrders]);

  const openProductDetail = async (id: string) => {
    setDetailLoading(true);
    setActiveImageIdx(0);
    const { ok, data } = await mpFetch(`/api/marketplace/products/${id}`);
    if (ok && data.success && data.product) {
      setSelectedProduct(data.product);
      setDetailQty(Math.max(1, Number(data.product.min_order_quantity || 1)));
    } else {
      notify('error', data.error || 'Could not load product details.');
    }
    setDetailLoading(false);
  };

  const handleAddToCart = async (productId: string, quantity = 1) => {
    const { ok, data } = await mpFetch('/api/marketplace/cart/items', {
      method: 'POST',
      body: JSON.stringify({ product_id: productId, quantity }),
    });
    if (ok && data.success) {
      setCart(data);
      onCartCountChange(data.summary?.item_count || 0);
      notify('success', 'Added to your shopping cart.');
      setCartDrawerOpen(true);
    } else {
      notify('error', data.error || 'Unable to add item to cart.');
    }
  };

  const handleUpdateCartQty = async (itemId: string, qty: number) => {
    if (qty <= 0) {
      await handleRemoveCartItem(itemId);
      return;
    }
    const { ok, data } = await mpFetch(`/api/marketplace/cart/items/${itemId}`, {
      method: 'PUT',
      body: JSON.stringify({ quantity: qty }),
    });
    if (ok && data.success) {
      setCart(data);
      onCartCountChange(data.summary?.item_count || 0);
    } else {
      notify('error', data.error || 'Could not update quantity.');
    }
  };

  const handleRemoveCartItem = async (itemId: string) => {
    const { ok, data } = await mpFetch(`/api/marketplace/cart/items/${itemId}`, {
      method: 'DELETE',
    });
    if (ok && data.success) {
      setCart(data);
      onCartCountChange(data.summary?.item_count || 0);
    }
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProduct) return;
    setReviewSubmitting(true);
    const { ok, data } = await mpFetch(`/api/marketplace/products/${selectedProduct.id}/reviews`, {
      method: 'POST',
      body: JSON.stringify({ rating: reviewRating, comment: reviewComment }),
    });
    setReviewSubmitting(false);
    if (ok && data.success) {
      notify('success', 'Review submitted.');
      setReviewComment('');
      openProductDetail(selectedProduct.id);
    } else {
      notify('error', data.error || 'Failed to save review.');
    }
  };

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setCheckoutSubmitting(true);

    const payload: any = { ...addressForm };
    if (buyNowItem) {
      payload.buy_now_item = {
        product_id: buyNowItem.product.id,
        quantity: buyNowItem.quantity,
      };
    }

    const { ok, data } = await mpFetch('/api/marketplace/orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (!ok || !data.success) {
      setCheckoutSubmitting(false);
      notify('error', data.error || 'Order placement failed.');
      return;
    }

    const createdOrder = data.order;

    if (addressForm.payment_method === 'COD') {
      setCheckoutSubmitting(false);
      setCheckoutOpen(false);
      setBuyNowItem(null);
      setCartDrawerOpen(false);
      notify('success', `Order ${createdOrder.order_number} confirmed (Cash on Delivery).`);
      fetchCart();
      fetchProducts();
      setShowOrdersTab(true);
      fetchOrders();
      return;
    }

    // Razorpay Online Payment flow
    const loaded = await loadRazorpayScript();
    if (!loaded) {
      setCheckoutSubmitting(false);
      notify('error', 'Failed to load Razorpay Checkout SDK.');
      return;
    }

    const payCreate = await mpFetch('/api/marketplace/payments/create-order', {
      method: 'POST',
      body: JSON.stringify({ order_id: createdOrder.id }),
    });
    if (!payCreate.ok || !payCreate.data.success) {
      setCheckoutSubmitting(false);
      notify('error', payCreate.data.error || 'Payment initiation failed.');
      return;
    }

    const rzpOptions = {
      key: payCreate.data.key_id,
      amount: payCreate.data.amount,
      currency: payCreate.data.currency,
      name: 'AgriOne Certified Farm Marketplace',
      description: `Order ${createdOrder.order_number}`,
      order_id: payCreate.data.razorpay_order_id,
      prefill: {
        name: addressForm.customer_name,
        contact: addressForm.mobile_number,
        email: authUser?.email || '',
      },
      theme: { color: '#10b981' },
      handler: async (response: any) => {
        const verifyRes = await mpFetch('/api/marketplace/payments/verify', {
          method: 'POST',
          body: JSON.stringify({
            order_id: createdOrder.id,
            razorpay_order_id: response.razorpay_order_id,
            razorpay_payment_id: response.razorpay_payment_id,
            razorpay_signature: response.razorpay_signature,
          }),
        });
        setCheckoutSubmitting(false);
        if (verifyRes.ok && verifyRes.data.success) {
          setCheckoutOpen(false);
          setBuyNowItem(null);
          setCartDrawerOpen(false);
          notify('success', `Payment verified! Order ${createdOrder.order_number} confirmed.`);
          fetchCart();
          fetchProducts();
          setShowOrdersTab(true);
          fetchOrders();
        } else {
          notify('error', verifyRes.data.error || 'Payment signature verification failed.');
        }
      },
      modal: {
        ondismiss: () => {
          setCheckoutSubmitting(false);
          notify('info', `Payment window closed. Order ${createdOrder.order_number} remains pending.`);
          setShowOrdersTab(true);
          fetchOrders();
        },
      },
    };

    try {
      const rzp = new (window as any).Razorpay(rzpOptions);
      rzp.open();
    } catch (err: any) {
      setCheckoutSubmitting(false);
      notify('error', err?.message || 'Unable to launch payment modal.');
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    const { ok, data } = await mpFetch(`/api/marketplace/orders/${orderId}/cancel`, {
      method: 'PUT',
      body: JSON.stringify({ reason: 'Cancelled by customer via AgriOne Marketplace' }),
    });
    if (ok && data.success) {
      notify('success', 'Order cancelled and inventory restored.');
      fetchOrders();
      fetchProducts();
    } else {
      notify('error', data.error || 'Order cannot be cancelled.');
    }
  };

  // ==================== ORDERS TAB VIEW ====================
  if (showOrdersTab) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between border-b border-emerald-900/50 pb-4">
          <div>
            <h3 className="text-xl font-bold text-white">My Marketplace Orders</h3>
            <p className="text-xs text-emerald-300/70">Track multi-farmer fulfilment timelines, payment status, and invoices.</p>
          </div>
          <button
            onClick={() => setShowOrdersTab(false)}
            className="px-3.5 py-2 rounded-xl bg-emerald-950/60 border border-emerald-800/60 text-emerald-300 hover:border-emerald-500 text-xs font-mono cursor-pointer"
          >
            ← Back to Catalog
          </button>
        </div>

        {ordersLoading ? (
          <div className="py-16 flex items-center justify-center text-emerald-400 gap-2 text-sm font-mono">
            <Loader2 className="w-5 h-5 animate-spin" /> Loading your orders...
          </div>
        ) : orders.length === 0 ? (
          <div className="rounded-2xl bg-[#071a10] border border-emerald-900/50 p-12 text-center space-y-3">
            <Package className="w-10 h-10 text-emerald-500/60 mx-auto" />
            <h4 className="text-base font-bold text-white">No Orders Yet</h4>
            <p className="text-xs text-emerald-200/70 max-w-md mx-auto">
              Once you purchase produce from verified farmers, your live fulfilment timeline and downloadable invoices will appear here.
            </p>
            <button
              onClick={() => setShowOrdersTab(false)}
              className="mt-2 px-4 py-2 rounded-xl bg-emerald-500 text-black font-bold text-xs cursor-pointer"
            >
              Browse Products
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            {orders.map((order) => (
              <div key={order.id} className="rounded-2xl bg-[#071a10] border border-emerald-800/50 p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-emerald-900/40 pb-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <span className="font-mono font-bold text-white text-sm">{order.order_number}</span>
                      <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusColorClass(order.order_status)}`}>
                        {order.order_status.replace(/_/g, ' ')}
                      </span>
                      <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusColorClass(order.payment_status)}`}>
                        {order.payment_method} • {order.payment_status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <p className="text-[11px] text-emerald-400/70 font-mono">
                      Placed {formatDateShort(order.created_at)} • Deliver to {order.village_city}, {order.district}, {order.state} ({order.pin_code})
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="text-right mr-2">
                      <div className="text-[10px] font-mono text-emerald-500">Order Total</div>
                      <div className="text-lg font-black font-mono text-emerald-300">{formatINR(order.total_amount)}</div>
                    </div>
                    <button
                      onClick={() => setInvoiceOrder(order)}
                      className="px-3 py-1.5 rounded-lg bg-emerald-950/60 border border-emerald-700/60 text-emerald-300 hover:border-emerald-400 text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5" /> Invoice
                    </button>
                    {['PENDING', 'CONFIRMED'].includes(order.order_status) && (
                      <button
                        onClick={() => handleCancelOrder(order.id)}
                        className="px-3 py-1.5 rounded-lg bg-red-950/40 border border-red-800/60 text-red-300 hover:border-red-400 text-xs font-mono cursor-pointer"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>

                {/* Split Seller Orders */}
                <div className="space-y-3">
                  {(order.seller_orders || []).map((so: any) => {
                    const stepIdx = ORDER_STATUS_STEPS.indexOf(so.status);
                    return (
                      <div key={so.id} className="rounded-xl bg-[#041009] border border-emerald-900/50 p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-bold text-white">{so.farm_name}</span>
                            {so.is_verified_farm && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-mono text-emerald-300">
                                <ShieldCheck className="w-3 h-3" /> VERIFIED FARM
                              </span>
                            )}
                            <span className="text-[10px] font-mono text-emerald-500/80">Shipment #{so.seller_order_number}</span>
                          </div>
                          <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusColorClass(so.status)}`}>
                            {so.status.replace(/_/g, ' ')}
                          </span>
                        </div>

                        {/* Tracking Timeline */}
                        {so.status !== 'CANCELLED' && so.status !== 'REFUNDED' && (
                          <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 pt-1">
                            {ORDER_STATUS_STEPS.map((st, idx) => {
                              const done = stepIdx >= idx;
                              return (
                                <div key={st} className="space-y-1">
                                  <div className={`h-1.5 rounded-full ${done ? 'bg-emerald-400' : 'bg-emerald-950'}`} />
                                  <div className={`text-[9px] font-mono truncate ${done ? 'text-emerald-300' : 'text-zinc-500'}`}>
                                    {st.replace(/_/g, ' ')}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        <div className="divide-y divide-emerald-900/30">
                          {(so.items || []).map((it: any) => (
                            <div key={it.id} className="py-2 flex items-center justify-between text-xs">
                              <span className="text-emerald-100">
                                {it.product_name} <span className="text-emerald-500 font-mono">× {it.quantity} {it.unit_type}</span>
                              </span>
                              <span className="font-mono text-emerald-300">{formatINR(it.line_total)}</span>
                            </div>
                          ))}
                        </div>
                        {so.tracking_note && (
                          <p className="text-[11px] text-emerald-400/80 font-mono">Update: {so.tracking_note}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Printable Invoice Modal */}
        {invoiceOrder && (
          <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white text-zinc-900 rounded-2xl max-w-2xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto shadow-2xl">
              <div className="flex items-start justify-between border-b border-zinc-200 pb-4">
                <div>
                  <h3 className="text-lg font-black text-emerald-900">AgriOne Certified Farm Marketplace</h3>
                  <p className="text-xs text-zinc-600">Tax / Order Invoice • {invoiceOrder.order_number}</p>
                </div>
                <div className="flex items-center gap-2 print:hidden">
                  <button
                    onClick={() => window.print()}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print / Save PDF
                  </button>
                  <button
                    onClick={() => setInvoiceOrder(null)}
                    className="p-1.5 rounded-lg bg-zinc-100 text-zinc-700 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div className="grid sm:grid-cols-2 gap-4 text-xs">
                <div>
                  <div className="font-bold text-zinc-700 uppercase text-[10px]">Billed & Delivered To</div>
                  <div className="font-semibold mt-1">{invoiceOrder.customer_name}</div>
                  <div>{invoiceOrder.delivery_address}</div>
                  <div>{invoiceOrder.village_city}, {invoiceOrder.district}, {invoiceOrder.state} - {invoiceOrder.pin_code}</div>
                  <div>Phone: {invoiceOrder.mobile_number}</div>
                </div>
                <div className="sm:text-right">
                  <div className="font-bold text-zinc-700 uppercase text-[10px]">Order Details</div>
                  <div className="mt-1">Date: {formatDateShort(invoiceOrder.created_at)}</div>
                  <div>Payment: {invoiceOrder.payment_method} ({invoiceOrder.payment_status})</div>
                  <div>Status: {invoiceOrder.order_status}</div>
                </div>
              </div>
              <table className="w-full text-xs border-t border-b border-zinc-200">
                <thead>
                  <tr className="text-left text-zinc-500 border-b border-zinc-200">
                    <th className="py-2">Product</th>
                    <th className="py-2">Farm</th>
                    <th className="py-2 text-right">Qty</th>
                    <th className="py-2 text-right">Rate</th>
                    <th className="py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {(invoiceOrder.seller_orders || []).flatMap((so: any) =>
                    (so.items || []).map((it: any) => (
                      <tr key={it.id} className="border-b border-zinc-100">
                        <td className="py-2 font-medium">{it.product_name}</td>
                        <td className="py-2 text-zinc-600">{so.farm_name}</td>
                        <td className="py-2 text-right">{it.quantity} {it.unit_type}</td>
                        <td className="py-2 text-right">{formatINR(it.unit_price)}</td>
                        <td className="py-2 text-right font-mono">{formatINR(it.line_total)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
              <div className="flex flex-col items-end space-y-1 text-xs">
                <div>Subtotal: <span className="font-mono">{formatINR(invoiceOrder.subtotal_amount)}</span></div>
                <div>Delivery Fee: <span className="font-mono">{formatINR(invoiceOrder.delivery_fee)}</span></div>
                <div className="text-base font-black text-emerald-900 pt-1">Total: {formatINR(invoiceOrder.total_amount)}</div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ==================== CATALOG LANDING VIEW ====================
  return (
    <div className="space-y-8">
      {/* Premium Hero Banner */}
      <div className="rounded-3xl bg-gradient-to-br from-[#0a2918] via-[#071b10] to-[#040f09] border border-emerald-700/40 p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="space-y-3 max-w-2xl">
          <div className="text-[11px] font-mono uppercase tracking-[0.18em] text-emerald-400">
            Farm-Direct Verified Commerce
          </div>
          <h2 className="text-2xl sm:text-4xl font-extrabold text-white tracking-tight leading-tight">
            Fresh harvests from admin-verified farms, delivered direct.
          </h2>
          <p className="text-xs sm:text-sm text-emerald-100/75 leading-relaxed">
            Every farm identity, product listing, and organic or quality certification claim is reviewed separately by AgriOne administrators before displaying verified status.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              onClick={onOpenFarmerPortal}
              className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs inline-flex items-center gap-2 transition-all cursor-pointer"
            >
              <Sprout className="w-4 h-4" />
              <span>Register & Sell Produce</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setShowOrdersTab(true)}
              className="px-4 py-2.5 rounded-xl bg-[#041009] border border-emerald-700/60 hover:border-emerald-400 text-emerald-200 font-semibold text-xs inline-flex items-center gap-2 cursor-pointer"
            >
              <Truck className="w-4 h-4 text-emerald-400" />
              <span>Track My Orders</span>
            </button>
          </div>
        </div>

        {/* Distinct Verification Key */}
        <div className="bg-[#041009]/90 border border-emerald-900/60 rounded-2xl p-4 space-y-2.5 shrink-0 lg:w-72">
          <div className="text-[10px] font-mono uppercase tracking-widest text-emerald-400">Trust Standards</div>
          <div className="flex items-start gap-2.5 text-xs">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-white">Verified Farm</div>
              <div className="text-[11px] text-emerald-200/70">Admin approved identity & land records</div>
            </div>
          </div>
          <div className="flex items-start gap-2.5 text-xs">
            <CheckCircle2 className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-white">Admin Reviewed</div>
              <div className="text-[11px] text-emerald-200/70">Listing checked before publishing</div>
            </div>
          </div>
          <div className="flex items-start gap-2.5 text-xs">
            <Award className="w-4 h-4 text-lime-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-white">Verified Certification</div>
              <div className="text-[11px] text-emerald-200/70">Organic/quality docs checked & active</div>
            </div>
          </div>
        </div>
      </div>

      {/* Search, Filter Toggle & Sort */}
      <div className="space-y-4">
        <div className="flex flex-col md:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-emerald-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search vegetables, fruits, basmati rice, spices, farm name..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[#071a10] border border-emerald-800/60 focus:border-emerald-400 text-sm text-white placeholder:text-emerald-500/60 outline-none"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowFilters(!showFilters)}
              className={`px-3.5 py-2.5 rounded-xl border text-xs font-mono inline-flex items-center gap-2 cursor-pointer ${
                showFilters ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200' : 'bg-[#071a10] border-emerald-800/60 text-emerald-300'
              }`}
            >
              <Filter className="w-3.5 h-3.5" /> Filters
            </button>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="px-3 py-2.5 rounded-xl bg-[#071a10] border border-emerald-800/60 text-xs font-mono text-emerald-200 outline-none cursor-pointer"
            >
              <option value="newest">Newest First</option>
              <option value="price_asc">Price: Low to High</option>
              <option value="price_desc">Price: High to Low</option>
              <option value="popular">Popularity</option>
            </select>
          </div>
        </div>

        {/* Advanced Filter Panel */}
        {showFilters && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 p-4 rounded-2xl bg-[#071a10] border border-emerald-800/50">
            <input
              type="text"
              value={locationFilter}
              onChange={(e) => setLocationFilter(e.target.value)}
              placeholder="State / District"
              className="px-3 py-2 rounded-lg bg-[#041009] border border-emerald-900 text-xs text-white outline-none"
            />
            <select
              value={farmingMethodFilter}
              onChange={(e) => setFarmingMethodFilter(e.target.value)}
              className="px-3 py-2 rounded-lg bg-[#041009] border border-emerald-900 text-xs text-emerald-200 outline-none"
            >
              <option value="all">All Farming Methods</option>
              <option value="Organic">Organic</option>
              <option value="Natural">Natural Farming</option>
              <option value="Conventional">Conventional</option>
              <option value="Hydroponic">Hydroponic</option>
              <option value="Regenerative">Regenerative</option>
            </select>
            <div className="flex gap-2">
              <input
                type="number"
                min="0"
                value={minPrice}
                onChange={(e) => setMinPrice(e.target.value)}
                placeholder="Min ₹"
                className="w-1/2 px-2.5 py-2 rounded-lg bg-[#041009] border border-emerald-900 text-xs text-white outline-none"
              />
              <input
                type="number"
                min="0"
                value={maxPrice}
                onChange={(e) => setMaxPrice(e.target.value)}
                placeholder="Max ₹"
                className="w-1/2 px-2.5 py-2 rounded-lg bg-[#041009] border border-emerald-900 text-xs text-white outline-none"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-emerald-200 cursor-pointer">
              <input type="checkbox" checked={inStockOnly} onChange={(e) => setInStockOnly(e.target.checked)} className="accent-emerald-500" />
              In Stock Only
            </label>
            <label className="flex items-center gap-2 text-xs text-emerald-200 cursor-pointer">
              <input type="checkbox" checked={certifiedOnly} onChange={(e) => setCertifiedOnly(e.target.checked)} className="accent-emerald-500" />
              Verified Certified Only
            </label>
          </div>
        )}

        {/* Categories Strip */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <button
            onClick={() => setSelectedCategory('all')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-mono whitespace-nowrap cursor-pointer transition-all ${
              selectedCategory === 'all'
                ? 'bg-emerald-500 text-black font-bold'
                : 'bg-[#071a10] text-emerald-300 border border-emerald-900 hover:border-emerald-600'
            }`}
          >
            All Categories
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              onClick={() => setSelectedCategory(cat.id)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-mono whitespace-nowrap cursor-pointer transition-all ${
                selectedCategory === cat.id
                  ? 'bg-emerald-500 text-black font-bold'
                  : 'bg-[#071a10] text-emerald-300 border border-emerald-900 hover:border-emerald-600'
              }`}
            >
              {cat.name}
              {cat.product_count ? ` (${cat.product_count})` : ''}
            </button>
          ))}
        </div>
      </div>

      {/* Product Grid */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-80 rounded-2xl bg-[#071a10] border border-emerald-900/40 animate-pulse" />
          ))}
        </div>
      ) : products.length === 0 ? (
        <div className="rounded-2xl bg-[#071a10] border border-emerald-900/50 p-12 text-center space-y-3">
          <Sprout className="w-10 h-10 text-emerald-500/70 mx-auto" />
          <h3 className="text-lg font-bold text-white">No Approved Products Listed Yet</h3>
          <p className="text-xs text-emerald-200/70 max-w-lg mx-auto">
            Only products from admin-verified farms with approved listings appear here — no placeholder or fake products are displayed. Register your farm, verify your documents, and publish your harvest to get started.
          </p>
          <button
            onClick={onOpenFarmerPortal}
            className="mt-2 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs cursor-pointer"
          >
            Become a Verified Seller
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {products.map((product) => {
            const primaryImg = product.images[0]?.url;
            return (
              <div
                key={product.id}
                className="rounded-2xl bg-[#071a10] border border-emerald-800/40 hover:border-emerald-400 transition-all overflow-hidden flex flex-col justify-between group shadow-xl"
              >
                <div>
                  <div
                    onClick={() => openProductDetail(product.id)}
                    className="aspect-[4/3] bg-[#041009] relative overflow-hidden cursor-pointer"
                  >
                    {primaryImg ? (
                      <img src={primaryImg} alt={product.name} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center text-emerald-700 gap-2">
                        <Package className="w-10 h-10" />
                        <span className="text-[10px] font-mono">{product.category_name}</span>
                      </div>
                    )}
                    {product.available_quantity <= 0 && (
                      <div className="absolute inset-0 bg-black/65 flex items-center justify-center">
                        <span className="px-3 py-1 rounded bg-red-600 text-white text-xs font-mono font-bold">OUT OF STOCK</span>
                      </div>
                    )}
                  </div>

                  <div className="p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                      <span className="text-emerald-400 truncate">{product.category_name}</span>
                      {product.review_count > 0 && (
                        <span className="inline-flex items-center gap-1 text-amber-400 shrink-0">
                          <Star className="w-3 h-3 fill-amber-400" /> {product.avg_rating}
                        </span>
                      )}
                    </div>

                    <h3
                      onClick={() => openProductDetail(product.id)}
                      className="text-base font-bold text-white leading-snug cursor-pointer hover:text-emerald-300 transition-colors"
                    >
                      {product.name}
                    </h3>

                    <div className="text-xs text-emerald-200/75 flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      <span className="truncate">{product.farm_name} • {product.farm_location}</span>
                    </div>

                    <VerificationBadges
                      compact
                      isVerifiedFarm={product.is_verified_farm}
                      isAdminReviewedProduct={product.is_admin_reviewed_product}
                      hasVerifiedCertification={product.has_verified_certification}
                      certificationClaim={product.certification_claim}
                    />
                  </div>
                </div>

                <div className="px-4 pb-4 pt-3 border-t border-emerald-900/40 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-lg font-black font-mono text-emerald-300">
                      {formatINR(product.price_per_unit)}
                      <span className="text-[11px] font-normal text-emerald-500">/{product.unit_type}</span>
                    </div>
                    <div className="text-[10px] font-mono text-emerald-500/80">
                      {product.available_quantity} {product.unit_type} avail.
                    </div>
                  </div>
                  <button
                    disabled={product.available_quantity <= 0}
                    onClick={() => handleAddToCart(product.id, Number(product.min_order_quantity || 1))}
                    className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-black font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ShoppingCart className="w-3.5 h-3.5" /> Add
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Verified Farmers Showcase */}
      {verifiedFarmers.length > 0 && (
        <div className="space-y-4 pt-4 border-t border-emerald-900/50">
          <div>
            <h3 className="text-lg font-bold text-white">Verified Farms</h3>
            <p className="text-xs text-emerald-300/70">Admin-approved growers directly supplying the AgriOne marketplace.</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {verifiedFarmers.map((f) => (
              <div key={f.id} className="rounded-2xl bg-[#071a10] border border-emerald-800/40 p-4 space-y-2.5">
                {f.farm_photos?.[0] && (
                  <img src={f.farm_photos[0]} alt={f.farm_name} className="w-full h-28 object-cover rounded-xl" />
                )}
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold text-white">{f.farm_name}</div>
                    <div className="text-[11px] text-emerald-400/80">{f.full_name}</div>
                  </div>
                  <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                </div>
                <div className="text-[11px] text-emerald-200/70">
                  {f.district}, {f.state} • {f.farm_size} {f.farm_size_unit} • {f.farming_methods}
                </div>
                <div className="text-[10px] font-mono text-emerald-400">
                  {f.active_products} active product(s)
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Product Detail Modal */}
      {(selectedProduct || detailLoading) && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#06180d] border border-emerald-700/60 rounded-3xl max-w-4xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-6 relative shadow-2xl">
            <button
              onClick={() => setSelectedProduct(null)}
              className="absolute top-4 right-4 p-2 rounded-xl bg-emerald-950/70 text-emerald-300 hover:text-white cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            {detailLoading || !selectedProduct ? (
              <div className="py-16 flex items-center justify-center text-emerald-400 gap-2">
                <Loader2 className="w-5 h-5 animate-spin" /> Loading product details...
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {/* Images */}
                  <div className="space-y-3">
                    <div className="aspect-square rounded-2xl bg-[#041009] border border-emerald-900/50 overflow-hidden flex items-center justify-center">
                      {selectedProduct.images[activeImageIdx]?.url ? (
                        <img
                          src={selectedProduct.images[activeImageIdx].url}
                          alt={selectedProduct.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Package className="w-16 h-16 text-emerald-800" />
                      )}
                    </div>
                    {selectedProduct.images.length > 1 && (
                      <div className="flex gap-2 overflow-x-auto">
                        {selectedProduct.images.map((img, i) => (
                          <button
                            key={img.id}
                            onClick={() => setActiveImageIdx(i)}
                            className={`w-16 h-16 rounded-lg overflow-hidden border-2 cursor-pointer shrink-0 ${
                              i === activeImageIdx ? 'border-emerald-400' : 'border-emerald-900/60'
                            }`}
                          >
                            <img src={img.url} alt="" className="w-full h-full object-cover" />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Specs */}
                  <div className="space-y-4">
                    <div>
                      <div className="text-xs font-mono text-emerald-400">{selectedProduct.category_name}</div>
                      <h3 className="text-2xl font-extrabold text-white mt-1">{selectedProduct.name}</h3>
                      <p className="text-xs text-emerald-200/75 mt-1">
                        Sold by <span className="font-semibold text-white">{selectedProduct.farmer_name}</span> • {selectedProduct.farm_name}
                      </p>
                    </div>

                    <VerificationBadges
                      isVerifiedFarm={selectedProduct.is_verified_farm}
                      isAdminReviewedProduct={selectedProduct.is_admin_reviewed_product}
                      hasVerifiedCertification={selectedProduct.has_verified_certification}
                      certificationClaim={selectedProduct.certification_claim}
                    />

                    <div className="p-3.5 rounded-xl bg-[#041009] border border-emerald-900/50 flex items-baseline justify-between">
                      <div>
                        <span className="text-2xl font-black font-mono text-emerald-300">{formatINR(selectedProduct.price_per_unit)}</span>
                        <span className="text-xs text-emerald-500 ml-1">/ {selectedProduct.unit_type}</span>
                      </div>
                      <span className="text-xs font-mono text-emerald-400">
                        {selectedProduct.available_quantity} {selectedProduct.unit_type} in stock
                      </span>
                    </div>

                    <p className="text-xs text-emerald-100/80 leading-relaxed">{selectedProduct.description}</p>

                    <div className="grid grid-cols-2 gap-2.5 text-[11px]">
                      <div className="p-2.5 rounded-lg bg-[#041009] border border-emerald-900/40">
                        <div className="text-emerald-500 font-mono">Farm Location</div>
                        <div className="text-white font-medium">{selectedProduct.farm_location}</div>
                      </div>
                      <div className="p-2.5 rounded-lg bg-[#041009] border border-emerald-900/40">
                        <div className="text-emerald-500 font-mono">Farming Method</div>
                        <div className="text-white font-medium">{selectedProduct.farming_method}</div>
                      </div>
                      <div className="p-2.5 rounded-lg bg-[#041009] border border-emerald-900/40">
                        <div className="text-emerald-500 font-mono">Harvest Date</div>
                        <div className="text-white font-medium">{formatDateShort(selectedProduct.harvest_date)}</div>
                      </div>
                      <div className="p-2.5 rounded-lg bg-[#041009] border border-emerald-900/40">
                        <div className="text-emerald-500 font-mono">Delivery</div>
                        <div className="text-white font-medium">{selectedProduct.delivery_availability}</div>
                      </div>
                    </div>

                    {selectedProduct.storage_info && (
                      <div className="text-[11px] text-emerald-200/80">
                        <span className="font-mono text-emerald-500">Storage: </span>{selectedProduct.storage_info}
                      </div>
                    )}

                    {/* Quantity & CTA */}
                    <div className="flex flex-wrap items-center gap-3 pt-2">
                      <div className="flex items-center border border-emerald-800 rounded-xl bg-[#041009]">
                        <button
                          onClick={() => setDetailQty(Math.max(selectedProduct.min_order_quantity, detailQty - 1))}
                          className="p-2.5 text-emerald-300 hover:text-white cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="number"
                          value={detailQty}
                          min={selectedProduct.min_order_quantity}
                          max={selectedProduct.available_quantity}
                          onChange={(e) => setDetailQty(Math.max(selectedProduct.min_order_quantity, Number(e.target.value) || 1))}
                          className="w-16 text-center bg-transparent text-sm font-mono text-white outline-none"
                        />
                        <button
                          onClick={() => setDetailQty(Math.min(selectedProduct.available_quantity, detailQty + 1))}
                          className="p-2.5 text-emerald-300 hover:text-white cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <button
                        disabled={selectedProduct.available_quantity <= 0}
                        onClick={() => handleAddToCart(selectedProduct.id, detailQty)}
                        className="flex-1 py-2.5 px-4 rounded-xl bg-[#0a2918] border border-emerald-500 text-emerald-200 hover:bg-emerald-950 font-bold text-xs cursor-pointer disabled:opacity-40"
                      >
                        Add to Cart
                      </button>
                      <button
                        disabled={selectedProduct.available_quantity <= 0}
                        onClick={() => {
                          setBuyNowItem({ product: selectedProduct, quantity: detailQty });
                          setSelectedProduct(null);
                          setCheckoutOpen(true);
                        }}
                        className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs cursor-pointer disabled:opacity-40"
                      >
                        Buy Now
                      </button>
                    </div>
                  </div>
                </div>

                {/* Certifications Breakdown */}
                <div className="border-t border-emerald-900/50 pt-4 space-y-2.5">
                  <h4 className="text-sm font-bold text-white">Certification & Claim Status</h4>
                  {selectedProduct.certifications.length === 0 ? (
                    <p className="text-xs text-emerald-300/70">
                      {selectedProduct.certification_claim
                        ? `Farmer claimed "${selectedProduct.certification_claim}" — no verified certification documents have been approved by an administrator yet.`
                        : 'No product certification documents submitted for this listing.'}
                    </p>
                  ) : (
                    <div className="grid sm:grid-cols-2 gap-3">
                      {selectedProduct.certifications.map((c) => (
                        <div key={c.id} className="p-3 rounded-xl bg-[#041009] border border-emerald-900/50 text-xs space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-white">{c.certification_type}</span>
                            <span className={`px-2 py-0.5 rounded border text-[10px] font-mono ${statusColorClass(c.effective_status || c.verification_status)}`}>
                              {c.effective_status || c.verification_status}
                            </span>
                          </div>
                          <div className="text-emerald-300/80">Authority: {c.issuing_authority}</div>
                          {c.certification_number && <div className="font-mono text-[11px] text-emerald-400">Cert #: {c.certification_number}</div>}
                          {c.expiry_date && <div className="text-[11px] text-emerald-500">Valid until: {formatDateShort(c.expiry_date)}</div>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Reviews */}
                <div className="border-t border-emerald-900/50 pt-4 space-y-4">
                  <h4 className="text-sm font-bold text-white">Customer Reviews ({selectedProduct.review_count})</h4>
                  <form onSubmit={handleSubmitReview} className="p-3.5 rounded-xl bg-[#041009] border border-emerald-900/50 space-y-2.5">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-emerald-300">Rating:</span>
                      {[1, 2, 3, 4, 5].map((r) => (
                        <button
                          type="button"
                          key={r}
                          onClick={() => setReviewRating(r)}
                          className="cursor-pointer"
                        >
                          <Star className={`w-4 h-4 ${r <= reviewRating ? 'text-amber-400 fill-amber-400' : 'text-zinc-600'}`} />
                        </button>
                      ))}
                    </div>
                    <textarea
                      value={reviewComment}
                      onChange={(e) => setReviewComment(e.target.value)}
                      rows={2}
                      placeholder="Share your feedback on produce quality and freshness..."
                      className="w-full px-3 py-2 rounded-lg bg-[#06180d] border border-emerald-900 text-xs text-white outline-none"
                    />
                    <button
                      type="submit"
                      disabled={reviewSubmitting}
                      className="px-3.5 py-1.5 rounded-lg bg-emerald-500 text-black font-bold text-xs cursor-pointer"
                    >
                      {reviewSubmitting ? 'Saving...' : 'Submit Review'}
                    </button>
                  </form>

                  <div className="space-y-2.5">
                    {(selectedProduct.reviews || []).map((rev) => (
                      <div key={rev.id} className="p-3 rounded-xl bg-[#041009] border border-emerald-900/40 text-xs space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-white">{rev.reviewer_name}</span>
                          <span className="inline-flex items-center gap-0.5 text-amber-400 font-mono">
                            <Star className="w-3 h-3 fill-amber-400" /> {rev.rating}/5
                          </span>
                        </div>
                        {rev.comment && <p className="text-emerald-100/80">{rev.comment}</p>}
                        <div className="text-[10px] text-emerald-500/70 font-mono">{formatDateShort(rev.created_at)}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Shopping Cart Slide-over Drawer */}
      {cartDrawerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="fixed inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setCartDrawerOpen(false)} />
          <div className="relative w-full max-w-md bg-[#06180d] border-l border-emerald-800/60 h-full flex flex-col shadow-2xl z-10">
            <div className="p-5 border-b border-emerald-900/50 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShoppingCart className="w-5 h-5 text-emerald-400" />
                <h3 className="text-base font-bold text-white">Your Cart</h3>
              </div>
              <button onClick={() => setCartDrawerOpen(false)} className="text-emerald-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {cartLoading ? (
                <div className="py-12 text-center text-emerald-400 text-xs font-mono">Loading cart...</div>
              ) : !cart || cart.items.length === 0 ? (
                <div className="py-12 text-center space-y-2">
                  <ShoppingCart className="w-10 h-10 text-emerald-800 mx-auto" />
                  <p className="text-xs text-emerald-300/70">Your shopping cart is empty.</p>
                </div>
              ) : (
                cart.items.map((item) => (
                  <div key={item.id} className="p-3 rounded-xl bg-[#041009] border border-emerald-900/50 flex gap-3">
                    <div className="w-16 h-16 rounded-lg bg-[#071a10] overflow-hidden shrink-0 flex items-center justify-center">
                      {item.image_url ? (
                        <img src={item.image_url} alt={item.name} className="w-full h-full object-cover" />
                      ) : (
                        <Package className="w-6 h-6 text-emerald-700" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="text-xs font-bold text-white truncate">{item.name}</div>
                      <div className="text-[10px] text-emerald-400/80">{item.farm_name}</div>
                      {!item.is_available && (
                        <div className="text-[10px] text-red-400 font-mono">Insufficient stock or unavailable</div>
                      )}
                      <div className="flex items-center justify-between pt-1">
                        <div className="flex items-center border border-emerald-900 rounded-lg">
                          <button onClick={() => handleUpdateCartQty(item.id, item.quantity - 1)} className="px-2 py-0.5 text-emerald-300 cursor-pointer">-</button>
                          <span className="px-2 text-xs font-mono text-white">{item.quantity}</span>
                          <button onClick={() => handleUpdateCartQty(item.id, item.quantity + 1)} className="px-2 py-0.5 text-emerald-300 cursor-pointer">+</button>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-mono font-bold text-emerald-300">{formatINR(item.line_total)}</span>
                          <button onClick={() => handleRemoveCartItem(item.id)} className="text-red-400 hover:text-red-300 cursor-pointer">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>

            {cart && cart.items.length > 0 && (
              <div className="p-5 border-t border-emerald-900/50 bg-[#041009] space-y-3">
                <div className="space-y-1.5 text-xs">
                  <div className="flex justify-between text-emerald-200/80">
                    <span>Subtotal</span>
                    <span className="font-mono">{formatINR(cart.summary.subtotal)}</span>
                  </div>
                  <div className="flex justify-between text-emerald-200/80">
                    <span>Delivery Fee</span>
                    <span className="font-mono">{cart.summary.delivery_fee === 0 ? 'FREE' : formatINR(cart.summary.delivery_fee)}</span>
                  </div>
                  <div className="flex justify-between text-sm font-black text-white pt-1 border-t border-emerald-900/40">
                    <span>Total</span>
                    <span className="font-mono text-emerald-300">{formatINR(cart.summary.total)}</span>
                  </div>
                </div>
                <button
                  disabled={cart.summary.has_unavailable}
                  onClick={() => {
                    setBuyNowItem(null);
                    setCheckoutOpen(true);
                  }}
                  className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-black font-bold text-xs cursor-pointer"
                >
                  Proceed to Checkout
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Checkout Modal */}
      {checkoutOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handlePlaceOrder}
            className="bg-[#06180d] border border-emerald-700/60 rounded-3xl max-w-xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-emerald-900/50 pb-3">
              <h3 className="text-lg font-bold text-white">Checkout & Delivery Details</h3>
              <button type="button" onClick={() => setCheckoutOpen(false)} className="text-emerald-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            {buyNowItem && (
              <div className="p-3 rounded-xl bg-[#041009] border border-emerald-900/50 text-xs flex justify-between">
                <span className="text-white font-medium">{buyNowItem.product.name} × {buyNowItem.quantity} {buyNowItem.product.unit_type}</span>
                <span className="font-mono text-emerald-300">{formatINR(buyNowItem.product.price_per_unit * buyNowItem.quantity)}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <input required placeholder="Customer Name *" value={addressForm.customer_name} onChange={(e) => setAddressForm({ ...addressForm, customer_name: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input required placeholder="Mobile Number *" value={addressForm.mobile_number} onChange={(e) => setAddressForm({ ...addressForm, mobile_number: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <textarea required rows={2} placeholder="Delivery Address *" value={addressForm.delivery_address} onChange={(e) => setAddressForm({ ...addressForm, delivery_address: e.target.value })} className="sm:col-span-2 px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input required placeholder="Village / City *" value={addressForm.village_city} onChange={(e) => setAddressForm({ ...addressForm, village_city: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input required placeholder="District *" value={addressForm.district} onChange={(e) => setAddressForm({ ...addressForm, district: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input required placeholder="State *" value={addressForm.state} onChange={(e) => setAddressForm({ ...addressForm, state: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input required placeholder="PIN Code *" value={addressForm.pin_code} onChange={(e) => setAddressForm({ ...addressForm, pin_code: e.target.value })} className="px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
              <input placeholder="Delivery Instructions (optional)" value={addressForm.delivery_instructions} onChange={(e) => setAddressForm({ ...addressForm, delivery_instructions: e.target.value })} className="sm:col-span-2 px-3 py-2.5 rounded-xl bg-[#041009] border border-emerald-900 text-white outline-none" />
            </div>

            <div className="space-y-2.5">
              <div className="text-xs font-mono text-emerald-400">Payment Method</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className={`p-3 rounded-xl border text-xs cursor-pointer flex items-center gap-2.5 ${addressForm.payment_method === 'RAZORPAY' ? 'border-emerald-400 bg-emerald-500/15' : 'border-emerald-900 bg-[#041009]'}`}>
                  <input type="radio" name="pay" checked={addressForm.payment_method === 'RAZORPAY'} onChange={() => setAddressForm({ ...addressForm, payment_method: 'RAZORPAY' })} className="accent-emerald-500" />
                  <CreditCard className="w-4 h-4 text-emerald-400" />
                  <div>
                    <div className="font-bold text-white">UPI / Card / NetBanking</div>
                    <div className="text-[10px] text-emerald-400/80">
                      {config?.payments.razorpay_enabled ? 'Razorpay Secured' : 'Credentials required on server'}
                    </div>
                  </div>
                </label>
                {config?.payments.cod_enabled && (
                  <label className={`p-3 rounded-xl border text-xs cursor-pointer flex items-center gap-2.5 ${addressForm.payment_method === 'COD' ? 'border-emerald-400 bg-emerald-500/15' : 'border-emerald-900 bg-[#041009]'}`}>
                    <input type="radio" name="pay" checked={addressForm.payment_method === 'COD'} onChange={() => setAddressForm({ ...addressForm, payment_method: 'COD' })} className="accent-emerald-500" />
                    <Clock className="w-4 h-4 text-amber-400" />
                    <div>
                      <div className="font-bold text-white">Cash on Delivery</div>
                      <div className="text-[10px] text-emerald-400/80">Pay when produce arrives</div>
                    </div>
                  </label>
                )}
              </div>
              {!config?.payments.razorpay_enabled && addressForm.payment_method === 'RAZORPAY' && (
                <div className="p-2.5 rounded-lg bg-amber-950/40 border border-amber-700/50 text-[11px] text-amber-200 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>Online payments require RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in server environment. Choose Cash on Delivery if enabled.</span>
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={checkoutSubmitting}
              className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs cursor-pointer inline-flex items-center justify-center gap-2"
            >
              {checkoutSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{addressForm.payment_method === 'COD' ? 'Confirm COD Order' : 'Proceed to Secure Payment'}</span>
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
