# CREWLINK

**One job ticket. One coordinated crew. Multiple workers.**

CREWLINK is an on-demand, coordinated workforce allocation platform for short-term manual labor (home shifting, loading help, furniture moving, and warehouse tasks). Instead of independently finding and bargaining with individual laborers, customers create a single ticket, and CREWLINK discovers, assembles, and coordinates a verified crew nearby.

---

## Key Capabilities

- **PostGIS Spatial Matching:** Proximity discovery powered by PostgreSQL `ST_DWithin` and spatial indexing (`GIST`).
- **Coordinated Crew Allocation:** Concurrency-safe atomic crew booking with partial allocation options.
- **Three Role-Based Dashboards:** Customer (Requester), Worker, and Platform Administrator.
- **Google Maps Integration:** Location selection, Places Autocomplete, and driving route rendering.
- **Secure Payments:** Server-side Razorpay order generation and cryptographic HMAC-SHA256 signature verification via Supabase Edge Functions.
- **Worker Verification & Crew Leaders:** ID proof review portal, skill categories, and support for crew leaders representing existing groups.
- **Zero Vehicles:** Purely focused on manual workforce allocation.

---

## Technology Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 18, Vite 6, Tailwind CSS, TanStack Query 5, React Router 6, Lucide Icons |
| **Backend & Database** | Supabase (PostgreSQL 15 + PostGIS Extension, Supabase Auth, Storage, Edge Functions) |
| **Maps & Routing** | Google Maps Platform (`@react-google-maps/api`) with Leaflet fallback |
| **Payments** | Razorpay Checkout SDK & Supabase Deno Edge Functions |
| **Testing** | Node.js Test Runner (`node --test`), 100% Passing |

---

## Quick Start

### 1. Installation
```bash
git clone https://github.com/beastboyshubh09-dot/CREW-LINK.git
cd CREW-LINK
npm install
```

### 2. Environment Variables
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

Fill in your Supabase, Google Maps, and Razorpay credentials:
```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
VITE_GOOGLE_MAPS_API_KEY=your-google-maps-api-key
VITE_RAZORPAY_KEY_ID=rzp_test_your_key_id
```
Authentication and application data use Supabase. Missing Supabase variables are reported as a configuration error; the application does not fall back to local demo data.

### 3. Database Migration
Apply the SQL migrations in `supabase/migrations/` in order in your Supabase SQL Editor. If the schema is already installed, do not rerun the initial schema migration; apply the later migrations, including the auth profile sync migration.

### 4. Run Development Server
```bash
npm run dev
```

### 5. Automated Tests & Build
```bash
npm test
npm run build
```

---

## Comprehensive Documentation

- [Project Audit](./docs/PROJECT_AUDIT.md) — Repository audit and roadmap.
- [Database Schema](./docs/DATABASE_SCHEMA.md) — PostgreSQL tables, PostGIS indexes, RLS policies, and triggers.
- [System Architecture](./docs/ARCHITECTURE.md) — Core principles, role experiences, and security model.
- [Setup & Configuration Guide](./docs/SETUP_GUIDE.md) — Local and cloud deployment instructions.
- [API Documentation](./docs/API_DOCUMENTATION.md) — Edge Functions and PostgreSQL RPC reference.
- [Testing & QA Report](./docs/TESTING_REPORT.md) — Test matrix and build results.
- [Deployment Guide](./docs/DEPLOYMENT_GUIDE.md) — Docker and Vercel deployment instructions.
