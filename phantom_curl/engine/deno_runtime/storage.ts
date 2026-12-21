/**
 * Storage Bridge for PhantomCurl Deno Runtime
 *
 * Implements W3C Web Storage API (localStorage and sessionStorage)
 * with mutation tracking so Python can persist changes back to the session.
 */

export type StorageOperation =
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

  [name: string]: unknown;
}

// Private operation queues for Python synchronization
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

  const win = (globalThis as Record<string, unknown>).window as Record<string, unknown> | undefined;
  if (win) {
    win.localStorage = storage;
  }
}

export function takeLocalStorageOperations(): StorageOperation[] {
  const ops = pendingLocalStorageOperations;
  pendingLocalStorageOperations = [];
  return ops;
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

  const win = (globalThis as Record<string, unknown>).window as Record<string, unknown> | undefined;
  if (win) {
    win.sessionStorage = storage;
  }
}

export function takeSessionStorageOperations(): StorageOperation[] {
  const ops = pendingSessionStorageOperations;
  pendingSessionStorageOperations = [];
  return ops;
}
