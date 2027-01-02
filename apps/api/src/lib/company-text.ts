/** Strip accidental .env lines glued into company name fields (e.g. missing newline in .env.production). */
const ENV_KEY_TAIL =
  /(PUBLIC_APP_URL|CORS_ORIGINS|JWT_SECRET|MYSQL_[A-Z_]+|SEED_MODE|INITIAL_ADMIN_[A-Z_]+|DATABASE_URL|COMPANY_NAME|REDIS_URL|LOAD_TEST_KEY|MTE_ENFORCE_SECRETS|SKIP_DB_SETUP)=/i;

export function sanitizeCompanyText(value?: string | null): string {
  if (!value) return "";
  let s = value.trim();
  const glued = s.search(ENV_KEY_TAIL);
  if (glued > 0) s = s.slice(0, glued).trim();
  return s;
}

export function companyDisplayName(legalName?: string | null, companyName?: string | null, fallback = "MTE Kenya") {
  const legal = sanitizeCompanyText(legalName);
  const name = sanitizeCompanyText(companyName);
  return legal || name || fallback;
}

export function parseEnvCompanyName(raw?: string | null) {
  const cleaned = sanitizeCompanyText(raw);
  return cleaned || "MTE Kenya";
}