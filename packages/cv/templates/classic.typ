// Classic single-column CV. Data comes from cv.json (a @jf/core CvDocument).
// Single column, real text, no tables or icons for key facts: ATS parsers read it reliably.
#let cv = json("cv.json")
#let b = cv.basics
#let lang = cv.at("lang", default: "en")

#let labels = (
  en: (
    summary: "Summary", experience: "Experience", projects: "Projects", skills: "Skills",
    education: "Education", languages: "Languages", certifications: "Certifications",
    present: "Present", other: "Other",
    months: ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"),
  ),
  es: (
    summary: "Perfil", experience: "Experiencia", projects: "Proyectos", skills: "Habilidades",
    education: "Educación", languages: "Idiomas", certifications: "Certificaciones",
    present: "Actualidad", other: "Otros",
    months: ("Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"),
  ),
)
#let l = labels.at(lang, default: labels.en)

#set document(title: b.name + " — CV", author: b.name)
#set page(paper: "a4", margin: (x: 1.6cm, y: 1.4cm))
#set text(font: ("Libertinus Serif", "New Computer Modern"), size: 10pt, lang: lang)
#set par(justify: false, leading: 0.55em)
#show link: set text(fill: rgb("#1a4d8f"))

#let month(ym) = if ym == none { none } else {
  let parts = ym.split("-")
  [#l.months.at(int(parts.at(1)) - 1) #parts.at(0)]
}
#let span(start, end) = [#month(start) – #if end == none [#l.present] else [#month(end)]]

#let section(title) = {
  v(0.7em)
  text(size: 11pt, weight: "bold", upper(title))
  v(-0.6em)
  line(length: 100%, stroke: 0.5pt + luma(150))
  v(0.1em)
}

#align(center)[
  #text(size: 20pt, weight: "bold", b.name) \
  #if b.at("headline", default: "") != "" [#text(size: 11pt, b.headline) \ ]
  #let contact = (b.email, b.at("phone", default: none), b.at("location", default: none)).filter(x => x != none)
  #contact.join("  ·  ")
  #if b.links.len() > 0 [\ #b.links.map(x => link(x.url, x.label)).join("  ·  ")]
]

#if b.at("summary", default: "") != "" {
  section(l.summary)
  b.summary
}

#if cv.experiences.len() > 0 {
  section(l.experience)
  for e in cv.experiences {
    grid(
      columns: (1fr, auto),
      [*#e.title* — #e.company#if e.at("location", default: none) != none [, #e.location]],
      text(fill: luma(80), span(e.start, e.at("end", default: none))),
    )
    v(-0.3em)
    for bullet in e.bullets [- #bullet]
    v(0.3em)
  }
}

#if cv.projects.len() > 0 {
  section(l.projects)
  for p in cv.projects {
    [*#if p.at("url", default: none) != none { link(p.url, p.name) } else { p.name }*]
    if p.description != "" [ — #p.description]
    for bullet in p.bullets [- #bullet]
    v(0.3em)
  }
}

#if cv.skills.len() > 0 {
  section(l.skills)
  let groups = (:)
  for s in cv.skills {
    let c = s.at("category", default: none)
    let key = if c == none { l.other } else { c }
    groups.insert(key, groups.at(key, default: ()) + (s.name,))
  }
  if groups.len() == 1 { groups.values().first().join(", ") } else {
    for (cat, names) in groups [*#cat:* #names.join(", ") \ ]
  }
}

#if cv.education.len() > 0 {
  section(l.education)
  for ed in cv.education {
    grid(
      columns: (1fr, auto),
      [*#ed.degree*#if ed.at("field", default: none) != none [, #ed.field] — #ed.institution],
      if ed.at("start", default: none) != none { text(fill: luma(80), span(ed.start, ed.at("end", default: none))) },
    )
  }
}

#if cv.languages.len() > 0 {
  section(l.languages)
  cv.languages.map(x => [#x.name (#x.level)]).join(", ")
}

#if cv.certifications.len() > 0 {
  section(l.certifications)
  for c in cv.certifications [- #c.name#if c.at("issuer", default: none) != none [, #c.issuer]]
}
