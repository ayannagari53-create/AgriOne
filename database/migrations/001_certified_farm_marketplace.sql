-- AgriOne Certified Farm Marketplace
-- Neon PostgreSQL Migration: 001_certified_farm_marketplace.sql
-- Safe & idempotent: preserves all existing AgriOne tables and user accounts.

-- Extend existing users table with server-controlled marketplace role
ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'CUSTOMER';
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

-- 1. Marketplace Categories
CREATE TABLE IF NOT EXISTS marketplace_categories (
  id VARCHAR(64) PRIMARY KEY,
  slug VARCHAR(80) UNIQUE NOT NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT,
  icon_name VARCHAR(50),
  display_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. Marketplace Settings (platform policies, commission, COD, admin bootstrap hash)
CREATE TABLE IF NOT EXISTS marketplace_settings (
  key VARCHAR(80) PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 3. Marketplace Farmers (separate from general farm profile; never auto-verified)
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
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_farmer_verif_status CHECK (verification_status IN ('PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED'))
);

CREATE INDEX IF NOT EXISTS idx_mp_farmers_user_id ON marketplace_farmers(user_id);
CREATE INDEX IF NOT EXISTS idx_mp_farmers_status ON marketplace_farmers(verification_status);
CREATE INDEX IF NOT EXISTS idx_mp_farmers_state ON marketplace_farmers(state);

-- 4. Farm Verification Documents (stored privately, served only to owner or admin)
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
);

CREATE INDEX IF NOT EXISTS idx_farm_docs_farmer_id ON farm_verification_documents(farmer_id);

-- 5. Marketplace Products
CREATE TABLE IF NOT EXISTS marketplace_products (
  id VARCHAR(64) PRIMARY KEY,
  farmer_id VARCHAR(64) NOT NULL REFERENCES marketplace_farmers(id) ON DELETE CASCADE,
  category_id VARCHAR(64) NOT NULL REFERENCES marketplace_categories(id) ON DELETE RESTRICT,
  name VARCHAR(220) NOT NULL,
  description TEXT NOT NULL,
  price_per_unit DOUBLE PRECISION NOT NULL CHECK (price_per_unit > 0),
  unit_type VARCHAR(40) NOT NULL,
  available_quantity DOUBLE PRECISION NOT NULL CHECK (available_quantity >= 0),
  min_order_quantity DOUBLE PRECISION NOT NULL DEFAULT 1 CHECK (min_order_quantity > 0),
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
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_product_status CHECK (listing_status IN ('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'OUT_OF_STOCK', 'ARCHIVED'))
);

CREATE INDEX IF NOT EXISTS idx_mp_products_farmer ON marketplace_products(farmer_id);
CREATE INDEX IF NOT EXISTS idx_mp_products_category ON marketplace_products(category_id);
CREATE INDEX IF NOT EXISTS idx_mp_products_status ON marketplace_products(listing_status);

-- 6. Product Images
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
);

CREATE INDEX IF NOT EXISTS idx_prod_images_product ON product_images(product_id);

-- 7. Product Certifications (distinct from Verified Farm and Admin Reviewed Product)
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
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_cert_status CHECK (verification_status IN ('PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'EXPIRED'))
);

CREATE INDEX IF NOT EXISTS idx_prod_certs_product ON product_certifications(product_id);
CREATE INDEX IF NOT EXISTS idx_prod_certs_farmer ON product_certifications(farmer_id);
CREATE INDEX IF NOT EXISTS idx_prod_certs_status ON product_certifications(verification_status);

-- 8. Certification Documents
CREATE TABLE IF NOT EXISTS certification_documents (
  id VARCHAR(64) PRIMARY KEY,
  certification_id VARCHAR(64) NOT NULL REFERENCES product_certifications(id) ON DELETE CASCADE,
  original_name VARCHAR(255) NOT NULL,
  storage_key VARCHAR(255) UNIQUE NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256_hash VARCHAR(64),
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_cert_docs_cert ON certification_documents(certification_id);

-- 9. Shopping Carts
CREATE TABLE IF NOT EXISTS marketplace_carts (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 10. Shopping Cart Items
CREATE TABLE IF NOT EXISTS marketplace_cart_items (
  id VARCHAR(64) PRIMARY KEY,
  cart_id VARCHAR(64) NOT NULL REFERENCES marketplace_carts(id) ON DELETE CASCADE,
  product_id VARCHAR(64) NOT NULL REFERENCES marketplace_products(id) ON DELETE CASCADE,
  quantity DOUBLE PRECISION NOT NULL CHECK (quantity > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (cart_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_cart_items_cart ON marketplace_cart_items(cart_id);

-- 11. Parent Customer Orders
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
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_order_status CHECK (order_status IN ('PENDING', 'CONFIRMED', 'PROCESSING', 'READY_FOR_DISPATCH', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED')),
  CONSTRAINT chk_payment_status CHECK (payment_status IN ('PENDING', 'INITIATED', 'PAID', 'COD_PENDING', 'FAILED', 'REFUNDED'))
);

CREATE INDEX IF NOT EXISTS idx_mp_orders_customer ON marketplace_orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_mp_orders_status ON marketplace_orders(order_status);

-- 12. Split Seller Orders (one per farmer inside a multi-farmer order)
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
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_seller_order_status CHECK (status IN ('PENDING', 'CONFIRMED', 'PROCESSING', 'READY_FOR_DISPATCH', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED'))
);

CREATE INDEX IF NOT EXISTS idx_seller_orders_order ON marketplace_seller_orders(order_id);
CREATE INDEX IF NOT EXISTS idx_seller_orders_farmer ON marketplace_seller_orders(farmer_id);

-- 13. Order Items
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
);

CREATE INDEX IF NOT EXISTS idx_order_items_order ON marketplace_order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_seller ON marketplace_order_items(seller_order_id);

-- 14. Payments (never stores card details)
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
);

CREATE INDEX IF NOT EXISTS idx_mp_payments_order ON marketplace_payments(order_id);
CREATE INDEX IF NOT EXISTS idx_mp_payments_gateway_order ON marketplace_payments(gateway_order_id);

-- 15. Verified Customer Reviews
CREATE TABLE IF NOT EXISTS marketplace_reviews (
  id VARCHAR(64) PRIMARY KEY,
  product_id VARCHAR(64) NOT NULL REFERENCES marketplace_products(id) ON DELETE CASCADE,
  user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id VARCHAR(64) REFERENCES marketplace_orders(id) ON DELETE SET NULL,
  rating INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
  comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (product_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_mp_reviews_product ON marketplace_reviews(product_id);

-- 16. Marketplace Notifications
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
);

CREATE INDEX IF NOT EXISTS idx_mp_notif_user ON marketplace_notifications(user_id);

-- 17. Admin Audit Log
CREATE TABLE IF NOT EXISTS marketplace_admin_actions (
  id VARCHAR(64) PRIMARY KEY,
  admin_user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  action_type VARCHAR(80) NOT NULL,
  target_type VARCHAR(60) NOT NULL,
  target_id VARCHAR(64) NOT NULL,
  notes TEXT,
  metadata TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_mp_admin_actions_target ON marketplace_admin_actions(target_type, target_id);

-- Default Marketplace Categories (taxonomy only — no fake farmers or products)
INSERT INTO marketplace_categories (id, slug, name, description, icon_name, display_order) VALUES
  ('cat_vegetables', 'fresh-vegetables', 'Fresh Vegetables', 'Farm-fresh seasonal vegetables harvested directly from verified growers', 'carrot', 1),
  ('cat_fruits', 'fresh-fruits', 'Fresh Fruits', 'Tree-ripened orchard fruits and tropical harvests', 'apple', 2),
  ('cat_grains', 'grains', 'Grains', 'Staple cereals including wheat, paddy, basmati rice, maize, and millets', 'wheat', 3),
  ('cat_pulses', 'pulses', 'Pulses', 'Protein-rich dals, lentils, chickpeas, and legumes', 'bean', 4),
  ('cat_oilseeds', 'oilseeds', 'Oilseeds', 'Groundnut, mustard, sesame, soybean, and sunflower seeds', 'droplet', 5),
  ('cat_spices', 'spices', 'Spices', 'Whole and farm-processed turmeric, chilli, cumin, pepper, and cardamom', 'flame', 6),
  ('cat_organic', 'organic-products', 'Organic Products', 'Produce submitted with organic certification documentation', 'leaf', 7),
  ('cat_seeds', 'seeds', 'Seeds', 'Quality planting seeds for field and horticultural crops', 'sprout', 8),
  ('cat_other', 'other-agricultural-products', 'Other Agricultural Products', 'Honey, jaggery, fodder, dry fruits, and value-added farm goods', 'package', 9)
ON CONFLICT (id) DO NOTHING;

-- Default Marketplace Settings
INSERT INTO marketplace_settings (key, value) VALUES
  ('commission_rate_pct', '5'),
  ('delivery_fee_flat', '60'),
  ('free_delivery_threshold', '1500'),
  ('cod_enabled', 'true'),
  ('cancellation_policy', 'Orders can be cancelled by the customer while status is PENDING or CONFIRMED before dispatch.'),
  ('delivery_policy', 'Delivery timelines depend on farm origin and regional courier availability. Farmers mark orders ready for dispatch upon harvest packing.'),
  ('marketplace_notice', 'All farmers and product certification claims are independently reviewed before receiving verified badges.')
ON CONFLICT (key) DO NOTHING;
