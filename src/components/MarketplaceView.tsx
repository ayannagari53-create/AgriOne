import React, { useState, useEffect, useCallback } from 'react';
import {
  ShoppingBag,
  Store,
  ShieldCheck,
  ShoppingCart,
  Bell,
  Package,
  X,
  CheckCircle2,
  AlertCircle,
  Info,
} from 'lucide-react';
import { SupportedLanguage } from '../translations';
import { AuthUser } from './AuthPage';
import { FarmProfileData } from './FarmerOnboardingModal';
import {
  MarketplaceCategory,
  MarketplaceConfig,
  MarketplaceNotification,
  mpFetch,
  formatDateShort,
} from './marketplace/marketplaceApi';
import { CustomerMarketplace } from './marketplace/CustomerMarketplace';
import { FarmerSellerPortal } from './marketplace/FarmerSellerPortal';
import { AdminMarketplacePortal } from './marketplace/AdminMarketplacePortal';

interface MarketplaceViewProps {
  language?: SupportedLanguage;
  authUser?: AuthUser | null;
  currentFarm?: FarmProfileData | null;
}

export const MarketplaceView: React.FC<MarketplaceViewProps> = ({
  authUser,
  currentFarm,
}) => {
  const [portalMode, setPortalMode] = useState<'shop' | 'seller' | 'admin'>('shop');
  const [config, setConfig] = useState<MarketplaceConfig | null>(null);
  const [categories, setCategories] = useState<MarketplaceCategory[]>([]);
  const [cartCount, setCartCount] = useState(0);
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
  const [showOrdersTab, setShowOrdersTab] = useState(false);

  const [notifications, setNotifications] = useState<MarketplaceNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; msg: string } | null>(null);

  const notify = useCallback((type: 'success' | 'error' | 'info', msg: string) => {
    setToast({ type, msg });
    setTimeout(() => {
      setToast((curr) => (curr?.msg === msg ? null : curr));
    }, 5000);
  }, []);

  const loadHeaderContext = useCallback(async () => {
    const [cfgRes, catRes, meRes] = await Promise.all([
      mpFetch('/api/marketplace/config'),
      mpFetch('/api/marketplace/categories'),
      mpFetch('/api/marketplace/me'),
    ]);
    if (cfgRes.ok && cfgRes.data.success) setConfig(cfgRes.data);
    if (catRes.ok && catRes.data.success) setCategories(catRes.data.categories || []);
    if (meRes.ok && meRes.data.success) {
      setCartCount(meRes.data.cart_count || 0);
      setUnreadCount(meRes.data.unread_notifications || 0);
    }
  }, []);

  const loadNotifications = useCallback(async () => {
    const { ok, data } = await mpFetch('/api/marketplace/notifications');
    if (ok && data.success) {
      setNotifications(data.notifications || []);
      setUnreadCount((data.notifications || []).filter((n: MarketplaceNotification) => !n.is_read).length);
    }
  }, []);

  useEffect(() => {
    loadHeaderContext();
  }, [loadHeaderContext]);

  const handleMarkAllRead = async () => {
    await mpFetch('/api/marketplace/notifications/read', { method: 'POST', body: JSON.stringify({}) });
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    setUnreadCount(0);
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-20 right-6 z-50 max-w-sm px-4 py-3 rounded-xl border shadow-2xl text-xs flex items-start gap-2.5 ${
            toast.type === 'success'
              ? 'bg-[#072616] border-emerald-400 text-emerald-100'
              : toast.type === 'error'
              ? 'bg-[#2a0c0c] border-red-400 text-red-100'
              : 'bg-[#0b1f29] border-teal-400 text-teal-100'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : toast.type === 'error' ? (
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          ) : (
            <Info className="w-4 h-4 text-teal-400 shrink-0 mt-0.5" />
          )}
          <span className="flex-1">{toast.msg}</span>
          <button onClick={() => setToast(null)} className="text-white/70 hover:text-white cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Unified Marketplace Navigation Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-emerald-900/50 pb-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
            <ShoppingBag className="w-5 h-5 text-emerald-400" />
          </div>
          <div>
            <h1 className="text-lg sm:text-xl font-extrabold text-white tracking-tight">
              Certified Farm Marketplace
            </h1>
            <p className="text-[11px] font-mono text-emerald-400/80">
              {config?.settings.marketplace_notice || 'Verified farms, reviewed listings, and documented certifications'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Role Workspace Switcher */}
          <div className="flex items-center bg-[#041009] border border-emerald-900/60 rounded-xl p-1 gap-1">
            <button
              onClick={() => { setPortalMode('shop'); setShowOrdersTab(false); }}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer transition-all ${
                portalMode === 'shop' ? 'bg-emerald-500 text-black font-bold' : 'text-emerald-300 hover:text-white'
              }`}
            >
              <ShoppingBag className="w-3.5 h-3.5" />
              <span>Marketplace</span>
            </button>
            <button
              onClick={() => setPortalMode('seller')}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer transition-all ${
                portalMode === 'seller' ? 'bg-emerald-500 text-black font-bold' : 'text-emerald-300 hover:text-white'
              }`}
            >
              <Store className="w-3.5 h-3.5" />
              <span>Seller Hub</span>
            </button>
            <button
              onClick={() => setPortalMode('admin')}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer transition-all ${
                portalMode === 'admin' ? 'bg-emerald-500 text-black font-bold' : 'text-emerald-300 hover:text-white'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Admin</span>
            </button>
          </div>

          <button
            onClick={() => {
              setPortalMode('shop');
              setShowOrdersTab(true);
            }}
            className="px-3 py-2 rounded-xl bg-[#071a10] border border-emerald-800/60 hover:border-emerald-400 text-emerald-200 text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer"
            title="My Orders"
          >
            <Package className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden sm:inline">Orders</span>
          </button>

          <button
            onClick={() => {
              setPortalMode('shop');
              setShowOrdersTab(false);
              setCartDrawerOpen(true);
            }}
            className="relative px-3 py-2 rounded-xl bg-[#071a10] border border-emerald-800/60 hover:border-emerald-400 text-emerald-200 text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer"
            title="Shopping Cart"
          >
            <ShoppingCart className="w-3.5 h-3.5 text-emerald-400" />
            <span>{cartCount}</span>
          </button>

          <div className="relative">
            <button
              onClick={() => {
                const next = !notifOpen;
                setNotifOpen(next);
                if (next) loadNotifications();
              }}
              className="relative p-2 rounded-xl bg-[#071a10] border border-emerald-800/60 hover:border-emerald-400 text-emerald-200 cursor-pointer"
              title="Notifications"
            >
              <Bell className="w-4 h-4 text-emerald-400" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-emerald-400 text-black font-mono font-bold text-[10px] flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 mt-2 w-80 max-w-[90vw] rounded-2xl bg-[#06180d] border border-emerald-700/60 shadow-2xl z-40 overflow-hidden">
                <div className="p-3 border-b border-emerald-900/50 flex items-center justify-between">
                  <span className="text-xs font-bold text-white">Notifications</span>
                  <button onClick={handleMarkAllRead} className="text-[10px] font-mono text-emerald-400 hover:underline cursor-pointer">
                    Mark all read
                  </button>
                </div>
                <div className="max-h-72 overflow-y-auto divide-y divide-emerald-900/40">
                  {notifications.length === 0 ? (
                    <div className="p-5 text-center text-xs text-emerald-400/70">No notifications yet.</div>
                  ) : (
                    notifications.map((n) => (
                      <div key={n.id} className={`p-3 text-xs space-y-0.5 ${n.is_read ? 'opacity-65' : 'bg-emerald-500/5'}`}>
                        <div className="font-bold text-white">{n.title}</div>
                        <div className="text-emerald-200/80 text-[11px]">{n.message}</div>
                        <div className="text-[10px] font-mono text-emerald-500">{formatDateShort(n.created_at)}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Active Portal Body */}
      {portalMode === 'shop' && (
        <CustomerMarketplace
          config={config}
          categories={categories}
          authUser={authUser}
          onCartCountChange={setCartCount}
          onOpenFarmerPortal={() => setPortalMode('seller')}
          cartDrawerOpen={cartDrawerOpen}
          setCartDrawerOpen={setCartDrawerOpen}
          showOrdersTab={showOrdersTab}
          setShowOrdersTab={setShowOrdersTab}
          notify={notify}
        />
      )}

      {portalMode === 'seller' && (
        <FarmerSellerPortal
          categories={categories}
          authUser={authUser}
          currentFarm={currentFarm}
          notify={notify}
          onRefreshParent={loadHeaderContext}
        />
      )}

      {portalMode === 'admin' && (
        <AdminMarketplacePortal
          notify={notify}
          onRefreshParent={loadHeaderContext}
        />
      )}
    </div>
  );
};
