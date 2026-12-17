# ADR-016: iPhone app on the App Store

**Status:** accepted (owner request, Gabriel, 2026-12-16: "i want to have an ios app that can be installed from the app store"; plan approved the same day with: keep dev as the live server for now, a reviewer sign-in account, Community and the AI companion both on, skip the EU for now, the name "The Better Plate", "start building without apple account needed"). Plan: `/mnt/project-files/plans/ios-app-plan.md`.

**Context:** The app is a PWA. People want it from the App Store, with a home-screen icon that behaves like an app, timer alerts that fire with the phone locked and a share sheet. There is no Apple Developer account yet, and the owner's Mac is optional for the work.

**Options compared:**
- **A, a native Swift app:** rejected. A second front end to build and keep in step with every web feature.
- **B, a webview that loads the hosted site:** rejected. Apple's guideline 4.2 rejects apps that are a website in a frame, and it breaks without a connection.
- **C, Capacitor around the web build (chosen):** the same React app, bundled into the app (offline works as on the web), plus native plugins where the web falls short: local notifications for cooking timers, haptics, the share sheet, keep-awake, the status bar and the Keychain.

**Decision:** C, in `apps/ios` (Capacitor 9, Swift Package Manager, iOS 16 and later, iPhone only, portrait).
- **Build flag:** `PUBLIC_PLATFORM=ios` sets `IS_NATIVE` at build time. Native code is loaded only behind it, so the web bundle carries none of it; the service worker isn't registered in the app.
- **Sign-in:** the app runs at `capacitor://localhost`, where WKWebView drops the API's cookie as third-party. The API adds Better Auth's `bearer` plugin with `requireSignature: true`. It sends the signed session token in `set-auth-token` only to origins in `API_NATIVE_APP_ORIGINS` (default `capacitor://localhost`; `*` and http(s) origins are refused at start-up), so web pages never see it. The app keeps it in the Keychain and sends `Authorization: Bearer`. Signing out revokes the session on the server. The native origin passes CORS and the CSRF origin check like a web origin; social callbacks still accept web origins only.
- **Images:** photo routes need the session, so the app fetches them with the token into blob URLs (`AuthImg`), cached in memory and cleared on sign-out.
- **Google sign-in:** hidden in the app, because Google blocks it in embedded webviews; email codes only. With no third-party sign-in, guideline 4.8 (Sign in with Apple) doesn't apply.
- **Timers:** the cook timer counts against the clock and schedules a local notification for its end, so it fires with the screen locked; pause, reset and leaving cancel it.
- **Server:** the app talks to the dev API for now (owner choice). Moving to production later is a build variable.
- **CI:** `.github/workflows/ios.yml` builds the app unsigned on a GitHub-hosted Mac (Xcode 27), runs it in the simulator against a local API, signs in through the real screens with Maestro and uploads screenshots. No Apple account is needed for this.

**Still to do before App Store submission:** a fixed-code reviewer account (guideline 2.1), blocking people in Community (1.2), an AI consent screen naming the provider (5.1.2), the privacy manifest, the App Store privacy answers and a public privacy policy URL, then TestFlight upload from CI once the owner enrols in the Apple Developer Program (99 USD a year) and adds an App Store Connect API key to the repository secrets himself. The bundle id `com.thebetterplate.app` is a placeholder until the App Store Connect record exists.

**Consequences:** one front end serves the web and the iPhone. A session token now exists outside a cookie, limited to the native origin, signed and revocable. Web changes can break the app, so the iOS workflow runs on PRs that touch the web app, the auth path or the lockfile. Rollback: removing the native origin from `API_NATIVE_APP_ORIGINS` signs every app session out; the web app is unaffected.
