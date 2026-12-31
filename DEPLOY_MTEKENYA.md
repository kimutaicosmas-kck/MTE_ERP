# MTE ERP on **mtekenya.co.ke**

**VPS:** Contabo · **13.140.214.210**  
**DNS:** `mtekenya.co.ke` + `www` → A → `13.140.214.210`  
**Firewall:** TCP **22**, **80**, **443**

Deploy from GitHub only (same pattern as `DEPLOY_DEMO_ABEXCORE.md`).

---

## 1. Clone / pull

```bash
cd ~
git clone https://github.com/kimutaicosmas-kck/MTE_ERP.git MTE_ERP
cd MTE_ERP
git pull origin main
```

(If `~/MTE_ERP` already exists: `cd ~/MTE_ERP && git pull origin main`.)

---

## 2. Secrets (once)

```bash
cd ~/MTE_ERP
cp .env.production.example .env.production
JWT=$(openssl rand -hex 32)
DB=$(openssl rand -hex 24)
ROOT=$(openssl rand -hex 24)
cat > .env.production <<EOF
PUBLIC_APP_URL=https://mtekenya.co.ke
CORS_ORIGINS=https://mtekenya.co.ke,https://www.mtekenya.co.ke
JWT_SECRET=$JWT
MYSQL_DATABASE=mte_erp
MYSQL_USER=mte
MYSQL_PASSWORD=$DB
MYSQL_ROOT_PASSWORD=$ROOT
SEED_MODE=production
INITIAL_ADMIN_EMAIL=you@yourcompany.co.ke
INITIAL_ADMIN_PASSWORD=YourStrongPasswordHere
INITIAL_ADMIN_NAME=Your Full Name
COMPANY_NAME=MTE Kenya
EOF
chmod 600 .env.production
```

---

## 3. Build & start

```bash
cd ~/MTE_ERP
docker compose -p mte-prod \
  -f docker-compose.yml \
  -f docker-compose.production.yml \
  --env-file .env.production \
  up -d --build
```

---

## 4. Verify

```bash
docker compose -p mte-prod ps
docker exec mte-prod-web wget -qO- http://127.0.0.1/api/health
```

When DNS is live:

```bash
curl -s https://mtekenya.co.ke/api/health
```

Open **https://mtekenya.co.ke** and sign in with **`INITIAL_ADMIN_EMAIL`** / **`INITIAL_ADMIN_PASSWORD`** from `.env.production`.

Production seed creates **no demo data** (no sample parts, orders, or staff). Only one **Super Admin**, chart of accounts, and company settings.

### Remove demo data (already deployed with old seed)

If the database was seeded with demo users (`@mte.local` / `Mte@2026`), wipe and bootstrap cleanly:

```bash
cd ~/MTE_ERP
nano .env.production   # set SEED_MODE=production + INITIAL_ADMIN_* + COMPANY_NAME
docker compose -p mte-prod \
  -f docker-compose.yml -f docker-compose.production.yml \
  --env-file .env.production down -v
docker compose -p mte-prod \
  -f docker-compose.yml -f docker-compose.production.yml \
  --env-file .env.production up -d --build
```

**Warning:** `down -v` deletes all MySQL data. Take a backup first if you need anything from the old DB.

---

## 5. Updates

```bash
cd ~/MTE_ERP
git pull origin main
docker compose -p mte-prod \
  -f docker-compose.yml \
  -f docker-compose.production.yml \
  --env-file .env.production \
  up -d --build
```

---

## Do not

- `docker compose down -v` on production (wipes MySQL).