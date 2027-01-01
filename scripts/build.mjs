// Copies the web app into www/ for the iOS wrapper. The website itself needs no build.
// The only difference in the app: Firebase is bundled (works offline) instead of loaded from the CDN.
import { rmSync, mkdirSync, cpSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { build } from 'esbuild';

process.chdir(new URL('..', import.meta.url).pathname);
// app.js holds the one version number; copy it to where npm and Xcode want it
const version = readFileSync('app.js', 'utf8').match(/const VERSION = '([\d.]+)'/)[1];
for (const [file, from, to] of [
  ['package.json', /"version": "[\d.]+"/, `"version": "${version}"`],
  ['ios/App/App.xcodeproj/project.pbxproj', /MARKETING_VERSION = [\d.]+;/g, `MARKETING_VERSION = ${version};`],
]) {
  const text = readFileSync(file, 'utf8');
  if (text.replace(from, to) !== text) writeFileSync(file, text.replace(from, to));
}

rmSync('www', { recursive: true, force: true });
mkdirSync('www');
for (const f of ['style.css', 'themes.css', 'themes.js', 'app.js', 'sync.js', 'friends.js', 'count.js', 'privacy.html', 'firebase-config.js', 'ballpit_icon.png', 'fonts']) cpSync(f, `www/${f}`, { recursive: true });

const google = existsSync('ios/App/App/GoogleService-Info.plist');
await build({
  stdin: {
    contents: `import * as app from 'firebase/app';
import * as auth from 'firebase/auth';
import * as store from 'firebase/firestore';
window.ballpitFirebase = [app, auth, store];
window.ballpitGoogle = ${google};`,
    resolveDir: '.',
  },
  bundle: true, minify: true, format: 'iife', target: 'safari16', outfile: 'www/vendor.js',
});

const tag = '<script src="app.js"></script>';
const html = readFileSync('index.html', 'utf8');
if (!html.includes(tag)) throw new Error(`index.html no longer contains ${tag}`);
writeFileSync('www/index.html', html.replace(tag, `<script src="vendor.js"></script>\n  ${tag}`));
