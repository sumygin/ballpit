# Google sign-in & cloud sync setup

ballpit uses Firebase (Google sign-in + a Firestore database) so your habits sync across devices.
Until `firebase-config.js` is filled in, the site works as before and saves only in the browser.

## 1. Create a Firebase project
1. Go to https://console.firebase.google.com and click **Create a project** (any name, e.g. `ballpit`). Google Analytics is not needed.

## 2. Register the web app and copy its config
1. On the project page, click the **</>** (Web) icon to add a web app. Give it a nickname and skip Firebase Hosting for now.
2. Firebase shows a `firebaseConfig` object. Copy `apiKey`, `authDomain`, `projectId` and `appId` into `firebase-config.js`.
   (You can find it again later under ⚙ **Project settings → General → Your apps**.)

## 3. Turn on Google sign-in
1. **Build → Authentication → Get started**.
2. **Sign-in method → Google → Enable**, pick a support email, **Save**.
3. **Settings → Authorized domains**: `localhost` is already there. Add the domain you deploy to later (e.g. `yourname.github.io`).

## 4. Create the database and lock it down
1. **Build → Firestore Database → Create database**. Pick a location near you and choose **production mode**.
2. Open the **Rules** tab, replace everything with the rules below, then click **Publish**:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{uid} {
      allow read, write: if request.auth != null && request.auth.uid == uid;
    }
    // weekly user count (count.js): anyone may add exactly 1, nobody may read it from the app
    match /weekly/{week} {
      allow create: if week.matches('^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
                    && request.resource.data.keys().hasOnly(['n']) && request.resource.data.n == 1;
      allow update: if request.resource.data.keys().hasOnly(['n'])
                    && request.resource.data.n == resource.data.n + 1;
    }
    match /users/{uid}/backups/{day} {
      allow read, write: if request.auth != null && request.auth.uid == uid;
    }

    // friends: your list is private; your ball counts are readable by the people on it
    match /friends/{email} {
      allow read, write: if request.auth != null && request.auth.token.email_verified
                         && request.auth.token.email.lower() == email;
    }
    match /shared/{email} {
      allow write: if request.auth != null && request.auth.token.email_verified
                   && request.auth.token.email.lower() == email;
      allow read: if request.auth != null && request.auth.token.email_verified
                  && (request.auth.token.email.lower() == email
                      || request.auth.token.email.lower()
                         in get(/databases/$(database)/documents/friends/$(email)).data.list);
    }
  }
}
```

These rules let each signed-in person read and write only their own documents. The one exception: people on your friends list can read your name and ball counts.

To see how many used ballpit in a week: **Firestore Database → Data → weekly**, then open the week (named by its Monday). It counts devices, not people, and anyone determined could add to it, so read it as a good estimate.

## 5. Run it over http (not file://)
Google sign-in doesn't work when you open `index.html` straight from disk. Serve the folder instead:

```bash
cd ~/Documents/projects/ballpit && python3 -m http.server 8000
```

Then open http://localhost:8000 and click **sign in with Google** at the bottom of the sidebar.

## 6. (Optional) Put it online
Any static host works, for example:
- **GitHub Pages:** push the folder to a repo, then turn on Pages in the repo settings.
- **Firebase Hosting:** `npm i -g firebase-tools`, `firebase login`, `firebase init hosting` (public directory: `.`), `firebase deploy`.

Add the resulting domain under **Authentication → Settings → Authorized domains**.

## How syncing behaves
- Your habits and history are stored as one document at `users/{your uid}`. Where the balls lie is kept per device.
- Syncing **merges**, it never overwrites. Days ticked on any device are kept. A day is only cleared if someone un-ticked it after it was ticked elsewhere, and a deleted habit stays deleted.
- A device that's been offline for weeks can only add what it knows. It can't erase history it never saw.
- Every write runs in a Firestore transaction, so two devices saving at once can't clobber each other.
- Once a day, before the cloud copy changes, the old version is saved to `users/{uid}/backups/YYYY-MM-DD`. You can see them under Firestore → Data.
- Each browser also keeps its previous copy in localStorage under `ballpit.v1.backup` before applying synced data.
- Signing out keeps a local copy in that browser.
- **Delete account** (tap your name) removes your document, all backups, your friends list and shared counts, and the sign-in. Other open devices stop syncing and keep their local copy.
