import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';
import type { PoolClient } from 'pg';
import { isPostgresConfigured, getClient } from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SQLITE_DB_PATH =
  process.env.AGRI_DB_PATH ||
  process.env.DATABASE_PATH ||
  path.resolve(__dirname, '..', '..', 'backend', 'agri_data.db');

export type MarketplaceRole = 'CUSTOMER' | 'FARMER' | 'ADMIN';

export interface MarketplaceUser {
  id: string;
  email: string;
  name: string;
  role: MarketplaceRole;
  auth_provider: string;
  avatar_url?: string;
}

export const DEFAULT_CATEGORIES = [
  { id: 'cat_vegetables', slug: 'fresh-vegetables', name: 'Fresh Vegetables', description: 'Farm-fresh seasonal vegetables harvested directly from verified growers', icon_name: 'carrot', display_order: 1 },
  { id: 'cat_fruits', slug: 'fresh-fruits', name: 'Fresh Fruits', description: 'Tree-ripened orchard fruits and tropical harvests', icon_name: 'apple', display_order: 2 },
  { id: 'cat_grains', slug: 'grains', name: 'Grains', description: 'Staple cereals including wheat, paddy, basmati rice, maize, and millets', icon_name: 'wheat', display_order: 3 },
  { id: 'cat_pulses', slug: 'pulses', name: 'Pulses', description: 'Protein-rich dals, lentils, chickpeas, and legumes', icon_name: 'bean', display_order: 4 },
  { id: 'cat_oilseeds', slug: 'oilseeds', name: 'Oilseeds', description: 'Groundnut, mustard, sesame, soybean, and sunflower seeds', icon_name: 'droplet', display_order: 5 },
  { id: 'cat_spices', slug: 'spices', name: 'Spices', description: 'Whole and farm-processed turmeric, chilli, cumin, pepper, and cardamom', icon_name: 'flame', display_order: 6 },
  { id: 'cat_organic', slug: 'organic-products', name: 'Organic Products', description: 'Produce submitted with organic certification documentation', icon_name: 'leaf', display_order: 7 },
  { id: 'cat_seeds', slug: 'seeds', name: 'Seeds', description: 'Quality planting seeds for field and horticultural crops', icon_name: 'sprout', display_order: 8 },
  { id: 'cat_other', slug: 'other-agricultural-products', name: 'Other Agricultural Products', description: 'Honey, jaggery, fodder, dry fruits, and value-added farm goods', icon_name: 'package', display_order: 9 },
];

export const DEFAULT_SETTINGS: Record<string, string> = {
  commission_rate_pct: '5',
  delivery_fee_flat: '60',
  free_delivery_threshold: '1500',
  cod_enabled: 'true',
  cancellation_policy: 'Orders can be cancelled by the customer while status is PENDING or CONFIRMED before dispatch.',
  delivery_policy: 'Delivery timelines depend on farm origin and regional logistics. Farmers mark orders ready for dispatch upon harvest packing.',
  marketplace_notice: 'Farm verification, product review, and product certification claims are evaluated separately by administrators.',
};

let sqliteDb: DatabaseSync | null = null;
let sqliteInitialized = false;
let pgMarketplaceInitialized = false;

function getSqlite(): DatabaseSync {
  if (!sqliteDb) {
    const dir = path.dirname(SQLITE_DB_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    sqliteDb = new DatabaseSync(SQLITE_DB_PATH);
    sqliteDb.exec('PRAGMA foreign_keys = ON;');
    sqliteDb.exec('PRAGMA busy_timeout = 5000;');
  }
  return sqliteDb;
}

/**
 * Converts PostgreSQL-style $1, $2 placeholders to SQLite ? placeholders
 * and expands repeated references in order.
 */
function convertPgToSqlite(sql: string, params: any[]): { sql: string; params: any[] } {
  const newParams: any[] = [];
  const converted = sql.replace(/\$(\d+)/g, (_, idxStr) => {
    const idx = parseInt(idxStr, 10) - 1;
    const val = params[idx];
    if (typeof val === 'boolean') {
      newParams.push(val ? 1 : 0);
    } else if (val === undefined) {
      newParams.push(null);
    } else {
      newParams.push(val);
    }
    return '?';
  });
  return { sql: converted, params: newParams };
}

export interface DbExecutor {
  query: <T = any>(sql: string, params?: any[]) => Promise<T[]>;
  queryOne: <T = any>(sql: string, params?: any[]) => Promise<T | null>;
  execute: (sql: string, params?: any[]) => Promise<{ changes: number }>;
  engine: 'postgres' | 'sqlite';
}

function makePgExecutor(client: PoolClient): DbExecutor {
  return {
    engine: 'postgres',
    async query<T = any>(sql: string, params: any[] = []): Promise<T[]> {
      const res = await client.query(sql, params);
      return res.rows as T[];
    },
    async queryOne<T = any>(sql: string, params: any[] = []): Promise<T | null> {
      const res = await client.query(sql, params);
      return (res.rows[0] as T) ?? null;
    },
    async execute(sql: string, params: any[] = []): Promise<{ changes: number }> {
      const res = await client.query(sql, params);
      return { changes: res.rowCount ?? 0 };
    },
  };
}

function makeSqliteExecutor(db: DatabaseSync): DbExecutor {
  return {
    engine: 'sqlite',
    async query<T = any>(sql: string, params: any[] = []): Promise<T[]> {
      const converted = convertPgToSqlite(sql, params);
      const stmt = db.prepare(converted.sql);
      return stmt.all(...converted.params) as T[];
    },
    async queryOne<T = any>(sql: string, params: any[] = []): Promise<T | null> {
      const converted = convertPgToSqlite(sql, params);
      const stmt = db.prepare(converted.sql);
      const row = stmt.get(...converted.params);
      return (row as T) ?? null;
    },
    async execute(sql: string, params: any[] = []): Promise<{ changes: number }> {
      const converted = convertPgToSqlite(sql, params);
      const stmt = db.prepare(converted.sql);
      const res = stmt.run(...converted.params) as { changes: number | bigint };
      return { changes: Number(res.changes ?? 0) };
    },
  };
}

export async function mpQuery<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  if (isPostgresConfigured) {
    const client = await getClient();
    try {
      return await makePgExecutor(client).query<T>(sql, params);
    } finally {
      client.release();
    }
  }
  return makeSqliteExecutor(getSqlite()).query<T>(sql, params);
}

export async function mpQueryOne<T = any>(sql: string, params: any[] = []): Promise<T | null> {
  if (isPostgresConfigured) {
    const client = await getClient();
    try {
      return await makePgExecutor(client).queryOne<T>(sql, params);
    } finally {
      client.release();
    }
  }
  return makeSqliteExecutor(getSqlite()).queryOne<T>(sql, params);
}

export async function mpExecute(sql: string, params: any[] = []): Promise<{ changes: number }> {
  if (isPostgresConfigured) {
    const client = await getClient();
    try {
      return await makePgExecutor(client).execute(sql, params);
    } finally {
      client.release();
    }
  }
  return makeSqliteExecutor(getSqlite()).execute(sql, params);
}

export async function mpTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
  if (isPostgresConfigured) {
    const client = await getClient();
    try {
      await client.query('BEGIN');
      const result = await fn(makePgExecutor(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  const db = getSqlite();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = await fn(makeSqliteExecutor(db));
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback error if transaction already aborted
    }
    throw err;
  }
}

export function getActiveDbEngine(): 'postgres' | 'sqlite' {
  return isPostgresConfigured ? 'postgres' : 'sqlite';
}

export function genId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export async function initMarketplacePostgresSchema(client: PoolClient): Promise<void> {
  await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'CUSTOMER'`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_users_role ON users(role)`);

  await client.query(`
    CREATE TABLE IF NOT EXISTS marketplace_categories (
      id VARCHAR(64) PRIMARY KEY,
      slug VARCHAR(80) UNIQUE NOT NULL,
      name VARCHAR(120) NOT NULL,
      description TEXT,
      icon_name VARCHAR(50),
      display_order INTEGER NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS marketplace_settings (
      key VARCHAR(80) PRIMARY KEY,
      value TEXT NOT NULL,
      updated_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS marketplace_farmers (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(64) UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      full_name VARCHAR(200) NOT NULL,
      email VARCHAR(255) NOT NULL,
      mobile_number VARCHAR(30) NOT NULL,
      farm_name VARCHAR(200) NOT NULL,
      farm_address TEXT NOT NULL,
      state VARCHAR(100) NOT NULL,
      district VARCHAR(100) NOT NULL,
      village VARCHAR(120),
      pin_code VARCHAR(20) NOT NULL,
      latitude DOUBLE PRECISION,
      longitude DOUBLE PRECISION,
      farm_size DOUBLE PRECISION NOT NULL,
      farm_size_unit VARCHAR(20) NOT NULL DEFAULT 'acres',
      primary_activities TEXT NOT NULL,
      farming_experience_years INTEGER NOT NULL DEFAULT 0,
      farming_methods VARCHAR(120) NOT NULL,
      farm_description TEXT,
      farm_image_ids TEXT NOT NULL DEFAULT '[]',
      verification_status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
      verification_notes TEXT,
      rejection_reason TEXT,
      additional_docs_requested TEXT,
      verified_at TIMESTAMPTZ,
      verified_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_mp_farmers_user_id ON marketplace_farmers(user_id)`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_mp_farmers_status ON marketplace_farmers(verification_status)`);

  await client.query(`
    CREATE TABLE IF NOT EXISTS farm_verification_documents (
      id VARCHAR(64) PRIMARY KEY,
      farmer_id VARCHAR(64) NOT NULL REFERENCES marketplace_farmers(id) ON DELETE CASCADE,
      document_type VARCHAR(60) NOT NULL,
      original_name VARCHAR(255) NOT NULL,
      storage_key VARCHAR(255) UNIQUE NOT NULL,
      mime_type VARCHAR(100) NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256_hash VARCHAR(64),
      is_public_photo BOOLEAN NOT NULL DEFAULT FALSE,
      status VARCHAR(30) NOT NULL DEFAULT 'SUBMITTED',
      review_notes TEXT,
      uploaded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      reviewed_at TIMESTAMPTZ,
      reviewed_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_farm_docs_farmer_id ON farm_verification_documents(farmer_id)`);

  await client.query(`
    CREATE TABLE IF NOT EXISTS marketplace_products (
      id VARCHAR(64) PRIMARY KEY,
      farmer_id VARCHAR(64) NOT NULL REFERENCES marketplace_farmers(id) ON DELETE CASCADE,
      category_id VARCHAR(64) NOT NULL REFERENCES marketplace_categories(id) ON DELETE RESTRICT,
      name VARCHAR(220) NOT NULL,
      description TEXT NOT NULL,
      price_per_unit DOUBLE PRECISION NOT NULL,
      unit_type VARCHAR(40) NOT NULL,
      available_quantity DOUBLE PRECISION NOT NULL,
      min_order_quantity DOUBLE PRECISION NOT NULL DEFAULT 1,
      harvest_date VARCHAR(40),
      expected_availability VARCHAR(120),
      farm_location VARCHAR(255) NOT NULL,
      farming_method VARCHAR(100) NOT NULL,
      storage_info TEXT,
      delivery_availability VARCHAR(200) NOT NULL,
      certification_claim VARCHAR(120),
      listing_status VARCHAR(30) NOT NULL DEFAULT 'PENDING_REVIEW',
      review_notes TEXT,
      rejection_reason TEXT,
      reviewed_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at TIMESTAMPTZ,
      view_count INTEGER NOT NULL DEFAULT 0,
      order_count INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_mp_products_farmer ON marketplace_products(farmer_id)`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_mp_products_category ON marketplace_products(category_id)`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_mp_products_status ON marketplace_products(listing_status)`);

  await client.query(`
    CREATE TABLE IF NOT EXISTS product_images (
      id VARCHAR(64) PRIMARY KEY,
      product_id VARCHAR(64) NOT NULL REFERENCES marketplace_products(id) ON DELETE CASCADE,
      original_name VARCHAR(255) NOT NULL,
      storage_key VARCHAR(255) UNIQUE NOT NULL,
      mime_type VARCHAR(100) NOT NULL,
      size_bytes INTEGER NOT NULL,
      is_primary BOOLEAN NOT NULL DEFAULT FALSE,
      display_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_prod_images_product ON product_images(product_id)`);

  await client.query(`
    CREATE TABLE IF NOT EXISTS product_certifications (
      id VARCHAR(64) PRIMARY KEY,
      product_id VARCHAR(64) NOT NULL REFERENCES marketplace_products(id) ON DELETE CASCADE,
      farmer_id VARCHAR(64) NOT NULL REFERENCES marketplace_farmers(id) ON DELETE CASCADE,
      certification_type VARCHAR(100) NOT NULL,
      certification_number VARCHAR(120),
      issuing_authority VARCHAR(200) NOT NULL,
      issue_date VARCHAR(40),
      expiry_date VARCHAR(40),
      verification_status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
      admin_review_notes TEXT,
      rejection_reason TEXT,
      docs_re_requested BOOLEAN NOT NULL DEFAULT FALSE,
      verified_at TIMESTAMPTZ,
      verified_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_prod_certs_product ON product_certifications(product_id)`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_prod_certs_farmer ON product_certifications(farmer_id)`);

  await client.query(`
    CREATE TABLE IF NOT EXISTS certification_documents (
      id VARCHAR(64) PRIMARY KEY,
      certification_id VARCHAR(64) NOT NULL REFERENCES product_certifications(id) ON DELETE CASCADE,
      original_name VARCHAR(255) NOT NULL,
      storage_key VARCHAR(255) UNIQUE NOT NULL,
      mime_type VARCHAR(100) NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256_hash VARCHAR(64),
      uploaded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS marketplace_carts (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(64) UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS marketplace_cart_items (
      id VARCHAR(64) PRIMARY KEY,
      cart_id VARCHAR(64) NOT NULL REFERENCES marketplace_carts(id) ON DELETE CASCADE,
      product_id VARCHAR(64) NOT NULL REFERENCES marketplace_products(id) ON DELETE CASCADE,
      quantity DOUBLE PRECISION NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (cart_id, product_id)
    )
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS marketplace_orders (
      id VARCHAR(64) PRIMARY KEY,
      order_number VARCHAR(40) UNIQUE NOT NULL,
      customer_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      customer_name VARCHAR(200) NOT NULL,
      mobile_number VARCHAR(30) NOT NULL,
      delivery_address TEXT NOT NULL,
      village_city VARCHAR(120) NOT NULL,
      district VARCHAR(120) NOT NULL,
      state VARCHAR(100) NOT NULL,
      pin_code VARCHAR(20) NOT NULL,
      delivery_instructions TEXT,
      subtotal_amount DOUBLE PRECISION NOT NULL,
      delivery_fee DOUBLE PRECISION NOT NULL DEFAULT 0,
      commission_rate_pct DOUBLE PRECISION NOT NULL DEFAULT 5,
      commission_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
      total_amount DOUBLE PRECISION NOT NULL,
      payment_method VARCHAR(30) NOT NULL,
      payment_status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
      order_status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
      cancellation_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_mp_orders_customer ON marketplace_orders(customer_id)`);

  await client.query(`
    CREATE TABLE IF NOT EXISTS marketplace_seller_orders (
      id VARCHAR(64) PRIMARY KEY,
      order_id VARCHAR(64) NOT NULL REFERENCES marketplace_orders(id) ON DELETE CASCADE,
      farmer_id VARCHAR(64) NOT NULL REFERENCES marketplace_farmers(id) ON DELETE RESTRICT,
      seller_order_number VARCHAR(50) UNIQUE NOT NULL,
      subtotal_amount DOUBLE PRECISION NOT NULL,
      commission_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
      seller_payout_amount DOUBLE PRECISION NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
      tracking_note TEXT,
      status_history TEXT NOT NULL DEFAULT '[]',
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_seller_orders_order ON marketplace_seller_orders(order_id)`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_seller_orders_farmer ON marketplace_seller_orders(farmer_id)`);

  await client.query(`
    CREATE TABLE IF NOT EXISTS marketplace_order_items (
      id VARCHAR(64) PRIMARY KEY,
      order_id VARCHAR(64) NOT NULL REFERENCES marketplace_orders(id) ON DELETE CASCADE,
      seller_order_id VARCHAR(64) NOT NULL REFERENCES marketplace_seller_orders(id) ON DELETE CASCADE,
      product_id VARCHAR(64) NOT NULL REFERENCES marketplace_products(id) ON DELETE RESTRICT,
      product_name VARCHAR(220) NOT NULL,
      unit_type VARCHAR(40) NOT NULL,
      unit_price DOUBLE PRECISION NOT NULL,
      quantity DOUBLE PRECISION NOT NULL,
      line_total DOUBLE PRECISION NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS marketplace_payments (
      id VARCHAR(64) PRIMARY KEY,
      order_id VARCHAR(64) NOT NULL REFERENCES marketplace_orders(id) ON DELETE CASCADE,
      gateway VARCHAR(40) NOT NULL,
      gateway_order_id VARCHAR(120),
      gateway_payment_id VARCHAR(120),
      gateway_signature VARCHAR(255),
      amount DOUBLE PRECISION NOT NULL,
      currency VARCHAR(10) NOT NULL DEFAULT 'INR',
      method VARCHAR(40),
      status VARCHAR(30) NOT NULL DEFAULT 'CREATED',
      error_description TEXT,
      raw_meta TEXT,
      idempotency_key VARCHAR(120) UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_mp_payments_order ON marketplace_payments(order_id)`);

  await client.query(`
    CREATE TABLE IF NOT EXISTS marketplace_reviews (
      id VARCHAR(64) PRIMARY KEY,
      product_id VARCHAR(64) NOT NULL REFERENCES marketplace_products(id) ON DELETE CASCADE,
      user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      order_id VARCHAR(64) REFERENCES marketplace_orders(id) ON DELETE SET NULL,
      rating INTEGER NOT NULL,
      comment TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (product_id, user_id)
    )
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS marketplace_notifications (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type VARCHAR(60) NOT NULL,
      title VARCHAR(200) NOT NULL,
      message TEXT NOT NULL,
      entity_type VARCHAR(50),
      entity_id VARCHAR(64),
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_mp_notif_user ON marketplace_notifications(user_id)`);

  await client.query(`
    CREATE TABLE IF NOT EXISTS marketplace_admin_actions (
      id VARCHAR(64) PRIMARY KEY,
      admin_user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      action_type VARCHAR(80) NOT NULL,
      target_type VARCHAR(60) NOT NULL,
      target_id VARCHAR(64) NOT NULL,
      notes TEXT,
      metadata TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  for (const cat of DEFAULT_CATEGORIES) {
    await client.query(
      `INSERT INTO marketplace_categories (id, slug, name, description, icon_name, display_order)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO NOTHING`,
      [cat.id, cat.slug, cat.name, cat.description, cat.icon_name, cat.display_order]
    );
  }

  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    await client.query(
      `INSERT INTO marketplace_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING`,
      [key, value]
    );
  }

  pgMarketplaceInitialized = true;
}

function initMarketplaceSqliteSchema(): void {
  if (sqliteInitialized) return;
  const db = getSqlite();

  // Ensure users table exists (matches Python backend schema)
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT,
      salt TEXT,
      auth_provider TEXT NOT NULL,
      google_sub TEXT,
      avatar_url TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      expires_at REAL NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id)
    );
  `);

  // Idempotent role column check
  const cols = db.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'role')) {
    db.exec(`ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'CUSTOMER';`);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS marketplace_categories (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      icon_name TEXT,
      display_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS marketplace_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_by TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS marketplace_farmers (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      mobile_number TEXT NOT NULL,
      farm_name TEXT NOT NULL,
      farm_address TEXT NOT NULL,
      state TEXT NOT NULL,
      district TEXT NOT NULL,
      village TEXT,
      pin_code TEXT NOT NULL,
      latitude REAL,
      longitude REAL,
      farm_size REAL NOT NULL,
      farm_size_unit TEXT NOT NULL DEFAULT 'acres',
      primary_activities TEXT NOT NULL,
      farming_experience_years INTEGER NOT NULL DEFAULT 0,
      farming_methods TEXT NOT NULL,
      farm_description TEXT,
      farm_image_ids TEXT NOT NULL DEFAULT '[]',
      verification_status TEXT NOT NULL DEFAULT 'PENDING',
      verification_notes TEXT,
      rejection_reason TEXT,
      additional_docs_requested TEXT,
      verified_at TEXT,
      verified_by TEXT,
      is_suspended INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS farm_verification_documents (
      id TEXT PRIMARY KEY,
      farmer_id TEXT NOT NULL,
      document_type TEXT NOT NULL,
      original_name TEXT NOT NULL,
      storage_key TEXT UNIQUE NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256_hash TEXT,
      is_public_photo INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'SUBMITTED',
      review_notes TEXT,
      uploaded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      reviewed_at TEXT,
      reviewed_by TEXT,
      FOREIGN KEY(farmer_id) REFERENCES marketplace_farmers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS marketplace_products (
      id TEXT PRIMARY KEY,
      farmer_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      price_per_unit REAL NOT NULL,
      unit_type TEXT NOT NULL,
      available_quantity REAL NOT NULL,
      min_order_quantity REAL NOT NULL DEFAULT 1,
      harvest_date TEXT,
      expected_availability TEXT,
      farm_location TEXT NOT NULL,
      farming_method TEXT NOT NULL,
      storage_info TEXT,
      delivery_availability TEXT NOT NULL,
      certification_claim TEXT,
      listing_status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
      review_notes TEXT,
      rejection_reason TEXT,
      reviewed_by TEXT,
      reviewed_at TEXT,
      view_count INTEGER NOT NULL DEFAULT 0,
      order_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(farmer_id) REFERENCES marketplace_farmers(id) ON DELETE CASCADE,
      FOREIGN KEY(category_id) REFERENCES marketplace_categories(id)
    );

    CREATE TABLE IF NOT EXISTS product_images (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL,
      original_name TEXT NOT NULL,
      storage_key TEXT UNIQUE NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      is_primary INTEGER NOT NULL DEFAULT 0,
      display_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(product_id) REFERENCES marketplace_products(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS product_certifications (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL,
      farmer_id TEXT NOT NULL,
      certification_type TEXT NOT NULL,
      certification_number TEXT,
      issuing_authority TEXT NOT NULL,
      issue_date TEXT,
      expiry_date TEXT,
      verification_status TEXT NOT NULL DEFAULT 'PENDING',
      admin_review_notes TEXT,
      rejection_reason TEXT,
      docs_re_requested INTEGER NOT NULL DEFAULT 0,
      verified_at TEXT,
      verified_by TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(product_id) REFERENCES marketplace_products(id) ON DELETE CASCADE,
      FOREIGN KEY(farmer_id) REFERENCES marketplace_farmers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS certification_documents (
      id TEXT PRIMARY KEY,
      certification_id TEXT NOT NULL,
      original_name TEXT NOT NULL,
      storage_key TEXT UNIQUE NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256_hash TEXT,
      uploaded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(certification_id) REFERENCES product_certifications(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS marketplace_carts (
      id TEXT PRIMARY KEY,
      user_id TEXT UNIQUE NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS marketplace_cart_items (
      id TEXT PRIMARY KEY,
      cart_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      quantity REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(cart_id, product_id),
      FOREIGN KEY(cart_id) REFERENCES marketplace_carts(id) ON DELETE CASCADE,
      FOREIGN KEY(product_id) REFERENCES marketplace_products(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS marketplace_orders (
      id TEXT PRIMARY KEY,
      order_number TEXT UNIQUE NOT NULL,
      customer_id TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      mobile_number TEXT NOT NULL,
      delivery_address TEXT NOT NULL,
      village_city TEXT NOT NULL,
      district TEXT NOT NULL,
      state TEXT NOT NULL,
      pin_code TEXT NOT NULL,
      delivery_instructions TEXT,
      subtotal_amount REAL NOT NULL,
      delivery_fee REAL NOT NULL DEFAULT 0,
      commission_rate_pct REAL NOT NULL DEFAULT 5,
      commission_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL,
      payment_method TEXT NOT NULL,
      payment_status TEXT NOT NULL DEFAULT 'PENDING',
      order_status TEXT NOT NULL DEFAULT 'PENDING',
      cancellation_reason TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(customer_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS marketplace_seller_orders (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      farmer_id TEXT NOT NULL,
      seller_order_number TEXT UNIQUE NOT NULL,
      subtotal_amount REAL NOT NULL,
      commission_amount REAL NOT NULL DEFAULT 0,
      seller_payout_amount REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      tracking_note TEXT,
      status_history TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(order_id) REFERENCES marketplace_orders(id) ON DELETE CASCADE,
      FOREIGN KEY(farmer_id) REFERENCES marketplace_farmers(id)
    );

    CREATE TABLE IF NOT EXISTS marketplace_order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      seller_order_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      product_name TEXT NOT NULL,
      unit_type TEXT NOT NULL,
      unit_price REAL NOT NULL,
      quantity REAL NOT NULL,
      line_total REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(order_id) REFERENCES marketplace_orders(id) ON DELETE CASCADE,
      FOREIGN KEY(seller_order_id) REFERENCES marketplace_seller_orders(id) ON DELETE CASCADE,
      FOREIGN KEY(product_id) REFERENCES marketplace_products(id)
    );

    CREATE TABLE IF NOT EXISTS marketplace_payments (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      gateway TEXT NOT NULL,
      gateway_order_id TEXT,
      gateway_payment_id TEXT,
      gateway_signature TEXT,
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      method TEXT,
      status TEXT NOT NULL DEFAULT 'CREATED',
      error_description TEXT,
      raw_meta TEXT,
      idempotency_key TEXT UNIQUE,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(order_id) REFERENCES marketplace_orders(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS marketplace_reviews (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      order_id TEXT,
      rating INTEGER NOT NULL,
      comment TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(product_id, user_id),
      FOREIGN KEY(product_id) REFERENCES marketplace_products(id) ON DELETE CASCADE,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS marketplace_notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      entity_type TEXT,
      entity_id TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS marketplace_admin_actions (
      id TEXT PRIMARY KEY,
      admin_user_id TEXT NOT NULL,
      action_type TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      notes TEXT,
      metadata TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(admin_user_id) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_mp_farmers_status ON marketplace_farmers(verification_status);
    CREATE INDEX IF NOT EXISTS idx_mp_products_farmer ON marketplace_products(farmer_id);
    CREATE INDEX IF NOT EXISTS idx_mp_products_status ON marketplace_products(listing_status);
    CREATE INDEX IF NOT EXISTS idx_mp_certs_product ON product_certifications(product_id);
    CREATE INDEX IF NOT EXISTS idx_mp_orders_customer ON marketplace_orders(customer_id);
    CREATE INDEX IF NOT EXISTS idx_seller_orders_farmer ON marketplace_seller_orders(farmer_id);
    CREATE INDEX IF NOT EXISTS idx_mp_notif_user ON marketplace_notifications(user_id);
  `);

  const insertCat = db.prepare(
    `INSERT OR IGNORE INTO marketplace_categories (id, slug, name, description, icon_name, display_order)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  for (const cat of DEFAULT_CATEGORIES) {
    insertCat.run(cat.id, cat.slug, cat.name, cat.description, cat.icon_name, cat.display_order);
  }

  const insertSetting = db.prepare(
    `INSERT OR IGNORE INTO marketplace_settings (key, value) VALUES (?, ?)`
  );
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    insertSetting.run(key, value);
  }

  sqliteInitialized = true;
}

export async function ensureMarketplaceSchema(): Promise<void> {
  if (isPostgresConfigured) {
    if (pgMarketplaceInitialized) return;
    const client = await getClient();
    try {
      await initMarketplacePostgresSchema(client);
    } finally {
      client.release();
    }
    return;
  }
  initMarketplaceSqliteSchema();
}

export async function getSetting(key: string, fallback = ''): Promise<string> {
  const row = await mpQueryOne<{ value: string }>(
    `SELECT value FROM marketplace_settings WHERE key = $1`,
    [key]
  );
  return row?.value ?? fallback;
}

export async function getAllSettings(): Promise<Record<string, string>> {
  const rows = await mpQuery<{ key: string; value: string }>(
    `SELECT key, value FROM marketplace_settings`
  );
  const result: Record<string, string> = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    if (r.key === 'admin_passcode_hash') continue; // Never expose hash
    result[r.key] = r.value;
  }
  return result;
}

export async function setSetting(key: string, value: string, adminUserId?: string): Promise<void> {
  const ts = nowIso();
  if (isPostgresConfigured) {
    await mpExecute(
      `INSERT INTO marketplace_settings (key, value, updated_by, updated_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
      [key, value, adminUserId ?? null, ts]
    );
  } else {
    await mpExecute(
      `INSERT INTO marketplace_settings (key, value, updated_by, updated_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      [key, value, adminUserId ?? null, ts]
    );
  }
}

export function hashSecretScrypt(secret: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(secret, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifySecretScrypt(secret: string, storedHash: string): boolean {
  try {
    const [salt, hash] = storedHash.split(':');
    if (!salt || !hash) return false;
    const derived = crypto.scryptSync(secret, salt, 64);
    const expected = Buffer.from(hash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function getAdminEmailAllowlist(): string[] {
  return (process.env.ADMIN_EMAILS || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export async function getAuthenticatedMarketplaceUser(token: string): Promise<MarketplaceUser | null> {
  if (!token) return null;
  await ensureMarketplaceSchema();
  const nowSec = Date.now() / 1000;
  const row = await mpQueryOne<{
    id: string;
    email: string;
    name: string;
    role: string | null;
    auth_provider: string;
    avatar_url: string | null;
  }>(
    `SELECT u.id, u.email, u.name, u.role, u.auth_provider, u.avatar_url
     FROM sessions s
     JOIN users u ON s.user_id = u.id
     WHERE s.token = $1 AND s.expires_at > $2`,
    [token, nowSec]
  );
  if (!row) return null;

  // Derive authoritative role from server-side ADMIN_EMAILS allowlist or DB column (never trust client)
  const adminEmails = getAdminEmailAllowlist();
  let effectiveRole: MarketplaceRole = 'CUSTOMER';
  if (adminEmails.includes((row.email || '').toLowerCase()) || row.role === 'ADMIN') {
    effectiveRole = 'ADMIN';
  } else if (row.role === 'FARMER') {
    effectiveRole = 'FARMER';
  }

  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: effectiveRole,
    auth_provider: row.auth_provider,
    avatar_url: row.avatar_url || '',
  };
}

export async function createNotification(
  userId: string,
  type: string,
  title: string,
  message: string,
  entityType?: string,
  entityId?: string,
  tx?: DbExecutor
): Promise<void> {
  const id = genId('ntf');
  const ts = nowIso();
  const sql = `INSERT INTO marketplace_notifications (id, user_id, type, title, message, entity_type, entity_id, is_read, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`;
  const params = [id, userId, type, title, message, entityType ?? null, entityId ?? null, false, ts];
  if (tx) {
    await tx.execute(sql, params);
  } else {
    await mpExecute(sql, params);
  }
}

export async function logAdminAction(
  adminUserId: string,
  actionType: string,
  targetType: string,
  targetId: string,
  notes?: string,
  metadata?: Record<string, any>
): Promise<void> {
  await mpExecute(
    `INSERT INTO marketplace_admin_actions (id, admin_user_id, action_type, target_type, target_id, notes, metadata, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      genId('adm'),
      adminUserId,
      actionType,
      targetType,
      targetId,
      notes ?? null,
      metadata ? JSON.stringify(metadata) : null,
      nowIso(),
    ]
  );
}

export async function notifyAdmins(
  type: string,
  title: string,
  message: string,
  entityType?: string,
  entityId?: string
): Promise<void> {
  const admins = await mpQuery<{ id: string }>(`SELECT id FROM users WHERE role = 'ADMIN'`);
  for (const admin of admins) {
    await createNotification(admin.id, type, title, message, entityType, entityId);
  }
}

export function isExpiredDate(dateStr?: string | null): boolean {
  if (!dateStr) return false;
  const parsed = Date.parse(dateStr);
  if (Number.isNaN(parsed)) return false;
  return parsed < Date.now() - 86400_000;
}

export function toBool(v: any): boolean {
  return v === true || v === 1 || v === '1' || v === 'true';
}
