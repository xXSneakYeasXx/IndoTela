// Writes dist/latest.json next to the built .exe. Upload both to the GitHub release:
// the app's auto-updater reads latest.json to find and verify the new version.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const pkg = require('../package.json');
const dist = path.join(__dirname, '..', 'dist');
const describe = (name) => {
  const data = fs.readFileSync(path.join(dist, name));
  return { sha256: crypto.createHash('sha256').update(data).digest('hex'), size: data.length };
};
// top level = portable .exe (what versions up to 1.6 read)
const info = { version: pkg.version, ...describe(pkg.build.portable.artifactName), installer: describe(pkg.build.nsis.artifactName) };
fs.writeFileSync(path.join(dist, 'latest.json'), JSON.stringify(info, null, 2) + '\n');
console.log('latest.json:', info);
