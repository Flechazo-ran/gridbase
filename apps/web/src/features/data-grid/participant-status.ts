export function participantStatusDisplayLabel(label: string): string {
  if (label === "已签合同且已参编" || label === "已参编已签合同") return "已参编已签";
  if (label === "已参编未签合同") return "已参编未签";
  if (label === "已签合同但未列入参编名单") return "已签未参编";
  return label;
}
