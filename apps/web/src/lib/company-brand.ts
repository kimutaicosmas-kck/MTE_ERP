export const DEFAULT_LOGO_URL = "/brand/mte-logo.jpeg";

const ENV_KEY_TAIL =
  /(PUBLIC_APP_URL|CORS_ORIGINS|JWT_SECRET|MYSQL_[A-Z_]+|SEED_MODE|INITIAL_ADMIN_[A-Z_]+|DATABASE_URL|COMPANY_NAME|REDIS_URL)=/i;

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

export function publicLogoUrl(logoUrl?: string | null) {
  const v = logoUrl?.trim();
  return v || DEFAULT_LOGO_URL;
}