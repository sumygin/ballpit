// Google sign-in + cloud sync through Firebase (Auth + Firestore).
// Each user has one document at users/{uid} holding the whole ballpit as JSON.
// Conflicts are resolved by "newest change wins" using updatedAt.

import config from './firebase-config.js';

const FB = 'https://www.gstatic.com/firebasejs/10.12.2';
const SYNCED_UID = 'ballpit.syncedUid'; // which account this browser's data last synced with

const api = window.ballpit;
const btn = document.getElementById('account');

if (!config.apiKey || !api) {
  console.info('Ballpit: cloud sync is off. Fill in firebase-config.js to enable Google sign-in.');
} else {
  start().catch((e) => console.error('Ballpit sync failed to start', e));
}

async function start() {
  const [{ initializeApp }, authMod, fsMod] = await Promise.all([
    import(`${FB}/firebase-app.js`),
    import(`${FB}/firebase-auth.js`),
    import(`${FB}/firebase-firestore.js`),
  ]);
  const { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged } = authMod;
  const { getFirestore, doc, getDoc, setDoc, onSnapshot, serverTimestamp } = fsMod;

  const app = initializeApp(config);
  const auth = getAuth(app);
  const db = getFirestore(app);

  let user = null;
  let unsub = null;
  let pushTimer = 0;
  let lastPushed = 0;

  const ref = () => doc(db, 'users', user.uid);

  function render(busy) {
    btn.hidden = false;
    if (busy) { btn.textContent = 'syncing…'; return; }
    if (user) {
      const first = (user.displayName || user.email || 'you').split(' ')[0];
      btn.textContent = `${first} · sign out`;
      btn.title = `Synced with ${user.email}`;
    } else {
      btn.textContent = 'sign in with Google';
      btn.title = 'Sync your habits across devices';
    }
  }

  async function push() {
    if (!user) return;
    const data = api.getData();
    lastPushed = data.updatedAt || Date.now();
    await setDoc(ref(), { data: JSON.stringify(data), updatedAt: lastPushed, savedAt: serverTimestamp() });
    localStorage.setItem(SYNCED_UID, user.uid);
  }

  function pushSoon() {
    if (!user) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => push().catch((e) => console.error('Ballpit sync push failed', e)), 1200);
  }

  // first contact after signing in: decide whose data wins
  async function reconcile() {
    const snap = await getDoc(ref());
    const local = api.getData();
    if (!snap.exists()) return push();

    const remote = JSON.parse(snap.data().data);
    const localHas = local.habits.length > 0;
    const remoteHas = remote.habits && remote.habits.length > 0;
    const sameAccount = localStorage.getItem(SYNCED_UID) === user.uid;

    if (!localHas) { api.replace(remote); localStorage.setItem(SYNCED_UID, user.uid); return; }
    if (!remoteHas) return push();

    if (!sameAccount) {
      // a device that has never synced with this account, and both sides have habits
      const useCloud = confirm(
        `Your account already has ${remote.habits.length} habit(s); this browser has ${local.habits.length}.\n\n` +
        'OK = use the habits from your account\nCancel = replace your account with this browser\'s habits'
      );
      if (useCloud) { api.replace(remote); localStorage.setItem(SYNCED_UID, user.uid); }
      else await push();
      return;
    }

    if ((remote.updatedAt || 0) > (local.updatedAt || 0)) api.replace(remote);
    else if ((local.updatedAt || 0) > (remote.updatedAt || 0)) await push();
  }

  function listen() {
    unsub = onSnapshot(ref(), (snap) => {
      if (!snap.exists() || snap.metadata.hasPendingWrites) return;
      const remote = JSON.parse(snap.data().data);
      if ((remote.updatedAt || 0) > (api.getData().updatedAt || 0) && remote.updatedAt !== lastPushed) {
        api.replace(remote); // a change made on another device
      }
    });
  }

  api.onChange(pushSoon);
  addEventListener('pagehide', () => { if (pushTimer) push(); });

  btn.addEventListener('click', async () => {
    try {
      if (user) await signOut(auth);
      else await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (e) {
      if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
        console.error(e);
        alert(`Sign-in failed: ${e.code || e.message}`);
      }
    }
  });

  onAuthStateChanged(auth, async (u) => {
    if (unsub) { unsub(); unsub = null; }
    user = u;
    if (!u) return render();
    render(true);
    try {
      await reconcile();
      listen();
    } catch (e) {
      console.error('Ballpit sync failed', e);
      alert(`Could not sync with your account (${e.code || e.message}). Check the Firestore setup and rules.`);
    }
    render();
  });

  render();
}
