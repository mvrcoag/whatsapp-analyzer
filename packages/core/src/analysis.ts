export function countHierarchicalSynthesisCalls(itemCount: number, groupSize: number): number {
  let currentLevel = itemCount;
  let calls = 0;
  while (currentLevel > 1) {
    const completeGroups = Math.floor(currentLevel / groupSize);
    const remainder = currentLevel % groupSize;
    calls += completeGroups + (remainder > 1 ? 1 : 0);
    currentLevel = Math.ceil(currentLevel / groupSize);
  }
  return calls;
}
