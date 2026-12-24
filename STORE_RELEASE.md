# Store release setup

The project now contains Capacitor Android and iOS projects. The repository can build the web bundle and sync it into both native projects, but publishing still requires store accounts, signing credentials, listing material, and platform-specific validation.

## Before release

1. Replace `com.memex.memoryvault` with an app identifier you own in `capacitor.config.json`, `android/app/build.gradle` (namespace and application ID), `ios/App/App/Info.plist` (URL scheme), and the callback URI in `app.js`. Keep it stable after first release.
2. Verify the support email in `public/privacy.html`, publish that page at a permanent public HTTPS URL, and use that URL in both store consoles.
3. This first store release is local-only. Keep `VITE_ENABLE_CLOUD_SYNC=false` and do not provide Supabase credentials to the production build. Confirm sign-in and sync controls are absent. Update store privacy declarations to match this release: no account creation, email sign-in, analytics, advertising, or cloud upload. The app uses microphone access for locally stored encrypted voice notes.
   The deletion page is retained for requests relating to earlier test accounts. The in-app account deletion requirement does not apply to this release because users cannot create an account.
4. Confirm the app name and branding are available for use. Add store descriptions, screenshots, age/content ratings, and support contact details.
5. Test on current iOS and Android devices, including microphone and notification permission denial, app restart, time-zone changes, and notification delivery.

## Build and sync

```sh
npm ci
npm run cap:sync
```

`npm run android` and `npm run ios` sync the web bundle and open the native project. Android builds require Android Studio/SDK and a signing key. iOS builds require macOS, Xcode, an Apple Developer account, and signing/provisioning configuration.

## Store artifacts

- **Google Play:** In Android Studio, create a signed Android App Bundle (`.aab`) for a production release. Configure the Play App Signing flow in Play Console and upload the bundle to an internal test track before production.
- **Apple App Store:** In Xcode, select the App target, set the bundle identifier and signing team, archive the app, and distribute the archive through App Store Connect/TestFlight.

Never commit signing keys, provisioning profiles, or store credentials. Store acceptance is not guaranteed by building the native projects; complete each console's current policy forms and review checks.
