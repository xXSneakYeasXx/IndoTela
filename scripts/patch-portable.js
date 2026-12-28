// Adjusts electron-builder's portable template before building (runs from "npm run dist").
//
// The portable .exe unpacks itself into %TEMP% and runs from there. By default that folder changes with
// every build, so Windows Firewall sees each version as a new program and asks for permission again.
// Here the folder depends only on the .exe's file name: it survives updates, and the updater's helper
// (.IndoTela-update-X.exe) still gets a folder of its own. electron-builder's unpackDirName option can't
// do this because it escapes NSIS variables.
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'portable.nsi');
let s = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const MARK = '# IndoTela: fixed folder';

if (!s.includes(MARK)) {
  const replace = (from, to) => {
    if (s.split(from).length !== 2) throw new Error('portable.nsi mudou, revise scripts/patch-portable.js: ' + from);
    s = s.replace(from, () => to);
  };
  replace('    StrCpy $INSTDIR "$TEMP\\${UNPACK_DIR_NAME}"\n', `    ${MARK}
    StrCpy $INSTDIR "$TEMP\\\${UNPACK_DIR_NAME}-$EXEFILE-app"
    # the same .exe is already open: use a temporary folder instead of wiping the running copy
    Delete "$INSTDIR\\\${APP_EXECUTABLE_FILENAME}"
    \${if} \${FileExists} "$INSTDIR\\\${APP_EXECUTABLE_FILENAME}"
      InitPluginsDir
      StrCpy $INSTDIR "$PLUGINSDIR\\app"
    \${endIf}
`);
  // quoted, because the folder may contain spaces ("IndoTela-portable (1).exe")
  replace('ExecWait "$INSTDIR\\${APP_EXECUTABLE_FILENAME} $R0" $0', "ExecWait '\"$INSTDIR\\${APP_EXECUTABLE_FILENAME}\" $R0' $0");
  fs.writeFileSync(file, s);
}
console.log('portable.nsi: pasta fixa ok');
