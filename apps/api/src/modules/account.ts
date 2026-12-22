import type pg from "pg";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { ActingSchema, PRIVACY_NOTICE } from "@betterplate/contracts";
import { config } from "../config.ts";
import { pool } from "../db/pool.ts";
import { devOutbox } from "../lib/mailer.ts";
import { ApiError, type AppEnv, rateLimit, requireUser, signedInUser } from "../lib/http.ts";
import { ErrorResponses } from "./common.ts";
import { LOG_COLUMNS, PLAN_COLUMNS, toLog, toPlan } from "./meals.ts";
import { toRecipe } from "./recipes.ts";
import { GOAL_COLUMNS, toGoal } from "./goals.ts";
import { toWater, WATER_COLUMNS } from "./water.ts";
import { FAVORITE_COLUMNS, toFavorite } from "./favorites.ts";
import { shareUrl } from "./shares.ts";
import { toFeedback, toPreferences, type FeedbackRow, type PreferencesRow } from "./preferences.ts";
import { endOwnedGroups } from "./groups.ts";
import { forgetInvitesTo, joinPendingFor } from "./invites.ts";

const PrivacyStatusSchema = z.object({
  currentVersion: z.string(),
  /** Latest notice version this account agreed to; null if none yet. */
  acceptedVersion: z.string().nullable(),
});
const MeSchema = z
  .object({
    id: z.uuid(),
    email: z.string(),
    displayName: z.string().nullable(),
    privacy: PrivacyStatusSchema,
    /** Which optional screens the app shows; the server refuses their routes when off. */
    features: z.object({ recipePhotoImport: z.boolean(), cookProfile: z.boolean(), linkedAccounts: z.boolean() }),
    /** Set while acting in someone else's linked account (X-Act-As); the fields above are that account's, except privacy, which is always the signed-in person's own. */
    acting: ActingSchema.nullable(),
  })
  .openapi("Me");
const ConsentSchema = z.object({ noticeVersion: z.string().max(40), adultConfirmed: z.literal(true) });

const noticeSha256 = createHash("sha256").update(JSON.stringify(PRIVACY_NOTICE)).digest("hex");

async function privacyStatus(userId: string) {
  const { rows } = await pool.query<{ notice_version: string }>(
    "select notice_version from consent_events where user_id = $1 order by created_at desc limit 1",
    [userId],
  );
  return { currentVersion: PRIVACY_NOTICE.version, acceptedVersion: rows[0]?.notice_version ?? null };
}

export const accountRoutes = new OpenAPIHono<AppEnv>();
accountRoutes.use("/v1/me", rateLimit("account", 120, 60));
accountRoutes.use("/v1/me/export", rateLimit("export", 10, 3600));
accountRoutes.use("/v1/me/consent", rateLimit("consent", 30, 3600));

accountRoutes.openapi(
  createRoute({
    method: "get", path: "/v1/me", tags: ["account"], summary: "The signed-in account",
    responses: { 200: { description: "Account", content: { "application/json": { schema: MeSchema } } }, ...ErrorResponses },
  }),
  async (c) => {
    const user = requireUser(c);
    const me = signedInUser(c);
    const link = c.get("link");
    return c.json(
      {
        id: user.id,
        email: user.email,
        displayName: user.name || null,
        privacy: await privacyStatus(me.id),
        features: { recipePhotoImport: config.features.recipePhotoImport, cookProfile: config.features.cookProfile, linkedAccounts: config.features.linkedAccounts },
        acting: link
          ? { linkId: link.id, actor: { id: me.id, name: me.name || null, email: me.email }, permissions: link.permissions, permissionsUpdatedAt: link.updatedAt.toISOString() }
          : null,
      },
      200,
    );
  },
);

accountRoutes.openapi(
  createRoute({
    method: "post", path: "/v1/me/consent", tags: ["account"], summary: "Agree to the current privacy notice",
    description: "Records an append-only consent event for the current notice version, with the person's confirmation that they are an adult.",
    request: { body: { required: true, content: { "application/json": { schema: ConsentSchema } } } },
    responses: {
      201: { description: "Recorded", content: { "application/json": { schema: PrivacyStatusSchema } } },
      409: { description: "Not the current notice version", content: { "application/json": { schema: z.object({ error: z.any() }) } } },
      ...ErrorResponses,
    },
  }),
  async (c) => {
    const user = requireUser(c);
    const { noticeVersion } = c.req.valid("json");
    if (noticeVersion !== PRIVACY_NOTICE.version) throw new ApiError(409, "notice_outdated", "The privacy notice changed; read the current version and agree again");
    await pool.query(
      `insert into privacy_notices (version, content_sha256, review_status) values ($1, $2, $3) on conflict (version) do nothing`,
      [PRIVACY_NOTICE.version, noticeSha256, PRIVACY_NOTICE.reviewStatus],
    );
    await pool.query(`insert into consent_events (user_id, notice_version, action, adult_confirmed) values ($1, $2, 'accepted', true)`, [user.id, noticeVersion]);
    // Groups that added this person by email take them in now that they have agreed.
    await joinPendingFor(user);
    return c.json(await privacyStatus(user.id), 201);
  },
);

accountRoutes.openapi(
  createRoute({
    method: "delete", path: "/v1/me", tags: ["account"], summary: "Delete my account and all my data",
    responses: { 204: { description: "Deleted; sessions revoked" }, ...ErrorResponses },
  }),
  async (c) => {
    const user = requireUser(c);
    // Groups this account owns end first, so other members keep their recipes and meals.
    await endOwnedGroups(user.id);
    // Invites admins left for this email would pull the person back in; they go too.
    if (user.email) await forgetInvitesTo(user.email);
    // Recipes, revisions, profiles, memberships, sync ledger, sessions and accounts cascade from users.
    await pool.query('delete from "users" where id = $1', [user.id]);
    return c.body(null, 204);
  },
);

export const EXPORT_FORMAT = "betterplate.export/1" as const;

async function exportLinked(userId: string) {
  type L = { id: string; owner_user_id: string; email: string; status: string; permissions: unknown; created_at: Date; accepted_at: Date | null; ended_at: Date | null; owner_email: string };
  type A = { account_user_id: string; actor_name: string; via: string; app_name: string | null; action: string; target_id: string | null; created_at: Date };
  const [given, received, inMine, byMe] = await Promise.all([
    pool.query<L>(`select l.*, u.email as owner_email from account_links l join "users" u on u.id = l.owner_user_id where l.owner_user_id = $1 order by l.created_at`, [userId]),
    pool.query<L>(`select l.*, u.email as owner_email from account_links l join "users" u on u.id = l.owner_user_id where l.delegate_user_id = $1 order by l.created_at`, [userId]),
    pool.query<A>("select * from linked_activity where account_user_id = $1 order by created_at", [userId]),
    pool.query<A>("select * from linked_activity where actor_user_id = $1 and account_user_id <> $1 order by created_at", [userId]),
  ]);
  const link = (l: L, person: string) => ({ id: l.id, person, status: l.status, permissions: l.permissions, createdAt: l.created_at.toISOString(), acceptedAt: l.accepted_at?.toISOString() ?? null, endedAt: l.ended_at?.toISOString() ?? null });
  const entry = (a: A) => ({ account: a.account_user_id, by: a.actor_name, via: a.via, appName: a.app_name, action: a.action, targetId: a.target_id, at: a.created_at.toISOString() });
  return {
    given: given.rows.map((l) => link(l, l.email)),
    received: received.rows.map((l) => link(l, l.owner_email)),
    activityInMyAccount: inMine.rows.map(entry),
    activityByMe: byMe.rows.map(entry),
  };
}

/** Everything stored about one account, as data the person can keep or take elsewhere. */
export async function exportAccount(userId: string) {
  const q = <T extends object>(sql: string) => pool.query<T & Record<string, never>>(sql, [userId]).then((r) => r.rows as T[]);
  const [users, logins, sessions, recipes, revisions, plans, logs, shares, reports, consents, aiKeys, aiSettings, aiConsents, aiUsage, images, houseUsage, connectedApps, goals] = await Promise.all([
    q<{ id: string; email: string; name: string; emailVerified: boolean; createdAt: Date }>(`select id, email, name, "emailVerified", "createdAt" from "users" where id = $1`),
    q<{ providerId: string; createdAt: Date }>(`select "providerId", "createdAt" from "accounts" where "userId" = $1 order by "createdAt"`),
    q<{ createdAt: Date; expiresAt: Date; ipAddress: string | null; userAgent: string | null }>(`select "createdAt", "expiresAt", "ipAddress", "userAgent" from "sessions" where "userId" = $1 order by "createdAt"`),
    q<Parameters<typeof toRecipe>[0]>("select * from recipes where user_id = $1 and deleted_at is null order by created_at"),
    q<{ recipe_id: string; version: number; body: unknown; nutrition: unknown; catalog_version: string | null; deleted: boolean; created_at: Date }>(
      "select recipe_id, version, body, nutrition, catalog_version, deleted, created_at from recipe_revisions where user_id = $1 order by created_at, version",
    ),
    q<Parameters<typeof toPlan>[0]>(`select ${PLAN_COLUMNS} from planned_meals where user_id = $1 and deleted_at is null order by local_date, created_at`),
    q<Parameters<typeof toLog>[0]>(`select ${LOG_COLUMNS} from consumption_events where user_id = $1 and deleted_at is null order by local_date, eaten_at`),
    q<{ id: string; recipe_id: string; recipe_version: number; include_method: boolean; snapshot: unknown; created_at: Date; expires_at: Date | null; revoked_at: Date | null }>(
      "select id, recipe_id, recipe_version, include_method, snapshot, created_at, expires_at, revoked_at from share_snapshots where user_id = $1 order by created_at",
    ),
    q<{ id: string; kind: string; message: string; activity: unknown; context: unknown; status: string; created_at: Date; screenshot: Buffer | null; screenshot_type: string | null }>(
      "select id, kind, message, activity, context, status, created_at, screenshot, screenshot_type from feedback_reports where user_id = $1 order by created_at",
    ),
    q<{ notice_version: string; action: string; adult_confirmed: boolean; created_at: Date }>(
      "select notice_version, action, adult_confirmed, created_at from consent_events where user_id = $1 order by created_at",
    ),
    q<{ provider: string; key_hint: string; model: string; created_at: Date }>("select provider, key_hint, model, created_at from ai_credentials where user_id = $1 order by created_at"),
    q<{ active_provider: string | null; daily_request_limit: number }>("select active_provider, daily_request_limit from ai_settings where user_id = $1"),
    q<{ provider: string; consented_at: Date }>("select provider, consented_at from ai_consents where user_id = $1 order by provider"),
    q<{ day: Date; requests: number; input_tokens: string; output_tokens: string }>("select day, requests, input_tokens, output_tokens from ai_usage where user_id = $1 order by day"),
    q<{ id: string; kind: string; mime: string; bytes: Buffer; credit: unknown; generator: unknown; rights_confirmed_at: Date | null; upload_source: string | null; created_at: Date }>(
      "select id, kind, mime, bytes, credit, generator, rights_confirmed_at, upload_source, created_at from recipe_images where user_id = $1 order by created_at",
    ),
    q<{ day: Date; model: string; requests: number; input_tokens: string; output_tokens: string; images: number }>(
      "select day, model, requests, input_tokens, output_tokens, images, imports from ai_house_usage where user_id = $1 order by day",
    ),
    q<{ name: string | null; redirect_uris: string[] | null; scopes: string[]; created_at: Date }>(
      `select c.name, c."redirectUris" as redirect_uris, k.scopes, k."createdAt" as created_at
         from "oauthConsent" k join "oauthClient" c on c."clientId" = k."clientId" where k."userId" = $1 order by k."createdAt"`,
    ),
    q<Parameters<typeof toGoal>[0]>(`select ${GOAL_COLUMNS} from goals where user_id = $1 and deleted_at is null order by created_at`),
  ]);
  const [preferences, feedback, profiles, memberships, water, favorites, community, communitySaves, communityReports, milestonePosts, cheersGiven] = await Promise.all([
    q<PreferencesRow>("select * from food_preferences where user_id = $1 order by created_at"),
    q<FeedbackRow>("select * from meal_feedback where user_id = $1 and deleted_at is null order by created_at"),
    q<{ id: string; name: string; created_at: Date }>("select id, name, created_at from profiles where owner_user_id = $1 and deleted_at is null order by created_at"),
    q<{ group_id: string; group_name: string; role: string; display_name: string; created_at: Date }>(
      `select m.group_id, g.name as group_name, m.role, m.display_name, m.created_at from group_members m join groups g on g.id = m.group_id
        where m.user_id = $1 order by m.created_at`,
    ),
    q<Parameters<typeof toWater>[0]>(`select ${WATER_COLUMNS} from water_logs where user_id = $1 and deleted_at is null order by local_date, drank_at`),
    q<Parameters<typeof toFavorite>[0]>(`select ${FAVORITE_COLUMNS} from recipe_favorites where user_id = $1 and deleted_at is null order by created_at`),
    q<{ id: string; recipe_id: string; recipe_version: number; include_method: boolean; snapshot: unknown; created_at: Date; updated_at: Date; unshared_at: Date | null; hidden_at: Date | null }>(
      "select id, recipe_id, recipe_version, include_method, snapshot, created_at, updated_at, unshared_at, hidden_at from community_recipes where user_id = $1 order by created_at",
    ),
    q<{ community_id: string; recipe_id: string; created_at: Date }>("select community_id, recipe_id, created_at from community_saves where user_id = $1 order by created_at"),
    q<{ community_id: string; reason: string; created_at: Date }>("select community_id, reason, created_at from community_reports where user_id = $1 order by created_at"),
    q<{ id: string; kind: string; week: string; food_id: string | null; created_at: Date; cheers: string }>(
      "select p.id, p.kind, p.week, p.food_id, p.created_at, (select count(*) from milestone_cheers c where c.post_id = p.id) as cheers from milestone_posts p where p.user_id = $1 order by p.created_at",
    ),
    q<{ post_id: string; cheer: string; created_at: Date }>("select post_id, cheer, created_at from milestone_cheers where user_id = $1 order by created_at"),
  ]);
  const [mealSharesMade, mealReactions, emailInvitesSent] = await Promise.all([
    q<{ id: string; group_id: string; recipe_id: string | null; snapshot: { title: string; summary: string; nutrients: unknown; image: { id: string } | null }; created_at: Date; updated_at: Date }>(
      "select id, group_id, recipe_id, snapshot, created_at, updated_at from group_meal_shares where created_by = $1 order by created_at",
    ),
    q<{ share_id: string; group_id: string; title: string; reaction: string; comment: string; updated_at: Date }>(
      `select r.share_id, s.group_id, s.snapshot->>'title' as title, r.reaction, r.comment, r.updated_at
         from group_meal_reactions r join group_members m on m.id = r.member_id join group_meal_shares s on s.id = r.share_id
        where m.user_id = $1 order by r.updated_at`,
    ),
    q<{ group_id: string; email: string; display_name: string; role: string; created_at: Date; expires_at: Date }>(
      "select group_id, email, display_name, role, created_at, expires_at from group_pending_members where invited_by = $1 order by created_at",
    ),
  ]);
  const cooking = await exportCooking(userId);
  const linked = await exportLinked(userId);
  const user = users[0]!;
  return {
    format: EXPORT_FORMAT,
    exportedAt: new Date().toISOString(),
    account: { id: user.id, email: user.email, displayName: user.name || null, emailVerified: user.emailVerified, createdAt: user.createdAt.toISOString() },
    // Email codes need no stored link; this lists linked providers such as Google.
    linkedSignIns: logins.map((l) => ({ provider: l.providerId, linkedAt: l.createdAt.toISOString() })),
    privacyConsents: consents.map((e) => ({ noticeVersion: e.notice_version, action: e.action, adultConfirmed: e.adult_confirmed, at: e.created_at.toISOString() })),
    sessions: sessions.map((s) => ({ createdAt: s.createdAt.toISOString(), expiresAt: s.expiresAt.toISOString(), ipAddress: s.ipAddress, userAgent: s.userAgent })),
    // Provider keys stay encrypted on the server and are never exported; only their last four characters.
    aiCompanion: {
      connections: aiKeys.map((k) => ({ provider: k.provider, keyHint: k.key_hint, model: k.model, connectedAt: k.created_at.toISOString() })),
      settings: aiSettings[0] ? { activeProvider: aiSettings[0].active_provider, dailyRequestLimit: aiSettings[0].daily_request_limit } : null,
      // Providers you allowed to receive your messages, recipes, meals and photos, and when.
      consents: aiConsents.map((k) => ({ provider: k.provider, consentedAt: k.consented_at.toISOString() })),
      dailyUsage: aiUsage.map((u) => ({ day: u.day.toISOString().slice(0, 10), requests: u.requests, inputTokens: Number(u.input_tokens), outputTokens: Number(u.output_tokens) })),
      includedDailyUsage: houseUsage.map((u) => ({ day: u.day.toISOString().slice(0, 10), model: u.model, requests: u.requests, inputTokens: Number(u.input_tokens), outputTokens: Number(u.output_tokens), images: u.images, imports: (u as { imports?: number }).imports ?? 0 })),
    },
    // People I shared parts of my account with, accounts shared with me, and what was done through those links.
    linkedAccounts: linked,
    // Assistants (Claude, ChatGPT) allowed to reach this kitchen; tokens themselves are never exported.
    connectedApps: connectedApps.map((a) => ({ name: a.name, redirectUris: a.redirect_uris ?? [], scopes: a.scopes, connectedAt: a.created_at.toISOString() })),
    recipes: recipes.map(toRecipe),
    recipeRevisions: revisions.map((r) => ({ recipeId: r.recipe_id, version: r.version, deleted: r.deleted, body: r.body, nutrition: r.nutrition, catalogVersion: r.catalog_version, createdAt: r.created_at.toISOString() })),
    recipeImages: images.map((i) => ({
      id: i.id, kind: i.kind, credit: i.credit, generator: i.generator, createdAt: i.created_at.toISOString(),
      rightsConfirmedAt: i.rights_confirmed_at?.toISOString() ?? null, uploadSource: i.upload_source,
      image: `data:${i.mime};base64,${i.bytes.toString("base64")}`,
    })),
    plannedMeals: plans.map(toPlan),
    mealsEaten: logs.map(toLog),
    goals: goals.map(toGoal),
    waterDrunk: water.map(toWater),
    favoriteRecipes: favorites.map(toFavorite),
    // Recipes you shared with the community, copies you saved from it and listings you reported.
    communityRecipes: community.map((r) => ({
      communityId: r.id, recipeId: r.recipe_id, recipeVersion: r.recipe_version, includeMethod: r.include_method,
      sharedAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(), unsharedAt: r.unshared_at?.toISOString() ?? null,
      hiddenAt: r.hidden_at?.toISOString() ?? null, snapshot: r.unshared_at ? null : r.snapshot,
    })),
    communitySaves: communitySaves.map((r) => ({ communityId: r.community_id, recipeId: r.recipe_id, savedAt: r.created_at.toISOString() })),
    communityReports: communityReports.map((r) => ({ communityId: r.community_id, reason: r.reason, reportedAt: r.created_at.toISOString() })),
    // Milestones you shared (with how many cheers each got) and cheers you gave; never who cheered.
    milestones: milestonePosts.map((m) => ({ milestoneId: m.id, kind: m.kind, week: m.week, foodId: m.food_id, sharedAt: m.created_at.toISOString(), cheers: Number(m.cheers) })),
    cheersGiven: cheersGiven.map((c) => ({ milestoneId: c.post_id, cheer: c.cheer, at: c.created_at.toISOString() })),
    // Plans and eaten meals of your profiles are in plannedMeals and mealsEaten, marked with profileId.
    profiles: profiles.map((p) => ({ id: p.id, name: p.name, createdAt: p.created_at.toISOString() })),
    foodPreferences: preferences.map(toPreferences),
    mealFeedback: feedback.map(toFeedback),
    groups: memberships.map((m) => ({ groupId: m.group_id, name: m.group_name, role: m.role, nameInGroup: m.display_name, joinedAt: m.created_at.toISOString() })),
    // Meals you shared with a group (the card members saw), your likes and comments on shared meals,
    // and people you added to a group by email who haven't joined yet.
    groupMealShares: mealSharesMade.map((s) => ({
      shareId: s.id, groupId: s.group_id, recipeId: s.recipe_id, title: s.snapshot.title, summary: s.snapshot.summary,
      nutrients: s.snapshot.nutrients, imageId: s.snapshot.image?.id ?? null, sharedAt: s.created_at.toISOString(), updatedAt: s.updated_at.toISOString(),
    })),
    groupMealReactions: mealReactions.map((r) => ({ shareId: r.share_id, groupId: r.group_id, title: r.title, reaction: r.reaction, comment: r.comment, at: r.updated_at.toISOString() })),
    groupEmailInvitesSent: emailInvitesSent.map((p) => ({ groupId: p.group_id, email: p.email, name: p.display_name, role: p.role, addedAt: p.created_at.toISOString(), expiresAt: p.expires_at.toISOString() })),
    shareLinks: shares.map((s) => ({
      shareId: s.id, url: shareUrl(s.id), recipeId: s.recipe_id, recipeVersion: s.recipe_version, includeMethod: s.include_method,
      createdAt: s.created_at.toISOString(), expiresAt: s.expires_at?.toISOString() ?? null, revokedAt: s.revoked_at?.toISOString() ?? null,
      snapshot: s.revoked_at ? null : s.snapshot,
    })),
    // Cook profile: clients, cooked meals with their recipes and costs, receipts (with photos), prices,
    // statements and shares; and meals cooks shared with you as their client.
    cooking,
    issueReports: reports.map((r) => ({
      id: r.id, kind: r.kind, message: r.message, activity: r.activity, context: r.context, status: r.status, createdAt: r.created_at.toISOString(),
      screenshot: r.screenshot ? `data:${r.screenshot_type};base64,${r.screenshot.toString("base64")}` : null,
    })),
  };
}

accountRoutes.openapi(
  createRoute({
    method: "get", path: "/v1/me/export", tags: ["account"], summary: "Download all my data as JSON",
    description:
      "Account, sign-in methods, sessions, recipes with every revision, planned and eaten meals (yours and your profiles'), goals, water logged, food preferences, " +
      "meal feedback, favorite recipes, profiles, group memberships, share links, community recipes, saves and reports, milestones you shared and cheers you gave, meals you shared with a group and your reactions to shared meals, people you added to a group by email, " +
      "cooking for others (clients, cooked meals, receipts, prices, statements, shares, and what cooks shared with you), and issue reports. Rate limited to 10 per hour.",
    responses: { 200: { description: "Export (betterplate.export/1)", content: { "application/json": { schema: z.object({ format: z.literal(EXPORT_FORMAT) }).passthrough() } } }, ...ErrorResponses },
  }),
  async (c) => {
    const user = requireUser(c);
    const data = await exportAccount(user.id);
    c.header("Cache-Control", "no-store");
    c.header("Content-Disposition", `attachment; filename="better-plate-export-${data.exportedAt.slice(0, 10)}.json"`);
    return c.json(data, 200);
  },
);

const SignInMethodsSchema = z
  .object({ methods: z.array(z.enum(["email_code", "google"])) })
  .openapi("SignInMethods");

accountRoutes.openapi(
  createRoute({
    method: "get", path: "/v1/sign-in-methods", tags: ["account"], summary: "Sign-in methods enabled on this server",
    responses: { 200: { description: "Methods", content: { "application/json": { schema: SignInMethodsSchema } } } },
  }),
  (c) => {
    const methods: ("google" | "email_code")[] = config.google ? ["google", "email_code"] : ["email_code"];
    return c.json({ methods }, 200);
  },
);

export const healthRoutes = new OpenAPIHono<AppEnv>();
const HealthSchema = z.object({ status: z.string(), checks: z.record(z.string(), z.string()).optional() });

healthRoutes.openapi(
  createRoute({
    method: "get", path: "/v1/health/live", tags: ["health"], summary: "Process is up",
    responses: { 200: { description: "Live", content: { "application/json": { schema: HealthSchema } } } },
  }),
  (c) => c.json({ status: "ok" }, 200),
);

healthRoutes.openapi(
  createRoute({
    method: "get", path: "/v1/health/ready", tags: ["health"], summary: "Database reachable and catalog loaded",
    responses: {
      200: { description: "Ready", content: { "application/json": { schema: HealthSchema } } },
      503: { description: "Not ready", content: { "application/json": { schema: HealthSchema } } },
    },
  }),
  async (c) => {
    try {
      await pool.query("select 1");
    } catch (err) {
      console.error(JSON.stringify({ level: "error", msg: "readiness: database unreachable", error: (err as Error).message }));
      return c.json({ status: "not_ready", checks: { database: "unreachable" } }, 503);
    }
    try {
      const { rows } = await pool.query("select version from catalog_versions where is_current");
      if (!rows[0]) return c.json({ status: "not_ready", checks: { database: "ok", catalog: "missing" } }, 503);
      return c.json({ status: "ok", checks: { database: "ok", catalog: rows[0].version as string } }, 200);
    } catch (err) {
      // Usually means migrations have not run against this database yet.
      console.error(JSON.stringify({ level: "error", msg: "readiness: schema not ready", error: (err as Error).message }));
      return c.json({ status: "not_ready", checks: { database: "ok", catalog: "schema_missing" } }, 503);
    }
  },
);

/** Local/test only: read the in-memory mailbox (sign-in codes). Returns 404 in every deployed environment. */
export const devRoutes = new OpenAPIHono<AppEnv>();
devRoutes.get("/v1/dev/mailbox", (c) => {
  if (!config.isLocal) throw new ApiError(404, "not_found", "Not found");
  return c.json({ messages: devOutbox(c.req.query("email")).slice(0, 20) });
});

async function exportCooking(userId: string) {
  const q = <T extends pg.QueryResultRow>(sql: string) => pool.query<T>(sql, [userId]).then((r) => r.rows);
  const [profile, clients, meals, mealRecipes, expenses, receipts, lines, prices, statements, shares, asClient] = await Promise.all([
    q("select business_name, currency, hourly_rate_cents, flat_fee_cents, created_at from cooks where user_id = $1"),
    q("select id, name, notes, hourly_rate_cents, invite_email, invited_at, linked_at, created_at from cook_clients where cook_id = $1 order by created_at"),
    q("select id, name, to_char(cooked_on, 'YYYY-MM-DD') as cooked_on, target_kind, group_id, member_id, client_id, target_name, hourly_rate_cents, flat_fee_cents, cooking_seconds, shopping_minutes, travel_minutes, notes, created_at from cook_meals where cook_id = $1 order by cooked_on"),
    q("select r.meal_id, r.recipe_id, r.title, r.description, r.servings, r.ingredients from cook_meal_recipes r join cook_meals m on m.id = r.meal_id where m.cook_id = $1 order by r.created_at"),
    q("select e.meal_id, e.label, e.amount_cents from cook_expenses e join cook_meals m on m.id = e.meal_id where m.cook_id = $1 order by e.created_at"),
    q<{ image: Buffer | null; image_mime: string | null } & Record<string, unknown>>("select id, store, to_char(purchased_on, 'YYYY-MM-DD') as purchased_on, subtotal_cents, tax_cents, total_cents, status, image, image_mime, created_at from cook_receipts where cook_id = $1 order by created_at"),
    q("select l.receipt_id, l.position, l.text, l.price_cents, l.tax_cents, l.food_id, l.grams, l.meal_id, l.personal from cook_receipt_lines l join cook_receipts r on r.id = l.receipt_id where r.cook_id = $1 order by l.receipt_id, l.position"),
    q("select food_id, cents_per_kg, source, updated_at from ingredient_prices where cook_id = $1 order by food_id"),
    q("select id, title, target_kind, target_name, status, snapshot, sent_at, paid_at, voided_at, created_at, (select array_agg(meal_id) from cook_statement_meals s where s.statement_id = cook_statements.id) as meal_ids from cook_statements where cook_id = $1 order by created_at"),
    q("select meal_id, statement_id, parts, snapshot, link_token is not null as has_link, created_at, updated_at from cook_shares where cook_id = $1 order by created_at"),
    q("select c.id as client_id, c.linked_at, s.meal_id, s.statement_id, s.snapshot from cook_clients c join cook_shares s on s.meal_id in (select id from cook_meals where client_id = c.id) or s.statement_id in (select id from cook_statements where client_id = c.id and status in ('sent', 'paid')) where c.linked_user_id = $1"),
  ]);
  return {
    profile: profile[0] ?? null,
    clients,
    meals,
    mealRecipes,
    expenses,
    receipts: receipts.map(({ image, image_mime, ...r }) => ({ ...r, image: image ? `data:${image_mime ?? "image/webp"};base64,${image.toString("base64")}` : null })),
    receiptLines: lines,
    prices,
    statements,
    shares,
    sharedWithMeAsClient: asClient,
  };
}
