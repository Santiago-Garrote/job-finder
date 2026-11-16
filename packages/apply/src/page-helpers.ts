/**
 * Code that runs inside the LinkedIn page (installed with addInitScript), shared by the
 * field reader and the error reader. It must be self-contained: no imports, no closures
 * over this module.
 */

export interface PageField {
  key: string;
  label: string;
  kind: string;
  required: boolean;
  options: string[];
  value: string;
  /** The most characters the field takes (maxlength, or a "0/20" counter beside it). */
  maxLength?: number;
  /** The text around it on the page, for when the label was read wrong. */
  context?: string;
  /** The form or search box it sits in, as that names itself ("Newsletter Form"). */
  scope?: string;
}

export interface PageQuestion {
  question: string;
  kind: string;
  options: string[];
}

export interface PageHelpers {
  readFields(root: Element): PageField[];
  /** Questions next to visible "required" / "invalid" messages. */
  errorQuestions(root: Element): PageQuestion[];
}

export function installPageHelpers() {
  // Validation messages, English and Spanish.
  const ERROR =
    /obligatori|incorrect[ao]?\b|\b(is |are )?required\b|requerido|invalid|no es v[aá]lid|enter a (valid|whole|decimal)|please (enter|select|make|choose) (a|an|one|your)\b|ingresa (un|una|tu|el|la)\b|selecciona (un|una)\b|^(enter|pick|choose|select|provide|elige|escoge) (the|a|an|one|your|un|una|tu)\b|\bmust (be|contain|have)\b|\b(is not|isn't) (a )?valid\b|\bnot a valid\b/i;
  // A question or label ends with ?, * or :; a validation message doesn't.
  const looksLikeQuestion = (text: string) => /[?*:]\s*$/.test(text);
  // A message is short, isn't itself a question or a label ("Please upload … transcripts*").
  const isMessage = (el: Element, text: string) =>
    text.length < 120 &&
    !looksLikeQuestion(text) &&
    // Nor a heading: Oracle's page title "Enter your email address." reads like one.
    !el.closest("label, legend, select, option, button, h1, h2, h3, h4, h5, h6, [role=heading]") &&
    (ERROR.test(text) || !!el.closest(".artdeco-inline-feedback--error, [data-test-form-element-error-messages]"));
  // Lines around a field that aren't its question: button captions, file hints, bare choices.
  const NOISE = /^(cargar|upload|subir|browse|examinar|attach|adjuntar|dropbox|google drive|enter manually|yes|no|s[ií])$|^(pdf|doc|docx)\b|^(accepted|allowed|supported) (file )?(types|formats)|^(tipos|formatos) de archivo|\b\d+ ?mb\b|^\d+ ?\/ ?\d+|^\d+ (de|of) \d+ (caracteres|characters)/i;

  // Hidden means display:none / visibility:hidden on it or an ancestor. Size isn't used:
  // LinkedIn wraps groups in zero-size (display: contents) elements and visually hides inputs.
  const shown = (el: Element | null, stop: Element): boolean => {
    for (let n = el; n && n !== stop.parentElement; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.display === "none" || s.visibility === "hidden") return false;
    }
    return true;
  };
  // LinkedIn repeats label text for screen readers ("Phone\nPhone"); keep one copy.
  const lines = (s: string | null | undefined) => [...new Set((s ?? "").split("\n").map((l) => l.trim()).filter(Boolean))];
  const clean = (s: string | null | undefined) => lines(s).join(" ").replace(/\s*\*\s*$/, "").trim();

  /**
   * An option's text. LinkedIn leaves the <label> empty and puts the text ("Yes") in the
   * surrounding role="radio" element, whose aria-label is the question, not the option.
   * "on" is only the browser's default value for an input without one.
   */
  const optionText = (i: HTMLInputElement) => {
    const own = clean(i.labels?.[0]?.innerText) || clean((i.closest("[role=radio], [role=checkbox]") as HTMLElement | null)?.innerText);
    if (own) return own;
    // No usable label (LinkedIn also renders an empty <label> with the text in a sibling
    // <p>): the text of the nearest ancestor that holds only this one choice.
    let n = i.parentElement;
    for (let k = 0; k < 4 && n; k++, n = n.parentElement) {
      if (n.querySelectorAll("input[type=radio], input[type=checkbox]").length > 1) break;
      const text = clean((n as HTMLElement).innerText);
      if (text) return text;
    }
    return i.value !== "on" ? i.value : "";
  };
  /** Selected: the input itself, or LinkedIn's role="radio" wrapper. */
  const optionChecked = (i: HTMLInputElement) =>
    i.checked || i.getAttribute("aria-checked") === "true" || i.closest("[role=radio], [role=checkbox]")?.getAttribute("aria-checked") === "true";
  const choiceLabels = (scope: Element) => [
    ...new Set(Array.from(scope.querySelectorAll<HTMLInputElement>("input[type=radio], input[type=checkbox]")).map(optionText).filter(Boolean)),
  ];

  /** A button that opens a file picker: "Cargar", "Upload", or LinkedIn's upload-* buttons. */
  const isUploadButton = (btn: Element) =>
    /^upload-/.test(btn.getAttribute("data-view-name") ?? "") ||
    /^(cargar|upload|subir|adjuntar|attach|seleccionar archivo|choose file)\b/i.test(clean((btn as HTMLElement).innerText));

  /**
   * A lone checkbox's own text when no <label> holds it ("I agree…" in a <b> beside it):
   * the nearest ancestor's text, while that ancestor holds no other field. contextLabel
   * skips it as the choice's text and would name the checkbox after the form's first question.
   */
  const besideText = (el: Element, root: Element): string => {
    let n = el.parentElement;
    for (let k = 0; k < 3 && n && n !== root; k++, n = n.parentElement) {
      const others = Array.from(n.querySelectorAll("input, select, textarea")).filter(
        (o) => o !== el && !["hidden", "submit", "button", "image", "reset"].includes((o as HTMLInputElement).type),
      );
      if (others.length) break;
      const text = clean((n as HTMLElement).innerText);
      if (text) return text;
    }
    return "";
  };

  /** The question for `start`: the first meaningful line of text around it, walking outwards. */
  const contextLabel = (start: Element, root: Element): { label: string; raw: string } => {
    let node: Element | null = start;
    for (let i = 0; i < 6 && node && node !== root; i++) {
      node = node.parentElement;
      if (!node) break;
      const skip = new Set(choiceLabels(node));
      const text = lines((node as HTMLElement).innerText);
      const at = text.findIndex((l) => !skip.has(l) && !(ERROR.test(l) && !looksLikeQuestion(l)) && !NOISE.test(l));
      const found = text[at];
      // The required mark can sit on a line of its own under the question.
      if (found) return { label: found.replace(/\s*\*\s*$/, "").trim(), raw: text[at + 1] === "*" ? `${found} *` : found };
    }
    return { label: "", raw: "" };
  };

  /**
   * The most characters a text field takes: its maxlength, or a counter the site shows
   * beside it ("0/20", "24 de 20 caracteres"; LinkedIn has no maxlength, only the counter).
   */
  const maxLengthOf = (el: HTMLElement): number | undefined => {
    const own = (el as HTMLInputElement).maxLength;
    const described = (el.getAttribute("aria-describedby") ?? "")
      .split(/\s+/)
      .map((id) => (id ? Array.from(el.ownerDocument.getElementById(id)?.querySelectorAll("*") ?? []).filter((n) => !n.children.length).map((n) => n.textContent ?? "").join(" ") || (el.ownerDocument.getElementById(id)?.textContent ?? "") : ""))
      .join(" ");
    // The worded counter first, when the site writes one ("24 de 20 caracteres" beside "24/20").
    const counter = described.match(/\b\d+\s+(?:de|of)\s+(\d+)\s+(?:caracteres|characters)/i) ?? described.match(/\b\d+\s*\/\s*(\d+)(?!\d)/);
    const shown = counter ? Number(counter[1]) : 0;
    const max = [own, shown].filter((n) => n > 0).sort((a, b) => a - b)[0];
    return max && max < 100_000 ? max : undefined;
  };

  const readFields = (root: Element): PageField[] => {
    // Keys from an earlier step would collide with this step's.
    for (const el of Array.from(root.querySelectorAll("[data-jf-key]"))) el.removeAttribute("data-jf-key");
    for (const el of Array.from(root.querySelectorAll("[data-jf-option]"))) el.removeAttribute("data-jf-option");
    const fields: PageField[] = [];
    let n = 0;
    const doneGroups = new Set<string>();

    for (const el of Array.from(root.querySelectorAll<HTMLElement>("input, select, textarea"))) {
      const input = el as HTMLInputElement;
      const type = (input.type || el.tagName).toLowerCase();
      if (["hidden", "submit", "button", "search", "image", "reset"].includes(type)) continue;

      if (type === "radio" || type === "checkbox") {
        // Choice inputs are often visually hidden; judge the group by its container.
        const fieldset = el.closest("fieldset");
        const sameName = input.name
          ? Array.from(root.querySelectorAll<HTMLInputElement>(`input[type=${type}][name="${CSS.escape(input.name)}"]`))
          : [];
        const isGroup = !!fieldset || type === "radio" || sameName.length > 1;
        if (!isGroup) {
          // A lone checkbox ("I agree…", "Follow company").
          if (!shown(el.parentElement, root)) continue;
          const key = `jf-${n++}`;
          el.setAttribute("data-jf-key", key);
          const own = clean(input.labels?.[0]?.innerText) || clean(el.getAttribute("aria-label")) || besideText(el, root);
          const ctx = own ? { label: own, raw: input.labels?.[0]?.innerText ?? "" } : contextLabel(el, root);
          fields.push({
            key,
            label: ctx.label,
            kind: "checkbox",
            required: input.required || /\*\s*$/.test(ctx.raw.trim()),
            options: ["Yes", "No"],
            value: optionChecked(input) ? "Yes" : "",
          });
          continue;
        }
        // The group: its fieldset, or the smallest ancestor holding every input with this name.
        let container: Element | null = fieldset;
        if (!container) {
          container = el.parentElement;
          while (container && container !== root && !sameName.every((i) => container!.contains(i))) container = container.parentElement;
        }
        if (!container) continue;
        const groupId = fieldset ? `fs:${Array.from(root.querySelectorAll("fieldset")).indexOf(fieldset)}` : `name:${input.name}`;
        if (doneGroups.has(groupId)) continue;
        doneGroups.add(groupId);
        if (!shown(container, root)) continue;
        const inputs = Array.from(container.querySelectorAll<HTMLInputElement>(`input[type=${type}]`));
        const legend = fieldset?.querySelector("legend")?.innerText ?? "";
        const ctx = legend.trim() ? { label: clean(legend), raw: legend } : contextLabel(container, root);
        const key = `jf-${n++}`;
        container.setAttribute("data-jf-key", key);
        fields.push({
          key,
          label: ctx.label,
          kind: type,
          required: inputs.some((i) => i.required) || container.getAttribute("aria-required") === "true" || /\*/.test(ctx.raw),
          // Each option input is marked with its text, so filling clicks it whatever the markup.
          options: [
            ...new Set(
              inputs
                .map((i) => {
                  const text = optionText(i);
                  if (text) i.setAttribute("data-jf-option", text);
                  return text;
                })
                .filter(Boolean),
            ),
          ],
          value: inputs.filter(optionChecked).map(optionText).join(", "),
        });
        continue;
      }

      // A stand-in only the browser's validation sees (react-select's "required" input next to
      // its real combobox): not a question, and its label would be the placeholder ("Select...").
      if (type !== "file" && el.getAttribute("aria-hidden") === "true" && el.tabIndex < 0) continue;
      // File inputs sit visually hidden behind an "Upload" button; judge them by their container.
      if (!shown(type === "file" ? el.parentElement : el, root)) continue;
      if (type !== "file" && el.getBoundingClientRect().width === 0) continue;
      const key = `jf-${n++}`;
      el.setAttribute("data-jf-key", key);
      const ownRaw = input.labels?.[0]?.innerText ?? "";
      const own = clean(ownRaw) || clean(el.getAttribute("aria-label")) || clean(el.getAttribute("placeholder"));
      // A label that's only a button caption ("Cargar") isn't the question; look around it.
      const ctx = own && !NOISE.test(own) ? { label: own, raw: ownRaw } : contextLabel(el, root);
      const required = input.required || el.getAttribute("aria-required") === "true" || /\*\s*$/.test(ctx.raw.trim());
      if (el.tagName === "SELECT") {
        const select = el as HTMLSelectElement;
        const placeholder = /^(select an option|selecciona una opcion|seleccionar|choose)/i;
        const options = Array.from(select.options)
          .filter((o) => o.value && !placeholder.test(o.text.trim().normalize("NFD").replace(/[̀-ͯ]/g, "")))
          .map((o) => o.text.trim());
        const chosen = select.selectedOptions[0];
        const value = chosen && chosen.value && options.includes(chosen.text.trim()) ? chosen.text.trim() : "";
        // A list filter: its "show everything" choice ("All locations", often with no value, so
        // not among the options above) or a list-filter library's attribute (Finsweet's fs-list-field).
        const first = select.options[0]?.text.trim() ?? "";
        const filter = /^(all|todos|todas|tous|toutes)\b(?!.*\b(above|anteriores|ci-dessus|acima)\b)/i.test(first) || select.hasAttribute("fs-list-field") || select.hasAttribute("fs-cmsfilter-field");
        fields.push({ key, label: ctx.label, kind: "select", required, options, value, ...(filter && { scope: "list filter" }) });
        continue;
      }
      const kind =
        type === "file"
          ? "file"
          : el.tagName === "TEXTAREA"
            ? "textarea"
            : el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete") === "list"
              ? "typeahead"
              : type === "number" || /numeric/.test(el.id)
                ? "number"
                : "text";
      fields.push({ key, label: ctx.label, kind, required, options: [], value: type === "file" ? "" : (input.value ?? "").trim(), maxLength: maxLengthOf(el) });
    }
    // Choices drawn without inputs (Google Forms): role="radio" / role="checkbox" elements in a
    // group. Each option is marked with its text, like the input groups above, so filling clicks it.
    const ariaText = (o: Element) =>
      clean(o.getAttribute("aria-label")) || clean(o.getAttribute("data-value")) || clean((o as HTMLElement).innerText) || clean((o.parentElement as HTMLElement | null)?.innerText);
    const ariaGroups = new Set<Element>();
    for (const opt of Array.from(root.querySelectorAll("[role=radio], [role=checkbox]"))) {
      if (opt.matches("input") || opt.querySelector("input") || opt.closest("[data-jf-key]")) continue;
      const group = opt.closest("[role=radiogroup], [role=group], [role=list]") ?? opt.parentElement;
      if (group) ariaGroups.add(group);
    }
    for (const group of ariaGroups) {
      if (!shown(group, root)) continue;
      const opts = Array.from(group.querySelectorAll("[role=radio], [role=checkbox]")).filter((o) => !o.matches("input") && !o.querySelector("input"));
      if (!opts.length) continue;
      const kind = opts[0]!.getAttribute("role") === "radio" ? "radio" : "checkbox";
      const named = (group.getAttribute("aria-labelledby") ?? "")
        .split(/\s+/)
        .map((id) => (id ? (group.ownerDocument.getElementById(id) as HTMLElement | null)?.innerText : ""))
        .join(" ");
      const ctx = clean(named) ? { label: clean(named), raw: named } : clean(group.getAttribute("aria-label")) ? { label: clean(group.getAttribute("aria-label")), raw: group.getAttribute("aria-label") ?? "" } : contextLabel(group, root);
      if (!ctx.label) continue;
      const key = `jf-${n++}`;
      group.setAttribute("data-jf-key", key);
      fields.push({
        key,
        label: ctx.label,
        kind,
        required: group.getAttribute("aria-required") === "true" || /\*/.test(ctx.raw) || /\*/.test((group.closest("[role=listitem]") as HTMLElement | null)?.innerText ?? ""),
        options: [
          ...new Set(
            opts
              .map((o) => {
                const text = ariaText(o);
                if (text) o.setAttribute("data-jf-option", text);
                return text;
              })
              .filter(Boolean),
          ),
        ],
        value: opts.filter((o) => o.getAttribute("aria-checked") === "true").map(ariaText).join(", "),
      });
    }

    // Uploads with no file input: LinkedIn shows a bare "Cargar" / "Upload" button that opens a
    // file picker. The resume button is handled by the filler itself.
    for (const btn of Array.from(root.querySelectorAll<HTMLButtonElement>("button"))) {
      if (!isUploadButton(btn) || btn.getAttribute("data-view-name") === "upload-document-unify" || !shown(btn, root)) continue;
      const ctx = contextLabel(btn, root);
      if (!ctx.label) continue;
      const key = `jf-${n++}`;
      btn.setAttribute("data-jf-key", key);
      fields.push({ key, label: ctx.label, kind: "file", required: /\*\s*$/.test(ctx.raw.trim()), options: [], value: "" });
    }
    for (const f of fields) {
      const el = root.querySelector(`[data-jf-key="${f.key}"]`);
      f.context = surroundings(el, root);
      const box = el?.closest("form, [role=search], [role=form]");
      f.scope = [f.scope, box
        ? [box.getAttribute("aria-label"), box.getAttribute("name"), box.id, box.getAttribute("data-name"), box.getAttribute("action"), box.getAttribute("role") === "search" ? "search" : ""]
            .filter(Boolean)
            .join(" ")
        : ""]
        .filter(Boolean)
        .join(" ");
    }
    return fields;
  };

  /**
   * What the page says around a field: the closest text to it first (what sits beside a
   * checkbox), then its wider block, cut short. The answerer checks the label against it,
   * so a field read under the wrong question (a checkbox named after the form's first
   * field) is caught.
   */
  const surroundings = (el: Element | null, root: Element): string => {
    let near = "";
    let n = el;
    for (let k = 0; k < 5 && n && n !== root; k++) {
      n = n.parentElement;
      const text = lines((n as HTMLElement | null)?.innerText);
      if (!text.length) continue;
      if (!near) near = text.join(" · ");
      if (text.length > 1) return (near === text.join(" · ") ? near : `${near.slice(0, 200)} | ${text.join(" · ")}`).slice(0, 400);
    }
    return near.slice(0, 400);
  };

  const errorQuestions = (root: Element): PageQuestion[] => {
    const out = new Map<string, PageQuestion>();
    // SVG elements (icons) have no innerText: reading it threw, and the caller took that for "no errors".
    const messages = Array.from(root.querySelectorAll<HTMLElement>("*")).filter(
      (el) => el.children.length === 0 && shown(el, root) && isMessage(el, (el.innerText ?? el.textContent ?? "").trim()),
    );
    for (const msg of messages) {
      // Walk out to the field the message belongs to, then take its question.
      let node: Element | null = msg;
      for (let i = 0; i < 6 && node && node !== root; i++) {
        node = node.parentElement;
        const upload = node ? Array.from(node.querySelectorAll("button")).find(isUploadButton) : undefined;
        const control = node?.querySelector("input, select, textarea") ?? upload;
        if (!node || !control) continue;
        // A text box's or select's own label first, as readFields names it, so the two agree on the
        // question. Not a choice's: its label is the option ("Yes"), the question is around the group.
        const single = (control instanceof HTMLInputElement && !["radio", "checkbox"].includes(control.type)) || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement;
        const own = single ? control.labels?.[0]?.innerText : "";
        const label = clean(own) || (single ? clean(control.getAttribute("aria-label")) : "") || contextLabel(control, root).label;
        if (!label) break;
        const choices = choiceLabels(node);
        const select = node.querySelector("select");
        const kind = node.querySelector("input[type=file]") || control === upload ? "file" : choices.length ? "radio" : select ? "select" : "text";
        const options = choices.length ? choices : select ? Array.from(select.options).filter((o) => o.value).map((o) => o.text.trim()) : [];
        out.set(label, { question: label, kind, options });
        break;
      }
    }
    return [...out.values()];
  };

  (globalThis as unknown as { __jf: PageHelpers }).__jf = { readFields, errorQuestions };
}
