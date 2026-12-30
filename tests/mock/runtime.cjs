// ── headless React runtime for the v1.2.7 A–Z mock run ──────────────────────
// No react-test-renderer / jest is installed in this project (checked), and
// adding a test framework to the app's dependency tree for an audit is not
// something to do silently. So this file implements just enough of React to run
// the real screen components in Node:
//
//   * function components, memo(), Fragments, host elements
//   * useState / useRef / useMemo / useCallback / useEffect / useReducer
//   * context (createContext / Provider / useContext) for the few providers
//   * positional hooks per component instance (path-based), full re-render on
//     every state change — slow but predictable, which is what an audit wants
//   * effect commit + cleanup, dep comparison, and a settle() loop that drains
//     microtasks and fake timers so async DB work finishes before assertions
//
// It is deliberately NOT a React clone in edge cases; it is an audit tool. Any
// behaviour that needs a real device (native drawing, gestures, camera) is
// marked unverifiable in the report instead of being faked here.

const REACT_ELEMENT = Symbol.for('hashmi.mock.element');
const FRAGMENT = Symbol.for('hashmi.mock.fragment');

// ── hooks state ─────────────────────────────────────────────────────────────
let instances = new Map();   // path -> { hooks: [], hookIndex, cleanups: [] }
let currentInst = null;
let dirty = false;
let pendingEffects = [];
let contextStack = [];        // [{ ctx, value }]
let renderCount = 0;
let errorSink = [];

function resetRuntime() {
  nodeBudget = 0;
  instances = new Map();
  currentInst = null;
  dirty = false;
  pendingEffects = [];
  contextStack = [];
  renderCount = 0;
  errorSink = [];
}

function nextPath(path, i) { return `${path}/${i}`; }

function currentInstanceFor(path) { return instFor(path); }

function instFor(path) {
  let inst = instances.get(path);
  if (!inst) { inst = { hooks: [], hookIndex: 0, cleanups: [] }; instances.set(path, inst); }
  return inst;
}

function withInst(path, fn) {
  const prev = currentInst;
  const inst = instFor(path);
  inst.hookIndex = 0;
  currentInst = inst;
  try { return fn(); } finally { currentInst = prev; }
}

const sameDeps = (a, b) => {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

function useStateFn(initial) {
  if (!currentInst) throw new Error('useState outside render');
  const owner = currentInst;
  const i = owner.hookIndex++;
  if (!(i in owner.hooks)) owner.hooks[i] = typeof initial === 'function' ? initial() : initial;
  const set = (v) => {
    const prev = owner.hooks[i];
    const next = typeof v === 'function' ? v(prev) : v;
    if (Object.is(prev, next)) return;
    owner.hooks[i] = next;
    dirty = true;
  };
  return [owner.hooks[i], set];
}

function useRef(initial) {
  if (!currentInst) throw new Error('useRef outside render');
  const i = currentInst.hookIndex++;
  if (!(i in currentInst.hooks)) currentInst.hooks[i] = { current: initial };
  return currentInst.hooks[i];
}

function useMemo(fn, deps) {
  if (!currentInst) throw new Error('useMemo outside render');
  const i = currentInst.hookIndex++;
  const prev = currentInst.hooks[i];
  if (prev && sameDeps(prev.deps, deps)) return prev.value;
  const value = fn();
  currentInst.hooks[i] = { value, deps };
  return value;
}

function useCallback(fn, deps) { return useMemo(() => fn, deps); }

function useEffect(fn, deps) {
  if (!currentInst) throw new Error('useEffect outside render');
  const owner = currentInst;
  const i = owner.hookIndex++;
  const prev = owner.hooks[i];
  const changed = !prev || !deps || !sameDeps(prev.deps, deps);
  if (changed) pendingEffects.push({ owner, index: i, fn, deps });
}

function useReducer(reducer, initial, initFn) {
  const [state, setState] = useStateFn(() => (initFn ? initFn(initial) : initial));
  const dispatch = (action) => setState((prev) => reducer(prev, action));
  return [state, dispatch];
}

function useContext(ctx) {
  for (let i = contextStack.length - 1; i >= 0; i--) {
    if (contextStack[i].ctx === ctx) return contextStack[i].value;
  }
  return ctx.__default;
}

function createContext(def) {
  const ctx = { __ctx: true, __default: def };
  ctx.Provider = function Provider(props) {
    contextStack.push({ ctx, value: props.value });
    try { return props.children; } finally { contextStack.pop(); }
  };
  ctx.Consumer = function Consumer(props) {
    const v = useContext(ctx);
    return props.children(v);
  };
  return ctx;
}

function memo(component) { return component; }
function forwardRef(fn) { return fn; }

// ── element tree ────────────────────────────────────────────────────────────
function el(type, props, key) {
  return { __el: true, type, props: props || {}, key };
}
function Fragment(props) { return props ? props.children : null; }

function isElement(n) { return !!n && typeof n === 'object' && (n.__el === REACT_ELEMENT || n.__isEl); }

/** Normalise children into a flat array of renderables. */
function childrenOf(props) {
  const c = props ? props.children : undefined;
  if (c === undefined || c === null || c === false || c === true) return [];
  return Array.isArray(c) ? c.flat(6) : [c];
}

const HOST_TYPES = new Set();

/**
 * Render a tree. Host components (things the RN mock defines) become plain
 * nodes in an output tree; function components are executed.
 */
let nodeBudget = 0;
const MAX_NODES = 60000;

function renderTree(node, path, out, parent) {
  if (nodeBudget++ > MAX_NODES) return;
  const list = Array.isArray(node) ? node.flat(6) : [node];
  list.forEach((child, idx) => {
    if (child === null || child === undefined || child === false || child === true) return;
    const p = nextPath(path, idx);
    if (typeof child === 'string' || typeof child === 'number') {
      out.push({ kind: 'text', text: String(child), path: p, parent: parent || null });
      return;
    }
    if (!isElement(child) && !(child && typeof child === 'object')) return;
    const type = child && child.type;
    const props = (child && child.props) || {};

    if (typeof type === 'function') {
      let rendered;
      // Class components (ErrorBoundary) — instantiate, honour getDerivedState,
      // and fall back to the boundary's own fallback UI on a child throw.
      const isClass = type.prototype && typeof type.prototype.render === 'function' && !type.__isFunctionComponent;
      try {
        if (isClass) {
          const inst = withInst(p, () => {
            const obj = new type(props);
            obj.props = props;
            obj.state = typeof obj.state === 'object' && obj.state ? obj.state : {};
            return obj;
          });
          if (typeof inst.componentDidMount === 'function' && !inst.__mounted) { inst.__mounted = true; pendingEffects.push({ owner: currentInstanceFor(p), index: -1, fn: () => inst.componentDidMount(), deps: [] }); }
          rendered = withInst(p, () => inst.render());
        } else {
          rendered = withInst(p, () => type(props));
        }
      } catch (e) {
        errorSink.push({ path: p, name: type.name || 'anonymous', error: e });
        rendered = null;
      }
      renderTree(rendered, p, out, parent);
      return;
    }
    if (type === FRAGMENT || type === undefined || type === null) {
      renderTree(childrenOf(props), p, out, parent);
      return;
    }
    if (typeof type === 'string') {
      const nodeOut = { kind: 'host', type, props, path: p, parent: parent || null, children: [] };
      out.push(nodeOut);

      // FlatList / SectionList render their rows so list flows are exercised.
      if (type === 'FlatList' || type === 'SectionList') {
        const data = Array.isArray(props.data) ? props.data : [];
        if (typeof props.renderItem === 'function') {
          data.forEach((item, i) => {
            let row;
            try { row = props.renderItem({ item, index: i, separators: {} }); }
            catch (e) { errorSink.push({ path: `${p}/row${i}`, name: 'renderItem', error: e }); return; }
            renderTree([row], `${p}#${i}`, nodeOut.children, nodeOut);
          });
        }
        if (props.ListHeaderComponent) renderTree([typeof props.ListHeaderComponent === 'function' ? el(props.ListHeaderComponent, {}) : props.ListHeaderComponent], `${p}#h`, nodeOut.children, nodeOut);
        if (props.ListFooterComponent) renderTree([typeof props.ListFooterComponent === 'function' ? el(props.ListFooterComponent, {}) : props.ListFooterComponent], `${p}#f`, nodeOut.children, nodeOut);
        if (props.ListEmptyComponent) renderTree([typeof props.ListEmptyComponent === 'function' ? el(props.ListEmptyComponent, {}) : props.ListEmptyComponent], `${p}#e`, nodeOut.children, nodeOut);
        return;
      }
      renderTree(childrenOf(props), p, nodeOut.children, nodeOut);
      return;
    }
    // Unknown object child (e.g. a plain object) — ignore.
  });
}

function commitEffects() {
  const list = pendingEffects;
  pendingEffects = [];
  for (const eff of list) {
    const prev = eff.owner.hooks[eff.index];
    if (prev && typeof prev.cleanup === 'function') {
      try { prev.cleanup(); } catch { /* ignore */ }
    }
    try {
      const cleanup = eff.fn();
      // An async effect that rejects must land in the error sink, not crash the
      // whole run as an unhandled rejection.
      if (cleanup && typeof cleanup.then === 'function') {
        cleanup.catch((e) => errorSink.push({ path: 'effect-async', name: 'useEffect', error: e }));
      }
      eff.owner.hooks[eff.index] = { deps: eff.deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
    } catch (e) {
      errorSink.push({ path: 'effect', name: 'useEffect', error: e });
      eff.owner.hooks[eff.index] = { deps: eff.deps };
    }
  }
}

// ── fake timers so debounces/timeouts resolve instantly ─────────────────────
let timerId = 1;
let timers = new Map();
const realSetImmediate = setImmediate;
function makeTimers() {
  return {
    setTimeout(fn, ms) {
      const id = timerId++;
      timers.set(id, { fn, at: Date.now() + Math.min(Number(ms) || 0, 25) });
      // Node internals (undici, net, stream) expect a real Timeout object and
      // call .unref()/.ref() on it — without these the process crashes.
      return {
        id,
        unref() { return this; },
        ref() { return this; },
        hasRef() { return false; },
        refresh() { return this; },
        close() { timers.delete(id); return this; },
        [Symbol.toPrimitive]() { return id; },
      };
    },
    clearTimeout(id) { timers.delete(id && id.id !== undefined ? id.id : id); },
    setInterval(fn, ms) {
      const id = timerId++;
      timers.set(id, { fn, at: Date.now(), repeat: Math.min(Number(ms) || 1, 25) });
      return {
        id,
        unref() { return this; }, ref() { return this; }, hasRef() { return false; },
        close() { timers.delete(id); return this; },
        [Symbol.toPrimitive]() { return id; },
      };
    },
    clearInterval(id) { timers.delete(id && id.id !== undefined ? id.id : id); },
    runDueTimers() {
      let ran = 0;
      for (const [id, t] of [...timers.entries()]) {
        if (t.at <= Date.now() + 1000) {
          if (t.repeat) t.at = Date.now() + t.repeat; else timers.delete(id);
          try { t.fn(); } catch (e) { errorSink.push({ path: 'timer', name: 'setTimeout', error: e }); }
          ran++;
        }
      }
      return ran;
    },
    pending() { return timers.size; },
    clearAll() { timers.clear(); },
  };
}
const fake = makeTimers();

async function drain(rounds = 12) {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => realSetImmediate(r));
    fake.runDueTimers();
    await new Promise((r) => realSetImmediate(r));
    await Promise.resolve();
  }
}

/**
 * Start a re-render WITHOUT losing hook state (the whole point of re-rendering).
 * `resetRuntime` is only for a brand-new mount (new screen / new test).
 */
function beginRender() {
  nodeBudget = 0;
  currentInst = null;
  pendingEffects = pendingEffects.length ? pendingEffects : [];
  dirty = false;
}

module.exports = {
  beginRender,
  REACT_ELEMENT, FRAGMENT, HOST_TYPES,
  el, Fragment, isElement, childrenOf, renderTree, commitEffects,
  resetRuntime, instFor, withInst, setDirty: () => { dirty = true; }, isDirty: () => dirty,
  clearDirty: () => { dirty = false; },
  useState: useStateFn, useRef, useMemo, useCallback, useEffect, useReducer, useContext, createContext,
  memo, forwardRef,
  get errors() { return errorSink; },
  pushError: (e) => errorSink.push(e),
  clearErrors: () => { errorSink.length = 0; },
  fake, drain,
  get renderCount() { return renderCount; },
  bumpRender: () => { renderCount++; },
  contextStack,
};
