// Usage: npm run google -- ~/Downloads/GoogleService-Info.plist
// Adds the Firebase iOS config to the Xcode project so Google sign-in works in the app.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

if (!process.argv[2]) throw new Error('Pass the path to GoogleService-Info.plist');
const src = resolve(process.env.INIT_CWD || '.', process.argv[2]);
process.chdir(new URL('..', import.meta.url).pathname);

const read = (file, key) => execFileSync('plutil', ['-extract', key, 'raw', file], { encoding: 'utf8' }).trim();
const scheme = read(src, 'REVERSED_CLIENT_ID'); // missing = Google sign-in not enabled before download
const bundle = read(src, 'BUNDLE_ID');
const want = JSON.parse(readFileSync('capacitor.config.json', 'utf8')).appId;
if (bundle !== want) throw new Error(`That file is for "${bundle}", the app is "${want}".`);

copyFileSync(src, 'ios/App/App/GoogleService-Info.plist');

const info = 'ios/App/App/Info.plist';
const types = JSON.stringify([{ CFBundleURLSchemes: [scheme] }]);
execFileSync('plutil', ['-replace', 'CFBundleURLTypes', '-json', types, info]);

const proj = 'ios/App/App.xcodeproj/project.pbxproj';
let p = readFileSync(proj, 'utf8');
if (!p.includes('GoogleService-Info.plist')) {
  const file = 'BA11917000000000000000F1', ref = 'BA11917000000000000000B1';
  const add = (marker, line) => {
    if (!p.includes(marker)) throw new Error(`Unexpected project file, add the plist in Xcode by hand (${marker})`);
    p = p.replace(marker, () => `${marker}\n${line}`);
  };
  add('/* Begin PBXBuildFile section */', `\t\t${ref} /* GoogleService-Info.plist in Resources */ = {isa = PBXBuildFile; fileRef = ${file} /* GoogleService-Info.plist */; };`);
  add('/* Begin PBXFileReference section */', `\t\t${file} /* GoogleService-Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = "GoogleService-Info.plist"; sourceTree = "<group>"; };`);
  add('504EC3131FED79650016851F /* Info.plist */,', `\t\t\t\t${file} /* GoogleService-Info.plist */,`);
  add('504EC3121FED79650016851F /* LaunchScreen.storyboard in Resources */,', `\t\t\t\t${ref} /* GoogleService-Info.plist in Resources */,`);
  writeFileSync(proj, p);
}
execFileSync('npm', ['run', 'ios'], { stdio: 'inherit' });
console.log('Google sign-in added. Press Run in Xcode.');
