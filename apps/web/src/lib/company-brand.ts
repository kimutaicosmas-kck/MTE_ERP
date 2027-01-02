export const DEFAULT_LOGO_URL = "/brand/mte-logo.jpeg";

export function publicLogoUrl(logoUrl?: string | null) {
  const v = logoUrl?.trim();
  return v || DEFAULT_LOGO_URL;
}