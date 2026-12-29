# AgriOne Certified Farm Marketplace — Setup & Deployment Guide

## Architecture Overview
The Certified Farm Marketplace extends the existing AgriOne Express + React + Authentication stack without creating duplicate user systems or modifying existing agricultural modules.

- **Database**: Uses existing **Neon PostgreSQL** automatically when `DATABASE_URL` is configured (`postgresql://...`). When `DATABASE_URL` is unset (e.g., local preview), it uses Node's built-in SQLite (`backend/agri_data.db`), sharing the exact same `users` and `sessions` tables.
- **File Storage**: Verification documents and product photos are stored outside public static routes in `uploads/marketplace/` with UUID filenames, MIME allowlists, magic-byte validation, SHA-256 hashes, and strict path confinement. Private documents are streamed only to the document owner or an `ADMIN`.
- **Payments**: Supports **Razorpay** (server-side order creation, `HMAC-SHA256` signature verification, webhook handler) and **Cash on Delivery** (toggleable by Admin). Online payments never simulate fake success when keys are missing.

## 1. Environment Variables
Add these values to your deployment secrets (see `.env.example`):

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Neon PostgreSQL connection string (`postgresql://...`) |
| `RAZORPAY_KEY_ID` | Razorpay public key ID (returned to Checkout SDK only) |
| `RAZORPAY_KEY_SECRET` | Server-only secret for creating orders and verifying signatures |
| `RAZORPAY_WEBHOOK_SECRET` | Server-only secret for verifying `x-razorpay-signature` webhooks |
| `ADMIN_EMAILS` | Comma-separated list of authorized administrator emails |
| `ADMIN_PASSCODE` | Optional server-side admin unlock passcode (overrides first-run claim) |

## 2. Neon PostgreSQL Migration
The server runs idempotent schema initialization automatically on startup. To apply the schema manually against Neon PostgreSQL:

```bash
psql "$DATABASE_URL" -f database/migrations/001_certified_farm_marketplace.sql
```

This creates all 17 marketplace tables, adds `users.role` (`CUSTOMER` | `FARMER` | `ADMIN`), seeds the 9 standard product categories, and seeds default platform settings. No fake farmers, products, certifications, or orders are inserted.

## 3. Initial Admin Setup
- **Production**: Set `ADMIN_EMAILS=you@example.com` (and optionally `ADMIN_PASSCODE`) in your environment secrets.
- **Preview / First Run**: If neither `ADMIN_EMAILS` nor `ADMIN_PASSCODE` is set and no admin exists yet, open **Certified Marketplace → Admin** to claim the initial admin role with a passcode (minimum 8 characters, stored as an `scrypt` hash and locked after setup).

## 4. Razorpay Webhook Setup
Point your Razorpay webhook to:
```
https://<your-domain>/api/marketplace/payments/webhook
```
Subscribe to `payment.captured` and `payment.failed` events and set `RAZORPAY_WEBHOOK_SECRET` to match.

## 5. Verification States
The marketplace enforces three strictly separate states:
- **VERIFIED FARM**: Admin approved the farmer's identity & land documents.
- **ADMIN REVIEWED**: Admin approved the product listing for public display.
- **CERTIFIED**: A product certification document was approved by Admin and has not expired. Unverified claims are never shown as certified.
