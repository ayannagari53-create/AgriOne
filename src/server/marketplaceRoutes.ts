import express from 'express';
import crypto from 'crypto';
import multer from 'multer';
import {
  ensureMarketplaceSchema,
  getAuthenticatedMarketplaceUser,
  mpQuery,
  mpQueryOne,
  mpExecute,
  mpTransaction,
  genId,
  nowIso,
  getAllSettings,
  getSetting,
  setSetting,
  createNotification,
  notifyAdmins,
  logAdminAction,
  isExpiredDate,
  toBool,
  getActiveDbEngine,
  hashSecretScrypt,
  verifySecretScrypt,
  getAdminEmailAllowlist,
  type MarketplaceUser,
} from './marketplaceDb.js';
import {
  saveValidatedFile,
  resolveSafeFilePath,
  deleteStoredFile,
} from './marketplaceStorage.js';

// Memory-storage Multer with strict file size ceiling (10MB)
const uploadDoc = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 6 },
});

const uploadImg = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 8 },
});

// Simple sliding-window in-memory rate limiter
function makeRateLimiter(windowMs: number, maxRequests: number) {
  const buckets = new Map<string, number[]>();
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const key = `${req.ip || req.socket.remoteAddress || 'anon'}:${req.baseUrl}`;
    const now = Date.now();
    const hits = (buckets.get(key) || []).filter((t) => now - t < windowMs);
    if (hits.length >= maxRequests) {
      return res.status(429).json({
        success: false,
        error: 'Too many requests. Please wait a moment and try again.',
      });
    }
    hits.push(now);
    buckets.set(key, hits);
    // Periodic pruning
    if (buckets.size > 5000) {
      for (const [k, v] of buckets.entries()) {
        if (v.every((t) => now - t >= windowMs)) buckets.delete(k);
      }
    }
    next();
  };
}

function extractToken(req: express.Request): string {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  if (req.headers.cookie) {
    for (const part of req.headers.cookie.split(';')) {
      const [k, ...rest] = part.trim().split('=');
      if (k === 'agrione_session' && rest.length) {
        return decodeURIComponent(rest.join('=')).trim();
      }
    }
  }
  return '';
}

interface AuthedRequest extends express.Request {
  mpUser?: MarketplaceUser;
  rawBody?: Buffer;
}

/**
 * Light Origin check for cookie-authenticated mutating requests.
 */
function verifyOriginIfCookieAuth(req: express.Request): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  if (req.headers.authorization?.startsWith('Bearer ')) return true;
  if (req.headers['x-requested-with']) return true;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host;
    const reqHost = (req.headers['x-forwarded-host'] as string) || req.headers.host || '';
    if (!reqHost) return true;
    return originHost === reqHost.split(',')[0].trim();
  } catch {
    return false;
  }
}

async function requireAuth(req: AuthedRequest, res: express.Response, next: express.NextFunction) {
  try {
    if (!verifyOriginIfCookieAuth(req)) {
      return res.status(403).json({ success: false, error: 'Cross-origin request blocked.' });
    }
    const token = extractToken(req);
    const user = await getAuthenticatedMarketplaceUser(token);
    if (!user) {
      return res.status(401).json({ success: false, error: 'Authentication required. Please sign in.' });
    }
    req.mpUser = user;
    next();
  } catch (err: any) {
    console.error('[Marketplace Auth Error]:', err?.message || err);
    res.status(500).json({ success: false, error: 'Authentication verification failed.' });
  }
}

async function optionalAuth(req: AuthedRequest, _res: express.Response, next: express.NextFunction) {
  try {
    const token = extractToken(req);
    if (token) {
      req.mpUser = (await getAuthenticatedMarketplaceUser(token)) ?? undefined;
    }
  } catch {
    // Proceed unauthenticated
  }
  next();
}

function requireAdmin(req: AuthedRequest, res: express.Response, next: express.NextFunction) {
  if (!req.mpUser || req.mpUser.role !== 'ADMIN') {
    return res.status(403).json({ success: false, error: 'Administrator privileges required.' });
  }
  next();
}

async function getFarmerByUserId(userId: string) {
  return mpQueryOne<any>(`SELECT * FROM marketplace_farmers WHERE user_id = $1`, [userId]);
}

function cleanStr(val: any, maxLen = 255): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function parsePositiveNum(val: any): number | null {
  const n = typeof val === 'number' ? val : parseFloat(String(val));
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

function parseNonNegNum(val: any): number | null {
  const n = typeof val === 'number' ? val : parseFloat(String(val));
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

const VALID_SELLER_ORDER_STATUSES = [
  'PENDING',
  'CONFIRMED',
  'PROCESSING',
  'READY_FOR_DISPATCH',
  'SHIPPED',
  'DELIVERED',
  'CANCELLED',
  'REFUNDED',
];

const VALID_PRODUCT_STATUSES = [
  'DRAFT',
  'PENDING_REVIEW',
  'APPROVED',
  'REJECTED',
  'OUT_OF_STOCK',
  'ARCHIVED',
];

const VALID_UNIT_TYPES = ['kg', 'gram', 'quintal', 'ton', 'litre', 'ml', 'packet', 'bundle', 'dozen', 'bag', 'box', 'piece'];

const VALID_FARM_DOC_TYPES = ['IDENTITY', 'LAND_OWNERSHIP', 'FARMER_REGISTRATION', 'FARM_PHOTO', 'OTHER'];

async function enrichProducts(rows: any[]): Promise<any[]> {
  if (!rows.length) return [];
  const productIds = rows.map((r) => r.id);
  const placeholders = productIds.map((_, i) => `$${i + 1}`).join(',');

  const images = await mpQuery<any>(
    `SELECT id, product_id, original_name, mime_type, is_primary, display_order
     FROM product_images WHERE product_id IN (${placeholders}) ORDER BY is_primary DESC, display_order ASC`,
    productIds
  );

  const certs = await mpQuery<any>(
    `SELECT id, product_id, certification_type, certification_number, issuing_authority, issue_date, expiry_date, verification_status, verified_at
     FROM product_certifications WHERE product_id IN (${placeholders}) ORDER BY created_at DESC`,
    productIds
  );

  const reviewStats = await mpQuery<any>(
    `SELECT product_id, AVG(rating) as avg_rating, COUNT(*) as review_count
     FROM marketplace_reviews WHERE product_id IN (${placeholders}) GROUP BY product_id`,
    productIds
  );

  const imgMap = new Map<string, any[]>();
  for (const img of images) {
    const arr = imgMap.get(img.product_id) || [];
    arr.push({
      id: img.id,
      url: `/api/marketplace/media/product/${img.id}`,
      original_name: img.original_name,
      is_primary: toBool(img.is_primary),
    });
    imgMap.set(img.product_id, arr);
  }

  const certMap = new Map<string, any[]>();
  for (const c of certs) {
    const expired = c.verification_status === 'APPROVED' && isExpiredDate(c.expiry_date);
    const arr = certMap.get(c.product_id) || [];
    arr.push({
      ...c,
      effective_status: expired ? 'EXPIRED' : c.verification_status,
      is_verified: c.verification_status === 'APPROVED' && !expired,
    });
    certMap.set(c.product_id, arr);
  }

  const revMap = new Map<string, { avg_rating: number; review_count: number }>();
  for (const rv of reviewStats) {
    revMap.set(rv.product_id, {
      avg_rating: Number(Number(rv.avg_rating || 0).toFixed(1)),
      review_count: Number(rv.review_count || 0),
    });
  }

  return rows.map((r) => {
    const productCerts = certMap.get(r.id) || [];
    const verifiedCerts = productCerts.filter((c) => c.is_verified);
    const stats = revMap.get(r.id) || { avg_rating: 0, review_count: 0 };
    const isVerifiedFarm = r.farmer_verification_status === 'APPROVED' && !toBool(r.farmer_is_suspended);
    return {
      ...r,
      price_per_unit: Number(r.price_per_unit),
      available_quantity: Number(r.available_quantity),
      min_order_quantity: Number(r.min_order_quantity),
      images: imgMap.get(r.id) || [],
      certifications: productCerts,
      verified_certifications: verifiedCerts,
      // Strict separate verification states
      is_verified_farm: isVerifiedFarm,
      is_admin_reviewed_product: r.listing_status === 'APPROVED',
      has_verified_certification: verifiedCerts.length > 0,
      avg_rating: stats.avg_rating,
      review_count: stats.review_count,
    };
  });
}

async function syncParentOrderStatus(orderId: string, tx?: any): Promise<string> {
  const exec = tx
    ? { query: tx.query.bind(tx), execute: tx.execute.bind(tx) }
    : { query: mpQuery, execute: mpExecute };

  const sellerOrders = await exec.query(
    `SELECT status FROM marketplace_seller_orders WHERE order_id = $1`,
    [orderId]
  );
  const statuses: string[] = sellerOrders.map((s: any) => s.status);
  if (!statuses.length) return 'PENDING';

  let derived = 'PENDING';
  if (statuses.every((s) => s === 'CANCELLED')) derived = 'CANCELLED';
  else if (statuses.every((s) => s === 'REFUNDED' || s === 'CANCELLED')) derived = 'REFUNDED';
  else if (statuses.every((s) => s === 'DELIVERED' || s === 'CANCELLED')) derived = 'DELIVERED';
  else if (statuses.some((s) => s === 'SHIPPED')) derived = 'SHIPPED';
  else if (statuses.some((s) => s === 'READY_FOR_DISPATCH')) derived = 'READY_FOR_DISPATCH';
  else if (statuses.some((s) => s === 'PROCESSING')) derived = 'PROCESSING';
  else if (statuses.some((s) => s === 'CONFIRMED')) derived = 'CONFIRMED';

  await exec.execute(
    `UPDATE marketplace_orders SET order_status = $1, updated_at = $2 WHERE id = $3`,
    [derived, nowIso(), orderId]
  );
  return derived;
}

async function checkIsAdminConfigured(): Promise<{ hasAdminInDb: boolean; hasEnvAdmin: boolean; hasPasscode: boolean }> {
  const existingAdmin = await mpQueryOne<{ id: string }>(`SELECT id FROM users WHERE role = 'ADMIN' LIMIT 1`);
  const storedHash = await getSetting('admin_passcode_hash', '');
  const hasEnvAdmin = getAdminEmailAllowlist().length > 0;
  const hasPasscode = !!(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim()) || !!storedHash;
  return {
    hasAdminInDb: !!existingAdmin,
    hasEnvAdmin,
    hasPasscode,
  };
}

export function createMarketplaceRouter(): express.Router {
  const router = express.Router();
  const generalLimiter = makeRateLimiter(60_000, 180);
  const writeLimiter = makeRateLimiter(60_000, 45);
  const paymentLimiter = makeRateLimiter(60_000, 20);

  router.use(generalLimiter);
  router.use(async (_req, _res, next) => {
    try {
      await ensureMarketplaceSchema();
      next();
    } catch (err: any) {
      console.error('[Marketplace Schema Init Error]:', err?.message || err);
      _res.status(500).json({ success: false, error: 'Marketplace database initialization failed.' });
    }
  });

  // ----------------- Public Config & Categories ----------------- //

  router.get('/config', async (_req, res) => {
    try {
      const settings = await getAllSettings();
      const razorpayKeyId = (process.env.RAZORPAY_KEY_ID || '').trim();
      const razorpaySecretSet = !!(process.env.RAZORPAY_KEY_SECRET || '').trim();
      const adminState = await checkIsAdminConfigured();
      res.json({
        success: true,
        db_engine: getActiveDbEngine(),
        settings: {
          commission_rate_pct: parseFloat(settings.commission_rate_pct || '5'),
          delivery_fee_flat: parseFloat(settings.delivery_fee_flat || '60'),
          free_delivery_threshold: parseFloat(settings.free_delivery_threshold || '1500'),
          cod_enabled: toBool(settings.cod_enabled),
          cancellation_policy: settings.cancellation_policy,
          delivery_policy: settings.delivery_policy,
          marketplace_notice: settings.marketplace_notice,
        },
        payments: {
          razorpay_enabled: !!(razorpayKeyId && razorpaySecretSet),
          razorpay_key_id: razorpayKeyId || null,
          cod_enabled: toBool(settings.cod_enabled),
        },
        admin_setup_required: !adminState.hasAdminInDb && !adminState.hasEnvAdmin && !adminState.hasPasscode,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/categories', async (_req, res) => {
    try {
      const categories = await mpQuery<any>(
        `SELECT id, slug, name, description, icon_name, display_order, is_active
         FROM marketplace_categories WHERE is_active = $1 ORDER BY display_order ASC, name ASC`,
        [true]
      );
      // Include approved product counts per category
      const counts = await mpQuery<any>(
        `SELECT category_id, COUNT(*) as cnt FROM marketplace_products p
         JOIN marketplace_farmers f ON p.farmer_id = f.id
         WHERE p.listing_status = 'APPROVED' AND f.verification_status = 'APPROVED' AND f.is_suspended = $1
         GROUP BY category_id`,
        [false]
      );
      const countMap = new Map(counts.map((c: any) => [c.category_id, Number(c.cnt)]));
      res.json({
        success: true,
        categories: categories.map((c: any) => ({
          ...c,
          is_active: toBool(c.is_active),
          product_count: countMap.get(c.id) || 0,
        })),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ----------------- Authenticated Session Context ----------------- //

  router.get('/me', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.mpUser!;
      const farmer = await getFarmerByUserId(user.id);
      const cartRow = await mpQueryOne<{ id: string }>(
        `SELECT id FROM marketplace_carts WHERE user_id = $1`,
        [user.id]
      );
      let cartCount = 0;
      if (cartRow) {
        const cnt = await mpQueryOne<{ cnt: number }>(
          `SELECT COUNT(*) as cnt FROM marketplace_cart_items WHERE cart_id = $1`,
          [cartRow.id]
        );
        cartCount = Number(cnt?.cnt || 0);
      }
      const unreadRow = await mpQueryOne<{ cnt: number }>(
        `SELECT COUNT(*) as cnt FROM marketplace_notifications WHERE user_id = $1 AND is_read = $2`,
        [user.id, false]
      );
      const adminState = await checkIsAdminConfigured();

      res.json({
        success: true,
        user,
        farmer_profile: farmer
          ? {
              ...farmer,
              is_verified_farm: farmer.verification_status === 'APPROVED' && !toBool(farmer.is_suspended),
              is_suspended: toBool(farmer.is_suspended),
              farm_image_ids: (() => {
                try {
                  return JSON.parse(farmer.farm_image_ids || '[]');
                } catch {
                  return [];
                }
              })(),
            }
          : null,
        cart_count: cartCount,
        unread_notifications: Number(unreadRow?.cnt || 0),
        admin_setup_required: !adminState.hasAdminInDb && !adminState.hasEnvAdmin && !adminState.hasPasscode,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ----------------- Notifications ----------------- //

  router.get('/notifications', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const notifications = await mpQuery<any>(
        `SELECT id, type, title, message, entity_type, entity_id, is_read, created_at
         FROM marketplace_notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [req.mpUser!.id]
      );
      res.json({
        success: true,
        notifications: notifications.map((n: any) => ({ ...n, is_read: toBool(n.is_read) })),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.post('/notifications/read', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const id = cleanStr(req.body?.id, 64);
      if (id) {
        await mpExecute(
          `UPDATE marketplace_notifications SET is_read = $1 WHERE id = $2 AND user_id = $3`,
          [true, id, req.mpUser!.id]
        );
      } else {
        await mpExecute(
          `UPDATE marketplace_notifications SET is_read = $1 WHERE user_id = $2`,
          [true, req.mpUser!.id]
        );
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ----------------- Media & Private Document Delivery ----------------- //

  router.get('/media/:kind/:id', async (req, res) => {
    try {
      const { kind, id } = req.params;
      let record: { storage_key: string; mime_type: string } | null = null;

      if (kind === 'product') {
        record = await mpQueryOne(
          `SELECT storage_key, mime_type FROM product_images WHERE id = $1`,
          [id]
        );
      } else if (kind === 'farm') {
        record = await mpQueryOne(
          `SELECT storage_key, mime_type FROM farm_verification_documents WHERE id = $1 AND is_public_photo = $2`,
          [id, true]
        );
      }

      if (!record) return res.status(404).end();
      const filePath = resolveSafeFilePath(record.storage_key);
      if (!filePath) return res.status(404).end();

      res.setHeader('Content-Type', record.mime_type);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.sendFile(filePath);
    } catch {
      res.status(500).end();
    }
  });

  router.get('/documents/:kind/:id/file', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const { kind, id } = req.params;
      const user = req.mpUser!;

      if (kind === 'farm') {
        const doc = await mpQueryOne<any>(
          `SELECT d.*, f.user_id as owner_user_id
           FROM farm_verification_documents d
           JOIN marketplace_farmers f ON d.farmer_id = f.id
           WHERE d.id = $1`,
          [id]
        );
        if (!doc) return res.status(404).json({ success: false, error: 'Document not found.' });
        if (doc.owner_user_id !== user.id && user.role !== 'ADMIN') {
          return res.status(403).json({ success: false, error: 'Not authorized to access this document.' });
        }
        const filePath = resolveSafeFilePath(doc.storage_key);
        if (!filePath) return res.status(404).json({ success: false, error: 'Stored file missing.' });

        res.setHeader('Content-Type', doc.mime_type);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', `inline; filename="${doc.original_name.replace(/"/g, '')}"`);
        res.setHeader('Cache-Control', 'private, no-store');
        return res.sendFile(filePath);
      }

      if (kind === 'certification') {
        const doc = await mpQueryOne<any>(
          `SELECT d.*, f.user_id as owner_user_id
           FROM certification_documents d
           JOIN product_certifications c ON d.certification_id = c.id
           JOIN marketplace_farmers f ON c.farmer_id = f.id
           WHERE d.id = $1`,
          [id]
        );
        if (!doc) return res.status(404).json({ success: false, error: 'Document not found.' });
        if (doc.owner_user_id !== user.id && user.role !== 'ADMIN') {
          return res.status(403).json({ success: false, error: 'Not authorized to access this document.' });
        }
        const filePath = resolveSafeFilePath(doc.storage_key);
        if (!filePath) return res.status(404).json({ success: false, error: 'Stored file missing.' });

        res.setHeader('Content-Type', doc.mime_type);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', `inline; filename="${doc.original_name.replace(/"/g, '')}"`);
        res.setHeader('Cache-Control', 'private, no-store');
        return res.sendFile(filePath);
      }

      return res.status(400).json({ success: false, error: 'Invalid document kind.' });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ----------------- Verified Farmers Public Showcase ----------------- //

  router.get('/farmers/verified', async (_req, res) => {
    try {
      const farmers = await mpQuery<any>(
        `SELECT f.id, f.full_name, f.farm_name, f.state, f.district, f.village,
                f.farm_size, f.farm_size_unit, f.primary_activities, f.farming_experience_years,
                f.farming_methods, f.farm_description, f.farm_image_ids, f.verified_at,
                (SELECT COUNT(*) FROM marketplace_products p WHERE p.farmer_id = f.id AND p.listing_status = 'APPROVED') as active_products
         FROM marketplace_farmers f
         WHERE f.verification_status = 'APPROVED' AND f.is_suspended = $1
         ORDER BY f.verified_at DESC LIMIT 20`,
        [false]
      );
      res.json({
        success: true,
        farmers: farmers.map((f: any) => ({
          ...f,
          is_verified_farm: true,
          active_products: Number(f.active_products || 0),
          farm_photos: (() => {
            try {
              const ids = JSON.parse(f.farm_image_ids || '[]') as string[];
              return ids.map((id) => `/api/marketplace/media/farm/${id}`);
            } catch {
              return [];
            }
          })(),
        })),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ----------------- Farmer Registration & Verification ----------------- //

  router.post('/farmers/register', requireAuth, writeLimiter, async (req: AuthedRequest, res) => {
    try {
      const user = req.mpUser!;
      const body = req.body || {};

      const full_name = cleanStr(body.full_name, 200) || user.name;
      const email = cleanStr(body.email, 255) || user.email;
      const mobile_number = cleanStr(body.mobile_number, 30);
      const farm_name = cleanStr(body.farm_name, 200);
      const farm_address = cleanStr(body.farm_address, 500);
      const state = cleanStr(body.state, 100);
      const district = cleanStr(body.district, 100);
      const village = cleanStr(body.village, 120);
      const pin_code = cleanStr(body.pin_code, 20);
      const latitude = body.latitude !== undefined && body.latitude !== '' ? parseFloat(body.latitude) : null;
      const longitude = body.longitude !== undefined && body.longitude !== '' ? parseFloat(body.longitude) : null;
      const farm_size = parsePositiveNum(body.farm_size);
      const farm_size_unit = ['acres', 'hectares', 'bigha', 'guntha'].includes(body.farm_size_unit)
        ? body.farm_size_unit
        : 'acres';
      const primary_activities = cleanStr(body.primary_activities, 300);
      const farming_experience_years = Math.max(0, Math.min(90, parseInt(body.farming_experience_years || '0', 10) || 0));
      const farming_methods = cleanStr(body.farming_methods, 120);
      const farm_description = cleanStr(body.farm_description, 1500);

      if (!full_name || !email || !mobile_number || !farm_name || !farm_address || !state || !district || !pin_code) {
        return res.status(400).json({ success: false, error: 'Please complete all required farmer and farm address fields.' });
      }
      if (!/^[0-9+\-\s()]{8,20}$/.test(mobile_number)) {
        return res.status(400).json({ success: false, error: 'Please enter a valid mobile number.' });
      }
      if (!farm_size) {
        return res.status(400).json({ success: false, error: 'Farm size must be a positive number.' });
      }
      if (!primary_activities || !farming_methods) {
        return res.status(400).json({ success: false, error: 'Primary agricultural activities and farming methods are required.' });
      }
      if (latitude !== null && (Number.isNaN(latitude) || latitude < -90 || latitude > 90)) {
        return res.status(400).json({ success: false, error: 'Invalid latitude coordinates.' });
      }
      if (longitude !== null && (Number.isNaN(longitude) || longitude < -180 || longitude > 180)) {
        return res.status(400).json({ success: false, error: 'Invalid longitude coordinates.' });
      }

      const existing = await getFarmerByUserId(user.id);
      const ts = nowIso();

      if (existing) {
        // Re-submission allowed if REJECTED or updating details; never self-approves!
        const nextStatus = existing.verification_status === 'REJECTED' ? 'PENDING' : existing.verification_status;
        await mpExecute(
          `UPDATE marketplace_farmers SET
            full_name=$1, email=$2, mobile_number=$3, farm_name=$4, farm_address=$5,
            state=$6, district=$7, village=$8, pin_code=$9, latitude=$10, longitude=$11,
            farm_size=$12, farm_size_unit=$13, primary_activities=$14, farming_experience_years=$15,
            farming_methods=$16, farm_description=$17, verification_status=$18, updated_at=$19
           WHERE id=$20 AND user_id=$21`,
          [
            full_name, email, mobile_number, farm_name, farm_address,
            state, district, village, pin_code, latitude, longitude,
            farm_size, farm_size_unit, primary_activities, farming_experience_years,
            farming_methods, farm_description, nextStatus, ts,
            existing.id, user.id,
          ]
        );
        const updated = await getFarmerByUserId(user.id);
        return res.json({
          success: true,
          farmer: updated,
          message: nextStatus === 'PENDING' && existing.verification_status === 'REJECTED'
            ? 'Application resubmitted for administrator review.'
            : 'Farmer profile updated.',
        });
      }

      const farmerId = genId('frm');
      await mpExecute(
        `INSERT INTO marketplace_farmers (
          id, user_id, full_name, email, mobile_number, farm_name, farm_address,
          state, district, village, pin_code, latitude, longitude,
          farm_size, farm_size_unit, primary_activities, farming_experience_years,
          farming_methods, farm_description, verification_status, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'PENDING',$20,$21)`,
        [
          farmerId, user.id, full_name, email, mobile_number, farm_name, farm_address,
          state, district, village, pin_code, latitude, longitude,
          farm_size, farm_size_unit, primary_activities, farming_experience_years,
          farming_methods, farm_description, ts, ts,
        ]
      );

      await createNotification(
        user.id,
        'FARMER_REGISTERED',
        'Farmer Application Received',
        `Your application for "${farm_name}" has been received and is pending administrator review. Please upload your verification documents to expedite approval.`,
        'farmer',
        farmerId
      );
      await notifyAdmins(
        'ADMIN_NEW_FARMER',
        'New Farmer Registration',
        `${full_name} submitted a farm verification application for "${farm_name}" (${district}, ${state}).`,
        'farmer',
        farmerId
      );

      const created = await getFarmerByUserId(user.id);
      res.status(201).json({
        success: true,
        farmer: created,
        message: 'Registration submitted. Your application status is PENDING until reviewed by an administrator.',
      });
    } catch (err: any) {
      console.error('[Farmer Register Error]:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/farmers/profile', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const farmer = await getFarmerByUserId(req.mpUser!.id);
      if (!farmer) {
        return res.json({ success: true, registered: false, farmer: null, documents: [] });
      }
      const docs = await mpQuery<any>(
        `SELECT id, document_type, original_name, mime_type, size_bytes, is_public_photo, status, review_notes, uploaded_at
         FROM farm_verification_documents WHERE farmer_id = $1 ORDER BY uploaded_at DESC`,
        [farmer.id]
      );
      res.json({
        success: true,
        registered: true,
        farmer: {
          ...farmer,
          is_verified_farm: farmer.verification_status === 'APPROVED' && !toBool(farmer.is_suspended),
          is_suspended: toBool(farmer.is_suspended),
        },
        documents: docs.map((d: any) => ({
          ...d,
          is_public_photo: toBool(d.is_public_photo),
          url: toBool(d.is_public_photo)
            ? `/api/marketplace/media/farm/${d.id}`
            : `/api/marketplace/documents/farm/${d.id}/file`,
        })),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.put('/farmers/profile', requireAuth, writeLimiter, async (req: AuthedRequest, res) => {
    try {
      const user = req.mpUser!;
      const existing = await getFarmerByUserId(user.id);
      if (!existing) {
        return res.status(404).json({ success: false, error: 'Farmer profile not found. Register first.' });
      }
      const b = req.body || {};
      const farm_name = cleanStr(b.farm_name, 200) || existing.farm_name;
      const mobile_number = cleanStr(b.mobile_number, 30) || existing.mobile_number;
      const farm_description = b.farm_description !== undefined ? cleanStr(b.farm_description, 1500) : existing.farm_description;
      const primary_activities = cleanStr(b.primary_activities, 300) || existing.primary_activities;
      const farming_methods = cleanStr(b.farming_methods, 120) || existing.farming_methods;

      await mpExecute(
        `UPDATE marketplace_farmers SET farm_name=$1, mobile_number=$2, farm_description=$3, primary_activities=$4, farming_methods=$5, updated_at=$6
         WHERE id=$7 AND user_id=$8`,
        [farm_name, mobile_number, farm_description, primary_activities, farming_methods, nowIso(), existing.id, user.id]
      );
      const updated = await getFarmerByUserId(user.id);
      res.json({ success: true, farmer: updated });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.post('/farmers/documents', requireAuth, writeLimiter, uploadDoc.single('file'), async (req: AuthedRequest, res) => {
    try {
      const user = req.mpUser!;
      const farmer = await getFarmerByUserId(user.id);
      if (!farmer) {
        return res.status(400).json({ success: false, error: 'Please submit your farmer registration first.' });
      }
      if (!req.file) {
        return res.status(400).json({ success: false, error: 'Please attach a document or photo file.' });
      }
      const docType = cleanStr(req.body?.document_type, 60).toUpperCase() || 'OTHER';
      if (!VALID_FARM_DOC_TYPES.includes(docType)) {
        return res.status(400).json({ success: false, error: 'Invalid document type.' });
      }
      const isPublicPhoto = docType === 'FARM_PHOTO';
      const saved = saveValidatedFile(
        req.file.buffer,
        req.file.originalname,
        req.file.mimetype,
        isPublicPhoto ? 'image' : 'document'
      );
      if (!saved.ok) {
        return res.status(400).json({ success: false, error: saved.error });
      }

      const docId = genId('fdoc');
      await mpExecute(
        `INSERT INTO farm_verification_documents (id, farmer_id, document_type, original_name, storage_key, mime_type, size_bytes, sha256_hash, is_public_photo, status, uploaded_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'SUBMITTED',$10)`,
        [
          docId, farmer.id, docType, saved.meta.originalName, saved.meta.storageKey,
          saved.meta.mimeType, saved.meta.sizeBytes, saved.meta.sha256Hash, isPublicPhoto, nowIso(),
        ]
      );

      if (isPublicPhoto) {
        let imgIds: string[] = [];
        try {
          imgIds = JSON.parse(farmer.farm_image_ids || '[]');
        } catch {
          imgIds = [];
        }
        imgIds.push(docId);
        await mpExecute(
          `UPDATE marketplace_farmers SET farm_image_ids = $1, updated_at = $2 WHERE id = $3`,
          [JSON.stringify(imgIds), nowIso(), farmer.id]
        );
      }

      res.status(201).json({
        success: true,
        document: {
          id: docId,
          document_type: docType,
          original_name: saved.meta.originalName,
          mime_type: saved.meta.mimeType,
          size_bytes: saved.meta.sizeBytes,
          is_public_photo: isPublicPhoto,
          status: 'SUBMITTED',
          url: isPublicPhoto
            ? `/api/marketplace/media/farm/${docId}`
            : `/api/marketplace/documents/farm/${docId}/file`,
        },
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.delete('/farmers/documents/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const farmer = await getFarmerByUserId(req.mpUser!.id);
      if (!farmer) return res.status(404).json({ success: false, error: 'Farmer profile not found.' });
      const doc = await mpQueryOne<any>(
        `SELECT * FROM farm_verification_documents WHERE id = $1 AND farmer_id = $2`,
        [req.params.id, farmer.id]
      );
      if (!doc) return res.status(404).json({ success: false, error: 'Document not found.' });
      await mpExecute(`DELETE FROM farm_verification_documents WHERE id = $1`, [doc.id]);
      deleteStoredFile(doc.storage_key);
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/farmers/verification-status', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const farmer = await getFarmerByUserId(req.mpUser!.id);
      if (!farmer) {
        return res.json({ success: true, registered: false, status: 'NOT_REGISTERED', is_verified_farm: false });
      }
      res.json({
        success: true,
        registered: true,
        status: farmer.verification_status,
        is_verified_farm: farmer.verification_status === 'APPROVED' && !toBool(farmer.is_suspended),
        is_suspended: toBool(farmer.is_suspended),
        verification_notes: farmer.verification_notes,
        rejection_reason: farmer.rejection_reason,
        additional_docs_requested: farmer.additional_docs_requested,
        verified_at: farmer.verified_at,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ----------------- Seller Dashboard & Seller Products ----------------- //

  router.get('/seller/dashboard', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const farmer = await getFarmerByUserId(req.mpUser!.id);
      if (!farmer) {
        return res.json({ success: true, registered: false, stats: null });
      }
      const products = await mpQuery<any>(
        `SELECT listing_status, available_quantity FROM marketplace_products WHERE farmer_id = $1`,
        [farmer.id]
      );
      const sellerOrders = await mpQuery<any>(
        `SELECT so.status, so.seller_payout_amount, so.subtotal_amount, o.payment_status
         FROM marketplace_seller_orders so
         JOIN marketplace_orders o ON so.order_id = o.id
         WHERE so.farmer_id = $1`,
        [farmer.id]
      );

      const totalProducts = products.length;
      const activeProducts = products.filter((p: any) => p.listing_status === 'APPROVED').length;
      const pendingProducts = products.filter((p: any) => p.listing_status === 'PENDING_REVIEW').length;
      const availableInventory = products
        .filter((p: any) => p.listing_status === 'APPROVED')
        .reduce((sum: number, p: any) => sum + Number(p.available_quantity || 0), 0);

      const totalOrders = sellerOrders.length;
      const pendingOrders = sellerOrders.filter((o: any) =>
        ['PENDING', 'CONFIRMED', 'PROCESSING', 'READY_FOR_DISPATCH', 'SHIPPED'].includes(o.status)
      ).length;
      const completedOrders = sellerOrders.filter((o: any) => o.status === 'DELIVERED').length;
      const totalRevenue = sellerOrders
        .filter((o: any) => o.status !== 'CANCELLED' && o.status !== 'REFUNDED')
        .reduce((sum: number, o: any) => sum + Number(o.seller_payout_amount || 0), 0);

      res.json({
        success: true,
        registered: true,
        farmer_status: farmer.verification_status,
        is_verified_farm: farmer.verification_status === 'APPROVED' && !toBool(farmer.is_suspended),
        stats: {
          total_products: totalProducts,
          active_products: activeProducts,
          pending_products: pendingProducts,
          total_orders: totalOrders,
          pending_orders: pendingOrders,
          completed_orders: completedOrders,
          total_revenue: Number(totalRevenue.toFixed(2)),
          available_inventory: Number(availableInventory.toFixed(2)),
        },
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/seller/products', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const farmer = await getFarmerByUserId(req.mpUser!.id);
      if (!farmer) return res.json({ success: true, products: [] });
      const rows = await mpQuery<any>(
        `SELECT p.*, c.name as category_name, f.farm_name, f.full_name as farmer_name,
                f.verification_status as farmer_verification_status, f.is_suspended as farmer_is_suspended
         FROM marketplace_products p
         JOIN marketplace_categories c ON p.category_id = c.id
         JOIN marketplace_farmers f ON p.farmer_id = f.id
         WHERE p.farmer_id = $1
         ORDER BY p.updated_at DESC`,
        [farmer.id]
      );
      res.json({ success: true, products: await enrichProducts(rows) });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ----------------- Public Products Catalog ----------------- //

  router.get('/products', async (req, res) => {
    try {
      const q = cleanStr(req.query.q, 120);
      const category = cleanStr(req.query.category, 80);
      const location = cleanStr(req.query.location, 100);
      const farmingMethod = cleanStr(req.query.farming_method, 100);
      const minPrice = req.query.min_price ? parseFloat(String(req.query.min_price)) : null;
      const maxPrice = req.query.max_price ? parseFloat(String(req.query.max_price)) : null;
      const availability = cleanStr(req.query.availability, 40);
      const verifiedFarmOnly = req.query.verified_farmers === 'true';
      const certifiedOnly = req.query.certified_only === 'true';
      const sort = cleanStr(req.query.sort, 40) || 'newest';

      const params: any[] = [false];
      let sql = `
        SELECT p.*, c.name as category_name, c.slug as category_slug,
               f.farm_name, f.full_name as farmer_name, f.state as farm_state, f.district as farm_district,
               f.verification_status as farmer_verification_status, f.is_suspended as farmer_is_suspended
        FROM marketplace_products p
        JOIN marketplace_categories c ON p.category_id = c.id
        JOIN marketplace_farmers f ON p.farmer_id = f.id
        WHERE p.listing_status = 'APPROVED' AND f.is_suspended = $1
      `;

      if (verifiedFarmOnly) {
        sql += ` AND f.verification_status = 'APPROVED'`;
      } else {
        // Public marketplace only shows products from approved farmers
        sql += ` AND f.verification_status = 'APPROVED'`;
      }

      if (q) {
        params.push(`%${q.toLowerCase()}%`);
        sql += ` AND (LOWER(p.name) LIKE $${params.length} OR LOWER(p.description) LIKE $${params.length} OR LOWER(f.farm_name) LIKE $${params.length})`;
      }
      if (category && category !== 'all') {
        params.push(category);
        sql += ` AND (c.id = $${params.length} OR c.slug = $${params.length})`;
      }
      if (location) {
        params.push(`%${location.toLowerCase()}%`);
        sql += ` AND (LOWER(p.farm_location) LIKE $${params.length} OR LOWER(f.state) LIKE $${params.length} OR LOWER(f.district) LIKE $${params.length})`;
      }
      if (farmingMethod && farmingMethod !== 'all') {
        params.push(`%${farmingMethod.toLowerCase()}%`);
        sql += ` AND LOWER(p.farming_method) LIKE $${params.length}`;
      }
      if (minPrice !== null && Number.isFinite(minPrice)) {
        params.push(minPrice);
        sql += ` AND p.price_per_unit >= $${params.length}`;
      }
      if (maxPrice !== null && Number.isFinite(maxPrice)) {
        params.push(maxPrice);
        sql += ` AND p.price_per_unit <= $${params.length}`;
      }
      if (availability === 'in_stock') {
        sql += ` AND p.available_quantity > 0`;
      }

      if (sort === 'price_asc') sql += ` ORDER BY p.price_per_unit ASC`;
      else if (sort === 'price_desc') sql += ` ORDER BY p.price_per_unit DESC`;
      else if (sort === 'popular') sql += ` ORDER BY p.order_count DESC, p.view_count DESC`;
      else sql += ` ORDER BY p.created_at DESC`;

      const rows = await mpQuery<any>(sql, params);
      let enriched = await enrichProducts(rows);
      if (certifiedOnly) {
        enriched = enriched.filter((p) => p.has_verified_certification);
      }

      res.json({ success: true, products: enriched, total: enriched.length });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/products/:id', optionalAuth, async (req: AuthedRequest, res) => {
    try {
      const row = await mpQueryOne<any>(
        `SELECT p.*, c.name as category_name, c.slug as category_slug,
                f.farm_name, f.full_name as farmer_name, f.state as farm_state,
                f.district as farm_district, f.village as farm_village, f.farming_experience_years,
                f.verification_status as farmer_verification_status, f.is_suspended as farmer_is_suspended,
                f.user_id as farmer_user_id
         FROM marketplace_products p
         JOIN marketplace_categories c ON p.category_id = c.id
         JOIN marketplace_farmers f ON p.farmer_id = f.id
         WHERE p.id = $1`,
        [req.params.id]
      );
      if (!row) return res.status(404).json({ success: false, error: 'Product not found.' });

      const user = req.mpUser;
      const isOwner = user && user.id === row.farmer_user_id;
      const isAdmin = user && user.role === 'ADMIN';
      const isPublic = row.listing_status === 'APPROVED' && row.farmer_verification_status === 'APPROVED' && !toBool(row.farmer_is_suspended);
      if (!isPublic && !isOwner && !isAdmin) {
        return res.status(404).json({ success: false, error: 'Product not available.' });
      }

      // Increment view count safely for public views
      if (!isOwner) {
        await mpExecute(`UPDATE marketplace_products SET view_count = view_count + 1 WHERE id = $1`, [row.id]);
      }

      const [product] = await enrichProducts([row]);
      const reviews = await mpQuery<any>(
        `SELECT r.id, r.rating, r.comment, r.created_at, u.name as reviewer_name
         FROM marketplace_reviews r
         JOIN users u ON r.user_id = u.id
         WHERE r.product_id = $1 ORDER BY r.created_at DESC LIMIT 30`,
        [row.id]
      );

      res.json({ success: true, product: { ...product, reviews } });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Create Product (APPROVED, non-suspended farmer only)
  router.post('/products', requireAuth, writeLimiter, async (req: AuthedRequest, res) => {
    try {
      const farmer = await getFarmerByUserId(req.mpUser!.id);
      if (!farmer) {
        return res.status(403).json({ success: false, error: 'Register and verify your farm before listing products.' });
      }
      if (farmer.verification_status !== 'APPROVED' || toBool(farmer.is_suspended)) {
        return res.status(403).json({
          success: false,
          error: 'Only admin-approved farms can publish products. Current status: ' + farmer.verification_status,
        });
      }

      const b = req.body || {};
      const category_id = cleanStr(b.category_id, 64);
      const name = cleanStr(b.name, 220);
      const description = cleanStr(b.description, 3000);
      const price_per_unit = parsePositiveNum(b.price_per_unit);
      const unit_type = cleanStr(b.unit_type, 40).toLowerCase();
      const available_quantity = parseNonNegNum(b.available_quantity);
      const min_order_quantity = parsePositiveNum(b.min_order_quantity ?? 1) ?? 1;
      const harvest_date = cleanStr(b.harvest_date, 40);
      const expected_availability = cleanStr(b.expected_availability, 120);
      const farm_location = cleanStr(b.farm_location, 255) || `${farmer.district}, ${farmer.state}`;
      const farming_method = cleanStr(b.farming_method, 100) || farmer.farming_methods;
      const storage_info = cleanStr(b.storage_info, 500);
      const delivery_availability = cleanStr(b.delivery_availability, 200) || 'Regional Delivery Available';
      const certification_claim = cleanStr(b.certification_claim, 120);
      const requestedStatus = b.save_as_draft ? 'DRAFT' : 'PENDING_REVIEW';

      if (!category_id || !name || !description || !price_per_unit || available_quantity === null) {
        return res.status(400).json({ success: false, error: 'Category, name, description, price, and quantity are required.' });
      }
      if (!VALID_UNIT_TYPES.includes(unit_type)) {
        return res.status(400).json({ success: false, error: 'Invalid unit type.' });
      }
      const catExists = await mpQueryOne(`SELECT id FROM marketplace_categories WHERE id = $1`, [category_id]);
      if (!catExists) {
        return res.status(400).json({ success: false, error: 'Selected category does not exist.' });
      }

      const id = genId('prd');
      const ts = nowIso();
      await mpExecute(
        `INSERT INTO marketplace_products (
          id, farmer_id, category_id, name, description, price_per_unit, unit_type,
          available_quantity, min_order_quantity, harvest_date, expected_availability,
          farm_location, farming_method, storage_info, delivery_availability,
          certification_claim, listing_status, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        [
          id, farmer.id, category_id, name, description, price_per_unit, unit_type,
          available_quantity, min_order_quantity, harvest_date || null, expected_availability || null,
          farm_location, farming_method, storage_info || null, delivery_availability,
          certification_claim || null, requestedStatus, ts, ts,
        ]
      );

      if (requestedStatus === 'PENDING_REVIEW') {
        await notifyAdmins(
          'ADMIN_NEW_PRODUCT',
          'New Product Pending Review',
          `${farmer.farm_name} submitted "${name}" for marketplace review.`,
          'product',
          id
        );
      }

      res.status(201).json({
        success: true,
        id,
        listing_status: requestedStatus,
        message: requestedStatus === 'DRAFT'
          ? 'Product saved as draft.'
          : 'Product submitted for administrator review. Unverified claims are never displayed as certified.',
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.put('/products/:id', requireAuth, writeLimiter, async (req: AuthedRequest, res) => {
    try {
      const farmer = await getFarmerByUserId(req.mpUser!.id);
      if (!farmer) return res.status(403).json({ success: false, error: 'Farmer profile required.' });
      const existing = await mpQueryOne<any>(
        `SELECT * FROM marketplace_products WHERE id = $1 AND farmer_id = $2`,
        [req.params.id, farmer.id]
      );
      if (!existing) return res.status(404).json({ success: false, error: 'Product not found or unauthorized.' });

      const b = req.body || {};
      const name = cleanStr(b.name, 220) || existing.name;
      const description = cleanStr(b.description, 3000) || existing.description;
      const price_per_unit = b.price_per_unit !== undefined ? parsePositiveNum(b.price_per_unit) : Number(existing.price_per_unit);
      const available_quantity = b.available_quantity !== undefined ? parseNonNegNum(b.available_quantity) : Number(existing.available_quantity);
      const min_order_quantity = b.min_order_quantity !== undefined ? parsePositiveNum(b.min_order_quantity) : Number(existing.min_order_quantity);
      const delivery_availability = cleanStr(b.delivery_availability, 200) || existing.delivery_availability;
      const storage_info = b.storage_info !== undefined ? cleanStr(b.storage_info, 500) : existing.storage_info;
      const farming_method = cleanStr(b.farming_method, 100) || existing.farming_method;

      if (!price_per_unit || available_quantity === null || !min_order_quantity) {
        return res.status(400).json({ success: false, error: 'Invalid numeric price or quantity values.' });
      }

      // Farmers cannot self-approve a product; only allowed transitions are DRAFT/REJECTED -> PENDING_REVIEW, APPROVED <-> OUT_OF_STOCK/ARCHIVED
      let nextStatus = existing.listing_status;
      if (b.listing_status && VALID_PRODUCT_STATUSES.includes(b.listing_status)) {
        const reqStatus = b.listing_status;
        if (reqStatus === 'ARCHIVED') nextStatus = 'ARCHIVED';
        else if (reqStatus === 'PENDING_REVIEW' && ['DRAFT', 'REJECTED'].includes(existing.listing_status)) {
          nextStatus = 'PENDING_REVIEW';
        } else if (reqStatus === 'OUT_OF_STOCK' && existing.listing_status === 'APPROVED') {
          nextStatus = 'OUT_OF_STOCK';
        } else if (reqStatus === 'APPROVED' && existing.listing_status === 'OUT_OF_STOCK' && available_quantity > 0) {
          nextStatus = 'APPROVED';
        }
      }
      if (available_quantity === 0 && nextStatus === 'APPROVED') {
        nextStatus = 'OUT_OF_STOCK';
      }

      await mpExecute(
        `UPDATE marketplace_products SET
          name=$1, description=$2, price_per_unit=$3, available_quantity=$4,
          min_order_quantity=$5, delivery_availability=$6, storage_info=$7,
          farming_method=$8, listing_status=$9, updated_at=$10
         WHERE id=$11 AND farmer_id=$12`,
        [
          name, description, price_per_unit, available_quantity,
          min_order_quantity, delivery_availability, storage_info,
          farming_method, nextStatus, nowIso(), existing.id, farmer.id,
        ]
      );

      res.json({ success: true, listing_status: nextStatus });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.delete('/products/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const farmer = await getFarmerByUserId(req.mpUser!.id);
      if (!farmer) return res.status(403).json({ success: false, error: 'Farmer profile required.' });
      const existing = await mpQueryOne<any>(
        `SELECT id FROM marketplace_products WHERE id = $1 AND farmer_id = $2`,
        [req.params.id, farmer.id]
      );
      if (!existing) return res.status(404).json({ success: false, error: 'Product not found or unauthorized.' });

      // Soft-archive if referenced by orders, otherwise delete
      const orderRef = await mpQueryOne(
        `SELECT id FROM marketplace_order_items WHERE product_id = $1 LIMIT 1`,
        [existing.id]
      );
      if (orderRef) {
        await mpExecute(
          `UPDATE marketplace_products SET listing_status = 'ARCHIVED', updated_at = $1 WHERE id = $2`,
          [nowIso(), existing.id]
        );
        return res.json({ success: true, archived: true, message: 'Product archived to preserve order history.' });
      }

      const imgs = await mpQuery<any>(`SELECT storage_key FROM product_images WHERE product_id = $1`, [existing.id]);
      await mpExecute(`DELETE FROM marketplace_products WHERE id = $1`, [existing.id]);
      for (const img of imgs) deleteStoredFile(img.storage_key);
      res.json({ success: true, deleted: true });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.post('/products/:id/images', requireAuth, writeLimiter, uploadImg.array('images', 6), async (req: AuthedRequest, res) => {
    try {
      const farmer = await getFarmerByUserId(req.mpUser!.id);
      if (!farmer) return res.status(403).json({ success: false, error: 'Farmer profile required.' });
      const product = await mpQueryOne<any>(
        `SELECT id FROM marketplace_products WHERE id = $1 AND farmer_id = $2`,
        [req.params.id, farmer.id]
      );
      if (!product) return res.status(404).json({ success: false, error: 'Product not found or unauthorized.' });

      const files = (req.files as Express.Multer.File[]) || [];
      if (!files.length) return res.status(400).json({ success: false, error: 'No images uploaded.' });

      const existingCnt = await mpQueryOne<{ cnt: number }>(
        `SELECT COUNT(*) as cnt FROM product_images WHERE product_id = $1`,
        [product.id]
      );
      const startOrder = Number(existingCnt?.cnt || 0);
      const uploaded: any[] = [];

      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const saved = saveValidatedFile(f.buffer, f.originalname, f.mimetype, 'image');
        if (!saved.ok) continue;
        const imgId = genId('pimg');
        const isPrimary = startOrder === 0 && i === 0;
        await mpExecute(
          `INSERT INTO product_images (id, product_id, original_name, storage_key, mime_type, size_bytes, is_primary, display_order, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            imgId, product.id, saved.meta.originalName, saved.meta.storageKey,
            saved.meta.mimeType, saved.meta.sizeBytes, isPrimary, startOrder + i, nowIso(),
          ]
        );
        uploaded.push({
          id: imgId,
          url: `/api/marketplace/media/product/${imgId}`,
          is_primary: isPrimary,
        });
      }

      if (!uploaded.length) {
        return res.status(400).json({ success: false, error: 'No valid JPEG/PNG/WebP images were accepted.' });
      }
      res.status(201).json({ success: true, images: uploaded });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ----------------- Product Certifications ----------------- //

  router.post('/certifications', requireAuth, writeLimiter, uploadDoc.single('document'), async (req: AuthedRequest, res) => {
    try {
      const farmer = await getFarmerByUserId(req.mpUser!.id);
      if (!farmer) return res.status(403).json({ success: false, error: 'Farmer profile required.' });

      const b = req.body || {};
      const product_id = cleanStr(b.product_id, 64);
      const certification_type = cleanStr(b.certification_type, 100);
      const certification_number = cleanStr(b.certification_number, 120);
      const issuing_authority = cleanStr(b.issuing_authority, 200);
      const issue_date = cleanStr(b.issue_date, 40);
      const expiry_date = cleanStr(b.expiry_date, 40);

      if (!product_id || !certification_type || !issuing_authority) {
        return res.status(400).json({ success: false, error: 'Product, certification type, and issuing authority are required.' });
      }
      const product = await mpQueryOne<any>(
        `SELECT id, name FROM marketplace_products WHERE id = $1 AND farmer_id = $2`,
        [product_id, farmer.id]
      );
      if (!product) return res.status(404).json({ success: false, error: 'Product not found or unauthorized.' });

      const certId = genId('crt');
      const ts = nowIso();
      await mpExecute(
        `INSERT INTO product_certifications (
          id, product_id, farmer_id, certification_type, certification_number,
          issuing_authority, issue_date, expiry_date, verification_status, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',$9,$10)`,
        [
          certId, product_id, farmer.id, certification_type, certification_number || null,
          issuing_authority, issue_date || null, expiry_date || null, ts, ts,
        ]
      );

      let uploadedDoc: any = null;
      if (req.file) {
        const saved = saveValidatedFile(req.file.buffer, req.file.originalname, req.file.mimetype, 'document');
        if (!saved.ok) {
          return res.status(400).json({ success: false, error: saved.error });
        }
        const docId = genId('cdoc');
        await mpExecute(
          `INSERT INTO certification_documents (id, certification_id, original_name, storage_key, mime_type, size_bytes, sha256_hash, uploaded_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            docId, certId, saved.meta.originalName, saved.meta.storageKey,
            saved.meta.mimeType, saved.meta.sizeBytes, saved.meta.sha256Hash, ts,
          ]
        );
        uploadedDoc = { id: docId, url: `/api/marketplace/documents/certification/${docId}/file`, original_name: saved.meta.originalName };
      }

      await notifyAdmins(
        'ADMIN_NEW_CERT',
        'New Product Certification Submitted',
        `${farmer.farm_name} submitted ${certification_type} claim for "${product.name}".`,
        'certification',
        certId
      );

      res.status(201).json({
        success: true,
        certification: { id: certId, verification_status: 'PENDING', document: uploadedDoc },
        message: 'Certification submitted for verification. Claim remains unverified until approved by an administrator.',
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/certifications', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.mpUser!;
      let rows: any[] = [];
      if (user.role === 'ADMIN') {
        rows = await mpQuery<any>(
          `SELECT c.*, p.name as product_name, f.farm_name, f.full_name as farmer_name
           FROM product_certifications c
           JOIN marketplace_products p ON c.product_id = p.id
           JOIN marketplace_farmers f ON c.farmer_id = f.id
           ORDER BY c.created_at DESC`
        );
      } else {
        const farmer = await getFarmerByUserId(user.id);
        if (!farmer) return res.json({ success: true, certifications: [] });
        rows = await mpQuery<any>(
          `SELECT c.*, p.name as product_name, f.farm_name
           FROM product_certifications c
           JOIN marketplace_products p ON c.product_id = p.id
           JOIN marketplace_farmers f ON c.farmer_id = f.id
           WHERE c.farmer_id = $1 ORDER BY c.created_at DESC`,
          [farmer.id]
        );
      }

      const certIds = rows.map((r) => r.id);
      const docMap = new Map<string, any[]>();
      if (certIds.length) {
        const ph = certIds.map((_, i) => `$${i + 1}`).join(',');
        const docs = await mpQuery<any>(
          `SELECT id, certification_id, original_name, mime_type, size_bytes, uploaded_at
           FROM certification_documents WHERE certification_id IN (${ph})`,
          certIds
        );
        for (const d of docs) {
          const arr = docMap.get(d.certification_id) || [];
          arr.push({ ...d, url: `/api/marketplace/documents/certification/${d.id}/file` });
          docMap.set(d.certification_id, arr);
        }
      }

      res.json({
        success: true,
        certifications: rows.map((r) => ({
          ...r,
          docs_re_requested: toBool(r.docs_re_requested),
          is_expired: isExpiredDate(r.expiry_date),
          effective_status: r.verification_status === 'APPROVED' && isExpiredDate(r.expiry_date) ? 'EXPIRED' : r.verification_status,
          documents: docMap.get(r.id) || [],
        })),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/certifications/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const cert = await mpQueryOne<any>(
        `SELECT c.*, p.name as product_name, f.farm_name, f.user_id as owner_user_id
         FROM product_certifications c
         JOIN marketplace_products p ON c.product_id = p.id
         JOIN marketplace_farmers f ON c.farmer_id = f.id
         WHERE c.id = $1`,
        [req.params.id]
      );
      if (!cert) return res.status(404).json({ success: false, error: 'Certification not found.' });
      if (cert.owner_user_id !== req.mpUser!.id && req.mpUser!.role !== 'ADMIN') {
        return res.status(403).json({ success: false, error: 'Unauthorized.' });
      }
      const docs = await mpQuery<any>(
        `SELECT id, original_name, mime_type, size_bytes, uploaded_at
         FROM certification_documents WHERE certification_id = $1`,
        [cert.id]
      );
      res.json({
        success: true,
        certification: {
          ...cert,
          is_expired: isExpiredDate(cert.expiry_date),
          documents: docs.map((d: any) => ({ ...d, url: `/api/marketplace/documents/certification/${d.id}/file` })),
        },
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ----------------- Shopping Cart ----------------- //

  async function getOrCreateCart(userId: string): Promise<string> {
    const existing = await mpQueryOne<{ id: string }>(
      `SELECT id FROM marketplace_carts WHERE user_id = $1`,
      [userId]
    );
    if (existing) return existing.id;
    const id = genId('crt');
    const ts = nowIso();
    await mpExecute(
      `INSERT INTO marketplace_carts (id, user_id, created_at, updated_at) VALUES ($1,$2,$3,$4)`,
      [id, userId, ts, ts]
    );
    return id;
  }

  async function buildCartResponse(userId: string) {
    const cartId = await getOrCreateCart(userId);
    const items = await mpQuery<any>(
      `SELECT ci.id, ci.product_id, ci.quantity,
              p.name, p.price_per_unit, p.unit_type, p.available_quantity, p.min_order_quantity,
              p.listing_status, p.farm_location, p.farmer_id,
              f.farm_name, f.verification_status as farmer_verification_status, f.is_suspended as farmer_is_suspended,
              (SELECT id FROM product_images pi WHERE pi.product_id = p.id ORDER BY pi.is_primary DESC, pi.display_order ASC LIMIT 1) as primary_image_id
       FROM marketplace_cart_items ci
       JOIN marketplace_products p ON ci.product_id = p.id
       JOIN marketplace_farmers f ON p.farmer_id = f.id
       WHERE ci.cart_id = $1 ORDER BY ci.created_at ASC`,
      [cartId]
    );

    const deliveryFeeFlat = parseFloat(await getSetting('delivery_fee_flat', '60'));
    const freeThreshold = parseFloat(await getSetting('free_delivery_threshold', '1500'));
    const commissionPct = parseFloat(await getSetting('commission_rate_pct', '5'));

    let subtotal = 0;
    const enrichedItems = items.map((it: any) => {
      const price = Number(it.price_per_unit);
      const qty = Number(it.quantity);
      const lineTotal = Number((price * qty).toFixed(2));
      const available =
        it.listing_status === 'APPROVED' &&
        it.farmer_verification_status === 'APPROVED' &&
        !toBool(it.farmer_is_suspended) &&
        Number(it.available_quantity) >= qty;
      if (available) subtotal += lineTotal;
      return {
        ...it,
        price_per_unit: price,
        quantity: qty,
        available_quantity: Number(it.available_quantity),
        min_order_quantity: Number(it.min_order_quantity),
        line_total: lineTotal,
        is_available: available,
        image_url: it.primary_image_id ? `/api/marketplace/media/product/${it.primary_image_id}` : null,
      };
    });

    subtotal = Number(subtotal.toFixed(2));
    const deliveryFee = subtotal === 0 ? 0 : subtotal >= freeThreshold ? 0 : deliveryFeeFlat;
    const total = Number((subtotal + deliveryFee).toFixed(2));

    return {
      cart_id: cartId,
      items: enrichedItems,
      summary: {
        subtotal,
        delivery_fee: deliveryFee,
        free_delivery_threshold: freeThreshold,
        commission_rate_pct: commissionPct,
        total,
        item_count: enrichedItems.length,
        has_unavailable: enrichedItems.some((i: any) => !i.is_available),
      },
    };
  }

  router.get('/cart', requireAuth, async (req: AuthedRequest, res) => {
    try {
      res.json({ success: true, ...(await buildCartResponse(req.mpUser!.id)) });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.post('/cart/items', requireAuth, writeLimiter, async (req: AuthedRequest, res) => {
    try {
      const product_id = cleanStr(req.body?.product_id, 64);
      const quantity = parsePositiveNum(req.body?.quantity ?? 1);
      if (!product_id || !quantity) {
        return res.status(400).json({ success: false, error: 'Valid product_id and positive quantity required.' });
      }
      const product = await mpQueryOne<any>(
        `SELECT p.*, f.verification_status as farmer_status, f.is_suspended
         FROM marketplace_products p
         JOIN marketplace_farmers f ON p.farmer_id = f.id
         WHERE p.id = $1`,
        [product_id]
      );
      if (!product || product.listing_status !== 'APPROVED' || product.farmer_status !== 'APPROVED' || toBool(product.is_suspended)) {
        return res.status(400).json({ success: false, error: 'Product is currently unavailable for purchase.' });
      }

      const cartId = await getOrCreateCart(req.mpUser!.id);
      const existing = await mpQueryOne<any>(
        `SELECT id, quantity FROM marketplace_cart_items WHERE cart_id = $1 AND product_id = $2`,
        [cartId, product_id]
      );
      const nextQty = existing ? Number(existing.quantity) + quantity : quantity;
      if (nextQty > Number(product.available_quantity)) {
        return res.status(409).json({
          success: false,
          error: `Only ${product.available_quantity} ${product.unit_type} available in stock.`,
        });
      }
      if (nextQty < Number(product.min_order_quantity)) {
        return res.status(400).json({
          success: false,
          error: `Minimum order quantity is ${product.min_order_quantity} ${product.unit_type}.`,
        });
      }

      const ts = nowIso();
      if (existing) {
        await mpExecute(
          `UPDATE marketplace_cart_items SET quantity = $1, updated_at = $2 WHERE id = $3`,
          [nextQty, ts, existing.id]
        );
      } else {
        await mpExecute(
          `INSERT INTO marketplace_cart_items (id, cart_id, product_id, quantity, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [genId('ci'), cartId, product_id, nextQty, ts, ts]
        );
      }
      res.status(201).json({ success: true, ...(await buildCartResponse(req.mpUser!.id)) });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.put('/cart/items/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const quantity = parsePositiveNum(req.body?.quantity);
      if (!quantity) return res.status(400).json({ success: false, error: 'Quantity must be positive.' });
      const cartId = await getOrCreateCart(req.mpUser!.id);
      const item = await mpQueryOne<any>(
        `SELECT ci.*, p.available_quantity, p.min_order_quantity, p.unit_type
         FROM marketplace_cart_items ci
         JOIN marketplace_products p ON ci.product_id = p.id
         WHERE ci.id = $1 AND ci.cart_id = $2`,
        [req.params.id, cartId]
      );
      if (!item) return res.status(404).json({ success: false, error: 'Cart item not found.' });
      if (quantity > Number(item.available_quantity)) {
        return res.status(409).json({ success: false, error: `Only ${item.available_quantity} ${item.unit_type} available.` });
      }
      if (quantity < Number(item.min_order_quantity)) {
        return res.status(400).json({ success: false, error: `Minimum order quantity is ${item.min_order_quantity} ${item.unit_type}.` });
      }
      await mpExecute(
        `UPDATE marketplace_cart_items SET quantity = $1, updated_at = $2 WHERE id = $3`,
        [quantity, nowIso(), item.id]
      );
      res.json({ success: true, ...(await buildCartResponse(req.mpUser!.id)) });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.delete('/cart/items/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const cartId = await getOrCreateCart(req.mpUser!.id);
      await mpExecute(
        `DELETE FROM marketplace_cart_items WHERE id = $1 AND cart_id = $2`,
        [req.params.id, cartId]
      );
      res.json({ success: true, ...(await buildCartResponse(req.mpUser!.id)) });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ----------------- Orders (Transaction-Safe + Multi-Farmer Split) ----------------- //

  router.post('/orders', requireAuth, paymentLimiter, async (req: AuthedRequest, res) => {
    try {
      const user = req.mpUser!;
      const b = req.body || {};

      const customer_name = cleanStr(b.customer_name, 200) || user.name;
      const mobile_number = cleanStr(b.mobile_number, 30);
      const delivery_address = cleanStr(b.delivery_address, 500);
      const village_city = cleanStr(b.village_city, 120);
      const district = cleanStr(b.district, 120);
      const state = cleanStr(b.state, 100);
      const pin_code = cleanStr(b.pin_code, 20);
      const delivery_instructions = cleanStr(b.delivery_instructions, 500);
      const payment_method = cleanStr(b.payment_method, 30).toUpperCase() || 'RAZORPAY';

      if (!customer_name || !mobile_number || !delivery_address || !village_city || !district || !state || !pin_code) {
        return res.status(400).json({ success: false, error: 'Please complete all required delivery address fields.' });
      }
      if (!['RAZORPAY', 'UPI', 'CARD', 'NETBANKING', 'COD'].includes(payment_method)) {
        return res.status(400).json({ success: false, error: 'Unsupported payment method.' });
      }

      const codEnabled = toBool(await getSetting('cod_enabled', 'true'));
      if (payment_method === 'COD' && !codEnabled) {
        return res.status(400).json({ success: false, error: 'Cash on Delivery is currently disabled by administrator.' });
      }

      // Check Razorpay config if online payment selected
      const razorpayReady = !!((process.env.RAZORPAY_KEY_ID || '').trim() && (process.env.RAZORPAY_KEY_SECRET || '').trim());
      if (payment_method !== 'COD' && !razorpayReady) {
        return res.status(503).json({
          success: false,
          gateway_configured: false,
          error: 'Online payment gateway credentials (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not configured on the server yet. Please enable Cash on Delivery or configure Razorpay secrets.',
        });
      }

      const commissionRate = parseFloat(await getSetting('commission_rate_pct', '5'));
      const deliveryFeeFlat = parseFloat(await getSetting('delivery_fee_flat', '60'));
      const freeThreshold = parseFloat(await getSetting('free_delivery_threshold', '1500'));

      // Optional single-item buy-now list OR cart
      const buyNowItem = b.buy_now_item && b.buy_now_item.product_id ? b.buy_now_item : null;

      const created = await mpTransaction(async (tx) => {
        let itemsToOrder: Array<{ product_id: string; quantity: number }> = [];
        let cartId: string | null = null;

        if (buyNowItem) {
          const qty = parsePositiveNum(buyNowItem.quantity ?? 1);
          if (!qty) throw Object.assign(new Error('Invalid buy-now quantity.'), { status: 400 });
          itemsToOrder = [{ product_id: cleanStr(buyNowItem.product_id, 64), quantity: qty }];
        } else {
          const cart = await tx.queryOne<{ id: string }>(
            `SELECT id FROM marketplace_carts WHERE user_id = $1`,
            [user.id]
          );
          if (!cart) throw Object.assign(new Error('Your shopping cart is empty.'), { status: 400 });
          cartId = cart.id;
          const ciRows = await tx.query<{ product_id: string; quantity: number }>(
            `SELECT product_id, quantity FROM marketplace_cart_items WHERE cart_id = $1`,
            [cartId]
          );
          if (!ciRows.length) throw Object.assign(new Error('Your shopping cart is empty.'), { status: 400 });
          itemsToOrder = ciRows.map((r) => ({ product_id: r.product_id, quantity: Number(r.quantity) }));
        }

        // Validate stock and calculate SERVER-SIDE prices grouped by farmer
        const byFarmer = new Map<string, { farmer_user_id: string; farm_name: string; items: any[]; subtotal: number }>();
        let orderSubtotal = 0;

        for (const reqItem of itemsToOrder) {
          const prod = await tx.queryOne<any>(
            `SELECT p.*, f.user_id as farmer_user_id, f.farm_name, f.verification_status as farmer_status, f.is_suspended
             FROM marketplace_products p
             JOIN marketplace_farmers f ON p.farmer_id = f.id
             WHERE p.id = $1`,
            [reqItem.product_id]
          );
          if (!prod || prod.listing_status !== 'APPROVED' || prod.farmer_status !== 'APPROVED' || toBool(prod.is_suspended)) {
            throw Object.assign(new Error(`Product is no longer available for purchase.`), { status: 409 });
          }
          if (reqItem.quantity < Number(prod.min_order_quantity)) {
            throw Object.assign(
              new Error(`Minimum order for ${prod.name} is ${prod.min_order_quantity} ${prod.unit_type}.`),
              { status: 400 }
            );
          }

          // Atomic stock decrement preventing race conditions
          const dec = await tx.execute(
            `UPDATE marketplace_products
             SET available_quantity = available_quantity - $1,
                 order_count = order_count + 1,
                 listing_status = CASE WHEN available_quantity - $1 <= 0 THEN 'OUT_OF_STOCK' ELSE listing_status END,
                 updated_at = $2
             WHERE id = $3 AND available_quantity >= $1 AND listing_status = 'APPROVED'`,
            [reqItem.quantity, nowIso(), prod.id]
          );
          if (dec.changes === 0) {
            throw Object.assign(
              new Error(`Insufficient stock for "${prod.name}". Available: ${prod.available_quantity} ${prod.unit_type}.`),
              { status: 409 }
            );
          }

          const unitPrice = Number(prod.price_per_unit);
          const lineTotal = Number((unitPrice * reqItem.quantity).toFixed(2));
          orderSubtotal += lineTotal;

          const group: { farmer_user_id: string; farm_name: string; items: any[]; subtotal: number } = byFarmer.get(prod.farmer_id) || {
            farmer_user_id: prod.farmer_user_id,
            farm_name: prod.farm_name,
            items: [],
            subtotal: 0,
          };
          group.items.push({
            product_id: prod.id,
            product_name: prod.name,
            unit_type: prod.unit_type,
            unit_price: unitPrice,
            quantity: reqItem.quantity,
            line_total: lineTotal,
          });
          group.subtotal = Number((group.subtotal + lineTotal).toFixed(2));
          byFarmer.set(prod.farmer_id, group);
        }

        orderSubtotal = Number(orderSubtotal.toFixed(2));
        const deliveryFee = orderSubtotal >= freeThreshold ? 0 : deliveryFeeFlat;
        const commissionAmount = Number(((orderSubtotal * commissionRate) / 100).toFixed(2));
        const totalAmount = Number((orderSubtotal + deliveryFee).toFixed(2));

        const orderId = genId('ord');
        const orderNumber = `AG-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        const ts = nowIso();
        const paymentStatus = payment_method === 'COD' ? 'COD_PENDING' : 'PENDING';
        const initialOrderStatus = payment_method === 'COD' ? 'CONFIRMED' : 'PENDING';

        await tx.execute(
          `INSERT INTO marketplace_orders (
            id, order_number, customer_id, customer_name, mobile_number,
            delivery_address, village_city, district, state, pin_code, delivery_instructions,
            subtotal_amount, delivery_fee, commission_rate_pct, commission_amount, total_amount,
            payment_method, payment_status, order_status, created_at, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
          [
            orderId, orderNumber, user.id, customer_name, mobile_number,
            delivery_address, village_city, district, state, pin_code, delivery_instructions || null,
            orderSubtotal, deliveryFee, commissionRate, commissionAmount, totalAmount,
            payment_method, paymentStatus, initialOrderStatus, ts, ts,
          ]
        );

        let idx = 1;
        for (const [farmerId, group] of byFarmer.entries()) {
          const sellerOrderId = genId('sord');
          const sellerOrderNum = `${orderNumber}-S${idx++}`;
          const sellerComm = Number(((group.subtotal * commissionRate) / 100).toFixed(2));
          const sellerPayout = Number((group.subtotal - sellerComm).toFixed(2));
          const history = JSON.stringify([
            { status: initialOrderStatus, note: 'Order created', at: ts },
          ]);

          await tx.execute(
            `INSERT INTO marketplace_seller_orders (
              id, order_id, farmer_id, seller_order_number, subtotal_amount,
              commission_amount, seller_payout_amount, status, status_history, created_at, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [
              sellerOrderId, orderId, farmerId, sellerOrderNum, group.subtotal,
              sellerComm, sellerPayout, initialOrderStatus, history, ts, ts,
            ]
          );

          for (const item of group.items) {
            await tx.execute(
              `INSERT INTO marketplace_order_items (
                id, order_id, seller_order_id, product_id, product_name, unit_type, unit_price, quantity, line_total, created_at
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
              [
                genId('oit'), orderId, sellerOrderId, item.product_id, item.product_name,
                item.unit_type, item.unit_price, item.quantity, item.line_total, ts,
              ]
            );
          }

          await createNotification(
            group.farmer_user_id,
            'NEW_ORDER',
            `New Order ${sellerOrderNum}`,
            `You received an order worth ₹${group.subtotal.toFixed(2)} containing ${group.items.length} product line(s).`,
            'seller_order',
            sellerOrderId,
            tx
          );
        }

        if (cartId) {
          await tx.execute(`DELETE FROM marketplace_cart_items WHERE cart_id = $1`, [cartId]);
        }

        await createNotification(
          user.id,
          'ORDER_CREATED',
          `Order ${orderNumber} Placed`,
          payment_method === 'COD'
            ? `Your Cash on Delivery order totaling ₹${totalAmount.toFixed(2)} is confirmed.`
            : `Your order totaling ₹${totalAmount.toFixed(2)} is awaiting payment completion.`,
          'order',
          orderId,
          tx
        );

        return {
          id: orderId,
          order_number: orderNumber,
          subtotal_amount: orderSubtotal,
          delivery_fee: deliveryFee,
          total_amount: totalAmount,
          payment_method,
          payment_status: paymentStatus,
          order_status: initialOrderStatus,
          seller_order_count: byFarmer.size,
        };
      });

      res.status(201).json({ success: true, order: created });
    } catch (err: any) {
      const code = err.status || 500;
      res.status(code).json({ success: false, error: err.message });
    }
  });

  async function hydrateOrders(orders: any[]) {
    if (!orders.length) return [];
    const orderIds = orders.map((o) => o.id);
    const ph = orderIds.map((_, i) => `$${i + 1}`).join(',');
    const sellerOrders = await mpQuery<any>(
      `SELECT so.*, f.farm_name, f.full_name as farmer_name, f.state as farm_state, f.district as farm_district, f.verification_status as farmer_verification_status
       FROM marketplace_seller_orders so
       JOIN marketplace_farmers f ON so.farmer_id = f.id
       WHERE so.order_id IN (${ph}) ORDER BY so.created_at ASC`,
      orderIds
    );
    const items = await mpQuery<any>(
      `SELECT * FROM marketplace_order_items WHERE order_id IN (${ph}) ORDER BY created_at ASC`,
      orderIds
    );
    const payments = await mpQuery<any>(
      `SELECT id, order_id, gateway, gateway_order_id, gateway_payment_id, amount, currency, method, status, created_at
       FROM marketplace_payments WHERE order_id IN (${ph}) ORDER BY created_at DESC`,
      orderIds
    );

    const itemMap = new Map<string, any[]>();
    for (const it of items) {
      const arr = itemMap.get(it.seller_order_id) || [];
      arr.push(it);
      itemMap.set(it.seller_order_id, arr);
    }
    const soMap = new Map<string, any[]>();
    for (const so of sellerOrders) {
      let history: any[] = [];
      try {
        history = JSON.parse(so.status_history || '[]');
      } catch {
        history = [];
      }
      const arr = soMap.get(so.order_id) || [];
      arr.push({
        ...so,
        status_history: history,
        items: itemMap.get(so.id) || [],
        is_verified_farm: so.farmer_verification_status === 'APPROVED',
      });
      soMap.set(so.order_id, arr);
    }
    const payMap = new Map<string, any[]>();
    for (const p of payments) {
      const arr = payMap.get(p.order_id) || [];
      arr.push(p);
      payMap.set(p.order_id, arr);
    }

    return orders.map((o) => ({
      ...o,
      seller_orders: soMap.get(o.id) || [],
      payments: payMap.get(o.id) || [],
    }));
  }

  router.get('/orders', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orders = await mpQuery<any>(
        `SELECT * FROM marketplace_orders WHERE customer_id = $1 ORDER BY created_at DESC`,
        [req.mpUser!.id]
      );
      res.json({ success: true, orders: await hydrateOrders(orders) });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/orders/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const order = await mpQueryOne<any>(`SELECT * FROM marketplace_orders WHERE id = $1`, [req.params.id]);
      if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
      const user = req.mpUser!;
      let allowed = order.customer_id === user.id || user.role === 'ADMIN';
      if (!allowed) {
        const farmer = await getFarmerByUserId(user.id);
        if (farmer) {
          const so = await mpQueryOne(
            `SELECT id FROM marketplace_seller_orders WHERE order_id = $1 AND farmer_id = $2`,
            [order.id, farmer.id]
          );
          if (so) allowed = true;
        }
      }
      if (!allowed) return res.status(403).json({ success: false, error: 'Unauthorized.' });
      const [hydrated] = await hydrateOrders([order]);
      res.json({ success: true, order: hydrated });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.put('/orders/:id/cancel', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.mpUser!;
      const reason = cleanStr(req.body?.reason, 400) || 'Cancelled by customer';

      const result = await mpTransaction(async (tx) => {
        const order = await tx.queryOne<any>(
          `SELECT * FROM marketplace_orders WHERE id = $1`,
          [req.params.id]
        );
        if (!order) throw Object.assign(new Error('Order not found.'), { status: 404 });
        if (order.customer_id !== user.id && user.role !== 'ADMIN') {
          throw Object.assign(new Error('Unauthorized.'), { status: 403 });
        }
        if (!['PENDING', 'CONFIRMED'].includes(order.order_status)) {
          throw Object.assign(
            new Error(`Order cannot be cancelled while status is ${order.order_status}.`),
            { status: 409 }
          );
        }

        const ts = nowIso();
        const nextPayStatus = order.payment_status === 'PAID' ? 'REFUNDED' : order.payment_status;
        await tx.execute(
          `UPDATE marketplace_orders SET order_status='CANCELLED', payment_status=$1, cancellation_reason=$2, updated_at=$3 WHERE id=$4`,
          [nextPayStatus, reason, ts, order.id]
        );

        const sellerOrders = await tx.query<any>(
          `SELECT so.*, f.user_id as farmer_user_id FROM marketplace_seller_orders so JOIN marketplace_farmers f ON so.farmer_id = f.id WHERE so.order_id = $1`,
          [order.id]
        );
        for (const so of sellerOrders) {
          let hist: any[] = [];
          try {
            hist = JSON.parse(so.status_history || '[]');
          } catch {
            hist = [];
          }
          hist.push({ status: 'CANCELLED', note: reason, at: ts });
          await tx.execute(
            `UPDATE marketplace_seller_orders SET status='CANCELLED', status_history=$1, updated_at=$2 WHERE id=$3`,
            [JSON.stringify(hist), ts, so.id]
          );
          await createNotification(
            so.farmer_user_id,
            'ORDER_CANCELLED',
            `Order ${so.seller_order_number} Cancelled`,
            reason,
            'seller_order',
            so.id,
            tx
          );
        }

        // Restore inventory atomically
        const items = await tx.query<any>(
          `SELECT product_id, quantity FROM marketplace_order_items WHERE order_id = $1`,
          [order.id]
        );
        for (const it of items) {
          await tx.execute(
            `UPDATE marketplace_products
             SET available_quantity = available_quantity + $1,
                 listing_status = CASE WHEN listing_status = 'OUT_OF_STOCK' THEN 'APPROVED' ELSE listing_status END,
                 updated_at = $2
             WHERE id = $3`,
            [Number(it.quantity), ts, it.product_id]
          );
        }

        return { order_status: 'CANCELLED', payment_status: nextPayStatus };
      });

      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(err.status || 500).json({ success: false, error: err.message });
    }
  });

  // Seller Orders & Fulfilment Management
  router.get('/seller/orders', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const farmer = await getFarmerByUserId(req.mpUser!.id);
      if (!farmer) return res.json({ success: true, seller_orders: [] });
      const rows = await mpQuery<any>(
        `SELECT so.*, o.order_number, o.customer_name, o.mobile_number, o.delivery_address,
                o.village_city, o.district, o.state, o.pin_code, o.delivery_instructions,
                o.payment_method, o.payment_status
         FROM marketplace_seller_orders so
         JOIN marketplace_orders o ON so.order_id = o.id
         WHERE so.farmer_id = $1
         ORDER BY so.created_at DESC`,
        [farmer.id]
      );
      const soIds = rows.map((r) => r.id);
      const itemMap = new Map<string, any[]>();
      if (soIds.length) {
        const ph = soIds.map((_, i) => `$${i + 1}`).join(',');
        const items = await mpQuery<any>(
          `SELECT * FROM marketplace_order_items WHERE seller_order_id IN (${ph})`,
          soIds
        );
        for (const it of items) {
          const arr = itemMap.get(it.seller_order_id) || [];
          arr.push(it);
          itemMap.set(it.seller_order_id, arr);
        }
      }
      res.json({
        success: true,
        seller_orders: rows.map((r) => ({
          ...r,
          status_history: (() => {
            try {
              return JSON.parse(r.status_history || '[]');
            } catch {
              return [];
            }
          })(),
          items: itemMap.get(r.id) || [],
        })),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.put('/seller/orders/:id/status', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const farmer = await getFarmerByUserId(req.mpUser!.id);
      if (!farmer) return res.status(403).json({ success: false, error: 'Farmer profile required.' });
      const newStatus = cleanStr(req.body?.status, 40).toUpperCase();
      const note = cleanStr(req.body?.tracking_note, 400);
      if (!VALID_SELLER_ORDER_STATUSES.includes(newStatus) || newStatus === 'REFUNDED') {
        return res.status(400).json({ success: false, error: 'Invalid status transition.' });
      }

      const result = await mpTransaction(async (tx) => {
        const so = await tx.queryOne<any>(
          `SELECT so.*, o.customer_id, o.order_number
           FROM marketplace_seller_orders so
           JOIN marketplace_orders o ON so.order_id = o.id
           WHERE so.id = $1 AND so.farmer_id = $2`,
          [req.params.id, farmer.id]
        );
        if (!so) throw Object.assign(new Error('Seller order not found or unauthorized.'), { status: 404 });

        let hist: any[] = [];
        try {
          hist = JSON.parse(so.status_history || '[]');
        } catch {
          hist = [];
        }
        const ts = nowIso();
        hist.push({ status: newStatus, note: note || `Status updated to ${newStatus}`, at: ts });

        await tx.execute(
          `UPDATE marketplace_seller_orders SET status=$1, tracking_note=$2, status_history=$3, updated_at=$4 WHERE id=$5`,
          [newStatus, note || so.tracking_note || null, JSON.stringify(hist), ts, so.id]
        );

        const parentStatus = await syncParentOrderStatus(so.order_id, tx);
        await createNotification(
          so.customer_id,
          `ORDER_${newStatus}`,
          `Order ${so.seller_order_number}: ${newStatus.replace(/_/g, ' ')}`,
          note || `Seller ${farmer.farm_name} updated your order status to ${newStatus.replace(/_/g, ' ')}.`,
          'order',
          so.order_id,
          tx
        );

        return { status: newStatus, parent_status: parentStatus };
      });

      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(err.status || 500).json({ success: false, error: err.message });
    }
  });

  // ----------------- Product Reviews ----------------- //

  router.post('/products/:id/reviews', requireAuth, writeLimiter, async (req: AuthedRequest, res) => {
    try {
      const rating = parseInt(req.body?.rating, 10);
      const comment = cleanStr(req.body?.comment, 1000);
      if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
        return res.status(400).json({ success: false, error: 'Rating must be between 1 and 5.' });
      }
      const product = await mpQueryOne(`SELECT id FROM marketplace_products WHERE id = $1`, [req.params.id]);
      if (!product) return res.status(404).json({ success: false, error: 'Product not found.' });

      const delivered = await mpQueryOne<{ order_id: string }>(
        `SELECT o.id as order_id
         FROM marketplace_orders o
         JOIN marketplace_order_items oi ON oi.order_id = o.id
         WHERE o.customer_id = $1 AND oi.product_id = $2
         ORDER BY o.created_at DESC LIMIT 1`,
        [req.mpUser!.id, req.params.id]
      );

      const ts = nowIso();
      await mpExecute(
        `INSERT INTO marketplace_reviews (id, product_id, user_id, order_id, rating, comment, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (product_id, user_id) DO UPDATE SET rating = EXCLUDED.rating, comment = EXCLUDED.comment`,
        [genId('rev'), req.params.id, req.mpUser!.id, delivered?.order_id ?? null, rating, comment || null, ts]
      );
      res.status(201).json({ success: true, message: 'Review saved.' });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ----------------- Razorpay Payment Gateway Integration ----------------- //

  router.post('/payments/create-order', requireAuth, paymentLimiter, async (req: AuthedRequest, res) => {
    try {
      const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
      const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
      if (!keyId || !keySecret) {
        return res.status(503).json({
          success: false,
          gateway_configured: false,
          error: 'Razorpay credentials (RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET) are not configured on the server.',
        });
      }

      const orderId = cleanStr(req.body?.order_id, 64);
      if (!orderId) return res.status(400).json({ success: false, error: 'order_id is required.' });

      const order = await mpQueryOne<any>(
        `SELECT * FROM marketplace_orders WHERE id = $1 AND customer_id = $2`,
        [orderId, req.mpUser!.id]
      );
      if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
      if (order.payment_status === 'PAID') {
        return res.status(409).json({ success: false, error: 'Order is already paid.' });
      }

      const amountPaise = Math.round(Number(order.total_amount) * 100);
      const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');

      const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: amountPaise,
          currency: 'INR',
          receipt: order.order_number,
          notes: { agrione_order_id: order.id, customer_id: req.mpUser!.id },
        }),
      });

      if (!rzpRes.ok) {
        const errBody = await rzpRes.text();
        console.error('[Razorpay Create Order Error]:', errBody);
        return res.status(502).json({ success: false, error: 'Payment gateway rejected order creation.' });
      }

      const rzpOrder = (await rzpRes.json()) as any;
      const payId = genId('pay');
      const ts = nowIso();
      await mpExecute(
        `INSERT INTO marketplace_payments (
          id, order_id, gateway, gateway_order_id, amount, currency, status, idempotency_key, created_at, updated_at
        ) VALUES ($1,$2,'RAZORPAY',$3,$4,'INR','CREATED',$5,$6,$7)`,
        [payId, order.id, rzpOrder.id, Number(order.total_amount), `rzp_${rzpOrder.id}`, ts, ts]
      );
      await mpExecute(
        `UPDATE marketplace_orders SET payment_status='INITIATED', updated_at=$1 WHERE id=$2`,
        [ts, order.id]
      );

      res.json({
        success: true,
        key_id: keyId,
        razorpay_order_id: rzpOrder.id,
        amount: amountPaise,
        currency: 'INR',
        order_number: order.order_number,
        customer_name: order.customer_name,
        mobile_number: order.mobile_number,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.post('/payments/verify', requireAuth, paymentLimiter, async (req: AuthedRequest, res) => {
    try {
      const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
      if (!keySecret) {
        return res.status(503).json({ success: false, error: 'Payment verification secret not configured.' });
      }

      const order_id = cleanStr(req.body?.order_id, 64);
      const razorpay_order_id = cleanStr(req.body?.razorpay_order_id, 120);
      const razorpay_payment_id = cleanStr(req.body?.razorpay_payment_id, 120);
      const razorpay_signature = cleanStr(req.body?.razorpay_signature, 255);

      if (!order_id || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
        return res.status(400).json({ success: false, error: 'Missing payment verification parameters.' });
      }

      const expectedSig = crypto
        .createHmac('sha256', keySecret)
        .update(`${razorpay_order_id}|${razorpay_payment_id}`)
        .digest('hex');

      const sigBuf = Buffer.from(razorpay_signature, 'utf8');
      const expBuf = Buffer.from(expectedSig, 'utf8');
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        return res.status(400).json({ success: false, error: 'Payment signature verification failed.' });
      }

      const order = await mpQueryOne<any>(
        `SELECT * FROM marketplace_orders WHERE id = $1 AND customer_id = $2`,
        [order_id, req.mpUser!.id]
      );
      if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });
      if (order.payment_status === 'PAID') {
        return res.json({ success: true, already_processed: true, payment_status: 'PAID' });
      }

      await mpTransaction(async (tx) => {
        const ts = nowIso();
        await tx.execute(
          `UPDATE marketplace_payments SET gateway_payment_id=$1, gateway_signature=$2, status='PAID', updated_at=$3
           WHERE order_id=$4 AND gateway_order_id=$5`,
          [razorpay_payment_id, razorpay_signature, ts, order.id, razorpay_order_id]
        );
        await tx.execute(
          `UPDATE marketplace_orders SET payment_status='PAID', order_status='CONFIRMED', updated_at=$1 WHERE id=$2`,
          [ts, order.id]
        );
        await tx.execute(
          `UPDATE marketplace_seller_orders SET status='CONFIRMED', updated_at=$1 WHERE order_id=$2 AND status='PENDING'`,
          [ts, order.id]
        );
        await createNotification(
          order.customer_id,
          'PAYMENT_SUCCESS',
          `Payment Received for ${order.order_number}`,
          `Payment reference ${razorpay_payment_id} verified successfully.`,
          'order',
          order.id,
          tx
        );
      });

      res.json({ success: true, payment_status: 'PAID', order_status: 'CONFIRMED' });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.post('/payments/webhook', async (req: AuthedRequest, res) => {
    try {
      const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
      if (!webhookSecret) {
        return res.status(503).json({ success: false, error: 'Webhook secret not configured.' });
      }
      const signature = String(req.headers['x-razorpay-signature'] || '');
      const rawPayload = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body || {});
      const expected = crypto.createHmac('sha256', webhookSecret).update(rawPayload).digest('hex');
      const sigBuf = Buffer.from(signature, 'utf8');
      const expBuf = Buffer.from(expected, 'utf8');
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        return res.status(401).json({ success: false, error: 'Invalid webhook signature.' });
      }

      const event = req.body?.event;
      const entity = req.body?.payload?.payment?.entity;
      if (event === 'payment.captured' && entity?.order_id) {
        const paymentRow = await mpQueryOne<any>(
          `SELECT * FROM marketplace_payments WHERE gateway_order_id = $1`,
          [entity.order_id]
        );
        if (paymentRow && paymentRow.status !== 'PAID') {
          const ts = nowIso();
          await mpExecute(
            `UPDATE marketplace_payments SET status='PAID', gateway_payment_id=$1, method=$2, updated_at=$3 WHERE id=$4`,
            [entity.id || null, entity.method || null, ts, paymentRow.id]
          );
          await mpExecute(
            `UPDATE marketplace_orders SET payment_status='PAID', order_status='CONFIRMED', updated_at=$1 WHERE id=$2 AND payment_status <> 'PAID'`,
            [ts, paymentRow.order_id]
          );
        }
      } else if (event === 'payment.failed' && entity?.order_id) {
        await mpExecute(
          `UPDATE marketplace_payments SET status='FAILED', error_description=$1, updated_at=$2 WHERE gateway_order_id=$3 AND status <> 'PAID'`,
          [entity.error_description || 'Payment failed', nowIso(), entity.order_id]
        );
      }

      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  return router;
}

export function createAdminMarketplaceRouter(): express.Router {
  const router = express.Router();
  const adminLimiter = makeRateLimiter(60_000, 120);

  router.use(adminLimiter);
  router.use(async (_req, res, next) => {
    try {
      await ensureMarketplaceSchema();
      next();
    } catch {
      res.status(500).json({ success: false, error: 'Database initialization failed.' });
    }
  });

  // Check admin status & whether first-run setup claim is available
  router.get('/access', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.mpUser!;
      const state = await checkIsAdminConfigured();
      res.json({
        success: true,
        is_admin: user.role === 'ADMIN',
        role: user.role,
        setup_available: !state.hasAdminInDb && !state.hasEnvAdmin && !state.hasPasscode,
        has_passcode: state.hasPasscode,
        has_env_admin: state.hasEnvAdmin,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // One-time first-run admin setup OR unlock with server-side ADMIN_PASSCODE / stored scrypt hash
  router.post('/setup', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.mpUser!;
      const passcode = cleanStr(req.body?.passcode, 128);
      if (!passcode || passcode.length < 8) {
        return res.status(400).json({ success: false, error: 'Admin passcode must be at least 8 characters.' });
      }

      const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
      const storedHash = await getSetting('admin_passcode_hash', '');
      const state = await checkIsAdminConfigured();

      if (envPasscode) {
        // Configured env passcode always overrides any fallback claim
        const a = Buffer.from(passcode, 'utf8');
        const b = Buffer.from(envPasscode, 'utf8');
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          return res.status(403).json({ success: false, error: 'Invalid administrator passcode.' });
        }
        await mpExecute(`UPDATE users SET role='ADMIN' WHERE id=$1`, [user.id]);
        await logAdminAction(user.id, 'ADMIN_UNLOCK', 'user', user.id, 'Unlocked via environment ADMIN_PASSCODE');
        return res.json({ success: true, is_admin: true, message: 'Administrator access granted.' });
      }

      if (storedHash) {
        if (!verifySecretScrypt(passcode, storedHash)) {
          return res.status(403).json({ success: false, error: 'Invalid administrator passcode.' });
        }
        await mpExecute(`UPDATE users SET role='ADMIN' WHERE id=$1`, [user.id]);
        await logAdminAction(user.id, 'ADMIN_UNLOCK', 'user', user.id, 'Unlocked via stored admin passcode');
        return res.json({ success: true, is_admin: true, message: 'Administrator access granted.' });
      }

      if (!state.hasAdminInDb && !state.hasEnvAdmin) {
        const hashed = hashSecretScrypt(passcode);
        await setSetting('admin_passcode_hash', hashed, user.id);
        await mpExecute(`UPDATE users SET role='ADMIN' WHERE id=$1`, [user.id]);
        await logAdminAction(user.id, 'ADMIN_FIRST_RUN_SETUP', 'user', user.id, 'Initial marketplace admin claimed');
        return res.json({
          success: true,
          is_admin: true,
          message: 'Administrator account initialized and passcode secured.',
        });
      }

      return res.status(403).json({
        success: false,
        error: 'Administrator is already configured. Please contact an existing admin.',
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Protected admin endpoints below
  router.use(requireAuth, requireAdmin);

  router.get('/dashboard', async (_req, res) => {
    try {
      const [
        customersRow,
        farmersAll,
        productsAll,
        certsAll,
        ordersAll,
      ] = await Promise.all([
        mpQueryOne<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM users`),
        mpQuery<any>(`SELECT verification_status, is_suspended FROM marketplace_farmers`),
        mpQuery<any>(`SELECT listing_status FROM marketplace_products`),
        mpQuery<any>(`SELECT verification_status, expiry_date FROM product_certifications`),
        mpQuery<any>(`SELECT order_status, payment_status, total_amount, commission_amount FROM marketplace_orders`),
      ]);

      const totalSales = ordersAll
        .filter((o: any) => !['CANCELLED', 'REFUNDED'].includes(o.order_status))
        .reduce((s: number, o: any) => s + Number(o.total_amount || 0), 0);
      const totalCommission = ordersAll
        .filter((o: any) => !['CANCELLED', 'REFUNDED'].includes(o.order_status))
        .reduce((s: number, o: any) => s + Number(o.commission_amount || 0), 0);
      const paidOrders = ordersAll.filter((o: any) => o.payment_status === 'PAID').length;
      const codPendingOrders = ordersAll.filter((o: any) => o.payment_status === 'COD_PENDING').length;

      res.json({
        success: true,
        stats: {
          total_customers: Number(customersRow?.cnt || 0),
          registered_farmers: farmersAll.length,
          verified_farmers: farmersAll.filter((f: any) => f.verification_status === 'APPROVED' && !toBool(f.is_suspended)).length,
          pending_farm_applications: farmersAll.filter((f: any) => ['PENDING', 'UNDER_REVIEW'].includes(f.verification_status)).length,
          total_products: productsAll.length,
          pending_product_reviews: productsAll.filter((p: any) => p.listing_status === 'PENDING_REVIEW').length,
          pending_certifications: certsAll.filter((c: any) => ['PENDING', 'UNDER_REVIEW'].includes(c.verification_status)).length,
          expiring_or_expired_certs: certsAll.filter((c: any) => c.verification_status === 'APPROVED' && isExpiredDate(c.expiry_date)).length,
          total_orders: ordersAll.length,
          total_sales: Number(totalSales.toFixed(2)),
          total_commission: Number(totalCommission.toFixed(2)),
          paid_orders: paidOrders,
          cod_pending_orders: codPendingOrders,
        },
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/farmers', async (_req, res) => {
    try {
      const farmers = await mpQuery<any>(
        `SELECT * FROM marketplace_farmers ORDER BY created_at DESC`
      );
      const docs = await mpQuery<any>(
        `SELECT id, farmer_id, document_type, original_name, mime_type, size_bytes, is_public_photo, status, review_notes, uploaded_at
         FROM farm_verification_documents ORDER BY uploaded_at DESC`
      );
      const docMap = new Map<string, any[]>();
      for (const d of docs) {
        const arr = docMap.get(d.farmer_id) || [];
        arr.push({
          ...d,
          is_public_photo: toBool(d.is_public_photo),
          url: toBool(d.is_public_photo)
            ? `/api/marketplace/media/farm/${d.id}`
            : `/api/marketplace/documents/farm/${d.id}/file`,
        });
        docMap.set(d.farmer_id, arr);
      }

      res.json({
        success: true,
        farmers: farmers.map((f: any) => ({
          ...f,
          is_suspended: toBool(f.is_suspended),
          is_verified_farm: f.verification_status === 'APPROVED' && !toBool(f.is_suspended),
          documents: docMap.get(f.id) || [],
        })),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.put('/farmers/:id/verify', async (req: AuthedRequest, res) => {
    try {
      const admin = req.mpUser!;
      const action = cleanStr(req.body?.status, 40).toUpperCase();
      const notes = cleanStr(req.body?.verification_notes, 1000);
      const rejection_reason = cleanStr(req.body?.rejection_reason, 1000);
      const additional_docs_requested = cleanStr(req.body?.additional_docs_requested, 1000);

      if (!['UNDER_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED', 'REQUEST_DOCS'].includes(action)) {
        return res.status(400).json({ success: false, error: 'Invalid verification action.' });
      }

      const farmer = await mpQueryOne<any>(`SELECT * FROM marketplace_farmers WHERE id = $1`, [req.params.id]);
      if (!farmer) return res.status(404).json({ success: false, error: 'Farmer application not found.' });

      const ts = nowIso();
      let dbStatus = action === 'REQUEST_DOCS' ? 'UNDER_REVIEW' : action;
      const isSuspended = action === 'SUSPENDED';

      await mpExecute(
        `UPDATE marketplace_farmers SET
          verification_status=$1,
          verification_notes=$2,
          rejection_reason=$3,
          additional_docs_requested=$4,
          is_suspended=$5,
          verified_at=CASE WHEN $1='APPROVED' THEN $6 ELSE verified_at END,
          verified_by=CASE WHEN $1='APPROVED' THEN $7 ELSE verified_by END,
          updated_at=$6
         WHERE id=$8`,
        [
          dbStatus, notes || farmer.verification_notes, rejection_reason || null,
          additional_docs_requested || null, isSuspended, ts, admin.id, farmer.id,
        ]
      );

      if (action === 'APPROVED') {
        await mpExecute(`UPDATE users SET role='FARMER' WHERE id=$1 AND role <> 'ADMIN'`, [farmer.user_id]);
        await createNotification(
          farmer.user_id,
          'FARMER_APPROVED',
          'Farm Verified!',
          `Congratulations! "${farmer.farm_name}" has been verified by AgriOne Admin. You can now publish products to the Certified Marketplace.`,
          'farmer',
          farmer.id
        );
      } else if (action === 'REJECTED') {
        await createNotification(
          farmer.user_id,
          'FARMER_REJECTED',
          'Farm Verification Rejected',
          rejection_reason || 'Your farm application requires corrections before approval.',
          'farmer',
          farmer.id
        );
      } else if (action === 'REQUEST_DOCS') {
        await createNotification(
          farmer.user_id,
          'FARMER_DOCS_REQUESTED',
          'Additional Verification Documents Requested',
          additional_docs_requested || 'Please upload the requested supporting documents.',
          'farmer',
          farmer.id
        );
      } else if (action === 'SUSPENDED') {
        await createNotification(
          farmer.user_id,
          'FARMER_SUSPENDED',
          'Seller Account Suspended',
          notes || 'Your marketplace seller account has been suspended by an administrator.',
          'farmer',
          farmer.id
        );
      }

      await logAdminAction(admin.id, `FARMER_${action}`, 'farmer', farmer.id, notes || rejection_reason || additional_docs_requested);
      res.json({ success: true, status: dbStatus, is_suspended: isSuspended });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/products', async (_req, res) => {
    try {
      const rows = await mpQuery<any>(
        `SELECT p.*, c.name as category_name, f.farm_name, f.full_name as farmer_name,
                f.verification_status as farmer_verification_status, f.is_suspended as farmer_is_suspended
         FROM marketplace_products p
         JOIN marketplace_categories c ON p.category_id = c.id
         JOIN marketplace_farmers f ON p.farmer_id = f.id
         ORDER BY p.created_at DESC`
      );
      res.json({ success: true, products: await enrichProducts(rows) });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.put('/products/:id/review', async (req: AuthedRequest, res) => {
    try {
      const admin = req.mpUser!;
      const status = cleanStr(req.body?.status, 40).toUpperCase();
      const review_notes = cleanStr(req.body?.review_notes, 1000);
      const rejection_reason = cleanStr(req.body?.rejection_reason, 1000);

      if (!['APPROVED', 'REJECTED', 'ARCHIVED'].includes(status)) {
        return res.status(400).json({ success: false, error: 'Invalid review status.' });
      }
      const prod = await mpQueryOne<any>(
        `SELECT p.*, f.user_id as farmer_user_id FROM marketplace_products p JOIN marketplace_farmers f ON p.farmer_id = f.id WHERE p.id = $1`,
        [req.params.id]
      );
      if (!prod) return res.status(404).json({ success: false, error: 'Product not found.' });

      const ts = nowIso();
      await mpExecute(
        `UPDATE marketplace_products SET listing_status=$1, review_notes=$2, rejection_reason=$3, reviewed_by=$4, reviewed_at=$5, updated_at=$5 WHERE id=$6`,
        [status, review_notes || null, rejection_reason || null, admin.id, ts, prod.id]
      );

      await createNotification(
        prod.farmer_user_id,
        `PRODUCT_${status}`,
        `Product ${status}: ${prod.name}`,
        status === 'APPROVED'
          ? `Your product "${prod.name}" is now live in the Certified Farm Marketplace.`
          : rejection_reason || review_notes || `Product status changed to ${status}.`,
        'product',
        prod.id
      );

      await logAdminAction(admin.id, `PRODUCT_${status}`, 'product', prod.id, review_notes || rejection_reason);
      res.json({ success: true, listing_status: status });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/certifications', async (_req, res) => {
    try {
      const rows = await mpQuery<any>(
        `SELECT c.*, p.name as product_name, f.farm_name, f.full_name as farmer_name
         FROM product_certifications c
         JOIN marketplace_products p ON c.product_id = p.id
         JOIN marketplace_farmers f ON c.farmer_id = f.id
         ORDER BY c.created_at DESC`
      );
      const certIds = rows.map((r) => r.id);
      const docMap = new Map<string, any[]>();
      if (certIds.length) {
        const ph = certIds.map((_, i) => `$${i + 1}`).join(',');
        const docs = await mpQuery<any>(
          `SELECT id, certification_id, original_name, mime_type, size_bytes, uploaded_at
           FROM certification_documents WHERE certification_id IN (${ph})`,
          certIds
        );
        for (const d of docs) {
          const arr = docMap.get(d.certification_id) || [];
          arr.push({ ...d, url: `/api/marketplace/documents/certification/${d.id}/file` });
          docMap.set(d.certification_id, arr);
        }
      }
      res.json({
        success: true,
        certifications: rows.map((r) => ({
          ...r,
          docs_re_requested: toBool(r.docs_re_requested),
          is_expired: isExpiredDate(r.expiry_date),
          effective_status: r.verification_status === 'APPROVED' && isExpiredDate(r.expiry_date) ? 'EXPIRED' : r.verification_status,
          documents: docMap.get(r.id) || [],
        })),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.put('/certifications/:id/review', async (req: AuthedRequest, res) => {
    try {
      const admin = req.mpUser!;
      const action = cleanStr(req.body?.status, 40).toUpperCase();
      const admin_review_notes = cleanStr(req.body?.admin_review_notes, 1000);
      const rejection_reason = cleanStr(req.body?.rejection_reason, 1000);

      if (!['UNDER_REVIEW', 'APPROVED', 'REJECTED', 'REQUEST_DOCS'].includes(action)) {
        return res.status(400).json({ success: false, error: 'Invalid certification review action.' });
      }
      const cert = await mpQueryOne<any>(
        `SELECT c.*, p.name as product_name, f.user_id as farmer_user_id
         FROM product_certifications c
         JOIN marketplace_products p ON c.product_id = p.id
         JOIN marketplace_farmers f ON c.farmer_id = f.id
         WHERE c.id = $1`,
        [req.params.id]
      );
      if (!cert) return res.status(404).json({ success: false, error: 'Certification not found.' });

      const dbStatus = action === 'REQUEST_DOCS' ? 'UNDER_REVIEW' : action;
      const docsReRequested = action === 'REQUEST_DOCS';
      const ts = nowIso();

      await mpExecute(
        `UPDATE product_certifications SET
          verification_status=$1, admin_review_notes=$2, rejection_reason=$3,
          docs_re_requested=$4, verified_at=CASE WHEN $1='APPROVED' THEN $5 ELSE verified_at END,
          verified_by=CASE WHEN $1='APPROVED' THEN $6 ELSE verified_by END, updated_at=$5
         WHERE id=$7`,
        [dbStatus, admin_review_notes || null, rejection_reason || null, docsReRequested, ts, admin.id, cert.id]
      );

      await createNotification(
        cert.farmer_user_id,
        `CERT_${action}`,
        `Certification ${action.replace(/_/g, ' ')}: ${cert.certification_type}`,
        action === 'APPROVED'
          ? `Your ${cert.certification_type} claim for "${cert.product_name}" is now verified.`
          : rejection_reason || admin_review_notes || `Certification status updated to ${dbStatus}.`,
        'certification',
        cert.id
      );

      await logAdminAction(admin.id, `CERT_${action}`, 'certification', cert.id, admin_review_notes || rejection_reason);
      res.json({ success: true, verification_status: dbStatus });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/orders', async (_req, res) => {
    try {
      const orders = await mpQuery<any>(`SELECT * FROM marketplace_orders ORDER BY created_at DESC LIMIT 200`);
      const ids = orders.map((o) => o.id);
      const soMap = new Map<string, any[]>();
      if (ids.length) {
        const ph = ids.map((_, i) => `$${i + 1}`).join(',');
        const sellerOrders = await mpQuery<any>(
          `SELECT so.*, f.farm_name FROM marketplace_seller_orders so JOIN marketplace_farmers f ON so.farmer_id = f.id WHERE so.order_id IN (${ph})`,
          ids
        );
        for (const so of sellerOrders) {
          const arr = soMap.get(so.order_id) || [];
          arr.push(so);
          soMap.set(so.order_id, arr);
        }
      }
      res.json({
        success: true,
        orders: orders.map((o) => ({ ...o, seller_orders: soMap.get(o.id) || [] })),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.put('/orders/:id/status', async (req: AuthedRequest, res) => {
    try {
      const admin = req.mpUser!;
      const status = cleanStr(req.body?.status, 40).toUpperCase();
      const notes = cleanStr(req.body?.notes, 500);
      if (!VALID_SELLER_ORDER_STATUSES.includes(status)) {
        return res.status(400).json({ success: false, error: 'Invalid order status.' });
      }
      const order = await mpQueryOne<any>(`SELECT * FROM marketplace_orders WHERE id = $1`, [req.params.id]);
      if (!order) return res.status(404).json({ success: false, error: 'Order not found.' });

      const ts = nowIso();
      const nextPayStatus = status === 'REFUNDED' ? 'REFUNDED' : order.payment_status;
      await mpExecute(
        `UPDATE marketplace_orders SET order_status=$1, payment_status=$2, updated_at=$3 WHERE id=$4`,
        [status, nextPayStatus, ts, order.id]
      );
      await mpExecute(
        `UPDATE marketplace_seller_orders SET status=$1, updated_at=$2 WHERE order_id=$3`,
        [status, ts, order.id]
      );
      await createNotification(
        order.customer_id,
        `ORDER_${status}`,
        `Order ${order.order_number} Updated: ${status}`,
        notes || `Administrator updated order status to ${status}.`,
        'order',
        order.id
      );
      await logAdminAction(admin.id, `ORDER_${status}`, 'order', order.id, notes);
      res.json({ success: true, order_status: status, payment_status: nextPayStatus });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/customers', async (_req, res) => {
    try {
      const customers = await mpQuery<any>(
        `SELECT u.id, u.name, u.email, u.role, u.auth_provider, u.created_at,
                (SELECT COUNT(*) FROM marketplace_orders o WHERE o.customer_id = u.id) as order_count,
                (SELECT COALESCE(SUM(o.total_amount), 0) FROM marketplace_orders o WHERE o.customer_id = u.id AND o.order_status <> 'CANCELLED') as total_spent
         FROM users u ORDER BY u.created_at DESC LIMIT 200`
      );
      res.json({
        success: true,
        customers: customers.map((c: any) => ({
          ...c,
          order_count: Number(c.order_count || 0),
          total_spent: Number(Number(c.total_spent || 0).toFixed(2)),
        })),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/audit-logs', async (_req, res) => {
    try {
      const logs = await mpQuery<any>(
        `SELECT a.*, u.name as admin_name, u.email as admin_email
         FROM marketplace_admin_actions a
         JOIN users u ON a.admin_user_id = u.id
         ORDER BY a.created_at DESC LIMIT 100`
      );
      res.json({ success: true, logs });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/settings', async (_req, res) => {
    try {
      res.json({ success: true, settings: await getAllSettings() });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.put('/settings', async (req: AuthedRequest, res) => {
    try {
      const admin = req.mpUser!;
      const allowedKeys = [
        'commission_rate_pct',
        'delivery_fee_flat',
        'free_delivery_threshold',
        'cod_enabled',
        'cancellation_policy',
        'delivery_policy',
        'marketplace_notice',
      ];
      for (const k of allowedKeys) {
        if (req.body?.[k] !== undefined) {
          let val = String(req.body[k]).trim().slice(0, 1000);
          if (k === 'commission_rate_pct') {
            const num = Math.max(0, Math.min(50, parseFloat(val) || 0));
            val = String(num);
          }
          if (k === 'delivery_fee_flat' || k === 'free_delivery_threshold') {
            const num = Math.max(0, parseFloat(val) || 0);
            val = String(num);
          }
          if (k === 'cod_enabled') {
            val = val === 'true' || val === '1' ? 'true' : 'false';
          }
          await setSetting(k, val, admin.id);
        }
      }
      await logAdminAction(admin.id, 'UPDATE_SETTINGS', 'settings', 'global', 'Marketplace settings updated');
      res.json({ success: true, settings: await getAllSettings() });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.post('/categories', async (req: AuthedRequest, res) => {
    try {
      const name = cleanStr(req.body?.name, 120);
      const description = cleanStr(req.body?.description, 300);
      if (!name) return res.status(400).json({ success: false, error: 'Category name required.' });
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const id = genId('cat');
      await mpExecute(
        `INSERT INTO marketplace_categories (id, slug, name, description, icon_name, display_order, is_active, created_at)
         VALUES ($1,$2,$3,$4,'package',99,$5,$6)`,
        [id, slug, name, description || null, true, nowIso()]
      );
      await logAdminAction(req.mpUser!.id, 'CREATE_CATEGORY', 'category', id, `Added category: ${name}`);
      res.status(201).json({ success: true, id, slug, name });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  return router;
}
