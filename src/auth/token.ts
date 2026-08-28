export const WANIKANI_TOKEN_SETTINGS_URL = "https://www.wanikani.com/settings/personal_access_tokens";

/** Accept a pasted raw token or an Authorization-header value. */
export function normalizeApiToken(value: string): string {
  return value.trim().replace(/^Bearer\s+/i, "").trim();
}

/** Lightweight local validation; the real token is verified against /user. */
export function validateApiTokenInput(value: string): string | undefined {
  const token = normalizeApiToken(value);
  if (token.length < 20) return "That doesn't look like a WaniKani token.";
  if (/\s/.test(token)) return "A WaniKani token cannot contain spaces.";
  return undefined;
}
