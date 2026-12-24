// Friends: add someone by their Google email. Once you have both added each other,
// you can see each other's balls: alone, in one pit, or in a pit each.
//
//   friends/{your email}  { list: [emails] }             only you can read it
//   shared/{your email}   { name, balls: [n per habit], years: { 2026: [n per habit] } } readable by the people on your list
//
// Habit names and history are never shared.

const PREFS = 'ballpit.friends'; // this device's view and who is switched off

export function startFriends({ db, fs, user, api }) {
  const { doc, setDoc, onSnapshot } = fs;
  const $ = (s) => document.querySelector(s);
  const me = user.email.toLowerCase();
  const btn = $('#friendsBtn'), box = $('#fr'), listEl = $('#frList'), form = $('#frForm'), input = $('#frEmail');
  const events = new AbortController();
  const on = (el, type, fn) => el.addEventListener(type, fn, { signal: events.signal });

  let prefs = { view: 'mine', off: [] };
  try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem(PREFS)) }; } catch (e) { /* ignore */ }
  let list = [];
  const data = new Map();   // email -> their shared doc, or null while they haven't added you
  const unsubs = new Map();
  let published = '';
  let offList = () => {};

  const remember = () => { try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch (e) { /* ignore */ } };
  const failed = (e) => alert(`Friends: ${e.code || e.message}. Are the Firestore rules in SETUP.md published?`);

  const tidy = (counts) => (Array.isArray(counts) ? counts : []).slice(0, 40).map((n) => Math.max(0, n | 0));

  function show() {
    const chosen = list
      .map((id, i) => ({ id, slot: i + 1, ...data.get(id) }))
      .filter((f) => !prefs.off.includes(f.id) && Array.isArray(f.balls))
      .map((f) => ({ id: f.id, slot: f.slot, name: String(f.name || f.id), balls: tidy(f.balls), years: f.years && Object.fromEntries(Object.entries(f.years).map(([y, n]) => [y, tidy(n)])) }));
    api.pit(prefs.view, chosen);
    render();
  }

  function render() {
    if (box.hidden) return;
    for (const b of $('#frView').children) b.classList.toggle('on', b.dataset.v === prefs.view);
    listEl.textContent = '';
    list.forEach((id, i) => {
      const li = document.createElement('li');
      li.innerHTML = '<label><i></i><span></span><small></small><input type="checkbox"></label><button type="button" title="Remove friend">✕</button>';
      li.querySelector('i').style.background = api.shade(i + 1, 0);
      li.querySelector('span').textContent = data.get(id)?.name || id;
      li.querySelector('span').title = id;
      li.querySelector('small').textContent = data.get(id) ? '' : 'waiting';
      const tick = li.querySelector('input');
      tick.checked = !prefs.off.includes(id);
      tick.addEventListener('change', () => {
        prefs.off = tick.checked ? prefs.off.filter((x) => x !== id) : [...prefs.off, id];
        remember();
        show();
      });
      const rm = li.querySelector('button');
      rm.addEventListener('click', () => {
        if (rm.classList.contains('confirm')) return save(list.filter((x) => x !== id));
        rm.classList.add('confirm');
        rm.textContent = 'remove?';
      });
      listEl.appendChild(li);
    });
  }

  const save = (next) => setDoc(doc(db, 'friends', me), { list: next }).catch(failed);

  function watch(id) {
    unsubs.set(id, onSnapshot(doc(db, 'shared', id),
      (snap) => { data.set(id, snap.exists() ? snap.data() : null); show(); },
      // refused until they add you; a refused listener is dead, so it is retried later
      () => { unsubs.delete(id); data.set(id, null); show(); }));
  }

  function refresh() {
    for (const [id, off] of unsubs) if (!list.includes(id)) { off(); unsubs.delete(id); data.delete(id); }
    for (const id of list) if (!unsubs.has(id)) watch(id);
    show();
  }

  // your ball count per habit; nothing is published until you have a friend
  function publish() {
    if (!list.length) return;
    const years = api.counts();
    const next = {
      name: (user.displayName || me).split(' ')[0],
      balls: Object.values(years).reduce((sum, y) => y.map((n, i) => n + (sum[i] || 0)), []), // all years, for older versions
      years,
    };
    const json = JSON.stringify(next);
    if (json === published) return;
    published = json;
    setDoc(doc(db, 'shared', me), next).catch((e) => { published = ''; console.warn('Ballpit: could not share balls', e.code || e); });
  }

  const open = () => {
    box.hidden = false;
    refresh();
    requestAnimationFrame(() => requestAnimationFrame(() => box.classList.add('open')));
  };
  const close = () => { box.classList.remove('open'); box.hidden = true; };

  btn.hidden = false;
  on(btn, 'click', open);
  on($('#frClose'), 'click', close);
  on(box, 'pointerdown', (e) => { if (e.target === box) close(); });
  on(window, 'keydown', (e) => { if (e.key === 'Escape') close(); });
  on(document, 'visibilitychange', () => { if (!document.hidden) refresh(); });
  on($('#frView'), 'click', (e) => {
    const v = e.target.dataset.v;
    if (!v) return;
    prefs.view = v;
    remember();
    show();
  });
  on(form, 'submit', (e) => {
    e.preventDefault();
    const id = input.value.trim().toLowerCase();
    input.value = '';
    if (id && id !== me && !id.includes('/') && !list.includes(id)) save([...list, id]);
  });

  offList = onSnapshot(doc(db, 'friends', me), (snap) => {
    list = (snap.exists() && snap.data().list) || [];
    refresh();
    publish();
  }, (e) => console.warn('Ballpit: friends are off (publish the rules in SETUP.md)', e.code || e));

  return {
    publish,
    stop() {
      events.abort();
      offList();
      for (const off of unsubs.values()) off();
      close();
      btn.hidden = true;
      api.pit('mine', []);
    },
  };
}
