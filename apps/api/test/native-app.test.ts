import { describe, expect, it } from "vitest";
import { call, signIn } from "./helpers.ts";
import { devOutbox } from "../src/lib/mailer.ts";
import { config } from "../src/config.ts";

// The iPhone app (Capacitor) runs at capacitor://localhost and signs in with a bearer token (ADR-016).
const NATIVE = "capacitor://localhost";

async function nativeSignIn(email = `ios-${crypto.randomUUID()}@example.test`) {
  const sent = await call("/v1/auth/email-otp/send-verification-otp", { method: "POST", json: { email, type: "sign-in" }, headers: { origin: NATIVE } });
  expect(sent.status).toBe(200);
  const code = /code: (\d{6})/.exec(devOutbox(email)[0]?.subject ?? "")?.[1];
  const res = await call("/v1/auth/sign-in/email-otp", { method: "POST", json: { email, otp: code }, headers: { origin: NATIVE } });
  expect(res.status).toBe(200);
  return { email, res, token: res.headers.get("set-auth-token") };
}

describe("native app sign-in (bearer)", () => {
  it("gives the session token to the app's origin and lets it call the API with it", async () => {
    const { email, res, token } = await nativeSignIn();
    expect(token).toMatch(/\./); // signed: token.signature
    expect(res.headers.get("access-control-allow-origin")).toBe(NATIVE);
    expect((res.headers.get("access-control-expose-headers") ?? "").toLowerCase()).toContain("set-auth-token");

    const me = await call("/v1/me", { headers: { origin: NATIVE, authorization: `Bearer ${token}` } });
    expect(me.status).toBe(200);
    expect((await me.json()).email).toBe(email);

    // Mutations from the app's origin pass the CSRF origin check.
    const recipe = await call("/v1/recipes", { method: "POST", json: { title: "Phone soup", servings: 2, ingredients: [] }, headers: { origin: NATIVE, authorization: `Bearer ${token}` } });
    expect(recipe.status).toBeLessThan(300);
  });

  it("lets the app send its token across origins (CORS preflight allows Authorization)", async () => {
    const pre = await call("/v1/me", { method: "OPTIONS", headers: { origin: NATIVE, "access-control-request-method": "GET", "access-control-request-headers": "authorization" } });
    expect(pre.status).toBeLessThan(300);
    expect(pre.headers.get("access-control-allow-origin")).toBe(NATIVE);
    expect((pre.headers.get("access-control-allow-headers") ?? "").toLowerCase()).toContain("authorization");
  });

  it("never hands the token to web pages, which keep the httpOnly cookie", async () => {
    const email = `web-${crypto.randomUUID()}@example.test`;
    await call("/v1/auth/email-otp/send-verification-otp", { method: "POST", json: { email, type: "sign-in" } });
    const code = /code: (\d{6})/.exec(devOutbox(email)[0]?.subject ?? "")?.[1];
    const res = await call("/v1/auth/sign-in/email-otp", { method: "POST", json: { email, otp: code } });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-auth-token")).toBeNull();
    expect(res.headers.getSetCookie().join(";")).toMatch(/session_token/);
  });

  it("refuses unsigned, tampered and missing tokens", async () => {
    const { token } = await nativeSignIn();
    const [raw, sig] = token!.split(".");
    for (const bad of [raw, `${raw}.${sig!.slice(0, -2)}xx`, "nonsense"]) {
      const res = await call("/v1/me", { headers: { origin: NATIVE, authorization: `Bearer ${bad}` } });
      expect(res.status).toBe(401);
    }
  });

  it("signs out: the token stops working", async () => {
    const { token } = await nativeSignIn();
    const out = await call("/v1/auth/sign-out", { method: "POST", json: {}, headers: { origin: NATIVE, authorization: `Bearer ${token}` } });
    expect(out.status).toBe(200);
    const me = await call("/v1/me", { headers: { origin: NATIVE, authorization: `Bearer ${token}` } });
    expect(me.status).toBe(401);
  });

  it("still refuses other origins, and the app origin can't be a sign-in redirect", async () => {
    const web = await signIn();
    const evil = await web.request("/v1/recipes", { method: "POST", json: { title: "x", servings: 1, ingredients: [] }, headers: { origin: "https://evil.example" } });
    expect(evil.status).toBe(403);
    const social = await call("/v1/auth/sign-in/social", { method: "POST", json: { provider: "google", callbackURL: `${NATIVE}/` }, headers: { origin: NATIVE } });
    expect(social.status).toBe(403);
  });
});

describe("App Review account (fixed sign-in code)", () => {
  const review = { email: "app-review@example.test", code: "418273" };

  it("signs the review address in with its fixed code, sends it no email, and leaves everyone else random", async () => {
    const mutable = config as { reviewSignIn: typeof review | null };
    const before = mutable.reviewSignIn;
    mutable.reviewSignIn = review;
    try {
      const sent = await call("/v1/auth/email-otp/send-verification-otp", { method: "POST", json: { email: "App-Review@example.test", type: "sign-in" }, headers: { origin: NATIVE } });
      expect(sent.status).toBe(200);
      expect(devOutbox(review.email)).toHaveLength(0);
      const wrong = await call("/v1/auth/sign-in/email-otp", { method: "POST", json: { email: review.email, otp: "000000" }, headers: { origin: NATIVE } });
      expect(wrong.status).toBeGreaterThanOrEqual(400);
      const ok = await call("/v1/auth/sign-in/email-otp", { method: "POST", json: { email: review.email, otp: review.code }, headers: { origin: NATIVE } });
      expect(ok.status).toBe(200);

      const other = `someone-${crypto.randomUUID()}@example.test`;
      await call("/v1/auth/email-otp/send-verification-otp", { method: "POST", json: { email: other, type: "sign-in" } });
      const otherCode = /code: (\d{6})/.exec(devOutbox(other)[0]?.subject ?? "")?.[1];
      expect(otherCode).toMatch(/^\d{6}$/);
      const guess = await call("/v1/auth/sign-in/email-otp", { method: "POST", json: { email: other, otp: review.code === otherCode ? "000000" : review.code } });
      expect(guess.status).toBeGreaterThanOrEqual(400);
    } finally {
      mutable.reviewSignIn = before;
    }
  });
});
