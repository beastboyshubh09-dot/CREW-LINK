# CREWLINK — Deployment Guide

## 1. Frontend Web App Deployment (Vercel / Netlify / Cloudflare Pages)

### Vercel native Git deployment

Import `beastboyshubh09-dot/CREW-LINK` from GitHub in the Vercel dashboard (or use the existing linked project). Choose the Vite preset, build command `npm run build`, and output directory `dist`.

In Vercel Project Settings → Environment Variables, set these for Production (and Preview if you test preview deployments):

- `VITE_SUPABASE_URL` — the Supabase project URL
- `VITE_SUPABASE_ANON_KEY` — the public anon/publishable key from the same project; never use a service-role or secret key
- `VITE_GOOGLE_MAPS_API_KEY` — required for Google Maps features
- `VITE_RAZORPAY_KEY_ID` — required for checkout

### Supabase setup for Vercel

1. In Supabase **Project Settings → API**, copy the project URL and public anon/publishable key into the matching Vercel variables. Never put a `service_role` or secret key in frontend variables.
2. In the Supabase **SQL Editor**, run the migrations in `supabase/migrations/` in timestamp order. On an existing database, do not rerun the initial schema migration; run the two later auth/profile migrations. The newest migration installs the Auth user trigger and backfills profiles for existing Auth users.
3. In Supabase **Authentication → URL Configuration**, set **Site URL** to your production Vercel domain (or custom domain), for example `https://your-app.vercel.app`. Add `https://your-app.vercel.app/login` to **Redirect URLs**. Add the exact preview deployment URLs you use, ending in `/login`, if you test preview builds.
4. In Supabase **Authentication → Sign In / Providers → Email**, make sure email signups are enabled. If email confirmation is on, registration creates the account, but the user must confirm the email before signing in.
5. Register using CrewLink’s **Create account** page. Sign in does not create users. Check Supabase **Authentication → Users** for the Auth record and **Table Editor → profiles** for its matching profile.
6. After editing Vercel environment variables, trigger a new deployment; Vite embeds `VITE_*` values at build time. Confirm that deployment builds from the intended Git branch and Supabase project.

If registration fails, check Supabase **Logs → Auth** for the request error. “Database error saving new user” usually indicates the profile trigger/schema migration did not run successfully. If the Auth user exists but its profile is missing, run the newest profile-sync migration and retry sign-in.

### Build Command
```bash
npm run build
```

### Output Directory
```
dist
```

### Environment Variables
Configure the following in your hosting provider's dashboard:
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`
- `VITE_GOOGLE_MAPS_API_KEY`
- `VITE_RAZORPAY_KEY_ID`

---

## 2. Docker Deployment

The repository includes a ready-to-run multi-stage Dockerfile and optimized `nginx.conf`.

### Build Docker Image
```bash
docker build -t crewlink:latest .
```

### Run Docker Container
```bash
docker run -d -p 80:80 --name crewlink crewlink:latest
```

The container automatically serves the static PWA single-page application with gzip compression and client-side routing fallback.
