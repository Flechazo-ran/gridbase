import { normalizeMatchText } from "./participant-parser";

export interface ContractMatchCandidate {
  id: string;
  customerUnit: string;
  standardName: string;
  signedDate: Date | string | null;
  contractAmount: number | string | null;
}

export function matchContracts(
  participantUnit: string,
  standardName: string,
  contracts: readonly ContractMatchCandidate[],
): ContractMatchCandidate[] {
  const unitKey = normalizeMatchText(participantUnit);
  const standardKey = normalizeMatchText(standardName);
  return contracts
    .filter((contract) => normalizeMatchText(contract.customerUnit) === unitKey && normalizeMatchText(contract.standardName) === standardKey)
    .sort(compareContracts);
}

function compareContracts(left: ContractMatchCandidate, right: ContractMatchCandidate): number {
  const leftDate = left.signedDate ? new Date(left.signedDate).getTime() : Number.POSITIVE_INFINITY;
  const rightDate = right.signedDate ? new Date(right.signedDate).getTime() : Number.POSITIVE_INFINITY;
  return leftDate - rightDate || left.id.localeCompare(right.id);
}
