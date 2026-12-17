import { existsSync } from "node:fs";
import { hkdfSync } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

function findRepoRoot(start: string): string {
  let dir = start;
  while (!existsSync(path.join(dir, "pnpm-workspace.yaml"))) {
    const parent = path.dirname(dir);
    if (parent === dir) return process.cwd();
    dir = parent;
  }
  return dir;
}

/** Works from source (tsx) and from the bundled dist build. */
export const REPO_ROOT = findRepoRoot(path.dirname(fileURLToPath(import.meta.url)));

// Local convenience: load the git-ignored root .env written by scripts/bootstrap.sh.
// Real environment variables always win; deployed environments never use a file.
const envFile = path.join(REPO_ROOT, ".env");
if (existsSync(envFile) && process.env.BETTERPLATE_SKIP_ENV_FILE !== "1") process.loadEnvFile(envFile);

const APP_ENVS = ["local", "test", "dev", "production"] as const;
export type AppEnv = (typeof APP_ENVS)[number];

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required setting ${name}. Run "pnpm setup" for local development.`);
  return value;
}

function list(value: string | undefined): string[] {
  return (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

/** Google sign-in is on only when both OAuth client values are set; one without the other is a mistake. */
function googleConfig(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim() ?? "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "";
  if (!clientId && !clientSecret) return null;
  if (!clientId || !clientSecret) throw new Error("Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither");
  return { clientId, clientSecret };
}

/**
 * BYOK_ENCRYPTION_KEY: 32 bytes as base64 or hex. Required outside local/test when the AI
 * companion is on. Local runs without one derive a throwaway key from SESSION_SECRET.
 */
/**
 * The included companion: an owner-provided OpenAI key for people who haven't connected their own.
 * Off unless OPENAI_HOUSE_API_KEY is set. Spend is estimated from token counts at the configured
 * prices; the OpenAI project's own budget limit is the hard stop.
 */
function houseConfig() {
  const num = (name: string, fallback: number) => {
    const raw = process.env[name]?.trim();
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`);
    return n;
  };
  const allowed = (process.env.AI_HOUSE_ALLOWED_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  return {
    apiKey: process.env.OPENAI_HOUSE_API_KEY?.trim() || "",
    model: process.env.AI_HOUSE_MODEL?.trim() || "gpt-6-luna",
    dailyRequests: Math.floor(num("AI_HOUSE_DAILY_REQUESTS", 20)),
    /** Generated recipe photos per person per day; images cost far more than chat. */
    dailyImages: Math.floor(num("AI_HOUSE_DAILY_IMAGES", 3)),
    /** Recipe photos and grocery receipts read per person per day. */
    dailyImports: Math.floor(num("AI_HOUSE_DAILY_IMPORTS", 20)),
    /** Model that reads recipe photos and receipts; the chat model unless set (it must accept images). */
    importModel: process.env.AI_HOUSE_IMPORT_MODEL?.trim() || process.env.AI_HOUSE_MODEL?.trim() || "gpt-6-luna",
    monthlyBudgetUsd: num("AI_HOUSE_MONTHLY_BUDGET_USD", 10),
    /** USD per million tokens (gpt-6-luna list price, 2026-10-19). */
    inputPricePerMTok: num("AI_HOUSE_INPUT_PRICE_PER_MTOK", 0.1),
    outputPricePerMTok: num("AI_HOUSE_OUTPUT_PRICE_PER_MTOK", 0.5),
    /** USD per generated photo; a deliberately high estimate so the monthly cap trips early. */
    imagePriceUsd: num("AI_HOUSE_IMAGE_PRICE_USD", 0.1),
    /** "*" lets every signed-in account use it; otherwise only these emails. Empty means nobody. */
    allowedEmails: allowed.includes("*") ? ("*" as const) : new Set(allowed),
  };
}

function byokEncryptionKey(isLocal: boolean, enabled: boolean, sessionSecret: string): Buffer | null {
  if (!enabled) return null;
  const raw = process.env.BYOK_ENCRYPTION_KEY?.trim() ?? "";
  if (!raw) {
    if (!isLocal) throw new Error("FEATURE_AI_COMPANION_ENABLED=true needs BYOK_ENCRYPTION_KEY (32 bytes, base64 or hex)");
    return Buffer.from(hkdfSync("sha256", sessionSecret, "betterplate", "byok-local", 32));
  }
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("BYOK_ENCRYPTION_KEY must decode to exactly 32 bytes");
  return key;
}

function loadConfig() {
  const appEnv = (process.env.APP_ENV ?? "local") as AppEnv;
  if (!APP_ENVS.includes(appEnv)) throw new Error(`APP_ENV must be one of ${APP_ENVS.join(", ")}`);
  const isLocal = appEnv === "local" || appEnv === "test";

  const publicAppUrl = required("PUBLIC_APP_URL");
  const publicApiUrl = required("PUBLIC_API_URL");
  const corsOrigins = list(process.env.API_CORS_ALLOWED_ORIGINS);
  if (corsOrigins.length === 0) corsOrigins.push(new URL(publicAppUrl).origin);
  if (corsOrigins.includes("*")) throw new Error("API_CORS_ALLOWED_ORIGINS must list exact origins, not *");
  // The iPhone app (Capacitor) runs its bundled web build at capacitor://localhost and signs in with a
  // bearer token instead of a cookie (ADR-016). Empty string turns native sign-in off.
  const nativeAppOrigins = list(process.env.API_NATIVE_APP_ORIGINS ?? "capacitor://localhost");
  for (const origin of nativeAppOrigins) {
    if (origin === "*" || /^https?:/i.test(origin)) throw new Error("API_NATIVE_APP_ORIGINS must list app origins such as capacitor://localhost, not * or web origins");
  }

  // App Review sign-in (ADR-016, guideline 2.1): one fixed address signs in with a fixed code, because a
  // reviewer can't read our email. Off unless both are set. The address should hold demo data only.
  const reviewEmail = process.env.REVIEW_SIGN_IN_EMAIL?.trim().toLowerCase() || "";
  const reviewCode = process.env.REVIEW_SIGN_IN_CODE?.trim() || "";
  if (Boolean(reviewEmail) !== Boolean(reviewCode)) throw new Error("Set both REVIEW_SIGN_IN_EMAIL and REVIEW_SIGN_IN_CODE, or neither");
  if (reviewCode && !/^\d{6}$/.test(reviewCode)) throw new Error("REVIEW_SIGN_IN_CODE must be 6 digits");
  if (reviewCode && /^(\d)\1{5}$|^(012345|123456|234567|345678|456789|987654|654321)$/.test(reviewCode)) throw new Error("REVIEW_SIGN_IN_CODE is too easy to guess");
  if (reviewEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(reviewEmail)) throw new Error("REVIEW_SIGN_IN_EMAIL must be an email address");

  const sessionSecret = required("SESSION_SECRET");
  if (Buffer.byteLength(sessionSecret) < 32) throw new Error("SESSION_SECRET must be at least 32 bytes");
  if (!isLocal && !publicApiUrl.startsWith("https://")) throw new Error("PUBLIC_API_URL must use https outside local");

  if (!["", "resend", "brevo"].includes(process.env.EMAIL_PROVIDER ?? "")) throw new Error("EMAIL_PROVIDER must be resend or brevo");
  if (!isLocal && !(process.env.EMAIL_PROVIDER && process.env.EMAIL_PROVIDER_API_KEY && process.env.AUTH_EMAIL_FROM)) {
    // Boots so health checks work, but sign-in codes cannot be sent until email is configured.
    console.warn(JSON.stringify({ level: "warning", msg: "email not configured: set EMAIL_PROVIDER, EMAIL_PROVIDER_API_KEY and AUTH_EMAIL_FROM" }));
  }

  const aiEnabled = process.env.FEATURE_AI_COMPANION_ENABLED === "true";
  const connectorEnabled = process.env.FEATURE_MCP_CONNECTOR_ENABLED === "true";
  const byokKey = byokEncryptionKey(isLocal, aiEnabled, sessionSecret);

  // Community recipes: on in local, test and the cloud dev environment unless set to "false";
  // off in production until the owner approves the privacy notice change and sets it to "true".
  const communityRaw = process.env.FEATURE_COMMUNITY_RECIPES_ENABLED?.trim();
  const communityEnabled = communityRaw ? communityRaw === "true" : appEnv !== "production";
  // Shared milestones and cheers: same default as community recipes, switched separately.
  const milestonesRaw = process.env.FEATURE_COMMUNITY_MILESTONES_ENABLED?.trim();
  const milestonesEnabled = milestonesRaw ? milestonesRaw === "true" : appEnv !== "production";
  // Adding people to a group by email (and the invite email), and meals shared with a group:
  // same default as community recipes, each switched separately. The invite flag is also the
  // kill switch for sending invite emails.
  const emailInvitesRaw = process.env.FEATURE_GROUP_EMAIL_INVITES_ENABLED?.trim();
  const groupEmailInvitesEnabled = emailInvitesRaw ? emailInvitesRaw === "true" : appEnv !== "production";
  const mealSharesRaw = process.env.FEATURE_GROUP_MEAL_SHARES_ENABLED?.trim();
  const groupMealSharesEnabled = mealSharesRaw ? mealSharesRaw === "true" : appEnv !== "production";
  const planningRaw = process.env.FEATURE_GROUP_PLANNING_ENABLED?.trim();
  const groupPlanningEnabled = planningRaw ? planningRaw === "true" : appEnv !== "production";

  const photoImportRaw = process.env.FEATURE_RECIPE_PHOTO_IMPORT_ENABLED?.trim();
  const recipePhotoImportEnabled = photoImportRaw ? photoImportRaw === "true" : appEnv !== "production";
  const cookRaw = process.env.FEATURE_COOK_PROFILE_ENABLED?.trim();
  const cookProfileEnabled = cookRaw ? cookRaw === "true" : appEnv !== "production";
  const cookInvitesRaw = process.env.FEATURE_COOK_CLIENT_INVITES_ENABLED?.trim();
  const cookClientInvitesEnabled = cookInvitesRaw ? cookInvitesRaw === "true" : appEnv !== "production";
  // Linked accounts (ADR-015): same default as community recipes; off in production until the owner says.
  const linkedRaw = process.env.FEATURE_LINKED_ACCOUNTS_ENABLED?.trim();
  const linkedAccountsEnabled = linkedRaw ? linkedRaw === "true" : appEnv !== "production";
  const chefEnabled = process.env.FEATURE_CHEF_ENABLED === "true";
  if (appEnv === "production" && chefEnabled) throw new Error("FEATURE_CHEF_ENABLED must stay false in production");

  return {
    appEnv,
    isLocal,
    logLevel: process.env.LOG_LEVEL ?? "info",
    port: Number(process.env.PORT || process.env.API_PORT || new URL(publicApiUrl).port || 4000),
    publicAppUrl,
    publicApiUrl,
    corsOrigins,
    /** Origins of the native apps; they may call the API with a bearer token (ADR-016). */
    nativeAppOrigins,
    /** App Review account: this address signs in with this fixed code and gets no email (ADR-016). */
    reviewSignIn: reviewEmail ? { email: reviewEmail, code: reviewCode } : null,
    /** Every origin allowed to call the API from a browser or app web view. */
    allowedOrigins: [...corsOrigins, ...nativeAppOrigins],
    databaseUrl: required("DATABASE_URL"),
    sessionSecret,
    usdaApiKey: process.env.USDA_FDC_API_KEY?.trim() || process.env.USDA_API_KEY?.trim() || "DEMO_KEY",
    usdaBaseUrl: process.env.USDA_FDC_API_BASE_URL ?? "https://api.nal.usda.gov/fdc/v1",
    /** Recipe photo search. Overridable only for local and test runs (a mock server). */
    openverseApiUrl: (isLocal && process.env.OPENVERSE_API_URL?.replace(/\/$/, "")) || "https://api.openverse.org",
    emailFrom: process.env.AUTH_EMAIL_FROM ?? "The Better Plate <no-reply@localhost>",
    emailProviderKey: process.env.EMAIL_PROVIDER_API_KEY ?? "",
    serveWeb: process.env.SERVE_WEB === "true",
    google: googleConfig(),
    emailProvider: (process.env.EMAIL_PROVIDER ?? "") as "" | "resend" | "brevo",
    features: { chef: chefEnabled, aiCompanion: aiEnabled, connector: connectorEnabled, community: communityEnabled, milestones: milestonesEnabled, groupEmailInvites: groupEmailInvitesEnabled, groupMealShares: groupMealSharesEnabled, groupPlanning: groupPlanningEnabled, recipePhotoImport: recipePhotoImportEnabled, cookProfile: cookProfileEnabled, cookClientInvites: cookClientInvitesEnabled, linkedAccounts: linkedAccountsEnabled },
    /** 32-byte AES key for stored provider keys; null when the AI companion is off. */
    byokKey,
    house: houseConfig(),
    /** Relaxed limits for automated local/test runs only. */
    rateLimitMultiplier: isLocal ? Number(process.env.RATE_LIMIT_MULTIPLIER ?? 10) : 1,
  };
}

export type Config = ReturnType<typeof loadConfig>;
export const config: Config = loadConfig();
