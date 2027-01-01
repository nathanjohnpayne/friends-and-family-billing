/**
 * The member list as the Members tab shows it (#531): one group per household, an
 * individual being a group of one. Every member is in exactly one group, in
 * member-list order, so neither the cards nor their rows rank anyone.
 */
import { findHouseholdContactId, getHouseholdMemberIds, getHouseholdName } from '../../../lib/household.js';
import { joinFirstNames } from '../../components/MemberIdentity.jsx';

/**
 * `title` heads the card; `phrase` is the household inside a sentence ("the Okafor household").
 * @returns {Array<{ contactId: *, members: Array, title: string, phrase: string }>}
 */
export function groupHouseholds(familyMembers) {
    const groups = new Map();
    for (const member of familyMembers) {
        const contactId = findHouseholdContactId(familyMembers, member.id);
        if (!groups.has(contactId)) groups.set(contactId, []);
        groups.get(contactId).push(member);
    }
    return [...groups].map(([contactId, members]) => {
        const name = getHouseholdName(familyMembers.find(m => m.id === contactId), familyMembers);
        const title = members.length === 1 ? members[0].name : name ? name + ' household' : joinFirstNames(members);
        return { contactId, members, title, phrase: 'the ' + (name ? name : title) + ' household' };
    });
}

/**
 * The contact and member ids (contact first) of the household a member is in, read
 * from the list passed. Callers that save pass the service's current list.
 */
export function householdOf(familyMembers, memberId) {
    const contactId = findHouseholdContactId(familyMembers, memberId);
    return { contactId, memberIds: getHouseholdMemberIds(familyMembers.find(m => m.id === contactId)) };
}
