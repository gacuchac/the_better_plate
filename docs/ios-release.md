# Releasing the iPhone app

How the iPhone app (ADR-016) gets from a pull request to the App Store. Steps marked **owner** are Gabriel's: they need his Apple account, his agreement to Apple's terms, money or a secret.

## 1. Before the first upload

1. **owner:** enrol in the Apple Developer Program (99 USD a year) as an individual.
2. **owner:** in App Store Connect, create the app record. That fixes the bundle id; replace the placeholder `com.thebetterplate.app` in `apps/ios/capacitor.config.json` and the Xcode project if it differs.
3. **owner:** create an App Store Connect API key (role App Manager) and add it to the repository's GitHub secrets. Never paste it into chat, a file or an issue.
4. Add the TestFlight upload job to `.github/workflows/ios.yml` (signing with the API key, then `xcrun altool` or `fastlane pilot`).

## 2. App Review

- **Reviewer account (guideline 2.1).** **owner:** choose an email for the reviewer and a 6-digit code that isn't repeated or sequential, and set `REVIEW_SIGN_IN_EMAIL` and `REVIEW_SIGN_IN_CODE` in Railway on the server the app uses (dev for now). Sign in once with them and add a few recipes and meals, so the reviewer sees a lived-in kitchen. Put the email and code in the App Review notes. Empty both variables once the app is approved.
- **Community (1.2):** Report and Block are on every community recipe. Mention both in the review notes.
- **AI companion (5.1.2):** the app asks before anything goes to OpenAI or Anthropic and names the provider. Mention it in the review notes.
- **Privacy policy URL:** App Store Connect needs a public page. The in-app notice (`/privacy`) has the text; it needs a public address on the production domain.

## 3. App Store privacy answers

Keep these in step with `apps/ios/ios/App/App/PrivacyInfo.xcprivacy`. No data is used for tracking, and nothing is shared with data brokers or advertisers.

| Data type | Collected | Linked to the person | Used for |
|---|---|---|---|
| Email address | yes | yes | App functionality (sign-in, invites) |
| Health (meal logs, nutrition goals, water) | yes | yes | App functionality |
| Photos | yes, when the person adds them | yes | App functionality |
| Other user content (recipes, plans, shopping lists, receipts) | yes | yes | App functionality |
| Customer support (bug reports the person sends) | yes | yes | App functionality |

Data sent to AI providers goes only after the person allows that provider in the app, and only for the feature they use.

## 4. Each release

1. Merge into `dev`; the iOS workflow builds the app and walks through it in the simulator.
2. Bump the version and build number in the Xcode project.
3. The upload job sends the build to TestFlight. **owner:** test it on his iPhone, then submit for review in App Store Connect.
