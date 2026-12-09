// Small stand-ins for built-ins that older Chromium kernels (360/QQ/Sogou on
// Chrome 87-92) and Safari 14 lack. The build lowers syntax; these cover the
// few runtime APIs the app calls. Imported first by main.jsx.

if (!Object.hasOwn) {
    Object.defineProperty(Object, 'hasOwn', {
        configurable: true, writable: true,
        value: (object, key) => Object.prototype.hasOwnProperty.call(Object(object), key)
    });
}

function at(index) {
    const length = this.length;
    let position = Math.trunc(index) || 0;
    if (position < 0) position += length;
    return position < 0 || position >= length ? undefined : this[position];
}
for (const prototype of [Array.prototype, String.prototype]) {
    if (!prototype.at) Object.defineProperty(prototype, 'at', { configurable: true, writable: true, value: at });
}

// Only plain data (form drafts) is cloned in this app.
if (typeof globalThis.structuredClone !== 'function') {
    globalThis.structuredClone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
}

if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function' && typeof globalThis.crypto.randomUUID !== 'function') {
    globalThis.crypto.randomUUID = () => {
        const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    };
}

// Browsers that block site data for this site (a "block all cookies" policy on
// school PCs, some privacy modes) throw on any localStorage/sessionStorage
// access, and old Safari private windows throw on every write. Either one used
// to blank the page or break login. Such a browser gets an in-memory store
// instead: the session lasts as long as the tab, which is enough to log in.
function memoryStorage() {
    const items = new Map();
    return {
        get length() { return items.size; },
        key: index => Array.from(items.keys())[index] ?? null,
        getItem: key => (items.has(String(key)) ? items.get(String(key)) : null),
        setItem: (key, value) => { items.set(String(key), String(value)); },
        removeItem: key => { items.delete(String(key)); },
        clear: () => { items.clear(); }
    };
}

for (const name of typeof window === 'undefined' ? [] : ['localStorage', 'sessionStorage']) {
    let usable = false;
    try {
        const storage = window[name];
        const probe = '__mcgo_storage_probe__';
        storage.setItem(probe, '1');
        storage.removeItem(probe);
        usable = true;
    } catch {
        usable = false;
    }
    if (!usable) {
        try {
            Object.defineProperty(window, name, { configurable: true, enumerable: true, value: memoryStorage() });
        } catch { /* nothing more we can do */ }
    }
}
