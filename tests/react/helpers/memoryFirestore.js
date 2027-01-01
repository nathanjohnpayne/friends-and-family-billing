/**
 * memoryFirestore — an in-memory `firebase/firestore` for tests that run the real
 * services and hooks together. Use it at the module boundary:
 *
 *   vi.mock('firebase/firestore', async () => (await import('../helpers/memoryFirestore.js')).firestore);
 *
 * `memory.docs` is the database, keyed by path. `memory.onGetDocs` runs before each
 * query (path, nth read of that path) and may return a promise to hold or fail it;
 * `memory.onCommit` does the same for each transaction's commit.
 */
export const memory = { docs: {}, reads: [], onGetDocs: null, onCommit: null };

export function resetMemory() {
    memory.docs = {};
    memory.reads = [];
    memory.onGetDocs = null;
    memory.onCommit = null;
}

/** A promise settled by hand: `{ promise, release, fail }`. */
export function gate() {
    const handle = {};
    handle.promise = new Promise((resolve, reject) => { handle.release = resolve; handle.fail = reject; });
    return handle;
}

const snapshot = path => {
    const data = memory.docs[path];
    return { id: path.split('/').pop(), exists: () => data !== undefined, data: () => data };
};
const write = (path, data, merge) => { memory.docs[path] = merge ? { ...memory.docs[path], ...data } : data; };
const ref = (...segments) => ({ path: segments.map(part => part?.path ?? part).filter(part => typeof part === 'string').join('/') });
let ids = 0;

export const firestore = {
    doc: ref,
    collection: ref,
    where: (field, _op, value) => ({ field, value }),
    query: (base, ...wheres) => ({ path: base.path, wheres }),
    serverTimestamp: () => 'SERVER_TIME',
    increment: by => ({ by }),
    getDoc: async target => snapshot(target.path),
    getDocs: async ({ path, wheres = [] }) => {
        memory.reads.push(path);
        await memory.onGetDocs?.(path, memory.reads.filter(read => read === path).length);
        return { docs: Object.keys(memory.docs)
            .filter(key => key.startsWith(path + '/') && !key.slice(path.length + 1).includes('/'))
            .filter(key => wheres.every(({ field, value }) => memory.docs[key][field] === value))
            .map(snapshot) };
    },
    setDoc: async (target, data, options) => write(target.path, data, options?.merge),
    updateDoc: async (target, data) => write(target.path, data, true),
    deleteDoc: async target => { delete memory.docs[target.path]; },
    addDoc: async (base, data) => {
        const id = 'auto-' + (++ids);
        write(base.path + '/' + id, data);
        return { id, path: base.path + '/' + id };
    },
    // Every queued email is delivered at once.
    onSnapshot: (_target, next) => { setTimeout(() => next({ data: () => ({ status: 'sent', resendId: 'sent' }) }), 0); return () => {}; },
    writeBatch: () => {
        const steps = [];
        return {
            set: (target, data) => steps.push(() => write(target.path, data)),
            update: (target, data) => steps.push(() => write(target.path, data, true)),
            delete: target => steps.push(() => { delete memory.docs[target.path]; }),
            commit: async () => steps.forEach(step => step())
        };
    },
    runTransaction: async (_db, run) => {
        const steps = [];
        const tx = {
            get: async target => snapshot(target.path),
            set: (target, data) => { steps.push(() => write(target.path, data)); return tx; },
            update: (target, data) => { steps.push(() => write(target.path, data, true)); return tx; }
        };
        const result = await run(tx);
        await memory.onCommit?.();
        steps.forEach(step => step());
        return result;
    }
};
