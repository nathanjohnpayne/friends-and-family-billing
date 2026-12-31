import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@/lib/firebase.js', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
    doc: vi.fn(), setDoc: vi.fn(() => Promise.resolve()), getDoc: vi.fn(() => Promise.resolve({ exists: () => false })),
    getDocs: vi.fn(() => Promise.resolve({ docs: [] })),
    collection: vi.fn(), query: vi.fn(), where: vi.fn(), deleteDoc: vi.fn(), serverTimestamp: vi.fn()
}));
vi.mock('@/lib/ShareLinkService.js', () => ({
    createAndPruneShareLink: vi.fn(() => Promise.resolve({ url: 'https://example.com/share?token=test', tokenHash: 'hash', rawToken: 'test' }))
}));

import { deleteDoc, getDoc, getDocs, setDoc } from 'firebase/firestore';
import ShareLinkDialog from '@/app/components/ShareLinkDialog.jsx';

const baseProps = {
    open: true,
    memberId: 1,
    memberName: 'Alice',
    userId: 'user-1',
    billingYearId: '2026',
    yearLabel: '2026',
    familyMembers: [{ id: 1, name: 'Alice', email: '', phone: '', avatar: '', linkedMembers: [] }],
    bills: [{ id: 101, name: 'Internet', amount: 100, billingFrequency: 'monthly', members: [1] }],
    payments: [],
    activeYear: { id: '2026', label: '2026', status: 'open' },
    settings: {},
    onClose: vi.fn(),
    showToast: vi.fn()
};

describe('ShareLinkDialog', () => {
    it('renders generate tab by default', () => {
        render(<ShareLinkDialog {...baseProps} />);
        expect(screen.getByText(/Generate & Copy Link/)).toBeInTheDocument();
    });

    it('opens manage tab when initialTab=manage', async () => {
        render(<ShareLinkDialog {...baseProps} initialTab="manage" />);
        // Manage tab triggers async loadLinks — wait for it
        await screen.findByText(/No share links generated yet|Loading share links/);
    });

    it('shows expiry and scope options on generate tab', () => {
        render(<ShareLinkDialog {...baseProps} />);
        expect(screen.getByText('Link Expiry')).toBeInTheDocument();
        expect(screen.getByLabelText(/Allow member to request bill reviews/)).toBeInTheDocument();
    });

    it('renders nothing when not open', () => {
        const { container } = render(<ShareLinkDialog {...baseProps} open={false} />);
        expect(container.innerHTML).toBe('');
    });

    it('shows both tab buttons', () => {
        render(<ShareLinkDialog {...baseProps} />);
        expect(screen.getByText('New Link')).toBeInTheDocument();
        expect(screen.getByText('Manage Links')).toBeInTheDocument();
    });
});

describe('ShareLinkDialog manage tab without stored raw tokens (#464)', () => {
    const past = { toDate: () => new Date('2020-01-01') };
    const link = (id, data) => ({ id, data: () => ({ revoked: false, expiresAt: null, ...data }) });

    beforeEach(() => vi.clearAllMocks());
    afterEach(() => getDocs.mockImplementation(() => Promise.resolve({ docs: [] })));

    it('offers Revoke for every active link and for no other', async () => {
        getDocs.mockResolvedValue({ docs: [link('new', {}), link('legacy', { rawToken: 'stored-raw' }),
            link('revoked', { revoked: true, rawToken: 'stored-raw' }), link('expired', { expiresAt: past })] });
        render(<ShareLinkDialog {...baseProps} initialTab="manage" />);
        expect(await screen.findAllByRole('button', { name: 'Revoke' })).toHaveLength(2);
        expect(screen.getAllByText('active')).toHaveLength(2);
    });

    it('shows no URL or Copy, even for a link that still stores its raw token, and says what to do instead', async () => {
        getDocs.mockResolvedValue({ docs: [link('legacy', { rawToken: 'stored-raw' })] });
        const { baseElement } = render(<ShareLinkDialog {...baseProps} initialTab="manage" />);
        expect(await screen.findByText(/To share again, create a new link/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
        expect(baseElement.innerHTML).not.toContain('stored-raw');
        expect(baseElement.innerHTML).not.toContain('/share?token=');
    });
});

describe('ShareLinkDialog revocation cleanup result (#492)', () => {
    const denied = () => Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
    const failure = 'Share link revoked, but its cached copy could not be deleted.';

    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        getDocs.mockResolvedValue({ docs: [{ id: 'hash-1', data: () => ({ revoked: false, expiresAt: null }) }] });
    });

    afterEach(() => {
        console.error.mockRestore();
        getDocs.mockImplementation(() => Promise.resolve({ docs: [] }));
        getDoc.mockImplementation(() => Promise.resolve({ exists: () => false }));
        deleteDoc.mockReset();
    });

    /** `cacheRead` is the read that follows a failed delete; opening the tab reads once before it. */
    async function revoke(cacheRead) {
        const showToast = vi.fn();
        render(<ShareLinkDialog {...baseProps} initialTab="manage" showToast={showToast} />);
        const button = await screen.findByRole('button', { name: 'Revoke' });
        if (cacheRead) getDoc.mockImplementationOnce(cacheRead);
        await userEvent.setup().click(button);
        await waitFor(() => expect(showToast).toHaveBeenCalledTimes(1));
        expect(setDoc).toHaveBeenCalledWith(undefined, { revoked: true }, { merge: true });
        return showToast;
    }

    it('reports a plain revocation when the cached copy is deleted', async () => {
        deleteDoc.mockResolvedValue();
        expect(await revoke()).toHaveBeenCalledWith('Share link revoked');
    });

    it('reports a plain revocation when there was no cached copy to delete', async () => {
        deleteDoc.mockRejectedValue(denied());
        expect(await revoke(() => Promise.resolve({ exists: () => false }))).toHaveBeenCalledWith('Share link revoked');
        expect(console.error).not.toHaveBeenCalled();
    });

    it('reports the failed cleanup when the cached copy remains', async () => {
        deleteDoc.mockRejectedValue(new Error('unavailable'));
        expect(await revoke(() => Promise.resolve({ exists: () => true }))).toHaveBeenCalledWith(failure, { kind: 'failure' });
    });

    it('reports the failed cleanup when it cannot tell whether the copy remains', async () => {
        deleteDoc.mockRejectedValue(new Error('unavailable'));
        expect(await revoke(() => Promise.reject(new Error('unavailable')))).toHaveBeenCalledWith(failure, { kind: 'failure' });
    });
});
