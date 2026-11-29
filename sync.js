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
  const { getFirestore, doc, setDoc, onSnapshot, runTransaction, serverTimestamp } = fsMod;

  const app = initializeApp(config);
  const auth = getAuth(app);
  const db = getFirestore(app);

  let user = null;
  let unsub = null;
  let ready = false;      // no writes until this device has merged with the cloud once
  let timer = 0;
  let running = null;
  let again = false;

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
    });
  }

  api.onChange(syncSoon);
  addEventListener('pagehide', () => { if (timer && ready) sync(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ready) syncSoon(); });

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
    ready = false;
    user = u;
    if (!u) return render();
    render('syncing…');
    try {
      await sync();
      ready = true;
      listen();
    } catch (e) {
      console.error('Ballpit sync failed', e);
      alert(`Could not sync with your account (${e.code || e.message}). Check the Firestore setup and rules.`);
    }
    render();
  });

  render();
}
