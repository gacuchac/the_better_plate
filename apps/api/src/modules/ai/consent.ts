import type { AiProvider } from "@betterplate/contracts";
import { pool } from "../../db/pool.ts";
import { ApiError } from "../../lib/http.ts";

export const PROVIDER_NAMES: Record<AiProvider, string> = { anthropic: "Anthropic", openai: "OpenAI" };

export async function consentedProviders(userId: string): Promise<AiProvider[]> {
  const { rows } = await pool.query<{ provider: AiProvider }>("select provider from ai_consents where user_id = $1 order by provider", [userId]);
  return rows.map((r) => r.provider);
}

/**
 * Nothing goes to an AI provider until the person has said yes to that provider (App Store 5.1.2).
 * The app answers 403 ai_consent_required by asking them, then retries.
 */
export async function requireAiConsent(userId: string, provider: AiProvider): Promise<void> {
  const { rowCount } = await pool.query("select 1 from ai_consents where user_id = $1 and provider = $2", [userId, provider]);
  if (rowCount) return;
  throw new ApiError(403, "ai_consent_required", `Allow sending to ${PROVIDER_NAMES[provider]} in The Better Plate's AI settings first`, { provider });
}

export async function giveAiConsent(userId: string, provider: AiProvider): Promise<void> {
  await pool.query("insert into ai_consents (user_id, provider) values ($1, $2) on conflict do nothing", [userId, provider]);
}

export async function withdrawAiConsent(userId: string, provider: AiProvider): Promise<void> {
  await pool.query("delete from ai_consents where user_id = $1 and provider = $2", [userId, provider]);
}
