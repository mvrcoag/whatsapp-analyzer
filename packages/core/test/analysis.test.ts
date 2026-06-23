import { describe, expect, it } from "vitest";
import { countHierarchicalSynthesisCalls } from "../src/analysis.js";

describe("countHierarchicalSynthesisCalls", () => {
  it("does not count singleton groups that pass through without a model call", () => {
    expect(countHierarchicalSynthesisCalls(1, 10)).toBe(0);
    expect(countHierarchicalSynthesisCalls(11, 10)).toBe(2);
    expect(countHierarchicalSynthesisCalls(212, 10)).toBe(26);
  });
});
