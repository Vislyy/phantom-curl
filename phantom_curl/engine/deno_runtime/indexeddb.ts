/**
 * In-Memory IndexedDB Implementation for PhantomCurl Deno Runtime
 *
 * Provides W3C-shaped `indexedDB`, `IDBFactory`, `IDBDatabase`,
 * `IDBTransaction`, `IDBObjectStore`, `IDBIndex`, `IDBRequest`,
 * `IDBOpenDBRequest`, `IDBKeyRange`, `IDBCursor`, and `IDBVersionChangeEvent`
 * so modern SPAs and SDKs (Firebase, Supabase, Dexie, idb, LocalForage,
 * Workbox, analytics) run cleanly without `indexedDB is not defined` errors.
 */

type IDBValidKey = number | string | Date | ArrayBufferView | ArrayBuffer | IDBValidKey[];
type KeyPath = string | string[] | null;

interface ObjectStoreState {
  name: string;
  keyPath: KeyPath;
  autoIncrement: boolean;
  nextKey: number;
  records: Map<string, { key: IDBValidKey; value: unknown }>;
  indexes: Map<string, IndexState>;
}

interface IndexState {
  name: string;
  keyPath: string | string[];
  unique: boolean;
  multiEntry: boolean;
}

interface DatabaseState {
  name: string;
  version: number;
  stores: Map<string, ObjectStoreState>;
}

const databases = new Map<string, DatabaseState>();

function scheduleAsync(fn: () => void): void {
  const g = globalThis as Record<string, unknown>;
  const setTimeoutFn = g.setTimeout as ((cb: () => void, ms: number) => number) | undefined;
  if (typeof setTimeoutFn === "function") {
    setTimeoutFn(fn, 0);
  } else {
    queueMicrotask(fn);
  }
}

function cloneValue<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

function keyTypeRank(key: unknown): number {
  if (typeof key === "number") return 1;
  if (key instanceof Date) return 2;
  if (typeof key === "string") return 3;
  if (key instanceof ArrayBuffer || ArrayBuffer.isView(key)) return 4;
  if (Array.isArray(key)) return 5;
  return 6;
}

export function compareIDBKeys(a: unknown, b: unknown): number {
  const ra = keyTypeRank(a);
  const rb = keyTypeRank(b);
  if (ra !== rb) {
    return ra < rb ? -1 : 1;
  }
  if (ra === 1) {
    const na = a as number;
    const nb = b as number;
    return na < nb ? -1 : na > nb ? 1 : 0;
  }
  if (ra === 2) {
    const ta = (a as Date).getTime();
    const tb = (b as Date).getTime();
    return ta < tb ? -1 : ta > tb ? 1 : 0;
  }
  if (ra === 3) {
    const sa = a as string;
    const sb = b as string;
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  }
  if (ra === 5) {
    const aa = a as unknown[];
    const ab = b as unknown[];
    const len = Math.min(aa.length, ab.length);
    for (let i = 0; i < len; i++) {
      const cmp = compareIDBKeys(aa[i], ab[i]);
      if (cmp !== 0) return cmp;
    }
    return aa.length < ab.length ? -1 : aa.length > ab.length ? 1 : 0;
  }
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function serializeKey(key: unknown): string {
  if (typeof key === "number") return `n:${key}`;
  if (key instanceof Date) return `d:${key.getTime()}`;
  if (typeof key === "string") return `s:${JSON.stringify(key)}`;
  if (Array.isArray(key)) return `a:[${key.map(serializeKey).join(",")}]`;
  if (key instanceof ArrayBuffer) return `b:${Array.from(new Uint8Array(key)).join(",")}`;
  if (ArrayBuffer.isView(key)) {
    const bytes = new Uint8Array(key.buffer, key.byteOffset, key.byteLength);
    return `b:${Array.from(bytes).join(",")}`;
  }
  return `o:${String(key)}`;
}

function extractSingleKeyPath(value: unknown, path: string): unknown {
  if (!path) return value;
  let cur: unknown = value;
  for (const part of path.split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function extractKeyPath(value: unknown, keyPath: KeyPath): unknown {
  if (keyPath === null) return undefined;
  if (Array.isArray(keyPath)) {
    const parts = keyPath.map((p) => extractSingleKeyPath(value, p));
    return parts.some((p) => p === undefined) ? undefined : parts;
  }
  return extractSingleKeyPath(value, keyPath);
}

function assignKeyPath(target: unknown, keyPath: string, key: IDBValidKey): void {
  if (!target || typeof target !== "object") return;
  const parts = keyPath.split(".");
  let cur = target as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (!cur[p] || typeof cur[p] !== "object") {
      cur[p] = {};
    }
    cur = cur[p] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = key;
}

class SimpleEventTarget {
  private readonly _listeners = new Map<string, Set<(event: Event) => void>>();

  addEventListener(type: string, listener: unknown): void {
    const fn = typeof listener === "function"
      ? (listener as (event: Event) => void)
      : (listener && typeof listener === "object" && typeof (listener as { handleEvent?: unknown }).handleEvent === "function"
        ? ((e: Event) => (listener as { handleEvent(ev: Event): void }).handleEvent(e))
        : null);
    if (!fn) return;
    let set = this._listeners.get(type);
    if (!set) {
      set = new Set();
      this._listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, listener: unknown): void {
    if (typeof listener === "function") {
      this._listeners.get(type)?.delete(listener as (event: Event) => void);
    }
  }

  dispatchEvent(event: Event): boolean {
    const selfRecord = this as unknown as Record<string, unknown>;
    const evRecord = event as unknown as Record<string, unknown>;
    try {
      Object.defineProperty(event, "target", { value: this, writable: true, configurable: true });
      Object.defineProperty(event, "currentTarget", { value: this, writable: true, configurable: true });
    } catch {
      evRecord.target = this;
      evRecord.currentTarget = this;
    }
    const inlineHandler = selfRecord[`on${event.type}`];
    if (typeof inlineHandler === "function") {
      (inlineHandler as (e: Event) => void).call(this, event);
    }
    const listeners = this._listeners.get(event.type);
    if (listeners) {
      for (const fn of Array.from(listeners)) {
        fn.call(this, event);
      }
    }
    return true;
  }
}

function makeDomEvent(type: string, extra?: Record<string, unknown>): Event {
  const g = globalThis as Record<string, unknown>;
  const EventCtor = (typeof g.Event === "function" ? g.Event : Event) as new (t: string, init?: EventInit) => Event;
  const ev = new EventCtor(type);
  if (extra) {
    Object.assign(ev, extra);
  }
  return ev;
}

class PhantomDOMStringList extends Array<string> {
  contains(value: string): boolean {
    return this.includes(String(value));
  }
  item(index: number): string | null {
    return index >= 0 && index < this.length ? this[index] : null;
  }
}

export class PhantomIDBKeyRange {
  readonly lower: unknown;
  readonly upper: unknown;
  readonly lowerOpen: boolean;
  readonly upperOpen: boolean;

  constructor(lower: unknown, upper: unknown, lowerOpen: boolean, upperOpen: boolean) {
    this.lower = lower;
    this.upper = upper;
    this.lowerOpen = Boolean(lowerOpen);
    this.upperOpen = Boolean(upperOpen);
  }

  static only(value: unknown): PhantomIDBKeyRange {
    return new PhantomIDBKeyRange(value, value, false, false);
  }

  static lowerBound(lower: unknown, open = false): PhantomIDBKeyRange {
    return new PhantomIDBKeyRange(lower, undefined, open, true);
  }

  static upperBound(upper: unknown, open = false): PhantomIDBKeyRange {
    return new PhantomIDBKeyRange(undefined, upper, true, open);
  }

  static bound(lower: unknown, upper: unknown, lowerOpen = false, upperOpen = false): PhantomIDBKeyRange {
    return new PhantomIDBKeyRange(lower, upper, lowerOpen, upperOpen);
  }

  includes(key: unknown): boolean {
    if (this.lower !== undefined) {
      const cmp = compareIDBKeys(key, this.lower);
      if (cmp < 0 || (this.lowerOpen && cmp === 0)) {
        return false;
      }
    }
    if (this.upper !== undefined) {
      const cmp = compareIDBKeys(key, this.upper);
      if (cmp > 0 || (this.upperOpen && cmp === 0)) {
        return false;
      }
    }
    return true;
  }
}

function matchesQuery(key: unknown, query: unknown): boolean {
  if (query === undefined || query === null) {
    return true;
  }
  if (query instanceof PhantomIDBKeyRange) {
    return query.includes(key);
  }
  return compareIDBKeys(key, query) === 0;
}

class PhantomIDBVersionChangeEvent {
  readonly type: string;
  readonly oldVersion: number;
  readonly newVersion: number | null;
  target: unknown = null;
  currentTarget: unknown = null;

  constructor(type: string, init: { oldVersion?: number; newVersion?: number | null } = {}) {
    this.type = String(type);
    this.oldVersion = typeof init.oldVersion === "number" ? init.oldVersion : 0;
    this.newVersion = init.newVersion === undefined ? null : init.newVersion;
  }
}

export class PhantomIDBRequest extends SimpleEventTarget {
  result: unknown = undefined;
  error: DOMException | Error | null = null;
  source: unknown = null;
  transaction: PhantomIDBTransaction | null = null;
  readyState: "pending" | "done" = "pending";
  onsuccess: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  _succeed(value: unknown): void {
    this.result = value;
    this.error = null;
    this.readyState = "done";
    this.dispatchEvent(makeDomEvent("success"));
  }

  _fail(error: DOMException | Error): void {
    this.result = undefined;
    this.error = error;
    this.readyState = "done";
    this.dispatchEvent(makeDomEvent("error"));
  }
}

export class PhantomIDBOpenDBRequest extends PhantomIDBRequest {
  onblocked: ((event: Event) => void) | null = null;
  onupgradeneeded: ((event: Event) => void) | null = null;
}

class PhantomIDBCursor {
  readonly source: unknown;
  readonly direction: string;
  private readonly _entries: Array<{ key: IDBValidKey; primaryKey: IDBValidKey; value: unknown }>;
  private readonly _request: PhantomIDBRequest;
  private readonly _withValue: boolean;
  private _index = 0;

  constructor(
    source: unknown,
    direction: string,
    entries: Array<{ key: IDBValidKey; primaryKey: IDBValidKey; value: unknown }>,
    request: PhantomIDBRequest,
    withValue: boolean,
  ) {
    this.source = source;
    this.direction = direction;
    this._entries = entries;
    this._request = request;
    this._withValue = withValue;
  }

  get key(): IDBValidKey {
    return this._entries[this._index].key;
  }

  get primaryKey(): IDBValidKey {
    return this._entries[this._index].primaryKey;
  }

  get value(): unknown {
    return this._withValue ? cloneValue(this._entries[this._index].value) : undefined;
  }

  continue(targetKey?: IDBValidKey): void {
    this._advanceTo(1, targetKey);
  }

  advance(count: number): void {
    const step = Math.max(1, Math.trunc(Number(count) || 1));
    this._advanceTo(step);
  }

  private _advanceTo(step: number, targetKey?: IDBValidKey): void {
    this._index += step;
    if (targetKey !== undefined) {
      const desc = this.direction.startsWith("prev");
      while (this._index < this._entries.length) {
        const cmp = compareIDBKeys(this._entries[this._index].key, targetKey);
        if ((desc && cmp <= 0) || (!desc && cmp >= 0)) {
          break;
        }
        this._index++;
      }
    }
    const emitStep = (): void => {
      if (this._index < this._entries.length) {
        this._request._succeed(this);
      } else {
        this._request._succeed(null);
      }
    };
    if (this._request.transaction) {
      this._request.transaction._track(emitStep);
    } else {
      scheduleAsync(emitStep);
    }
  }
}

class PhantomIDBIndex {
  readonly name: string;
  readonly objectStore: PhantomIDBObjectStore;
  readonly keyPath: string | string[];
  readonly unique: boolean;
  readonly multiEntry: boolean;
  private readonly _storeState: ObjectStoreState;

  constructor(store: PhantomIDBObjectStore, storeState: ObjectStoreState, state: IndexState) {
    this.objectStore = store;
    this._storeState = storeState;
    this.name = state.name;
    this.keyPath = state.keyPath;
    this.unique = state.unique;
    this.multiEntry = state.multiEntry;
  }

  private _sortedEntries(query?: unknown): Array<{ key: IDBValidKey; primaryKey: IDBValidKey; value: unknown }> {
    const out: Array<{ key: IDBValidKey; primaryKey: IDBValidKey; value: unknown }> = [];
    for (const rec of this._storeState.records.values()) {
      const extracted = extractKeyPath(rec.value, this.keyPath);
      if (extracted === undefined) continue;
      const keys = this.multiEntry && Array.isArray(extracted) ? extracted : [extracted];
      for (const k of keys) {
        if (matchesQuery(k, query)) {
          out.push({ key: k as IDBValidKey, primaryKey: rec.key, value: rec.value });
        }
      }
    }
    out.sort((a, b) => compareIDBKeys(a.key, b.key) || compareIDBKeys(a.primaryKey, b.primaryKey));
    return out;
  }

  get(query: unknown): PhantomIDBRequest {
    return this.objectStore._runRequest(this, () => {
      const matches = this._sortedEntries(query);
      return matches.length > 0 ? cloneValue(matches[0].value) : undefined;
    });
  }

  getKey(query: unknown): PhantomIDBRequest {
    return this.objectStore._runRequest(this, () => {
      const matches = this._sortedEntries(query);
      return matches.length > 0 ? cloneValue(matches[0].primaryKey) : undefined;
    });
  }

  getAll(query?: unknown, count?: number): PhantomIDBRequest {
    return this.objectStore._runRequest(this, () => {
      const matches = this._sortedEntries(query);
      const sliced = typeof count === "number" && count >= 0 ? matches.slice(0, count) : matches;
      return sliced.map((m) => cloneValue(m.value));
    });
  }

  getAllKeys(query?: unknown, count?: number): PhantomIDBRequest {
    return this.objectStore._runRequest(this, () => {
      const matches = this._sortedEntries(query);
      const sliced = typeof count === "number" && count >= 0 ? matches.slice(0, count) : matches;
      return sliced.map((m) => cloneValue(m.primaryKey));
    });
  }

  count(query?: unknown): PhantomIDBRequest {
    return this.objectStore._runRequest(this, () => this._sortedEntries(query).length);
  }

  openCursor(query?: unknown, direction = "next"): PhantomIDBRequest {
    const req = new PhantomIDBRequest();
    req.source = this;
    req.transaction = this.objectStore.transaction;
    this.objectStore.transaction._track(() => {
      const entries = this._sortedEntries(query);
      if (direction.startsWith("prev")) entries.reverse();
      if (entries.length === 0) {
        req._succeed(null);
      } else {
        req._succeed(new PhantomIDBCursor(this, direction, entries, req, true));
      }
    });
    return req;
  }

  openKeyCursor(query?: unknown, direction = "next"): PhantomIDBRequest {
    const req = new PhantomIDBRequest();
    req.source = this;
    req.transaction = this.objectStore.transaction;
    this.objectStore.transaction._track(() => {
      const entries = this._sortedEntries(query);
      if (direction.startsWith("prev")) entries.reverse();
      if (entries.length === 0) {
        req._succeed(null);
      } else {
        req._succeed(new PhantomIDBCursor(this, direction, entries, req, false));
      }
    });
    return req;
  }
}

export class PhantomIDBObjectStore {
  readonly name: string;
  readonly keyPath: KeyPath;
  readonly autoIncrement: boolean;
  readonly transaction: PhantomIDBTransaction;
  private readonly _state: ObjectStoreState;

  constructor(transaction: PhantomIDBTransaction, state: ObjectStoreState) {
    this.transaction = transaction;
    this._state = state;
    this.name = state.name;
    this.keyPath = state.keyPath;
    this.autoIncrement = state.autoIncrement;
  }

  get indexNames(): PhantomDOMStringList {
    return new PhantomDOMStringList(...Array.from(this._state.indexes.keys()).sort());
  }

  _runRequest(source: unknown, action: () => unknown): PhantomIDBRequest {
    const req = new PhantomIDBRequest();
    req.source = source;
    req.transaction = this.transaction;
    this.transaction._track(() => {
      try {
        const res = action();
        req._succeed(res);
      } catch (err) {
        req._fail(err instanceof Error ? err : new DOMException(String(err), "DataError"));
      }
    });
    return req;
  }

  private _sortedRecords(query?: unknown): Array<{ key: IDBValidKey; value: unknown }> {
    const out: Array<{ key: IDBValidKey; value: unknown }> = [];
    for (const rec of this._state.records.values()) {
      if (matchesQuery(rec.key, query)) {
        out.push(rec);
      }
    }
    out.sort((a, b) => compareIDBKeys(a.key, b.key));
    return out;
  }

  private _writeRecord(value: unknown, explicitKey: unknown, failIfExists: boolean): IDBValidKey {
    if (this.transaction.mode === "readonly") {
      throw new DOMException("Transaction is readonly", "ReadOnlyError");
    }
    const cloned = cloneValue(value);
    let key: unknown = explicitKey;
    if (this._state.keyPath !== null) {
      if (explicitKey !== undefined) {
        throw new DOMException("Object store uses in-line keys", "DataError");
      }
      key = extractKeyPath(cloned, this._state.keyPath);
    }
    if (key === undefined) {
      if (!this._state.autoIncrement) {
        throw new DOMException("Key is required for object store without autoIncrement", "DataError");
      }
      key = this._state.nextKey++;
      if (typeof this._state.keyPath === "string") {
        assignKeyPath(cloned, this._state.keyPath, key as IDBValidKey);
      }
    } else if (typeof key === "number" && this._state.autoIncrement && key >= this._state.nextKey) {
      this._state.nextKey = Math.floor(key) + 1;
    }

    const serialized = serializeKey(key);
    if (failIfExists && this._state.records.has(serialized)) {
      throw new DOMException("Key already exists in the object store.", "ConstraintError");
    }
    this._state.records.set(serialized, { key: key as IDBValidKey, value: cloned });
    return cloneValue(key as IDBValidKey);
  }

  put(value: unknown, key?: unknown): PhantomIDBRequest {
    return this._runRequest(this, () => this._writeRecord(value, key, false));
  }

  add(value: unknown, key?: unknown): PhantomIDBRequest {
    return this._runRequest(this, () => this._writeRecord(value, key, true));
  }

  get(query: unknown): PhantomIDBRequest {
    return this._runRequest(this, () => {
      if (!(query instanceof PhantomIDBKeyRange)) {
        const direct = this._state.records.get(serializeKey(query));
        return direct ? cloneValue(direct.value) : undefined;
      }
      const matches = this._sortedRecords(query);
      return matches.length > 0 ? cloneValue(matches[0].value) : undefined;
    });
  }

  getKey(query: unknown): PhantomIDBRequest {
    return this._runRequest(this, () => {
      const matches = this._sortedRecords(query);
      return matches.length > 0 ? cloneValue(matches[0].key) : undefined;
    });
  }

  getAll(query?: unknown, count?: number): PhantomIDBRequest {
    return this._runRequest(this, () => {
      const matches = this._sortedRecords(query);
      const sliced = typeof count === "number" && count >= 0 ? matches.slice(0, count) : matches;
      return sliced.map((m) => cloneValue(m.value));
    });
  }

  getAllKeys(query?: unknown, count?: number): PhantomIDBRequest {
    return this._runRequest(this, () => {
      const matches = this._sortedRecords(query);
      const sliced = typeof count === "number" && count >= 0 ? matches.slice(0, count) : matches;
      return sliced.map((m) => cloneValue(m.key));
    });
  }

  delete(query: unknown): PhantomIDBRequest {
    return this._runRequest(this, () => {
      if (this.transaction.mode === "readonly") {
        throw new DOMException("Transaction is readonly", "ReadOnlyError");
      }
      if (!(query instanceof PhantomIDBKeyRange)) {
        this._state.records.delete(serializeKey(query));
        return undefined;
      }
      for (const [k, rec] of Array.from(this._state.records.entries())) {
        if (query.includes(rec.key)) {
          this._state.records.delete(k);
        }
      }
      return undefined;
    });
  }

  clear(): PhantomIDBRequest {
    return this._runRequest(this, () => {
      if (this.transaction.mode === "readonly") {
        throw new DOMException("Transaction is readonly", "ReadOnlyError");
      }
      this._state.records.clear();
      return undefined;
    });
  }

  count(query?: unknown): PhantomIDBRequest {
    return this._runRequest(this, () => this._sortedRecords(query).length);
  }

  openCursor(query?: unknown, direction = "next"): PhantomIDBRequest {
    const req = new PhantomIDBRequest();
    req.source = this;
    req.transaction = this.transaction;
    this.transaction._track(() => {
      const entries = this._sortedRecords(query).map((r) => ({
        key: r.key,
        primaryKey: r.key,
        value: r.value,
      }));
      if (direction.startsWith("prev")) entries.reverse();
      if (entries.length === 0) {
        req._succeed(null);
      } else {
        req._succeed(new PhantomIDBCursor(this, direction, entries, req, true));
      }
    });
    return req;
  }

  openKeyCursor(query?: unknown, direction = "next"): PhantomIDBRequest {
    const req = new PhantomIDBRequest();
    req.source = this;
    req.transaction = this.transaction;
    this.transaction._track(() => {
      const entries = this._sortedRecords(query).map((r) => ({
        key: r.key,
        primaryKey: r.key,
        value: r.value,
      }));
      if (direction.startsWith("prev")) entries.reverse();
      if (entries.length === 0) {
        req._succeed(null);
      } else {
        req._succeed(new PhantomIDBCursor(this, direction, entries, req, false));
      }
    });
    return req;
  }

  createIndex(
    name: string,
    keyPath: string | string[],
    options?: { unique?: boolean; multiEntry?: boolean },
  ): PhantomIDBIndex {
    const indexName = String(name);
    const state: IndexState = {
      name: indexName,
      keyPath,
      unique: Boolean(options?.unique),
      multiEntry: Boolean(options?.multiEntry),
    };
    this._state.indexes.set(indexName, state);
    return new PhantomIDBIndex(this, this._state, state);
  }

  index(name: string): PhantomIDBIndex {
    const state = this._state.indexes.get(String(name));
    if (!state) {
      throw new DOMException(`Index "${name}" not found`, "NotFoundError");
    }
    return new PhantomIDBIndex(this, this._state, state);
  }

  deleteIndex(name: string): void {
    this._state.indexes.delete(String(name));
  }
}

export class PhantomIDBTransaction extends SimpleEventTarget {
  readonly db: PhantomIDBDatabase;
  readonly mode: "readonly" | "readwrite" | "versionchange";
  readonly objectStoreNames: PhantomDOMStringList;
  error: DOMException | Error | null = null;
  oncomplete: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onabort: ((event: Event) => void) | null = null;

  private readonly _allowedStores: Set<string>;
  private readonly _queue: Array<() => void> = [];
  private _scheduled = false;
  private _finished = false;

  constructor(
    db: PhantomIDBDatabase,
    storeNames: string[],
    mode: "readonly" | "readwrite" | "versionchange",
  ) {
    super();
    this.db = db;
    this.mode = mode;
    this._allowedStores = new Set(storeNames);
    this.objectStoreNames = new PhantomDOMStringList(...storeNames);
    if (mode !== "versionchange") {
      this._scheduleFlush();
    }
  }

  _track(task: () => void): void {
    if (this._finished) {
      throw new DOMException("Transaction has finished", "TransactionInactiveError");
    }
    this._queue.push(task);
    this._scheduleFlush();
  }

  private _scheduleFlush(): void {
    if (this._scheduled || this._finished) {
      return;
    }
    this._scheduled = true;
    scheduleAsync(() => {
      this._scheduled = false;
      if (this._finished) return;
      while (this._queue.length > 0 && !this._finished) {
        const next = this._queue.shift()!;
        next();
      }
      if (!this._finished && this.mode !== "versionchange") {
        this._complete();
      }
    });
  }

  _complete(): void {
    if (this._finished) return;
    this._finished = true;
    this.dispatchEvent(makeDomEvent("complete"));
  }

  commit(): void {
    if (!this._finished) {
      while (this._queue.length > 0) {
        this._queue.shift()!();
      }
      this._complete();
    }
  }

  abort(): void {
    if (this._finished) return;
    this._finished = true;
    this._queue.length = 0;
    this.dispatchEvent(makeDomEvent("abort"));
  }

  objectStore(name: string): PhantomIDBObjectStore {
    const storeName = String(name);
    if (this.mode !== "versionchange" && !this._allowedStores.has(storeName)) {
      throw new DOMException(`Object store "${storeName}" is not in transaction scope`, "NotFoundError");
    }
    const state = this.db._getStoreState(storeName);
    if (!state) {
      throw new DOMException(`Object store "${storeName}" not found`, "NotFoundError");
    }
    return new PhantomIDBObjectStore(this, state);
  }
}

export class PhantomIDBDatabase extends SimpleEventTarget {
  readonly name: string;
  private readonly _state: DatabaseState;
  private _upgradeTx: PhantomIDBTransaction | null = null;
  onabort: ((event: Event) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onversionchange: ((event: Event) => void) | null = null;

  constructor(state: DatabaseState) {
    super();
    this._state = state;
    this.name = state.name;
  }

  get version(): number {
    return this._state.version;
  }

  get objectStoreNames(): PhantomDOMStringList {
    return new PhantomDOMStringList(...Array.from(this._state.stores.keys()).sort());
  }

  _setUpgradeTransaction(tx: PhantomIDBTransaction | null): void {
    this._upgradeTx = tx;
  }

  _getStoreState(name: string): ObjectStoreState | undefined {
    return this._state.stores.get(name);
  }

  createObjectStore(
    name: string,
    options?: { keyPath?: KeyPath; autoIncrement?: boolean },
  ): PhantomIDBObjectStore {
    if (!this._upgradeTx) {
      throw new DOMException("createObjectStore can only be called during versionchange", "InvalidStateError");
    }
    const storeName = String(name);
    if (this._state.stores.has(storeName)) {
      throw new DOMException(`Object store "${storeName}" already exists`, "ConstraintError");
    }
    const storeState: ObjectStoreState = {
      name: storeName,
      keyPath: options?.keyPath ?? null,
      autoIncrement: Boolean(options?.autoIncrement),
      nextKey: 1,
      records: new Map(),
      indexes: new Map(),
    };
    this._state.stores.set(storeName, storeState);
    return new PhantomIDBObjectStore(this._upgradeTx, storeState);
  }

  deleteObjectStore(name: string): void {
    if (!this._upgradeTx) {
      throw new DOMException("deleteObjectStore can only be called during versionchange", "InvalidStateError");
    }
    this._state.stores.delete(String(name));
  }

  transaction(
    storeNames: string | Iterable<string>,
    mode: "readonly" | "readwrite" = "readonly",
  ): PhantomIDBTransaction {
    const names = typeof storeNames === "string" ? [storeNames] : Array.from(storeNames, String);
    for (const name of names) {
      if (!this._state.stores.has(name)) {
        throw new DOMException(`Object store "${name}" not found`, "NotFoundError");
      }
    }
    return new PhantomIDBTransaction(this, names, mode);
  }

  close(): void {}
}

class PhantomIDBFactory {
  open(name: string, version?: number): PhantomIDBOpenDBRequest {
    const dbName = String(name);
    const req = new PhantomIDBOpenDBRequest();
    const requestedVersion = version !== undefined ? Math.trunc(Number(version)) : undefined;

    if (requestedVersion !== undefined && (!Number.isFinite(requestedVersion) || requestedVersion < 1)) {
      throw new TypeError("IndexedDB version must be a positive integer");
    }

    scheduleAsync(() => {
      let state = databases.get(dbName);
      const oldVersion = state ? state.version : 0;
      const targetVersion = requestedVersion ?? (state ? state.version : 1);

      if (state && targetVersion < state.version) {
        req._fail(new DOMException("Requested version is lower than existing version", "VersionError"));
        return;
      }

      if (!state) {
        state = { name: dbName, version: targetVersion, stores: new Map() };
        databases.set(dbName, state);
      }

      const db = new PhantomIDBDatabase(state);
      if (targetVersion > oldVersion) {
        state.version = targetVersion;
        const tx = new PhantomIDBTransaction(db, Array.from(state.stores.keys()), "versionchange");
        db._setUpgradeTransaction(tx);
        req.result = db;
        req.transaction = tx;
        req.readyState = "done";
        const upgradeEvent = new PhantomIDBVersionChangeEvent("upgradeneeded", {
          oldVersion,
          newVersion: targetVersion,
        }) as unknown as Event;
        req.dispatchEvent(upgradeEvent);
        tx.commit();
        db._setUpgradeTransaction(null);
        req.transaction = null;
      }

      req._succeed(db);
    });

    return req;
  }

  deleteDatabase(name: string): PhantomIDBOpenDBRequest {
    const dbName = String(name);
    const req = new PhantomIDBOpenDBRequest();
    scheduleAsync(() => {
      databases.delete(dbName);
      req._succeed(undefined);
    });
    return req;
  }

  databases(): Promise<Array<{ name: string; version: number }>> {
    return Promise.resolve(
      Array.from(databases.values()).map((db) => ({ name: db.name, version: db.version })),
    );
  }

  cmp(first: unknown, second: unknown): number {
    return compareIDBKeys(first, second);
  }
}

export function resetIndexedDB(): void {
  databases.clear();
}

export function installIndexedDB(): void {
  const defineGlobal = (name: string, value: unknown): void => {
    try {
      Object.defineProperty(globalThis, name, {
        value,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    } catch {
      // Ignore non-configurable host globals.
    }
  };
  const factory = new PhantomIDBFactory();
  defineGlobal("indexedDB", factory);
  defineGlobal("IDBFactory", PhantomIDBFactory);
  defineGlobal("IDBDatabase", PhantomIDBDatabase);
  defineGlobal("IDBTransaction", PhantomIDBTransaction);
  defineGlobal("IDBObjectStore", PhantomIDBObjectStore);
  defineGlobal("IDBIndex", PhantomIDBIndex);
  defineGlobal("IDBRequest", PhantomIDBRequest);
  defineGlobal("IDBOpenDBRequest", PhantomIDBOpenDBRequest);
  defineGlobal("IDBKeyRange", PhantomIDBKeyRange);
  defineGlobal("IDBCursor", PhantomIDBCursor);
  defineGlobal("IDBCursorWithValue", PhantomIDBCursor);
  defineGlobal("IDBVersionChangeEvent", PhantomIDBVersionChangeEvent);
}
