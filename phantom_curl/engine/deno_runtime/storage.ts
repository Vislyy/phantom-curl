/**
 * Storage Bridge for PhantomCurl Deno Runtime
 * 
 * Implements W3C Web Storage API (localStorage and sessionStorage)
 * with mutation tracking so Python can persist changes back to the session.
 */

type StorageOperation =
  | { type: "set"; key: string; value: string }
  | { type: "remove"; key: string }
  | { type: "clear" };

export class PhantomStorage implements Storage {
  private _store: Map<string, string>;
  private _recordOperation: (op: StorageOperation) => void;

  constructor(
    entries: [string, string][] = [],
    recordOperation: (op: StorageOperation) => void = () => {},
  ) {
    this._store = new Map(entries);
    this._recordOperation = recordOperation;
  }

  get length(): number {
    return this._store.size;
  }

  getItem(key: string): string | null {
    return this._store.get(String(key)) ?? null;
  }

  setItem(key: string, value: string): void {
    const stringKey = String(key);
    const stringValue = String(value);
    this._store.set(stringKey, stringValue);
    this._recordOperation({ type: "set", key: stringKey, value: stringValue });
  }

  removeItem(key: string): void {
    const stringKey = String(key);
    if (this._store.has(stringKey)) {
      this._store.delete(stringKey);
      this._recordOperation({ type: "remove", key: stringKey });
    }
  }

  clear(): void {
    if (this._store.size === 0) {
      return;
    }
    this._store.clear();
    this._recordOperation({ type: "clear" });
  }

  key(index: number): string | null {
    const position = Number(index);
    if (!Number.isInteger(position) || position < 0) {
      return null;
    }
    const keys = Array.from(this._store.keys());
    return position < keys.length ? keys[position] : null;
  }

  [name: string]: any;
}

// Global operation queues for Python synchronization
let pendingLocalStorageOperations: StorageOperation[] = [];
let pendingSessionStorageOperations: StorageOperation[] = [];

export function installLocalStorage(entries: [string, string][]): void {
  pendingLocalStorageOperations = [];
  const storage = new PhantomStorage(entries, (op) => {
    pendingLocalStorageOperations.push(op);
  });

  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    writable: true,
    configurable: true,
    enumerable: true,
  });

  if ((globalThis as any).window) {
    (globalThis as any).window.localStorage = storage;
  }
}

export function takeLocalStorageOperations(): string {
  const ops = pendingLocalStorageOperations;
  pendingLocalStorageOperations = [];
  return JSON.stringify(ops);
}

export function installSessionStorage(entries: [string, string][]): void {
  pendingSessionStorageOperations = [];
  const storage = new PhantomStorage(entries, (op) => {
    pendingSessionStorageOperations.push(op);
  });

  Object.defineProperty(globalThis, "sessionStorage", {
    value: storage,
    writable: true,
    configurable: true,
    enumerable: true,
  });

  if ((globalThis as any).window) {
    (globalThis as any).window.sessionStorage = storage;
  }
}

export function takeSessionStorageOperations(): string {
  const ops = pendingSessionStorageOperations;
  pendingSessionStorageOperations = [];
  return JSON.stringify(ops);
}

/**
 * Register functions onto globalThis so Python `eval()` can call them.
 */
export function registerStorageBridge(): void {
  const g = globalThis as any;
  g.__phantom_install_local_storage = installLocalStorage;
  g.__phantom_take_local_storage_operations = takeLocalStorageOperations;
  g.__phantom_install_session_storage = installSessionStorage;
  g.__phantom_take_session_storage_operations = takeSessionStorageOperations;
}
