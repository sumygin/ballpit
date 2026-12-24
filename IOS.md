# Ballpit on iPhone

The app is the same web code wrapped with Capacitor. The Xcode project is in `ios/`.

## First install

1. **Free up disk space** (aim for 50 GB), then install **Xcode** from the Mac App Store. Open it once and install the iOS platform.
2. Run `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`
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

## Good to know

- **After changing the web code:** `npm run ios`, then **Run**.
- **Free Apple ID:** the app stops opening after 7 days. Press **Run** again; your data stays.
- **Deleting the app deletes its data** unless you're signed in (or used **export**).
- **Moving habits over without sign-in:** **export** on the computer, AirDrop the file, **import** on the phone.
