import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { errorQuestions, fill, installHelpers, readFields } from "./easy-apply.ts";
import { applicationField } from "./site-form.ts";

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch();
  const context = await browser.newContext();
  await installHelpers(context);
  page = await context.newPage();
  await page.goto("about:blank");
});
afterAll(() => browser.close());

const read = async (html: string) => {
  await page.setContent(`<!doctype html><body>${html}</body>`);
  return readFields(page.locator("body"));
};

// Cut down from real forms that stopped applications (Exadel, EggAI, Luxoft, ALTEN).
describe("reading a form's fields", { timeout: 30_000 }, () => {
  it("skips react-select's hidden stand-in input, which would read as a question called 'Select...'", async () => {
    const fields = await read(`
      <label id="q-label" for="q">Are you currently employed by Exadel?<span aria-hidden="true">*</span></label>
      <div><div id="q-placeholder">Select...</div>
        <input id="q" type="text" role="combobox" aria-autocomplete="list" aria-labelledby="q-label" aria-required="true">
        <input required tabindex="-1" aria-hidden="true" value="" style="opacity:0;width:100%;height:4px">
      </div>`);
    expect(fields.map((f) => f.label)).toEqual(["Are you currently employed by Exadel?"]);
  });

  it("names an upload by its question, not the button caption or the file-type hint", async () => {
    const fields = await read(`
      <div><div>Resume/CV<span>*</span></div>
        <div><label for="resume">Attach</label><input id="resume" type="file" style="opacity:0;width:1px"></div>
        <button type="button">Dropbox</button><button type="button">Google Drive</button>
        <p>Accepted file types: pdf, doc, docx, txt, rtf</p>
      </div>`);
    expect(fields[0]).toMatchObject({ label: "Resume/CV", kind: "file", required: true });
  });

  // Machine Learning Technologies: the agreement's text sits beside the checkbox, no <label>.
  it("names a lone checkbox by the text beside it, not the form's first question", async () => {
    const fields = await read(`
      <form><ul>
        <li><span>*Applicant Full Name</span><span><input type="text" name="r_name" required></span></li>
        <li><span>*Email</span><span><input type="email" name="r_email" required></span></li>
      </ul>
      <div class="iabb"><input type="checkbox" required><b>I agree to the Terms of Service and Privacy Policy.</b></div>
      </form>`);
    expect(fields.find((f) => f.kind === "checkbox")).toMatchObject({ label: "I agree to the Terms of Service and Privacy Policy.", required: true });
    expect(fields.filter((f) => /Full Name/.test(f.label)).map((f) => f.kind)).toEqual(["text"]);
    // The text around each field goes with it, closest first, to check the label against.
    expect(fields.find((f) => f.kind === "checkbox")!.context).toMatch(/^I agree to the Terms of Service/);
  });

  // Ledgebrook: a careers listing, not a form. Its location filter and newsletter box aren't the application.
  it("a listing's filter and a newsletter box aren't application fields; a real form's are", async () => {
    const listing = await read(`
      <label for="loc">LOCATION</label><select id="loc"><option>All locations</option><option>Remote - US</option></select>
      <label for="dep">DEPARTMENT</label><select id="dep" fs-list-field="department"><option value="">Select an option</option><option value="Eng">Engineering</option></select>
      <label for="loc2">Office</label><select id="loc2"><option value="">All offices</option><option value="Canada">Canada</option></select>
      <a href="/job/1">Full Stack Engineer</a>
      <label><input type="checkbox"> Analytics Consent</label>
      <form aria-label="Newsletter Form"><input type="email" placeholder="Business email *" required><input type="submit" value="Submit"></form>`);
    expect(listing.length).toBe(5);
    expect(listing.filter(applicationField)).toEqual([]);

    const form = await read(`
      <form><label for="n">Full name *</label><input id="n" required>
        <label for="w">Which apply to you? *</label><select id="w" required><option>All of the above</option><option>None</option></select>
        <label for="l">Location *</label><select id="l" required><option>Buenos Aires</option><option>Remote</option></select></form>`);
    expect(form.filter(applicationField).map((f) => f.label)).toEqual(["Full name", "Which apply to you?", "Location"]);
  });

  // Collabify's Google Form: the email is an input, the Yes/No is role="radio" divs with no inputs.
  it("reads a Google Forms choice drawn without inputs, and picks an option in it", async () => {
    const html = `
      <div role="listitem"><div id="e1" role="heading">Correo electrónico<span> *</span></div>
        <input type="email" aria-label="Tu dirección de correo electrónico" required></div>
      <div role="listitem"><div id="i5" role="heading"><span>Have you personally built and maintained a multi-tenant SaaS product?</span><span aria-label="Pregunta obligatoria"> *</span></div>
        <div aria-labelledby="i5 i8" aria-required="true" role="radiogroup">
          <label for="i10"><div id="i10" aria-label="Yes" data-value="Yes" role="radio" aria-checked="false" tabindex="0"><div></div></div><span>Yes</span></label>
          <label for="i13"><div id="i13" aria-label="No" data-value="No" role="radio" aria-checked="false" tabindex="0"><div></div></div><span>No</span></label>
        </div></div>
      <script>for (const r of document.querySelectorAll("[role=radio]")) r.addEventListener("click", () => {
        for (const o of document.querySelectorAll("[role=radio]")) o.setAttribute("aria-checked", String(o === r));
      });</script>`;
    const fields = await read(html);
    const q = fields.find((f) => f.kind === "radio")!;
    expect(q).toMatchObject({ label: "Have you personally built and maintained a multi-tenant SaaS product?", required: true, options: ["Yes", "No"], value: "" });

    await fill(page.locator("body"), q, "Yes");
    expect((await readFields(page.locator("body"))).find((f) => f.kind === "radio")!.value).toBe("Yes");
  });

  // Socium (LinkedIn): an icon in the dialog made the error reader throw, and the counter under
  // the field was taken for its question, so "Notice Period" was never retried as a number.
  it("finds LinkedIn's 'Información incorrecta' under its field's own question, icons and counters around it", async () => {
    await read(`
      <h3>Additional Questions</h3><svg width="16" height="16"><path d="M0 0h16v16H0z"></path></svg>
      <div><label for="np">Notice Period:*</label>
        <div><input id="np" type="text" value="1 week" aria-describedby="np-info"></div>
        <div id="np-info"><p>Información incorrecta</p><div><p aria-live="polite"><span aria-hidden="true">6/20</span><span>6 de 20 caracteres</span></p></div></div>
      </div>`);
    expect(await errorQuestions(page.locator("body"))).toEqual([{ question: "Notice Period:", kind: "text", options: [] }]);
  });

  // JPMorgan (Oracle): the page's title, "Enter your email address.", isn't a validation message.
  it("a heading that reads like an instruction isn't an error", async () => {
    await read(`<h1><span>Authentication screen.</span><span>Enter your email address.</span></h1>
      <label for="em">Email Address *</label><input id="em" type="email" value="ada@example.com" required>`);
    expect(await errorQuestions(page.locator("body"))).toEqual([]);
  });

  it("reads the character limit from LinkedIn's counter or maxlength", async () => {
    const fields = await read(`
      <label for="s">what is your expected salary *</label>
      <input id="s" required type="text" aria-describedby="s-info" value="">
      <div id="s-info"><p aria-live="polite"><span aria-hidden="true">0/20</span><span>0 de 20 caracteres</span></p></div>
      <label for="n">Name</label><input id="n" type="text" maxlength="40">`);
    expect(fields.map((f) => f.maxLength)).toEqual([20, 40]);
  });

  it("a required mark on its own line under the question still makes it required", async () => {
    const fields = await read(`
      <div><p>¿Tienes disponibilidad híbrida para Getafe?<br>*</p>
        <fieldset role="radiogroup">
          <div><input id="y" type="radio" name="g"><label for="y"></label><p>Yes</p></div>
          <div><input id="no" type="radio" name="g"><label for="no"></label><p>No</p></div>
        </fieldset>
      </div>`);
    expect(fields[0]).toMatchObject({ label: "¿Tienes disponibilidad híbrida para Getafe?", kind: "radio", required: true });
  });

  it("'Información incorrecta' and 'Pick an option' are validation messages", async () => {
    await page.setContent(`<!doctype html><body>
      <div><label for="s">What is your expected salary?</label><input id="s" type="text" value="1500 USD"><p>Información incorrecta</p></div>
      <div><p>Are you familiar with Circuit Breaker?*</p><div><div><input id="a" type="checkbox"><label for="a">Yes</label></div><div><input id="b" type="checkbox"><label for="b">No</label></div></div><p>Pick an option.</p></div>
    </body>`);
    const qs = await errorQuestions(page.locator("body"));
    expect(qs.map((q) => q.question)).toEqual(["What is your expected salary?", "Are you familiar with Circuit Breaker?"]);
  });
});
