import pg from 'pg';
import type { Pool as PgPool, PoolClient } from 'pg';
import crypto from 'crypto';

const { Pool } = pg;

/**
 * Neon PostgreSQL Database Layer for AgriOne
 * 
 * - Server-side only: never exported to client or browser bundles.
 * - Handles pooling, SSL, connection validation, and safe schema initialization.
 * - Enforces per-user data isolation.
 */

// Format verification
function parseConnectionString(rawUrl?: string): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  // Must be a valid URI containing postgresql:// or postgres://
  if (/^postgres(ql)?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

const rawDatabaseUrl = process.env.DATABASE_URL;
const validatedDatabaseUrl = parseConnectionString(rawDatabaseUrl);

export const isPostgresConfigured = !!validatedDatabaseUrl;

let pool: PgPool | null = null;

if (validatedDatabaseUrl) {
  try {
    pool = new Pool({
      connectionString: validatedDatabaseUrl,
      ssl: {
        rejectUnauthorized: false,
      },
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    });

    pool.on('error', (err: any) => {
      console.error('[AgriOne Neon PG Pool Error]:', err.message);
    });
  } catch (err: any) {
    console.error('[AgriOne Neon PG Init Error]:', err.message);
    pool = null;
  }
}

/**
 * Acquire client or throw clean descriptive error
 */
export async function getClient(): Promise<PoolClient> {
  if (!pool) {
    throw new Error('Neon PostgreSQL pool is not initialized. Please verify DATABASE_URL in Settings → Secrets.');
  }
  return await pool.connect();
}

/**
 * Execute query safely
 */
export async function query(text: string, params?: any[]) {
  if (!pool) {
    throw new Error('Neon PostgreSQL database is not connected.');
  }
  return await pool.query(text, params);
}

/**
 * Safe Schema Initialization & Migrations for Neon Postgres
 */
export async function initPostgresSchema(): Promise<boolean> {
  if (!pool) return false;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Users Table
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(64) PRIMARY KEY,
        email VARCHAR(255) UNIQUE NOT NULL,
        name VARCHAR(255) NOT NULL,
        password_hash VARCHAR(255),
        salt VARCHAR(255),
        auth_provider VARCHAR(50) NOT NULL,
        google_sub VARCHAR(255),
        avatar_url TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`CREATE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`);

    // 2. Sessions Table
    await client.query(`
      CREATE TABLE IF NOT EXISTS sessions (
        token VARCHAR(255) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at DOUBLE PRECISION NOT NULL,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)`);

    // 3. Farms Table (Farmer-Specific Schema)
    await client.query(`
      CREATE TABLE IF NOT EXISTS farms (
        id VARCHAR(64) PRIMARY KEY,
        farmer_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name VARCHAR(255) NOT NULL,
        location_name VARCHAR(255) NOT NULL,
        latitude DOUBLE PRECISION NOT NULL,
        longitude DOUBLE PRECISION NOT NULL,
        state VARCHAR(100) NOT NULL,
        district VARCHAR(100) NOT NULL,
        village VARCHAR(100),
        acreage DOUBLE PRECISION NOT NULL,
        soil_type VARCHAR(100) NOT NULL,
        irrigation_method VARCHAR(100) NOT NULL,
        primary_crop VARCHAR(100) NOT NULL,
        field_name VARCHAR(100),
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`CREATE INDEX IF NOT EXISTS idx_farms_farmer_id ON farms(farmer_id)`);

    // 4. Tasks Table (Farmer-specific)
    await client.query(`
      CREATE TABLE IF NOT EXISTS tasks (
        id VARCHAR(64) PRIMARY KEY,
        farmer_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title VARCHAR(255) NOT NULL,
        field_name VARCHAR(100) NOT NULL,
        category VARCHAR(100) NOT NULL,
        due_date VARCHAR(50) NOT NULL,
        priority VARCHAR(50) NOT NULL,
        status VARCHAR(50) NOT NULL,
        assigned_to VARCHAR(255),
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`CREATE INDEX IF NOT EXISTS idx_tasks_farmer_id ON tasks(farmer_id)`);

    // 5. Produce Listings Table
    await client.query(`
      CREATE TABLE IF NOT EXISTS produce_listings (
        id VARCHAR(64) PRIMARY KEY,
        commodity VARCHAR(100) NOT NULL,
        variety VARCHAR(100) NOT NULL,
        quantity_quintals DOUBLE PRECISION NOT NULL,
        expected_harvest_date VARCHAR(50) NOT NULL,
        target_price_per_qtl DOUBLE PRECISION NOT NULL,
        location VARCHAR(255) NOT NULL,
        quality_grade VARCHAR(50) NOT NULL,
        status VARCHAR(50) NOT NULL
      )
    `);

    // Seed produce listings if empty
    const listingCount = await client.query('SELECT COUNT(*) as cnt FROM produce_listings');
    if (parseInt(listingCount.rows[0].cnt, 10) === 0) {
      await client.query(`
        INSERT INTO produce_listings (id, commodity, variety, quantity_quintals, expected_harvest_date, target_price_per_qtl, location, quality_grade, status)
        VALUES 
          ('list_1', 'Pusa 1121 Basmati Paddy', 'Organic Export Grade', 120.0, '2026-10-25', 4150.0, 'Karnal Mandi Yard', 'Grade A+', 'Active Listing'),
          ('list_2', 'Sharbati Durum Wheat', 'FAQ Standard', 250.0, '2026-11-15', 2460.0, 'Khanna APMC Hub', 'Grade A', 'Active Listing'),
          ('list_3', 'Medium Staple Bt Cotton', 'Clean Picked 28mm', 85.0, '2026-11-02', 7650.0, 'Rajkot Mandi Delivery', 'Grade A', 'In Negotiations')
      `);
    }

    // 6. Crop Scans History
    await client.query(`
      CREATE TABLE IF NOT EXISTS crop_scans (
        id VARCHAR(64) PRIMARY KEY,
        farmer_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        farm_id VARCHAR(64),
        image_preview TEXT,
        detected_crop VARCHAR(100) NOT NULL,
        plant_part VARCHAR(100),
        condition VARCHAR(100) NOT NULL,
        health_status VARCHAR(100) NOT NULL,
        confidence DOUBLE PRECISION NOT NULL,
        severity VARCHAR(50) NOT NULL,
        pathogen VARCHAR(255),
        visible_symptoms JSONB,
        recommendations JSONB,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        model_version VARCHAR(100) DEFAULT 'Gemini-3.8-Flash-Pathology-V2'
      )
    `);

    await client.query(`CREATE INDEX IF NOT EXISTS idx_crop_scans_farmer_id ON crop_scans(farmer_id)`);

    await client.query('COMMIT');
    console.log('[AgriOne] Neon PostgreSQL schema verified and migrated successfully.');
    return true;
  } catch (err: any) {
    await client.query('ROLLBACK');
    console.error('[AgriOne Neon PG Migration Error]:', err.message);
    throw err;
  } finally {
    client.release();
  }
}

// ----------------- Password Hashing Utility ----------------- //

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, Buffer.from(salt, 'hex'), 100000, 32, 'sha256').toString('hex');
  return { hash, salt };
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  try {
    const derived = crypto.pbkdf2Sync(password, Buffer.from(salt, 'hex'), 100000, 32, 'sha256').toString('hex');
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(derived, 'hex'));
  } catch {
    return false;
  }
}

// ----------------- User and Session Management ----------------- //

export async function getUserFromToken(token: string) {
  if (!token || !pool) return null;
  const now = Date.now() / 1000;
  const res = await pool.query(
    `SELECT u.id, u.email, u.name, u.auth_provider, u.avatar_url, u.google_sub
     FROM sessions s
     JOIN users u ON s.user_id = u.id
     WHERE s.token = $1 AND s.expires_at > $2`,
    [token, now]
  );
  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    auth_provider: row.auth_provider,
    avatar_url: row.avatar_url || '',
    google_sub: row.google_sub || ''
  };
}

export async function getUserFarm(userId: string) {
  if (!userId || !pool) return null;
  const res = await pool.query(
    `SELECT id, farmer_id, name, location_name, latitude, longitude,
            state, district, village, acreage, soil_type, irrigation_method,
            primary_crop, field_name, created_at
     FROM farms
     WHERE farmer_id = $1
     ORDER BY created_at DESC LIMIT 1`,
    [userId]
  );
  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  return {
    id: row.id,
    farmer_id: row.farmer_id,
    name: row.name,
    location_name: row.location_name,
    latitude: row.latitude,
    longitude: row.longitude,
    state: row.state,
    district: row.district,
    village: row.village || '',
    acreage: row.acreage,
    soil_type: row.soil_type,
    irrigation_method: row.irrigation_method,
    primary_crop: row.primary_crop,
    field_name: row.field_name || '',
    created_at: row.created_at
  };
}

// ----------------- Business Logic Operations (with Per-User Isolation) ----------------- //

export async function pgRegisterUser(email: string, password: string, name?: string) {
  if (!email || !email.includes('@') || !email.includes('.')) {
    return { success: false, error: 'Please provide a valid email address.' };
  }
  if (!password || password.length < 6) {
    return { success: false, error: 'Password must be at least 6 characters in length.' };
  }
  const cleanEmail = email.trim().toLowerCase();
  const displayName = (name || '').trim() || cleanEmail.split('@')[0];

  const client = await getClient();
  try {
    const existing = await client.query('SELECT id FROM users WHERE email = $1', [cleanEmail]);
    if (existing.rows.length > 0) {
      return { success: false, error: 'An account with this email already exists. Please sign in instead.' };
    }

    const userId = `usr_${crypto.randomBytes(8).toString('hex')}`;
    const { hash, salt } = hashPassword(password);

    await client.query(
      `INSERT INTO users (id, email, name, password_hash, salt, auth_provider)
       VALUES ($1, $2, $3, $4, $5, 'email')`,
      [userId, cleanEmail, displayName, hash, salt]
    );

    const token = `agri_${crypto.randomBytes(24).toString('base64url')}`;
    const expiresAt = (Date.now() / 1000) + (30 * 86400);

    await client.query(
      `INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, $3)`,
      [token, userId, expiresAt]
    );

    return {
      success: true,
      user: { id: userId, email: cleanEmail, name: displayName, auth_provider: 'email', avatar_url: '', google_sub: '' },
      token,
      has_farm: false,
      farm: null,
      message: 'Account created successfully in Neon PostgreSQL.'
    };
  } finally {
    client.release();
  }
}

export async function pgLoginUser(email: string, password: string) {
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail || !password) {
    return { success: false, error: 'Email and password are required.' };
  }

  const client = await getClient();
  try {
    const res = await client.query(
      `SELECT id, email, name, password_hash, salt, auth_provider, avatar_url, google_sub
       FROM users WHERE email = $1`,
      [cleanEmail]
    );

    if (res.rows.length === 0) {
      return { success: false, error: 'No account found with this email. Please check your credentials or register.' };
    }

    const user = res.rows[0];
    if (user.auth_provider === 'google' && !user.password_hash) {
      return { success: false, error: 'This account was created with Google Sign-In. Please click Continue with Google.' };
    }

    if (!verifyPassword(password, user.password_hash, user.salt)) {
      return { success: false, error: 'Incorrect password. Please verify and try again.' };
    }

    const token = `agri_${crypto.randomBytes(24).toString('base64url')}`;
    const expiresAt = (Date.now() / 1000) + (30 * 86400);

    await client.query(
      `INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, $3)`,
      [token, user.id, expiresAt]
    );

    const farm = await getUserFarm(user.id);

    return {
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        auth_provider: user.auth_provider,
        avatar_url: user.avatar_url || '',
        google_sub: user.google_sub || ''
      },
      token,
      has_farm: farm !== null,
      farm,
      message: 'Signed in successfully via Neon PostgreSQL.'
    };
  } finally {
    client.release();
  }
}

export async function pgGoogleAuth(data: { email: string; name: string; google_sub?: string; avatar_url?: string }) {
  const cleanEmail = (data.email || '').trim().toLowerCase();
  const displayName = (data.name || '').trim() || cleanEmail.split('@')[0];
  const googleSub = data.google_sub || '';
  const avatarUrl = data.avatar_url || '';

  if (!cleanEmail) {
    return { success: false, error: 'Google authentication did not provide a valid email.' };
  }

  const client = await getClient();
  try {
    let userRow: any = null;

    if (googleSub) {
      const subRes = await client.query('SELECT * FROM users WHERE google_sub = $1', [googleSub]);
      if (subRes.rows.length > 0) userRow = subRes.rows[0];
    }

    if (!userRow) {
      const emailRes = await client.query('SELECT * FROM users WHERE email = $1', [cleanEmail]);
      if (emailRes.rows.length > 0) userRow = emailRes.rows[0];
    }

    let userId: string;
    if (userRow) {
      userId = userRow.id;
      await client.query(
        `UPDATE users
         SET name = COALESCE(NULLIF($1, ''), name),
             avatar_url = COALESCE(NULLIF($2, ''), avatar_url),
             google_sub = COALESCE(NULLIF($3, ''), google_sub),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $4`,
        [displayName, avatarUrl, googleSub, userId]
      );
    } else {
      userId = `usr_${crypto.randomBytes(8).toString('hex')}`;
      await client.query(
        `INSERT INTO users (id, email, name, auth_provider, google_sub, avatar_url)
         VALUES ($1, $2, $3, 'google', $4, $5)`,
        [userId, cleanEmail, displayName, googleSub, avatarUrl]
      );
    }

    const token = `agri_${crypto.randomBytes(24).toString('base64url')}`;
    const expiresAt = (Date.now() / 1000) + (30 * 86400);

    await client.query(
      `INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, $3)`,
      [token, userId, expiresAt]
    );

    const updatedUserRes = await client.query(
      `SELECT id, email, name, auth_provider, avatar_url, google_sub FROM users WHERE id = $1`,
      [userId]
    );
    const updatedUser = updatedUserRes.rows[0];
    const farm = await getUserFarm(userId);

    return {
      success: true,
      user: {
        id: updatedUser.id,
        email: updatedUser.email,
        name: updatedUser.name,
        auth_provider: updatedUser.auth_provider,
        avatar_url: updatedUser.avatar_url || '',
        google_sub: updatedUser.google_sub || ''
      },
      token,
      has_farm: farm !== null,
      farm,
      message: 'Google Sign-In successful with Neon PostgreSQL.'
    };
  } finally {
    client.release();
  }
}

export async function pgLogoutUser(token: string) {
  if (!token || !pool) return { success: true, message: 'Logged out successfully.' };
  await pool.query('DELETE FROM sessions WHERE token = $1', [token]);
  return { success: true, message: 'Logged out successfully from Neon PostgreSQL.' };
}

export async function pgGetProfile(token: string) {
  const user = await getUserFromToken(token);
  if (!user) {
    return { success: false, error: 'Invalid or expired session token.' };
  }
  const farm = await getUserFarm(user.id);
  return {
    success: true,
    user,
    farm
  };
}

export async function pgUpdateProfile(token: string, name?: string, avatarUrl?: string) {
  const user = await getUserFromToken(token);
  if (!user) {
    return { success: false, error: 'Invalid or expired session token.' };
  }

  const cleanName = (name || '').trim();
  if (!cleanName && avatarUrl === undefined) {
    const farm = await getUserFarm(user.id);
    return { success: true, user, farm };
  }

  const client = await getClient();
  try {
    if (avatarUrl !== undefined && cleanName) {
      await client.query(
        'UPDATE users SET name = $1, avatar_url = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3',
        [cleanName, avatarUrl, user.id]
      );
    } else if (cleanName) {
      await client.query(
        'UPDATE users SET name = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
        [cleanName, user.id]
      );
    } else if (avatarUrl !== undefined) {
      await client.query(
        'UPDATE users SET avatar_url = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
        [avatarUrl, user.id]
      );
    }

    const updatedRes = await client.query(
      'SELECT id, email, name, auth_provider, avatar_url, google_sub FROM users WHERE id = $1',
      [user.id]
    );
    const updatedUser = updatedRes.rows[0];
    const farm = await getUserFarm(user.id);

    return {
      success: true,
      user: updatedUser,
      farm,
      message: 'Profile updated in Neon PostgreSQL.'
    };
  } finally {
    client.release();
  }
}

export async function pgGetFarms(token: string) {
  const user = await getUserFromToken(token);
  if (!user) {
    return { configured: false, farm: null, farms: [] };
  }

  const client = await getClient();
  try {
    const res = await client.query(
      `SELECT id, farmer_id, name, location_name, latitude, longitude,
              state, district, village, acreage, soil_type, irrigation_method,
              primary_crop, field_name, created_at
       FROM farms
       WHERE farmer_id = $1
       ORDER BY created_at DESC`,
      [user.id]
    );

    const farms = res.rows.map(row => ({
      id: row.id,
      farmer_id: row.farmer_id,
      name: row.name,
      location_name: row.location_name,
      latitude: row.latitude,
      longitude: row.longitude,
      state: row.state,
      district: row.district,
      village: row.village || '',
      acreage: row.acreage,
      soil_type: row.soil_type,
      irrigation_method: row.irrigation_method,
      primary_crop: row.primary_crop,
      field_name: row.field_name || '',
      created_at: row.created_at
    }));

    const primaryFarm = farms.length > 0 ? farms[0] : null;

    return {
      success: true,
      valid: true,
      configured: primaryFarm !== null,
      farm: primaryFarm,
      farms
    };
  } finally {
    client.release();
  }
}

export async function pgSaveFarm(token: string, body: any) {
  const user = await getUserFromToken(token);
  if (!user) {
    return { valid: false, error: 'Authentication required to save farm profile.' };
  }

  const name = (body.name || body.farm_name || '').trim() || 'My Farm';
  const locationName = (body.location_name || body.location || '').trim();
  const state = (body.state || '').trim();
  const district = (body.district || '').trim();
  const village = (body.village || '').trim();
  const fieldName = (body.field_name || '').trim();
  const soilType = (body.soil_type || '').trim();
  const irrigationMethod = (body.irrigation_method || body.irrigation_type || '').trim();
  const primaryCrop = (body.primary_crop || '').trim();

  const lat = parseFloat(body.latitude ?? 0);
  const lon = parseFloat(body.longitude ?? 0);
  const acreage = parseFloat(body.acreage ?? body.total_acres ?? 0);

  if (isNaN(lat) || isNaN(lon) || isNaN(acreage)) {
    return { valid: false, error: 'Invalid numerical values for latitude, longitude, or acreage.' };
  }
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return { valid: false, error: 'Latitude and longitude coordinates out of bounds.' };
  }
  if (acreage <= 0) {
    return { valid: false, error: 'Acreage must be greater than 0.' };
  }
  if (!locationName) {
    return { valid: false, error: 'Farm location name/address is required.' };
  }
  if (!state || !district) {
    return { valid: false, error: 'State and District are required.' };
  }
  if (!soilType || !irrigationMethod || !primaryCrop) {
    return { valid: false, error: 'Soil type, irrigation method, and primary crop are required.' };
  }

  const client = await getClient();
  try {
    // Check existing farm for this user (Per-User Isolation)
    const existing = await client.query('SELECT id FROM farms WHERE farmer_id = $1', [user.id]);
    let farmId: string;

    if (existing.rows.length > 0) {
      farmId = existing.rows[0].id;
      await client.query(
        `UPDATE farms SET
          name = $1, location_name = $2, latitude = $3, longitude = $4,
          state = $5, district = $6, village = $7, acreage = $8,
          soil_type = $9, irrigation_method = $10, primary_crop = $11, field_name = $12,
          updated_at = CURRENT_TIMESTAMP
         WHERE id = $13 AND farmer_id = $14`,
        [name, locationName, lat, lon, state, district, village, acreage, soilType, irrigationMethod, primaryCrop, fieldName, farmId, user.id]
      );
    } else {
      farmId = `farm_${crypto.randomBytes(8).toString('hex')}`;
      await client.query(
        `INSERT INTO farms (
          id, farmer_id, name, location_name, latitude, longitude,
          state, district, village, acreage, soil_type, irrigation_method, primary_crop, field_name
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [farmId, user.id, name, locationName, lat, lon, state, district, village, acreage, soilType, irrigationMethod, primaryCrop, fieldName]
      );
    }

    const savedRes = await client.query('SELECT * FROM farms WHERE id = $1', [farmId]);
    const farm = savedRes.rows[0];

    return {
      success: true,
      valid: true,
      configured: true,
      farm,
      farms: [farm]
    };
  } finally {
    client.release();
  }
}

export async function pgGetTasks(token: string) {
  const user = await getUserFromToken(token);
  if (!user) {
    return { tasks: [] };
  }

  const client = await getClient();
  try {
    const res = await client.query(
      `SELECT id, title, field_name, category, due_date, priority, status, assigned_to
       FROM tasks
       WHERE farmer_id = $1
       ORDER BY created_at DESC`,
      [user.id]
    );

    return {
      tasks: res.rows
    };
  } finally {
    client.release();
  }
}

export async function pgSaveTask(token: string, body: any) {
  const user = await getUserFromToken(token);
  if (!user) {
    return { success: false, error: 'Authentication required to manage tasks.' };
  }

  const client = await getClient();
  try {
    const action = body.action;
    if (action === 'delete') {
      const taskId = body.id;
      if (taskId) {
        await client.query('DELETE FROM tasks WHERE id = $1 AND farmer_id = $2', [taskId, user.id]);
      }
    } else if (action === 'update_status') {
      const taskId = body.id;
      const status = body.status || 'Pending';
      if (taskId) {
        await client.query('UPDATE tasks SET status = $1 WHERE id = $2 AND farmer_id = $3', [status, taskId, user.id]);
      }
    } else {
      const taskId = `task_${Date.now()}`;
      const title = (body.title || 'Agronomic Field Task').trim();
      const fieldName = (body.field_name || 'Primary Farm Plot').trim();
      const category = (body.category || 'Maintenance').trim();
      const dueDate = (body.due_date || '2026-11-01').trim();
      const priority = (body.priority || 'Medium').trim();
      const status = (body.status || 'Pending').trim();
      const assignedTo = (body.assigned_to || user.name).trim();

      await client.query(
        `INSERT INTO tasks (id, farmer_id, title, field_name, category, due_date, priority, status, assigned_to)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [taskId, user.id, title, fieldName, category, dueDate, priority, status, assignedTo]
      );
    }

    const tasksRes = await client.query(
      `SELECT id, title, field_name, category, due_date, priority, status, assigned_to
       FROM tasks WHERE farmer_id = $1 ORDER BY created_at DESC`,
      [user.id]
    );

    return {
      success: true,
      tasks: tasksRes.rows
    };
  } finally {
    client.release();
  }
}

