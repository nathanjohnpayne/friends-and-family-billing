/**
 * hookPeers — keeps mounted instances of the same request hook in step.
 * useDisputes and useRefundNotices hold their own state and read once; the
 * Manage strip's counts and the tab under it are separate instances, so a load
 * or a change in one is handed to the others without a new listener.
 * A channel names the hook, account and billing year, so nothing crosses years.
 */
const peers = new Set();
const changes = new Map();

export function joinPeers(channel, apply) {
    const peer = { channel, apply };
    peers.add(peer);
    return () => { peers.delete(peer); };
}

function tellPeers(channel, next, self) {
    peers.forEach(peer => {
        if (peer.channel === channel && peer.apply !== self) peer.apply(next);
    });
}

/** Apply a saved change, `prev => next`, to this instance and its peers. */
export function shareChange(channel, update, self) {
    changes.set(channel, (changes.get(channel) || 0) + 1);
    self(update);
    tellPeers(channel, update, self);
}

/**
 * Read a list, and read it again if any instance saved a change meanwhile: the
 * first result may predate that change and must not replace it anywhere.
 */
export async function readCurrent(channel, read) {
    let before, result;
    do {
        before = changes.get(channel);
        result = await read();
    } while (before !== changes.get(channel));
    return result;
}

/** Hand a loaded list to the peers. A failed load stays with the instance that made it. */
export function shareLoad(channel, items, self) {
    tellPeers(channel, items, self);
}
