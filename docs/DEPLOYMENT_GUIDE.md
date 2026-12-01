# CREWLINK — Deployment Guide

## 1. Frontend Web App Deployment (Vercel / Netlify / Cloudflare Pages)

### Vercel native Git deployment

Import `beastboyshubh09-dot/CREW-LINK` from GitHub in the Vercel dashboard (or use the existing linked project). Choose the Vite preset, build command `npm run build`, and output directory `dist`.

In Vercel Project Settings → Environment Variables, set the following for Production and for Preview if needed:

- `VITE_SUPABASE_URL` — the Supabase project URL
- `VITE_SUPABASE_ANON_KEY` — the public anon/publishable key from the same project; never use a service-role or secret key
- `VITE_USE_MOCK=false`

In Supabase Authentication → URL Configuration, set the production Vercel origin as the Site URL and allow the deployed callback URL. Review and apply the SQL migrations in the Supabase SQL Editor. Push to the Git branch linked to Vercel or redeploy from its Deployments tab after setting variables; Vite embeds them during the build.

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
- `VITE_USE_MOCK=false`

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
