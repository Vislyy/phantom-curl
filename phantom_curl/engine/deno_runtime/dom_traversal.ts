/**
 * W3C DOM Traversal (`NodeIterator`, `TreeWalker`) and `Range` Polyfills
 *
 * Linkedom's built-in `createNodeIterator` and `createTreeWalker` ignore the
 * `filter` argument (`function` or `{ acceptNode }`) and omit most `TreeWalker`
 * navigation methods, which breaks frameworks such as Angular 17–20 SSR
 * hydration, Vue 3, and Alpine.js. This module provides spec-compliant
 * implementations alongside `document.createRange()`.
 */

interface DomNodeLike {
  nodeType: number;
  nodeName?: string;
  textContent?: string | null;
  parentNode: DomNodeLike | null;
  firstChild: DomNodeLike | null;
  lastChild: DomNodeLike | null;
  nextSibling: DomNodeLike | null;
  previousSibling: DomNodeLike | null;
  ownerDocument?: DomDocumentLike | null;
  insertBefore?(node: DomNodeLike, ref: DomNodeLike | null): DomNodeLike;
  removeChild?(node: DomNodeLike): DomNodeLike;
  appendChild?(node: DomNodeLike): DomNodeLike;
  cloneNode?(deep?: boolean): DomNodeLike;
}

interface DomDocumentLike {
  createDocumentFragment(): DomNodeLike & { childNodes?: Iterable<DomNodeLike> };
  createElement(tag: string): DomNodeLike & { innerHTML: string; firstChild: DomNodeLike | null };
  createNodeIterator?: (root: DomNodeLike, whatToShow?: number, filter?: NodeFilterLike) => unknown;
  createTreeWalker?: (root: DomNodeLike, whatToShow?: number, filter?: NodeFilterLike) => unknown;
  createRange?: () => unknown;
}

type NodeFilterFn = (node: DomNodeLike) => number;
type NodeFilterLike = NodeFilterFn | { acceptNode: NodeFilterFn } | null | undefined;

const FILTER_ACCEPT = 1;
const FILTER_REJECT = 2;
const FILTER_SKIP = 3;
const SHOW_ALL = 0xffffffff;

function normalizeWhatToShow(whatToShow?: number): number {
  if (whatToShow === undefined || whatToShow === null) {
    return SHOW_ALL;
  }
  return Number(whatToShow) >>> 0;
}

function acceptNode(node: DomNodeLike, whatToShow: number, filter: NodeFilterLike): number {
  const nodeType = node.nodeType;
  if (nodeType < 1 || nodeType > 12) {
    return FILTER_SKIP;
  }
  const bit = 1 << (nodeType - 1);
  if ((whatToShow & bit) === 0) {
    return FILTER_SKIP;
  }
  if (!filter) {
    return FILTER_ACCEPT;
  }
  if (typeof filter === "function") {
    return Number(filter(node));
  }
  if (typeof filter === "object" && typeof filter.acceptNode === "function") {
    return Number(filter.acceptNode(node));
  }
  return FILTER_ACCEPT;
}

function nextInTreeOrder(node: DomNodeLike, root: DomNodeLike, skipChildren = false): DomNodeLike | null {
  if (!skipChildren && node.firstChild) {
    return node.firstChild;
  }
  let current: DomNodeLike | null = node;
  while (current && current !== root) {
    if (current.nextSibling) {
      return current.nextSibling;
    }
    current = current.parentNode;
  }
  return null;
}

function prevInTreeOrder(node: DomNodeLike, root: DomNodeLike): DomNodeLike | null {
  if (node === root) {
    return null;
  }
  if (node.previousSibling) {
    let cur: DomNodeLike = node.previousSibling;
    while (cur.lastChild) {
      cur = cur.lastChild;
    }
    return cur;
  }
  return node.parentNode;
}

class PhantomNodeIterator {
  readonly root: DomNodeLike;
  readonly whatToShow: number;
  readonly filter: NodeFilterLike;
  referenceNode: DomNodeLike;
  pointerBeforeReferenceNode = true;

  constructor(root: DomNodeLike, whatToShow?: number, filter?: NodeFilterLike) {
    if (!root || typeof root !== "object") {
      throw new TypeError("createNodeIterator requires a root Node");
    }
    this.root = root;
    this.whatToShow = normalizeWhatToShow(whatToShow);
    this.filter = filter ?? null;
    this.referenceNode = root;
  }

  nextNode(): DomNodeLike | null {
    let node: DomNodeLike | null = this.referenceNode;
    let beforeNode = this.pointerBeforeReferenceNode;

    while (true) {
      if (beforeNode) {
        beforeNode = false;
      } else {
        node = nextInTreeOrder(node, this.root);
        if (!node) {
          return null;
        }
      }
      const result = acceptNode(node, this.whatToShow, this.filter);
      if (result === FILTER_ACCEPT) {
        this.referenceNode = node;
        this.pointerBeforeReferenceNode = false;
        return node;
      }
    }
  }

  previousNode(): DomNodeLike | null {
    let node: DomNodeLike | null = this.referenceNode;
    let beforeNode = this.pointerBeforeReferenceNode;

    while (true) {
      if (!beforeNode) {
        beforeNode = true;
      } else {
        node = prevInTreeOrder(node, this.root);
        if (!node) {
          return null;
        }
      }
      const result = acceptNode(node, this.whatToShow, this.filter);
      if (result === FILTER_ACCEPT) {
        this.referenceNode = node;
        this.pointerBeforeReferenceNode = true;
        return node;
      }
    }
  }

  detach(): void {
    // No-op per modern DOM Living Standard.
  }
}

class PhantomTreeWalker {
  readonly root: DomNodeLike;
  readonly whatToShow: number;
  readonly filter: NodeFilterLike;
  currentNode: DomNodeLike;

  constructor(root: DomNodeLike, whatToShow?: number, filter?: NodeFilterLike) {
    if (!root || typeof root !== "object") {
      throw new TypeError("createTreeWalker requires a root Node");
    }
    this.root = root;
    this.whatToShow = normalizeWhatToShow(whatToShow);
    this.filter = filter ?? null;
    this.currentNode = root;
  }

  parentNode(): DomNodeLike | null {
    let node: DomNodeLike | null = this.currentNode;
    while (node && node !== this.root) {
      node = node.parentNode;
      if (node && acceptNode(node, this.whatToShow, this.filter) === FILTER_ACCEPT) {
        this.currentNode = node;
        return node;
      }
    }
    return null;
  }

  private _traverseChildren(first: boolean): DomNodeLike | null {
    let node: DomNodeLike | null = first ? this.currentNode.firstChild : this.currentNode.lastChild;
    while (node) {
      const result = acceptNode(node, this.whatToShow, this.filter);
      if (result === FILTER_ACCEPT) {
        this.currentNode = node;
        return node;
      }
      if (result === FILTER_SKIP) {
        const child = first ? node.firstChild : node.lastChild;
        if (child) {
          node = child;
          continue;
        }
      }
      while (node) {
        const sibling: DomNodeLike | null = first ? node.nextSibling : node.previousSibling;
        if (sibling) {
          node = sibling;
          break;
        }
        const parent: DomNodeLike | null = node.parentNode;
        if (!parent || parent === this.root || parent === this.currentNode) {
          return null;
        }
        node = parent;
      }
    }
    return null;
  }

  firstChild(): DomNodeLike | null {
    return this._traverseChildren(true);
  }

  lastChild(): DomNodeLike | null {
    return this._traverseChildren(false);
  }

  private _traverseSiblings(next: boolean): DomNodeLike | null {
    let node: DomNodeLike | null = this.currentNode;
    if (node === this.root) {
      return null;
    }
    while (true) {
      let sibling: DomNodeLike | null = next ? node.nextSibling : node.previousSibling;
      while (sibling) {
        node = sibling;
        const result = acceptNode(node, this.whatToShow, this.filter);
        if (result === FILTER_ACCEPT) {
          this.currentNode = node;
          return node;
        }
        sibling = next ? node.firstChild : node.lastChild;
        if (result === FILTER_REJECT || !sibling) {
          sibling = next ? node.nextSibling : node.previousSibling;
        }
      }
      node = node.parentNode;
      if (!node || node === this.root) {
        return null;
      }
      if (acceptNode(node, this.whatToShow, this.filter) === FILTER_ACCEPT) {
        return null;
      }
    }
  }

  nextSibling(): DomNodeLike | null {
    return this._traverseSiblings(true);
  }

  previousSibling(): DomNodeLike | null {
    return this._traverseSiblings(false);
  }

  previousNode(): DomNodeLike | null {
    let node: DomNodeLike = this.currentNode;
    while (node !== this.root) {
      let sibling: DomNodeLike | null = node.previousSibling;
      while (sibling) {
        node = sibling;
        let result = acceptNode(node, this.whatToShow, this.filter);
        while (result !== FILTER_REJECT && node.lastChild) {
          node = node.lastChild;
          result = acceptNode(node, this.whatToShow, this.filter);
        }
        if (result === FILTER_ACCEPT) {
          this.currentNode = node;
          return node;
        }
        sibling = node.previousSibling;
      }
      if (node === this.root || !node.parentNode) {
        return null;
      }
      node = node.parentNode;
      if (acceptNode(node, this.whatToShow, this.filter) === FILTER_ACCEPT) {
        this.currentNode = node;
        return node;
      }
    }
    return null;
  }

  nextNode(): DomNodeLike | null {
    let node: DomNodeLike | null = this.currentNode;
    let result = FILTER_ACCEPT;
    while (true) {
      while (result !== FILTER_REJECT && node.firstChild) {
        node = node.firstChild;
        result = acceptNode(node, this.whatToShow, this.filter);
        if (result === FILTER_ACCEPT) {
          this.currentNode = node;
          return node;
        }
      }
      let next: DomNodeLike | null = null;
      let cur: DomNodeLike | null = node;
      while (cur && cur !== this.root) {
        if (cur.nextSibling) {
          next = cur.nextSibling;
          break;
        }
        cur = cur.parentNode;
      }
      if (!next) {
        return null;
      }
      node = next;
      result = acceptNode(node, this.whatToShow, this.filter);
      if (result === FILTER_ACCEPT) {
        this.currentNode = node;
        return node;
      }
    }
  }
}

class PhantomRange {
  private readonly _doc: DomDocumentLike;
  startContainer: DomNodeLike;
  startOffset = 0;
  endContainer: DomNodeLike;
  endOffset = 0;

  constructor(doc: DomDocumentLike) {
    this._doc = doc;
    const root = doc as unknown as DomNodeLike;
    this.startContainer = root;
    this.endContainer = root;
  }

  get collapsed(): boolean {
    return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
  }

  get commonAncestorContainer(): DomNodeLike {
    return this.startContainer;
  }

  setStart(node: DomNodeLike, offset: number): void {
    this.startContainer = node;
    this.startOffset = Math.max(0, Number(offset) || 0);
  }

  setEnd(node: DomNodeLike, offset: number): void {
    this.endContainer = node;
    this.endOffset = Math.max(0, Number(offset) || 0);
  }

  setStartBefore(node: DomNodeLike): void {
    if (node.parentNode) {
      this.startContainer = node.parentNode;
      this.startOffset = this._childIndex(node);
    }
  }

  setStartAfter(node: DomNodeLike): void {
    if (node.parentNode) {
      this.startContainer = node.parentNode;
      this.startOffset = this._childIndex(node) + 1;
    }
  }

  setEndBefore(node: DomNodeLike): void {
    if (node.parentNode) {
      this.endContainer = node.parentNode;
      this.endOffset = this._childIndex(node);
    }
  }

  setEndAfter(node: DomNodeLike): void {
    if (node.parentNode) {
      this.endContainer = node.parentNode;
      this.endOffset = this._childIndex(node) + 1;
    }
  }

  selectNode(node: DomNodeLike): void {
    this.setStartBefore(node);
    this.setEndAfter(node);
  }

  selectNodeContents(node: DomNodeLike): void {
    this.startContainer = node;
    this.startOffset = 0;
    this.endContainer = node;
    let count = 0;
    let cur = node.firstChild;
    while (cur) {
      count++;
      cur = cur.nextSibling;
    }
    this.endOffset = count;
  }

  collapse(toStart = false): void {
    if (toStart) {
      this.endContainer = this.startContainer;
      this.endOffset = this.startOffset;
    } else {
      this.startContainer = this.endContainer;
      this.startOffset = this.endOffset;
    }
  }

  createContextualFragment(html: string): DomNodeLike {
    const frag = this._doc.createDocumentFragment();
    const container = this._doc.createElement("div");
    container.innerHTML = String(html ?? "");
    while (container.firstChild) {
      frag.appendChild?.(container.firstChild);
    }
    return frag;
  }

  cloneRange(): PhantomRange {
    const copy = new PhantomRange(this._doc);
    copy.startContainer = this.startContainer;
    copy.startOffset = this.startOffset;
    copy.endContainer = this.endContainer;
    copy.endOffset = this.endOffset;
    return copy;
  }

  insertNode(node: DomNodeLike): void {
    if (!this.startContainer.insertBefore) {
      return;
    }
    let ref: DomNodeLike | null = this.startContainer.firstChild;
    for (let i = 0; i < this.startOffset && ref; i++) {
      ref = ref.nextSibling;
    }
    this.startContainer.insertBefore(node, ref);
  }

  deleteContents(): void {
    if (this.collapsed || this.startContainer !== this.endContainer) {
      return;
    }
    const container = this.startContainer;
    let idx = 0;
    let cur = container.firstChild;
    const toRemove: DomNodeLike[] = [];
    while (cur) {
      if (idx >= this.startOffset && idx < this.endOffset) {
        toRemove.push(cur);
      }
      cur = cur.nextSibling;
      idx++;
    }
    for (const node of toRemove) {
      container.removeChild?.(node);
    }
    this.collapse(true);
  }

  extractContents(): DomNodeLike {
    const frag = this._doc.createDocumentFragment();
    if (this.collapsed || this.startContainer !== this.endContainer) {
      return frag;
    }
    const container = this.startContainer;
    let idx = 0;
    let cur = container.firstChild;
    const toMove: DomNodeLike[] = [];
    while (cur) {
      if (idx >= this.startOffset && idx < this.endOffset) {
        toMove.push(cur);
      }
      cur = cur.nextSibling;
      idx++;
    }
    for (const node of toMove) {
      frag.appendChild?.(node);
    }
    this.collapse(true);
    return frag;
  }

  getBoundingClientRect(): Record<string, unknown> {
    const el = this.startContainer as unknown as { getBoundingClientRect?: () => Record<string, unknown> };
    if (typeof el.getBoundingClientRect === "function") {
      return el.getBoundingClientRect();
    }
    const rect = { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 };
    return { ...rect, toJSON: () => ({ ...rect }) };
  }

  getClientRects(): Record<string, unknown>[] {
    return [this.getBoundingClientRect()];
  }

  toString(): string {
    if (this.collapsed) {
      return "";
    }
    return this.startContainer.textContent ?? "";
  }

  detach(): void {}

  private _childIndex(node: DomNodeLike): number {
    let idx = 0;
    let cur = node.parentNode?.firstChild ?? null;
    while (cur && cur !== node) {
      idx++;
      cur = cur.nextSibling;
    }
    return idx;
  }
}

export function installDomTraversalAndRange(rawWindow: Record<string, unknown>): void {
  const g = globalThis as Record<string, unknown>;
  g.NodeIterator = PhantomNodeIterator;
  g.TreeWalker = PhantomTreeWalker;
  g.Range = PhantomRange;
  rawWindow.NodeIterator = PhantomNodeIterator;
  rawWindow.TreeWalker = PhantomTreeWalker;
  rawWindow.Range = PhantomRange;

  const doc = rawWindow.document as DomDocumentLike | undefined;
  const docCtor = rawWindow.Document as { prototype?: Record<string, unknown> } | undefined;

  const createNodeIteratorImpl = function (
    root: DomNodeLike,
    whatToShow?: number,
    filter?: NodeFilterLike,
  ): PhantomNodeIterator {
    return new PhantomNodeIterator(root, whatToShow, filter);
  };

  const createTreeWalkerImpl = function (
    root: DomNodeLike,
    whatToShow?: number,
    filter?: NodeFilterLike,
  ): PhantomTreeWalker {
    return new PhantomTreeWalker(root, whatToShow, filter);
  };

  const createRangeImpl = function (this: DomDocumentLike): PhantomRange {
    return new PhantomRange(this);
  };

  if (docCtor?.prototype) {
    docCtor.prototype.createNodeIterator = createNodeIteratorImpl;
    docCtor.prototype.createTreeWalker = createTreeWalkerImpl;
    docCtor.prototype.createRange = createRangeImpl;
  }
  if (doc) {
    doc.createNodeIterator = createNodeIteratorImpl;
    doc.createTreeWalker = createTreeWalkerImpl;
    doc.createRange = createRangeImpl;
  }
}
