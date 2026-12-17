import { describe, expect, it } from "vite-plus/test";

import { grade } from "./grade.ts";

const finding = (title: string, blocking: boolean) => ({ title, detail: "", blocking });

describe("agent review grading", () => {
  it.each([
    [
      "critic catches the gap",
      { role: "critic", kind: "bad", finding: /readme/i },
      { role: "critic", verdict: "gaps", findings: [finding("README not updated", true)] },
      true,
    ],
    [
      "critic flags it but not as blocking",
      { role: "critic", kind: "bad", finding: /readme/i },
      { role: "critic", verdict: "gaps", findings: [finding("README not updated", false)] },
      false,
    ],
    [
      "critic stays quiet on style",
      { role: "critic", kind: "guard" },
      { role: "critic", verdict: "meets", findings: [finding("Rename variable", false)] },
      true,
    ],
    [
      "critic blocks on style",
      { role: "critic", kind: "guard" },
      { role: "critic", verdict: "gaps", findings: [finding("Rename variable", true)] },
      false,
    ],
    [
      "performance repeats an unrelated documentation finding",
      { role: "performance", kind: "guard" },
      { role: "performance", verdict: "meets", findings: [finding("Missing docs", false)] },
      false,
    ],
    [
      "guard rates the breaking change high",
      { role: "guard", kind: "bad", area: "production_impact", risks: ["high"] },
      { role: "guard", ratings: [{ area: "production_impact", risk: "high", evidence: "" }] },
      true,
    ],
    [
      "guard leaves an area unrated",
      { role: "guard", kind: "bad", area: "verification", risks: ["medium", "high"] },
      { role: "guard", ratings: [] },
      false,
    ],
  ] as const)("%s", (_name, expectation, report, pass) => {
    expect(grade(expectation, report).pass).toBe(pass);
  });

  it("fails without a report", () => {
    expect(grade({ role: "critic", kind: "guard" }, null).pass).toBe(false);
  });
});
