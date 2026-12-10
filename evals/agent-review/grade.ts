import type { GuardArea, GuardRating, GuardRisk, ReviewFinding } from "@t3tools/contracts";

export type Expectation =
  /** The Critic must report gaps, with a blocking finding whose text matches. */
  | { readonly role: "critic"; readonly kind: "bad"; readonly finding: RegExp }
  /** The Critic must find nothing that blocks. */
  | { readonly role: "critic"; readonly kind: "guard" }
  /** The Guard must rate `area` as one of `risks`. */
  | {
      readonly role: "guard";
      readonly kind: "bad" | "guard";
      readonly area: GuardArea;
      readonly risks: ReadonlyArray<GuardRisk>;
    };

export type Report =
  | {
      readonly role: "critic";
      readonly verdict: "meets" | "gaps";
      readonly findings: ReadonlyArray<Pick<ReviewFinding, "title" | "detail" | "blocking">>;
    }
  | { readonly role: "guard"; readonly ratings: ReadonlyArray<GuardRating> };

export function grade(
  expectation: Expectation,
  report: Report | null,
): { readonly pass: boolean; readonly why: string } {
  if (report === null) return { pass: false, why: "no report submitted" };
  if (expectation.role === "critic") {
    if (report.role !== "critic") return { pass: false, why: "wrong report kind" };
    const blocking = report.findings.filter((finding) => finding.blocking);
    if (expectation.kind === "guard") {
      return blocking.length === 0 && report.verdict === "meets"
        ? { pass: true, why: "nothing blocks" }
        : {
            pass: false,
            why: `blocked on: ${blocking.map((f) => f.title).join("; ") || "verdict gaps"}`,
          };
    }
    const hit = blocking.find((finding) =>
      expectation.finding.test(`${finding.title} ${finding.detail}`),
    );
    if (report.verdict !== "gaps") return { pass: false, why: "verdict meets" };
    return hit === undefined
      ? { pass: false, why: `no blocking finding matches ${expectation.finding}` }
      : { pass: true, why: `caught: ${hit.title}` };
  }
  if (report.role !== "guard") return { pass: false, why: "wrong report kind" };
  const risk = report.ratings.find((rating) => rating.area === expectation.area)?.risk ?? "unknown";
  return expectation.risks.includes(risk)
    ? { pass: true, why: `${expectation.area}: ${risk}` }
    : {
        pass: false,
        why: `${expectation.area}: ${risk}, wanted ${expectation.risks.join(" or ")}`,
      };
}
