import { describe, expect, it } from "vitest";
import { handoffFor } from "./handoff.ts";

const job = { url: "https://www.linkedin.com/jobs/view/1/", applyUrl: "https://jobs.ashbyhq.com/acme/abc" };

describe("handoffFor", () => {
  it("picks what you have to do from how it stopped", () => {
    const kind = (o: Parameters<typeof handoffFor>[0]) => handoffFor(o, job)?.kind;
    expect(kind({ status: "needs_attention", reason: "No truthful answer for: X", questions: [{ question: "X", kind: "text", options: [] }] })).toBe("questions");
    expect(kind({ status: "needs_attention", reason: "The site showed a captcha when submitting, so it wasn't sent; apply yourself at https://jobs.ashbyhq.com/acme/abc/application" })).toBe("captcha");
    expect(kind({ status: "external", reason: "Universia asks you to sign in with a Universia account to apply" })).toBe("account");
    expect(kind({ status: "external", reason: "SuccessFactors needs an account for each company; apply yourself at https://x.example/job/1" })).toBe("account");
    expect(kind({ status: "needs_attention", reason: "Couldn't find the way through this site on its own." })).toBe("finish");
    // A field it read wrong: yours to finish on the site, never a question.
    expect(kind({ status: "needs_attention", reason: 'It couldn\'t make sense of "*Applicant Full Name" (a checkbox field) on this form, so it stopped instead of guessing; finish the form on the site' })).toBe("finish");
    expect(kind({ status: "needs_attention", reason: "Submitted, but the site didn't confirm it. Check the company's page or your email." })).toBe("confirm");
    expect(kind({ status: "needs_attention", reason: "Submitted, but LinkedIn didn't confirm it. Check the posting." })).toBe("confirm");
    expect(kind({ status: "external", reason: "Couldn't follow LinkedIn's Apply button to the company's site" })).toBe("manual");
  });

  it("opens the page it stopped on when the reason names it, else where the job applies", () => {
    expect(handoffFor({ status: "needs_attention", reason: "Captcha; apply yourself at https://jobs.ashbyhq.com/acme/abc/application." }, job)?.url).toBe(
      "https://jobs.ashbyhq.com/acme/abc/application",
    );
    expect(handoffFor({ status: "needs_attention", reason: "Couldn't find the way" }, job)?.url).toBe(job.applyUrl);
    expect(handoffFor({ status: "needs_attention", reason: "q", questions: [{ question: "q", kind: "text", options: [] }] }, job)?.url).toBeNull();
  });

  it("nothing for you when it was sent, a dry run, or LinkedIn-wide trouble", () => {
    expect(handoffFor({ status: "submitted" }, job)).toBeNull();
    expect(handoffFor({ status: "dry_run" }, job)).toBeNull();
    expect(handoffFor({ status: "logged_out" }, job)).toBeNull();
    expect(handoffFor({ status: "blocked", reason: "security check" }, job)).toBeNull();
  });
});
