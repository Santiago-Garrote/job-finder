/**
 * Hiring systems ("ATS") company application sites run on. Detected from the URL, and
 * from the page when a company hosts the system on its own domain.
 */
export const APPLY_SYSTEMS = [
  "greenhouse",
  "lever",
  "ashby",
  "workable",
  "smartrecruiters",
  "teamtailor",
  "bamboohr",
  "workday",
  "taleo",
  "successfactors",
  "icims",
  "other",
] as const;
export type ApplySystem = (typeof APPLY_SYSTEMS)[number];

export const SYSTEM_LABEL: Record<ApplySystem, string> = {
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  workable: "Workable",
  smartrecruiters: "SmartRecruiters",
  teamtailor: "Teamtailor",
  bamboohr: "BambooHR",
  workday: "Workday",
  taleo: "Taleo",
  successfactors: "SuccessFactors",
  icims: "iCIMS",
  other: "Company site",
};

/** Systems that make you create an account per company before applying: done by hand. */
export const NEEDS_ACCOUNT: ReadonlySet<ApplySystem> = new Set(["workday", "taleo", "successfactors", "icims"]);

const BY_HOST: [RegExp, ApplySystem][] = [
  [/(^|\.)greenhouse\.io$/, "greenhouse"],
  [/(^|\.)lever\.co$/, "lever"],
  [/(^|\.)ashbyhq\.com$/, "ashby"],
  [/(^|\.)workable\.com$/, "workable"],
  [/(^|\.)smartrecruiters\.com$/, "smartrecruiters"],
  [/(^|\.)teamtailor\.com$/, "teamtailor"],
  [/(^|\.)bamboohr\.com$/, "bamboohr"],
  [/(^|\.)(myworkdayjobs|workday|myworkdaysite)\.com$/, "workday"],
  [/(^|\.)taleo\.net$/, "taleo"],
  [/(^|\.)(successfactors\.(com|eu)|sapsf\.(com|eu))$/, "successfactors"],
  [/(^|\.)icims\.com$/, "icims"],
];

// Fingerprints of systems embedded on a company's own domain.
const BY_PAGE: [RegExp, ApplySystem][] = [
  [/boards\.greenhouse\.io|grnhse_app|greenhouse\.io\/embed/i, "greenhouse"],
  [/jobs\.lever\.co|lever-jobs-embed/i, "lever"],
  [/jobs\.ashbyhq\.com|ashby_embed/i, "ashby"],
  [/apply\.workable\.com|workable-application/i, "workable"],
  [/smartrecruiters\.com/i, "smartrecruiters"],
  [/teamtailor/i, "teamtailor"],
  [/bamboohr\.com/i, "bamboohr"],
  [/myworkdayjobs\.com|wd\d+\.myworkday/i, "workday"],
  [/taleo\.net/i, "taleo"],
  [/successfactors|sapsf\./i, "successfactors"],
  [/icims\.com/i, "icims"],
];

/** The hiring system behind an application URL (and, optionally, its page HTML). */
export function detectSystem(url: string, html = ""): ApplySystem {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "other";
  }
  for (const [re, system] of BY_HOST) if (re.test(host)) return system;
  for (const [re, system] of BY_PAGE) if (re.test(html)) return system;
  return "other";
}

/** A URL's host, lowercased; learned rules are stored per host. */
export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/** Same organisation's site: same host, or one is a subdomain of the other's registrable part (acme.com). */
export function sameSite(a: string, b: string): boolean {
  const base = (h: string) => h.split(".").slice(-2).join(".");
  return !!a && !!b && (a === b || base(a) === base(b));
}
