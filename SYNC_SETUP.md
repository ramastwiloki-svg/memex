# Optional encrypted cloud sync

Memex sync is opt-in and manual. Each device encrypts its own local vault. The first device's passcode also becomes the cloud sync passcode; it is never sent to Supabase. On another device, the user may choose a different local unlock passcode, then enter the original cloud sync passcode when syncing.

The database stores only an AES-GCM encrypted reminder payload. Voice recordings are encrypted before upload to a private Supabase Storage bucket. Supabase handles email sign-in and stores ciphertext, but does not receive the passcode or decryption key. Losing the cloud sync passcode makes the cloud copy unrecoverable.

## Configure Supabase

1. Create a Supabase project.
2. In its SQL Editor, run [`supabase/schema.sql`](./supabase/schema.sql). This creates the vault table, private recording bucket, and row-level access policies.
3. Enable email magic-link sign-in in **Authentication → Providers → Email**.
4. In **Authentication → URL Configuration**, allow the web app URL and this native callback:

   ```text
   com.memex.memoryvault://login-callback
   ```

   Use your deployed HTTPS app URL for production and your local preview URL for development.
5. Copy `.env.example` to `.env` and set the project URL and **anon/public** key:

   ```text
   VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
   VITE_SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY
   ```

   Never put a Supabase service-role key in the app or commit `.env`.
6. Rebuild and sync the native apps:

   ```sh
   npm ci
   npm run cap:sync
   ```

## Use sync on devices

1. Create/unlock the local vault on the first phone, sign in with an email magic link, open **Sync Account**, then run the first sync using that device's local passcode.
2. On another phone, install the same app version, create a local vault, and sign in with the same account. Open **Sync Account** and enter the first phone's cloud sync passcode.
3. Repeat **Sync Account → Sync Encrypted Vault** on each device after making changes. Sync is manual; it does not run in the background.

Reminder records merge by ID and most-recent update time. Voice notes are transferred as encrypted files. If sync reports a conflict, retry it; the server's revision check prevents a concurrent upload from silently overwriting a newer vault.

## Before store submission

Update the published privacy policy and store disclosures to describe optional Supabase email sign-in and encrypted cloud storage. Supabase still receives account email, account ID, sync timestamps, and encrypted file contents/sizes. Verify the redirect URL, RLS policies, and sync behavior on both Android and iOS before release.

## Account deletion

1. Deploy `supabase/functions/delete-account` with Supabase CLI:

   ```sh
   supabase functions deploy delete-account --no-verify-jwt
   ```

   The function verifies the Supabase JWT itself. It must have the built-in `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` environment values; do not add a service-role key to the app.
2. Run `supabase/schema.sql` so authenticated users have vault and recording delete policies. The Edge Function also performs deletion with the service role.
3. Build and publish `delete-account.html` alongside `privacy.html` at the same HTTPS domain. When hosted as a GitHub project Pages site, both pages are under the repository path.
4. Test deletion while signed in: the function must remove Storage objects, `memex_vaults`, and the authentication user. The app must then clear its local vault and recordings and sign out.
