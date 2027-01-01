// How many people use ballpit each week: one number per week in Firestore, weekly/{Monday}.n
// A device adds 1 the first time it is used in a week, if it has at least one habit.
// No ID, name or habit is sent, and nothing can be read back except in the Firebase console.
// It counts devices, not people. The Firestore rule it needs is in SETUP.md.

import config from './firebase-config.js';

const WEEK = 'ballpit.counted'; // the last week this device was counted in
const OFF = 'ballpit.countOff';
const btn = document.getElementById('countBtn');
const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && location.protocol.startsWith('http');
const off = () => localStorage.getItem(OFF) === '1' || navigator.globalPrivacyControl === true;

function thisWeek() {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // back to Monday, UTC so everyone shares one week
  return d.toISOString().slice(0, 10);
}

async function count() {
  if (local || off() || document.hidden || !config.projectId) return;
  const week = thisWeek(), before = localStorage.getItem(WEEK);
  if (before === week || !window.ballpit.getData().habits.length) return;
  localStorage.setItem(WEEK, week); // first, so that two calls can't both send
  const docs = `projects/${config.projectId}/databases/(default)/documents`;
  try {
    const res = await fetch(`https://firestore.googleapis.com/v1/${docs}:commit?key=${config.apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ writes: [{ transform: { document: `${docs}/weekly/${week}`, fieldTransforms: [{ fieldPath: 'n', increment: { integerValue: '1' } }] } }] }),
      keepalive: true,
    });
    if (!res.ok) throw new Error(res.status);
  } catch (e) {
    localStorage.setItem(WEEK, before || ''); // not counted: try again next time
  }
}

const draw = () => { btn.textContent = off() ? 'counting off' : 'counting on'; };
btn.addEventListener('click', () => {
  localStorage.setItem(OFF, localStorage.getItem(OFF) === '1' ? '0' : '1');
  draw();
  count();
});
draw();

window.ballpit.onChange(count);
document.addEventListener('visibilitychange', count);
count();
