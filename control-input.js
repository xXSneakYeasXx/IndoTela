// Mouse and keyboard injection through Windows' SendInput. Only control.js uses this, and only while
// the person at this PC has allowed the friend to control it.
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');
const SendInput = user32.func('uint32_t __stdcall SendInput(uint32_t n, const void *inputs, int size)');
const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int index)');

// KeyboardEvent.code -> hardware scan code (0xE0xx = extended key). Scan codes follow the layout of
// this PC, so Ç and accents work as if typed here.
const SCAN = {
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07,
  Digit7: 0x08, Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b, Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e,
  Tab: 0x0f, KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16,
  KeyI: 0x17, KeyO: 0x18, KeyP: 0x19, BracketLeft: 0x1a, BracketRight: 0x1b, Enter: 0x1c,
  ControlLeft: 0x1d, KeyA: 0x1e, KeyS: 0x1f, KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23,
  KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26, Semicolon: 0x27, Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2a,
  Backslash: 0x2b, KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e, KeyV: 0x2f, KeyB: 0x30, KeyN: 0x31, KeyM: 0x32,
  Comma: 0x33, Period: 0x34, Slash: 0x35, ShiftRight: 0x36, NumpadMultiply: 0x37, AltLeft: 0x38,
  Space: 0x39, CapsLock: 0x3a, F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e, F5: 0x3f, F6: 0x40, F7: 0x41,
  F8: 0x42, F9: 0x43, F10: 0x44, ScrollLock: 0x46, Numpad7: 0x47, Numpad8: 0x48, Numpad9: 0x49,
  NumpadSubtract: 0x4a, Numpad4: 0x4b, Numpad5: 0x4c, Numpad6: 0x4d, NumpadAdd: 0x4e, Numpad1: 0x4f,
  Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53, IntlBackslash: 0x56, F11: 0x57,
  F12: 0x58, F13: 0x64, IntlRo: 0x73, NumpadComma: 0x7e,
  NumpadEnter: 0xe01c, ControlRight: 0xe01d, NumpadDivide: 0xe035, PrintScreen: 0xe037, AltRight: 0xe038,
  NumLock: 0xe045, Home: 0xe047, ArrowUp: 0xe048, PageUp: 0xe049, ArrowLeft: 0xe04b, ArrowRight: 0xe04d,
  End: 0xe04f, ArrowDown: 0xe050, PageDown: 0xe051, Insert: 0xe052, Delete: 0xe053,
  MetaLeft: 0xe05b, MetaRight: 0xe05c, ContextMenu: 0xe05d,
};
// DOM button number -> [down flag, up flag, data]
const BUTTONS = [[0x2, 0x4, 0], [0x20, 0x40, 0], [0x8, 0x10, 0], [0x80, 0x100, 1], [0x80, 0x100, 2]];

const INPUT_SIZE = 40; // sizeof(INPUT) on 64-bit Windows
function mouse(flags, dx = 0, dy = 0, data = 0) {
  const b = Buffer.alloc(INPUT_SIZE); // type 0 = mouse
  b.writeInt32LE(dx, 8); b.writeInt32LE(dy, 12); b.writeInt32LE(data, 16); b.writeUInt32LE(flags, 20);
  return SendInput(1, b, INPUT_SIZE);
}

module.exports = {
  hasKey: (code) => Object.hasOwn(SCAN, code),
  hasButton: (n) => Number.isInteger(n) && n >= 0 && n < BUTTONS.length,
  // x, y in physical pixels of the whole desktop (all monitors)
  move(x, y) {
    const [vx, vy, vw, vh] = [76, 77, 78, 79].map((i) => GetSystemMetrics(i));
    const nx = Math.round(((x - vx) * 65535) / Math.max(1, vw - 1));
    const ny = Math.round(((y - vy) * 65535) / Math.max(1, vh - 1));
    return mouse(0x1 | 0x8000 | 0x4000, nx, ny); // MOVE | ABSOLUTE | VIRTUALDESK
  },
  button(n, down) { const [d, u, data] = BUTTONS[n]; return mouse(down ? d : u, 0, 0, data); },
  wheel(delta, horizontal) { return mouse(horizontal ? 0x1000 : 0x800, 0, 0, delta); },
  key(code, down) {
    const scan = SCAN[code];
    const b = Buffer.alloc(INPUT_SIZE);
    b.writeUInt32LE(1, 0); // type 1 = keyboard
    b.writeUInt16LE(scan & 0xff, 10);
    b.writeUInt32LE(0x8 | (scan > 0xff ? 0x1 : 0) | (down ? 0 : 0x2), 12); // SCANCODE | EXTENDED | KEYUP
    return SendInput(1, b, INPUT_SIZE);
  },
};
