// Writes dist/latest.json next to the built .exe. Upload both to the GitHub release:
// the app's auto-updater reads latest.json to find and verify the new version.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const pkg = require('../package.json');
const exe = path.join(__dirname, '..', 'dist', pkg.build.portable.artifactName);
const data = fs.readFileSync(exe);
const info = {
  version: pkg.version,
  sha256: crypto.createHash('sha256').update(data).digest('hex'),
  size: data.length,
};
fs.writeFileSync(path.join(path.dirname(exe), 'latest.json'), JSON.stringify(info, null, 2) + '\n');
console.log('latest.json:', info);
