# Store release setup

The project now contains Capacitor Android and iOS projects. The repository can build the web bundle and sync it into both native projects, but publishing still requires store accounts, signing credentials, listing material, and platform-specific validation.

## Before release

1. Replace `com.memex.memoryvault` with an app identifier you own in `capacitor.config.json`, `android/app/build.gradle` (namespace and application ID), `ios/App/App/Info.plist` (URL scheme), and the callback URI in `app.js`. Keep it stable after first release.
2. Replace the support email placeholder in `public/privacy.html`, publish that page at a permanent public HTTPS URL, and use that URL in both store consoles.
3. Review the privacy policy and store data-safety/privacy declarations. If enabling Supabase, follow [SYNC_SETUP.md](./SYNC_SETUP.md) and disclose email sign-in plus encrypted cloud storage. Reminders and voice recordings are encrypted before upload; passcodes are not stored, and forgotten passcodes cannot be recovered.
   Account deletion must be available in Sync Account, and the external deletion page must be published alongside the privacy policy at `public/delete-account.html`. Use the actual deployed HTTPS URLs in the store consoles; on GitHub project Pages, these URLs include the repository path. Deploy the `delete-account` Supabase Edge Function and set its service-role environment before testing deletion.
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
