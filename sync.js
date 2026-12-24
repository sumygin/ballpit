// Google sign-in + cloud sync through Firebase (Auth + Firestore).
//
// Each user has one document at users/{uid} holding the whole ballpit as JSON.
// Syncing never overwrites: every write runs in a transaction that reads the cloud copy,
// MERGES it with this device's copy (see mergeData in app.js) and writes the result.
// A device that was offline for weeks can only add what it knows; it can't erase history.
// Before changing the cloud copy, a once-a-day backup of it is kept in users/{uid}/backups/{date}.

import config from './firebase-config.js';

const FB = 'https://www.gstatic.com/firebasejs/10.12.2';
const BACKUP_DAY = 'ballpit.lastCloudBackup';

import { startFriends } from './friends.js';

const cap = window.Capacitor;
const native = !!(cap && cap.isNativePlatform && cap.isNativePlatform()); // the iOS app
const api = window.ballpit;
const btn = document.getElementById('account');

if (native && !window.ballpitGoogle) {
  console.info('Ballpit: cloud sync is off. See IOS.md to add GoogleService-Info.plist.');
} else if (!config.apiKey || !api) {
  console.info('Ballpit: cloud sync is off. Fill in firebase-config.js to enable Google sign-in.');
} else {
  start().catch((e) => console.error('Ballpit sync failed to start', e));
}

async function start() {
  const [{ initializeApp }, authMod, fsMod] = window.ballpitFirebase || await Promise.all([ // bundled in the iOS app
    import(`${FB}/firebase-app.js`),
    import(`${FB}/firebase-auth.js`),
    import(`${FB}/firebase-firestore.js`),
  ]);
  const { getAuth, GoogleAuthProvider, signInWithPopup, signInWithCredential, initializeAuth, indexedDBLocalPersistence, signOut, onAuthStateChanged } = authMod;
  const { getFirestore, doc, setDoc, onSnapshot, runTransaction, serverTimestamp } = fsMod;

  const app = initializeApp(config);
  // getAuth() hangs inside the iOS web view, so persistence is set explicitly there
  const auth = native ? initializeAuth(app, { persistence: indexedDBLocalPersistence }) : getAuth(app);
  const google = native ? cap.Plugins.FirebaseAuthentication : null;

  // popups don't work in the app: sign in with the native Google sheet, then hand the token to Firebase
  async function signIn() {
    if (!native) return signInWithPopup(auth, new GoogleAuthProvider());
    const { credential } = await google.signInWithGoogle();
    return signInWithCredential(auth, GoogleAuthProvider.credential(credential.idToken, credential.accessToken));
  }
  const db = getFirestore(app);

  let user = null;
  let unsub = null;
  let ready = false;      // no writes until this device has merged with the cloud once
  let timer = 0;
  let running = null;
  let again = false;
  let social = null;      // friends menu, while signed in

  const ref = () => doc(db, 'users', user.uid);
  const parse = (snap) => (snap.exists() ? JSON.parse(snap.data().data) : null);
  const today = () => new Date().toISOString().slice(0, 10);

  function render(label) {
    btn.hidden = false;
    if (label) { btn.textContent = label; return; }
    if (user) {
      const first = (user.displayName || user.email || 'you').split(' ')[0];
      btn.textContent = `${first} · sign out`;
      btn.title = `Synced with ${user.email}`;
    } else {
      btn.textContent = 'sign in with Google';
      btn.title = 'Sync your habits across devices';
    }
  }

  // bring this device in line with the merged result, without dropping taps made meanwhile
  function applyLocally(merged) {
    const now = api.getData();
    const next = api.merge(now, merged);
    if (!api.same(next, now)) api.replace(next);
  }

  async function backup(remote) {
    if (!remote || localStorage.getItem(BACKUP_DAY) === today()) return;
    try {
      await setDoc(doc(db, 'users', user.uid, 'backups', today()), {
        data: JSON.stringify(remote), savedAt: serverTimestamp(),
      });
      localStorage.setItem(BACKUP_DAY, today());
    } catch (e) {
      console.warn('Ballpit: cloud backup skipped (update the Firestore rules to allow users/{uid}/backups).', e.code || e);
    }
  }

  async function syncOnce() {
    let before = null;
    const merged = await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref());
      const remote = parse(snap);
      before = remote;
      const result = api.merge(api.getData(), remote);
      if (!remote || !api.same(result, remote)) {
        tx.set(ref(), { data: JSON.stringify(result), updatedAt: Date.now(), savedAt: serverTimestamp() });
      }
      return result;
    });
    if (before && !api.same(merged, before)) backup(before);
    applyLocally(merged);
    social?.publish();
  }

  // one sync at a time; changes made during a sync trigger one more pass
  async function sync() {
    if (!user) return;
    if (running) { again = true; return running; }
    running = (async () => {
      try {
        do { again = false; await syncOnce(); } while (again);
      } finally { running = null; }
    })();
    return running;
  }

  function syncSoon() {
    if (!user || !ready) return;
    clearTimeout(timer);
    timer = setTimeout(() => sync().catch((e) => console.error('Ballpit sync failed', e)), 1200);
  }

  function listen() {
    unsub = onSnapshot(ref(), (snap) => {
      if (snap.metadata.hasPendingWrites) return;
      const remote = parse(snap);
      if (!remote) return;
      const now = api.getData();
      const merged = api.merge(now, remote);
      if (!api.same(merged, now)) api.replace(merged);   // another device added something
      if (!api.same(merged, remote)) syncSoon();         // we have something the cloud lacks
      social?.publish();
    });
  }

  api.onChange(syncSoon);
  addEventListener('pagehide', () => { if (timer && ready) sync(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ready) syncSoon(); });

  btn.addEventListener('click', async () => {
    try {
      if (user) {
        if (native) await google.signOut();
        await signOut(auth);
      } else await signIn();
    } catch (e) {
      if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request' && !/cancel/i.test(e.message)) {
        console.error(e);
        alert(`Sign-in failed: ${e.code || e.message}`);
      }
    }
  });

  // first merge with the cloud; only after it succeeds may this device write
  let connecting = false;
  async function connect() {
    if (!user || ready || connecting) return;
    connecting = true;
    render('syncing…');
    try {
      await sync();
      ready = true;
      listen();
      social = startFriends({ db, fs: fsMod, user, api });
    } catch (e) {
      console.error('Ballpit sync failed', e);
      const offline = !navigator.onLine || e.code === 'unavailable';  // retried when back online
      if (!offline) alert(`Could not sync with your account (${e.code || e.message}). Check the Firestore setup and rules.`);
    } finally {
      connecting = false;
    }
    render();
  }

  addEventListener('online', connect);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) connect(); });

  onAuthStateChanged(auth, async (u) => {
    if (unsub) { unsub(); unsub = null; }
    social?.stop();
    social = null;
    ready = false;
    user = u;
    if (!u) return render();
    await connect();
  });

  render();
}
