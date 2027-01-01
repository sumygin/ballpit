// Fails if the website and the iPhone app would not run the same code. Run after `npm run ios`.
import { readFileSync, existsSync, readdirSync } from 'node:fs';

process.chdir(new URL('..', import.meta.url).pathname);
const problems = [];
const COPIES = ['www', 'ios/App/App/public'];
const VENDOR = '  <script src="vendor.js"></script>\n'; // the one line only the app has

for (const dir of COPIES) {
  for (const f of ['app.js', 'style.css', 'themes.css', 'themes.js', 'sync.js', 'friends.js', 'count.js', 'privacy.html', 'firebase-config.js', 'ballpit_icon.png', 'index.html', ...readdirSync('fonts').map((f) => `fonts/${f}`)]) {
    const copy = `${dir}/${f}`;
    if (!existsSync(copy)) { problems.push(`${copy} is missing`); continue; }
    let there = readFileSync(copy);
    if (f === 'index.html') {
      const html = there.toString();
      if (html.split(VENDOR).length !== 2) problems.push(`${copy} should load vendor.js exactly once`);
      there = Buffer.from(html.replace(VENDOR, ''));
    }
    if (!there.equals(readFileSync(f))) problems.push(`${copy} differs from ${f}`);
  }
  if (!existsSync(`${dir}/vendor.js`)) problems.push(`${dir}/vendor.js is missing`);
}

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const web = readFileSync('sync.js', 'utf8').match(/firebasejs\/([\d.]+)/)?.[1];
const installed = JSON.parse(readFileSync('node_modules/firebase/package.json', 'utf8')).version;
if (pkg.dependencies.firebase !== web || installed !== web) {
  problems.push(`Firebase versions differ: sync.js ${web}, package.json ${pkg.dependencies.firebase}, installed ${installed}`);
}

const version = readFileSync('app.js', 'utf8').match(/const VERSION = '([\d.]+)'/)?.[1];
const xcode = readFileSync('ios/App/App.xcodeproj/project.pbxproj', 'utf8').match(/MARKETING_VERSION = [\d.]+/g).map((m) => m.split('= ')[1]);
if (pkg.version !== version || xcode.some((v) => v !== version)) {
  problems.push(`App versions differ: app.js ${version}, package.json ${pkg.version}, Xcode ${xcode.join(', ')}`);
}

if (problems.length) {
  console.error(`Web and iPhone are out of step:\n- ${problems.join('\n- ')}\nRun: npm run ios`);
  process.exit(1);
}
console.log(`Web and iPhone match (v${version}, Firebase ${web}).`);
