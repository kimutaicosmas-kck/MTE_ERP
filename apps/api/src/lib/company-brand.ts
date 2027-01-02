import { existsSync } from "fs";
import { join } from "path";
import { companyDisplayName, sanitizeCompanyText } from "./company-text.js";

export const DEFAULT_LOGO_URL = "/brand/mte-logo.jpeg";

export function publicLogoUrl(logoUrl?: string | null) {
  const v = logoUrl?.trim();
  return v || DEFAULT_LOGO_URL;
}

export function resolveLogoPath(logoUrl?: string | null): string | null {
  const rel = logoUrl?.trim();
  if (rel?.startsWith("/uploads/")) {
    const p = join(process.cwd(), rel.slice(1));
    if (existsSync(p)) return p;
  }
  const bundled = join(process.cwd(), "assets", "brand", "mte-logo.jpeg");
  if (existsSync(bundled)) return bundled;
  return null;
}

export function companyFromSetting(setting: {
  companyName: string;
  legalName?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  mpesaPaybill?: string | null;
  mpesaAccount?: string | null;
  mpesaTill?: string | null;
  logoUrl?: string | null;
}) {
  const name = sanitizeCompanyText(setting.companyName);
  const legalName = companyDisplayName(setting.legalName, setting.companyName);
  return {
    name: name || legalName,
    legalName,
    phone: setting.phone,
    email: setting.email,
    address: setting.address,
    mpesaPaybill: setting.mpesaPaybill,
    mpesaAccount: setting.mpesaAccount,
    mpesaTill: setting.mpesaTill,
    logoUrl: publicLogoUrl(setting.logoUrl),
  };
}