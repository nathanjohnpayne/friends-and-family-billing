/**
 * How a member and a household are shown wherever they are listed: the avatar and
 * the first-name phrase the settlement board (#554) and the Members tab (#531) share.
 */
import { useState } from 'react';
import { getInitials, getGravatarUrl } from '../../lib/formatting.js';

/** Avatar with Gravatar fallback: manual upload → Gravatar → initials. */
export function MemberAvatar({ member }) {
    // The URL that failed, not a flag: a changed email gets its own try.
    const [failedUrl, setFailedUrl] = useState(null);
    if (member.avatar) {
        return <img src={member.avatar} alt={member.name} className="settlement-avatar-img" />;
    }
    const gravatarUrl = getGravatarUrl(member.email);
    if (gravatarUrl && gravatarUrl !== failedUrl) {
        return <img src={gravatarUrl} alt={member.name} className="settlement-avatar-img" onError={() => setFailedUrl(gravatarUrl)} />;
    }
    return <span className="settlement-avatar-initials">{getInitials(member.name)}</span>;
}

/** The first word of a member's name. */
export function firstNameOf(member) {
    return String(member.name || '').trim().split(/\s+/)[0];
}

/** First names as a phrase: "Ada", "Ada & Tobi", "Ada, Tobi & Zara". */
export function joinFirstNames(members) {
    const names = members.map(firstNameOf);
    return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' & ' + names[names.length - 1];
}
