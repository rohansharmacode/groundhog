/**
 * Public base URL of the app, with no trailing slash.
 * APP_URL, else https://VERCEL_PROJECT_PRODUCTION_URL, else http://localhost:3000.
 */
export const LOCAL_APP_URL = "http://localhost:3000";

export function appUrl(env: Record<string, string | undefined> = process.env): string {
  const explicit = env.APP_URL?.trim();
  const host = env.VERCEL_PROJECT_PRODUCTION_URL?.trim().replace(/^https?:\/\//, "");
  const url = explicit || (host ? `https://${host}` : LOCAL_APP_URL);
  return url.replace(/\/+$/, "");
}
