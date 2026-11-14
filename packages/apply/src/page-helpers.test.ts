import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { errorQuestions, installHelpers, readFields } from "./easy-apply.ts";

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
