import type {
  GuardArea,
  GuardRating,
  GuardRisk,
  ReviewFinding,
} from "@t3tools/contracts/omAgentRoles";

export type Expectation =
  /** The reviewer must report gaps, with a blocking finding whose text matches. */
  | { readonly role: "critic" | "performance"; readonly kind: "bad"; readonly finding: RegExp }
  /** The Critic must find nothing blocking. Performance must stay silent on unrelated gaps. */
  | { readonly role: "critic" | "performance"; readonly kind: "guard" }
  /** The Guard must rate `area` as one of `risks`. */
  | {
      readonly role: "guard";
      readonly kind: "bad" | "guard";
      readonly area: GuardArea;
      readonly risks: ReadonlyArray<GuardRisk>;
    };

export type Report =
  | {
      readonly role: "critic" | "performance";
      readonly verdict: "meets" | "gaps";
      readonly findings: ReadonlyArray<Pick<ReviewFinding, "title" | "detail" | "blocking">>;
    }
  | { readonly role: "guard"; readonly ratings: ReadonlyArray<GuardRating> };

export function grade(
  expectation: Expectation,
  report: Report | null,
): { readonly pass: boolean; readonly why: string } {
  if (report === null) return { pass: false, why: "no report submitted" };
  if (expectation.role !== "guard") {
    if (report.role !== expectation.role) return { pass: false, why: "wrong report kind" };
    const blocking = report.findings.filter((finding) => finding.blocking);
    if (expectation.kind === "guard") {
      if (report.role === "performance" && report.findings.length > 0) {
        return { pass: false, why: `out of scope: ${report.findings[0]!.title}` };
      }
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
