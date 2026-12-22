/** Fresh schema for every run: drop and recreate the test database objects, then migrate and seed. */
export default async function setup() {
  const { pool } = await import("../src/db/pool.ts");
  const { migrate } = await import("../src/db/migrate.ts");
  const { seedCatalog } = await import("../src/db/seed.ts");
  await pool.query("drop schema public cascade; create schema public;");
  await migrate(pool, () => {});
  await seedCatalog(pool, () => {});
  // A database that already holds the MCP resource from before linked accounts existed: the app
  // must bring its allowed scopes up to date on boot, or tokens silently lose accounts:linked.
  const { config } = await import("../src/config.ts");
  const oldScopes = ["openid", "profile", "email", "offline_access", "kitchen:read", "kitchen:write", "cooking:read", "cooking:write"];
  await pool.query(
    `insert into "oauthResource" ("identifier", "name", "accessTokenTtl", "allowedScopes", "disabled", "dpopBoundAccessTokensRequired", "policyVersion", "createdAt", "updatedAt")
     values ($1, $1, 900, $2, false, false, 1, now(), now())`,
    [`${config.publicApiUrl}/mcp`, JSON.stringify(oldScopes)],
  );
  await pool.end();
}
