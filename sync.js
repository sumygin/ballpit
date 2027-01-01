// Google sign-in + cloud sync through Firebase (Auth + Firestore).
//
// Each user has one document at users/{uid} holding the whole ballpit as JSON.
// Syncing never overwrites: every write runs in a transaction that reads the cloud copy,
// MERGES it with this device's copy (see mergeData in app.js) and writes the result.
// A device that was offline for weeks can only add what it knows; it can't erase history.
// Before changing the cloud copy, a once-a-day backup of it is kept in users/{uid}/backups/{date}.

import config from './firebase-config.js';

const FB = 'https://www.gstatic.com/firebasejs/13.5.1'; // keep the same as in package.json (npm run check:sync checks);
const BACKUP_DAY = 'ballpit.lastCloudBackup';
const SYNCED = 'ballpit.synced';     // uid this device has synced with: if its cloud copy vanishes, the account was deleted
const AWAY = 'ballpit.away';         // balls set aside while signed out (see app.js)
const DELETING = 'ballpit.deleting'; // uid whose deletion has started, so an interrupted one can only be finished

import { startFriends } from './friends.js';

const cap = window.Capacitor;
const native = !!(cap && cap.isNativePlatform && cap.isNativePlatform()); // the iOS app
const api = window.ballpit;
const btn = document.getElementById('account');

if (native && !window.ballpitGoogle) {
  console.info('ballpit: cloud sync is off. See IOS.md to add GoogleService-Info.plist.');
} else if (!config.apiKey || !api) {
  console.info('ballpit: cloud sync is off. Fill in firebase-config.js to enable Google sign-in.');
} else {
  start().catch((e) => console.error('ballpit sync failed to start', e));
}

async function start() {
  const [{ initializeApp }, authMod, fsMod] = window.ballpitFirebase || await Promise.all([ // bundled in the iOS app
    import(`${FB}/firebase-app.js`),
    import(`${FB}/firebase-auth.js`),
    import(`${FB}/firebase-firestore.js`),
  ]);
  const { getAuth, GoogleAuthProvider, signInWithPopup, signInWithCredential, initializeAuth, indexedDBLocalPersistence, signOut, onAuthStateChanged, reauthenticateWithPopup, reauthenticateWithCredential, deleteUser } = authMod;
  const { getFirestore, doc, setDoc, deleteDoc, collection, getDocsFromServer, onSnapshot, runTransaction, serverTimestamp } = fsMod;

  const app = initializeApp(config);
  // getAuth() hangs inside the iOS web view, so persistence is set explicitly there
  const auth = native ? initializeAuth(app, { persistence: indexedDBLocalPersistence }) : getAuth(app);
  const google = native ? cap.Plugins.FirebaseAuthentication : null;

  // popups don't work in the app: sign in with the native Google sheet, then hand the token to Firebase
  async function nativeCredential() {
    const { credential } = await google.signInWithGoogle();
    return GoogleAuthProvider.credential(credential.idToken, credential.accessToken);
  }
  async function signIn() {
    if (!native) return signInWithPopup(auth, new GoogleAuthProvider());
    return signInWithCredential(auth, await nativeCredential());
  }
  const cancelled = (e) => e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request' || /cancel/i.test(e.message);
  const db = getFirestore(app);

  let user = null;
  let unsub = null;
  let ready = false;      // no writes until this device has merged with the cloud once
  let timer = 0;
  let running = null;
  let again = false;
  let social = null;      // friends menu, while signed in
  let stopped = false;    // the account is being deleted or is gone: nothing may be written any more
  let backingUp = null;

  const ref = () => doc(db, 'users', user.uid);
  const parse = (snap) => (snap.exists() ? JSON.parse(snap.data().data) : null);
  const today = () => new Date().toISOString().slice(0, 10);

  function render(label) {
    btn.hidden = false;
    // on phones the account button lives in settings, so being signed out is also said on the main screen
    document.getElementById('away').hidden = !!user || !localStorage.getItem(AWAY);
    if (label) { btn.textContent = label; return; }
    if (user) {
      const first = (user.displayName || user.email || 'you').split(' ')[0];
      btn.textContent = localStorage.getItem(DELETING) === user.uid ? 'finish deleting account' : first;
      btn.title = `Synced with ${user.email}`;
    } else {
      const away = localStorage.getItem(AWAY);
      btn.textContent = away ? 'signed out: sign in to see your balls' : 'sign in with Google';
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
      console.warn('ballpit: cloud backup skipped (update the Firestore rules to allow users/{uid}/backups).', e.code || e);
    }
  }

  // the cloud copy this device used to sync with no longer exists: the account was deleted elsewhere.
  // Uploading now would bring the deleted data back, so stop, sign out and keep the local copy.
  const GONE = new Error('account deleted');
  function halt() {
    stopped = true;
    ready = false;
    clearTimeout(timer);
    if (unsub) { unsub(); unsub = null; }
    social?.stop();
    social = null;
  }
  async function gone() {
    if (stopped) return;
    halt();
    if (localStorage.getItem(DELETING)) return; // another tab of this browser is deleting it right now
    localStorage.removeItem(SYNCED);
    await signOut(auth);
    alert('This account was deleted on another device. Your habits are still saved on this one.');
  }

  async function syncOnce() {
    let before = null;
    const merged = await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref());
      const remote = parse(snap);
      if (stopped || (!remote && localStorage.getItem(SYNCED) === user?.uid)) throw GONE;
      before = remote;
      const result = api.merge(api.getData(), remote);
      if (!remote || !api.same(result, remote)) {
        tx.set(ref(), { data: JSON.stringify(result), updatedAt: Date.now(), savedAt: serverTimestamp() });
      }
      return result;
    });
    if (stopped) return;
    localStorage.setItem(SYNCED, user.uid);
    if (before && !api.same(merged, before)) backingUp = backup(before);
    applyLocally(merged);
    social?.publish();
  }

  // one sync at a time; changes made during a sync trigger one more pass
  async function sync() {
    if (!user || stopped) return;
    if (running) { again = true; return running; }
    running = (async () => {
      try {
        do { again = false; await syncOnce(); } while (again);
      } catch (e) {
        if (e !== GONE) throw e;
        gone();
      } finally { running = null; }
    })();
    return running;
  }

  function syncSoon() {
    if (!user || !ready) return;
    clearTimeout(timer);
    timer = setTimeout(() => sync().catch((e) => console.error('ballpit sync failed', e)), 1200);
  }

  function listen() {
    unsub = onSnapshot(ref(), (snap) => {
      if (snap.metadata.hasPendingWrites) return;
      const remote = parse(snap);
      if (!remote) { if (!snap.metadata.fromCache) gone(); return; }
      const now = api.getData();
      const merged = api.merge(now, remote);
      if (!api.same(merged, now)) api.replace(merged);   // another device added something
      if (!api.same(merged, remote)) syncSoon();         // we have something the cloud lacks
      social?.publish();
    });
  }

  document.getElementById('away').addEventListener('click', () => btn.click());
  api.onChange(syncSoon);
  addEventListener('pagehide', () => { if (timer && ready) sync(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ready) syncSoon(); });

  /* ---------- account window: sign out, delete account ---------- */

  const $ = (q) => document.querySelector(q);
  const box = $('#acct'), say = $('#acctMsg'), yes = $('#acctYes'), no = $('#acctNo');
  const closeBox = () => { if (yes.disabled) return; box.classList.remove('open', 'invite'); box.hidden = true; };

  // one window, a few steps: each sets the text and what the two buttons do
  function step(text, noText, onNo, yesText, onYes) {
    say.textContent = text;
    no.textContent = noText; no.onclick = onNo; no.disabled = false;
    yes.textContent = yesText; yes.onclick = onYes; yes.disabled = false;
  }
  function openBox() {
    if (localStorage.getItem(DELETING) === user.uid) askDelete();
    else {
      step(`Synced with ${user.email}`, 'sign out', async () => {
        closeBox();
        await leave();
      }, 'delete account', askDelete);
    }
    box.hidden = false;
    requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add('open')));
  }
  // after the first-visit tutorial, once: ask a signed-out newcomer to sign in
  let invited = false;
  function invite() {
    if (invited) return;
    invited = true;
    api.firstRun?.then(() => {
      if (user) return;
      step('Sign in with Google to keep your balls on every device.', 'not now', closeBox, 'sign in', () => { closeBox(); btn.click(); });
      box.classList.add('invite');
      box.hidden = false;
      requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add('open')));
    });
  }
  // signing out on purpose: delete this device's copy only once the cloud surely has all of it
  async function leave() {
    let saved = false;
    if (ready) {
      try { await sync(); saved = !stopped; } catch (e) { console.warn('ballpit: not synced before sign-out', e); }
    }
    const synced = localStorage.getItem(SYNCED);
    if (saved) localStorage.removeItem(SYNCED); // so the sign-out below has nothing to set aside
    try {
      if (native) await google.signOut();
      await signOut(auth);
    } catch (e) {
      if (saved && synced) localStorage.setItem(SYNCED, synced);
      return alert(`Could not sign out: ${e.code || e.message}`);
    }
    if (saved) { api.forget(); render(); }
  }
  function askDelete() {
    step('Delete your account for good? This removes your synced habits, every daily backup, your friends list and your sign-in. It cannot be undone. Google will ask you to confirm it is you.',
      'cancel', closeBox, 'delete for good', deleteAccount);
  }

  async function deleteAccount() {
    const u = user;
    yes.disabled = no.disabled = true;
    let started = localStorage.getItem(DELETING) === u.uid;
    try {
      // a fresh sign-in comes first: without it Firebase would refuse the last step, after the data is gone
      say.textContent = 'Waiting for Google…';
      if (native) await reauthenticateWithCredential(u, await nativeCredential());
      else await reauthenticateWithPopup(u, new GoogleAuthProvider());

      say.textContent = 'Deleting…';
      halt();
      await running?.catch(() => {});
      await backingUp;
      localStorage.setItem(DELETING, u.uid);
      // the main copy goes first, which tells every other open device to stop
      await deleteDoc(doc(db, 'users', u.uid));
      started = true;
      const old = await getDocsFromServer(collection(db, 'users', u.uid, 'backups'));
      await Promise.all(old.docs.map((d) => deleteDoc(d.ref)));
      if (u.email) {
        await deleteDoc(doc(db, 'friends', u.email.toLowerCase()));
        await deleteDoc(doc(db, 'shared', u.email.toLowerCase()));
      }
      await deleteUser(u);
      for (const k of [DELETING, SYNCED, BACKUP_DAY]) localStorage.removeItem(k);
      if (native) await google.signOut().catch(() => {});
    } catch (e) {
      console.error('ballpit: delete account', e);
      const why = cancelled(e) ? 'You did not confirm with Google.' : `Something went wrong (${e.code || e.message}).`;
      if (started) {
        step(`${why} Your account is only partly deleted. Try again to finish.`, 'later', closeBox, 'try again', deleteAccount);
        render();
      } else {
        localStorage.removeItem(DELETING);
        step(`${why} Nothing was deleted.`, 'close', closeBox, 'try again', deleteAccount);
        if (stopped) { stopped = false; connect(); }
      }
      return;
    }
    step('Your account is deleted. Do you also want to erase the habits saved on this device?', 'keep them', closeBox, 'erase them', () => api.erase());
  }

  $('#acctClose').addEventListener('click', closeBox);
  box.addEventListener('pointerdown', (e) => { if (e.target === box) closeBox(); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') closeBox(); });

  btn.addEventListener('click', async () => {
    if (user) return openBox();
    try {
      await signIn();
    } catch (e) {
      if (!cancelled(e)) {
        console.error(e);
        alert(`Sign-in failed: ${e.code || e.message}`);
      }
    }
  });

  // first merge with the cloud; only after it succeeds may this device write
  let connecting = false;
  async function connect() {
    if (!user || ready || connecting || stopped) return;
    if (localStorage.getItem(DELETING) === user.uid) return render(); // finish that first, never upload
    connecting = true;
    render('syncing…');
    try {
      await sync();
      if (stopped || !user) return;
      ready = true;
      listen();
      social = startFriends({ db, fs: fsMod, user, api });
    } catch (e) {
      console.error('ballpit sync failed', e);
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
    stopped = false;
    const synced = localStorage.getItem(SYNCED);
    if (!u) {
      // signed out without asking (or before the cloud had everything): hide, don't delete.
      // Once only, so habits added while signed out stay on screen.
      if (synced && !localStorage.getItem(AWAY)) api.stash();
      render();
      return invite();
    }
    if (!synced || synced === u.uid) api.unstash(); // never into someone else's account
    await connect();
  });

  render();
}
