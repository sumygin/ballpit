# ballpit on iPhone

The app is the same web code wrapped with Capacitor. The Xcode project is in `ios/`.

## First install

1. **Free up disk space** (aim for 50 GB), then install **Xcode** from the Mac App Store. Open it once and install the iOS platform.
2. Run `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`, then `sudo xcodebuild -license` and agree.
3. Xcode → Settings → Accounts → add your Apple ID.
4. In this folder: `npm install`, then `npm run ios`, then `npm run open`.
5. Plug in the iPhone, tap **Trust**, and turn on Settings → Privacy & Security → **Developer Mode**.
6. In Xcode: click **App** (top of the left sidebar) → target **App** → **Signing & Capabilities** → pick your team.
   Choose your iPhone at the top of the window and press **Run** (▶). The first build downloads packages and takes a while.
7. If the phone refuses to open the app: Settings → General → VPN & Device Management → trust your Apple ID.

## Google sign-in (sync)

The sign-in button stays hidden in the app until this is done.

1. [Firebase console](https://console.firebase.google.com/project/ba11pit/settings/general) → Add app → **iOS**, bundle ID `com.makxyak.ballpit`.
2. Download `GoogleService-Info.plist` (skip Firebase's other setup steps).
3. `npm run google -- ~/Downloads/GoogleService-Info.plist`
4. Press **Run** in Xcode again.

## Release checklist

1. Raise `VERSION` near the top of `app.js` (the app and Xcode pick it up).
2. Test the website: `python3 -m http.server 8000`, then open http://localhost:8000.
3. `npm run ios` (rebuilds `www/` and copies it into the Xcode project)
4. `npm run check:sync` (must say the two match)
5. Deploy the website.
6. Press **Run** in Xcode.

Only edit the files in the main folder. `www/` and `ios/App/App/public/` are generated.

## Sign in with Apple (not set up)

It needs the paid Apple Developer Program (99 USD a year). A free Apple ID can't use the capability.
Apple also requires it (or an equivalent private sign-in) for App Store apps that offer Google sign-in.

1. Join at https://developer.apple.com/programs/ and pick that team in Xcode → target **App** → **Signing & Capabilities**.
2. Same screen: **+ Capability** → **Sign in with Apple**.
3. At https://developer.apple.com/account/resources open **Identifiers** → `com.makxyak.ballpit` and check that **Sign in with Apple** is on.
4. **Identifiers → + → Services IDs**: create `com.makxyak.ballpit.web`, turn on Sign in with Apple, **Configure**: domain `ba11pit.firebaseapp.com`, return URL `https://ba11pit.firebaseapp.com/__/auth/handler`.
5. **Keys → +**: turn on Sign in with Apple, download the `.p8` file (only possible once) and note its Key ID and your Team ID.
6. Firebase console → Authentication → Sign-in method → **Apple** → Enable, then enter the Services ID, Team ID, Key ID and the key.
7. In `capacitor.config.json` add `"apple.com"` to `providers`.
8. Code still to write in `sync.js`: an Apple button (`signInWithApple()` in the app, `OAuthProvider('apple.com')` with a popup on the web), the same choice when confirming a deletion, and `revokeAccessToken` when the account is deleted, which Apple requires.

An Apple login is a separate account from a Google one unless both use the same email, and "Hide My Email" makes a different one.

## Good to know

- **Daily reminder:** tap the settings icon at the top right, then **reminder off**. If you refuse the permission, turn it back on in Settings → Notifications → ballpit.
- **Free Apple ID:** the app stops opening after 7 days. Press **Run** again; your data stays.
- **Deleting the app deletes its data** unless you're signed in.
