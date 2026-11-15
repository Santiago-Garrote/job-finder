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

/**
 * Hiring systems without a flow of their own here, where a company's application is hosted
 * (FusionAuth's is on fusionauth.applytojob.com, JazzHR): going there from the company's
 * site is still applying, not wandering off.
 */
const HOSTED_HIRING =
  /(^|\.)(applytojob\.com|jazzhr\.com|breezy\.hr|recruitee\.com|jobvite\.com|personio\.(de|com)|pinpointhq\.com|rippling(-ats)?\.com|gupy\.io|quickin\.io|homerun\.co|welcometothejungle\.com|factorialhr\.com|bizneo\.com|recruiterbox\.com|zohorecruit\.(com|eu)|comeet\.(com|co)|hirehive\.com|manatal\.com|freshteam\.com|dover\.com|wellfound\.com|jobscore\.com|hire\.trakstar\.com|recruitcrm\.io|polymer\.co|join\.com|kenjo\.io|softgarden\.(io|de)|talentlyft\.com|hiringthing\.com|catsone\.com|isolvedhire\.com|paylocity\.com|paycomonline\.net|ultipro\.com|ukg\.net|dayforcehcm\.com|oraclecloud\.com|forms\.gle|docs\.google\.com|typeform\.com|tally\.so|jotform\.com|airtable\.com)$/;

export const hiringHost = (host: string) => HOSTED_HIRING.test(host);

/** Same organisation's site: same host, or one is a subdomain of the other's registrable part (acme.com). */
export function sameSite(a: string, b: string): boolean {
  const base = (h: string) => h.split(".").slice(-2).join(".");
  return !!a && !!b && (a === b || base(a) === base(b));
}

/**
 * The posting's own id in a hiring system's URL (Greenhouse job number, Lever / Ashby
 * posting id), or null where URLs don't carry one. A different id mid-run means the
 * page moved to another job.
 */
export function jobIdOf(url: string): string | null {
  const m =
    url.match(/greenhouse\.io\/.*\/jobs\/(\d+)/i) ??
    url.match(/[?&](?:gh_jid|token)=(\d+)/i) ??
    url.match(/(?:jobs\.lever\.co|jobs\.ashbyhq\.com)\/[^/?#]+\/([0-9a-f-]{36})/i);
  return m?.[1] ?? null;
}

/** The posting is gone: Greenhouse sends a closed job to the board with ?error=true; others say so on the page. */
export function closedPosting(url: string, text: string): boolean {
  if (/greenhouse\.io\//i.test(url) && /[?&]error=true\b/.test(url)) return true;
  return /no longer (accepting applications|available|open)|(job|position|posting) (is )?(closed|has been filled|not found)|ya no (se aceptan|est[aá] disponible)|b[uú]squeda (cerrada|finalizada)|(oferta|vacante) (cerrada|no disponible)/i.test(text);
}
