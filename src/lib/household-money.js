// Shared exact household authority; public invoice/share writers remain legacy until M3/M4.
export { snapshotDollars, toExactCents, snapshotExactCredit, projectHouseholdMoney, projectHouseholdsMoney,
    buildCarryMoneySnapshot, projectHouseholdPreviewMoney, isActiveNotReceived, reopenedCreditAdjustmentIds,
    MONEY_PROJECTION_VERSION, buildPublicMoneyPayload, publicMoneyDigestInput } from '../../functions/household-money.mjs';
