/**
 * hookPeers — keeps mounted instances of the same request hook in step.
 * useDisputes and useRefundNotices hold their own state and read once; the
 * Manage strip's counts and the tab under it are separate instances, so a load
 * or a change in one is handed to the others without a second read or listener.
 * A channel names the hook, account and billing year, so nothing crosses years.
 */
const peers = new Set();

export function joinPeers(channel, apply) {
    const peer = { channel, apply };
    peers.add(peer);
    return () => { peers.delete(peer); };
}

export function tellPeers(channel, message, self) {
    peers.forEach(peer => {
        if (peer.channel === channel && peer.apply !== self) peer.apply(message);
    });
}
