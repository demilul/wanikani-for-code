import { normalizeApiToken, validateApiTokenInput, WANIKANI_TOKEN_SETTINGS_URL } from "../src/auth/token";

let pass = 0, fail = 0;
function ok(name: string, cond: boolean) {
  if (cond) { pass++; } else { fail++; console.log("  FAIL:", name); }
}

const token = "12345678-1234-1234-1234-123456789abc";

ok("normalizes surrounding whitespace", normalizeApiToken(`  ${token}  `) === token);
ok("accepts pasted Bearer header", normalizeApiToken(`Bearer ${token}`) === token);
ok("accepts lowercase bearer header", normalizeApiToken(`bearer   ${token}`) === token);
ok("rejects a short value", validateApiTokenInput("too-short") !== undefined);
ok("rejects embedded whitespace", validateApiTokenInput(`${token} extra`) !== undefined);
ok("accepts a plausible token", validateApiTokenInput(token) === undefined);
ok(
  "uses the official WaniKani token settings page",
  WANIKANI_TOKEN_SETTINGS_URL === "https://www.wanikani.com/settings/personal_access_tokens",
);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
