import * as cheerio from "cheerio";

const BLOCKS = "p, div, h1, h2, h3, h4, h5, h6, ul, ol, section, article, header, footer, table, tr";

/** Readable plain text from a job description's HTML (lists become "- " lines). */
export function htmlToText(html: string): string {
  // Greenhouse double-encodes: the HTML arrives entity-escaped ("&lt;p&gt;").
  const source = /&lt;\/?[a-z]/i.test(html) ? cheerio.load(html).text() : html;
  const $ = cheerio.load(source);
  $("script, style").remove();
  $("br").replaceWith("\n");
  $("li").each((_, el) => void $(el).prepend("\n- "));
  $(BLOCKS).each((_, el) => void $(el).append("\n\n"));
  return $.root()
    .text()
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
