# Outreach pipelines (from an idea to conversations with people)

## What this is
job-finder already runs one kind of outreach: find job offers, tailor a CV, apply, watch for replies.
I want the general version of that process, so I can run it for other goals too: selling a product to
companies, finding collaborators, looking for clients for my services. A job search should end up as
just one kind of campaign.

I ran this process by hand once, selling a SaaS to ~70 companies, and it worked. This document describes
that process so you can design it into this repo. **You decide the architecture, data model,
technologies and channels.** First study how the repo works today and reuse what fits, as long as the
result makes sense for the whole platform. Before writing code, propose a design and wait for my OK.

## The pipeline
1. **Idea / goal.** What I'm offering or looking for, who it's for, and what a "yes" looks like
   (a call, a reply, a sale). This defines the campaign.
2. **Target profile.** Which kind of person or organization fits, and why. Written down so the
   search and the messages can use it.
3. **Find targets.** Build a list of real people or organizations that match, with their public
   contact details and how each was found. Rank them by fit. Research notes per target are valuable:
   a list without context makes bad messages.
4. **Verify.** Scraped or automatically gathered data is unreliable. Each target's data needs a way to
   be checked and corrected by a human, and must be marked as unverified until then. When in doubt,
   leave a field empty rather than use something wrong.
5. **Personalize.** Each target gets something made for them, not a mail merge with their name. When I
   sold the SaaS, each company got a private demo link with its own branding. What fits depends on the
   campaign. The system should allow per-target material, not only per-target text.
6. **Contact.** Reach each target through whichever channel they have. Several channels per campaign,
   chosen per target from what's available, with a fallback when the preferred one doesn't exist.
7. **Track.** Record everything that happens per target: sent, delivered, opened, read, visited,
   replied, bounced. Keep the raw event and when it happened.
8. **Wait and follow up.** If there's no answer, follow up after a set number of days, with a
   different, shorter message. Cap the number of follow-ups. Stop as soon as they answer.
9. **Answer.** Classify every reply (interested, not interested, asks for something, automatic, bounce)
   and suggest a reply for me to review. Keep the whole conversation per target, across channels.
10. **Follow the process.** Each target moves through stages (not contacted → contacted → engaged →
    meeting → won / lost). I need to see where each one is, what's pending, and what to do next today.
11. **Learn.** Record objections and what people tell me, per campaign. Show patterns: reply rate per
    channel, common objections, which messages work. In my run, most "no" answers were "we already built
    our own with AI", and that changed how I'd pitch.

## Rules learned from doing it by hand
- **A human approves anything that reaches a person.** The system drafts and prepares. It never sends a
  first message, a follow-up or a reply on its own unless I explicitly turn that on for a campaign.
- **Never invent facts.** No made-up clients, references, results or claims, the same as the CV truth
  rule this repo already has. When someone asks for references I don't have, the honest answer worked
  better than a polished one.
- **Messages must read like a person wrote them.** Short, specific to the target, one clear ask. No
  corporate filler, no semicolons.
- **Respect the channel.** Space out sends, keep volumes low, and don't put my personal accounts at
  risk of being banned or marked as spam. Prefer official, sanctioned ways of using each channel.
- **Give an easy way out.** Follow-ups say they can tell me no and I'll stop. When someone says no or
  asks me to stop, mark them and never contact them again in that campaign.
- **Tracking lies sometimes.** Email security scanners open links automatically, link previews fetch
  pages, and many people hide read receipts. Separate real human activity from automated hits, and
  treat "not read" as "unknown", not as "ignored".
- **Some signals shouldn't be mentioned to the target.** Use them to decide when and whether to follow
  up, but messages never reveal that I saw a visit or a read time.
- **Targets' data is private.** Their names and contact details are mine to use for this campaign, not
  something to commit to git, log publicly, or share with other services without reason.
- **Avoid irreversible actions.** Sending, deleting, or changing anything outside the system gets
  confirmed. A send that's interrupted halfway must be safe to resume without contacting anyone twice.

## What I want from you first
1. Read the repo and tell me which existing parts map to which steps above, and what's missing.
2. Propose how campaigns, targets, messages, events and stages fit into the current model. Make job
   applications one campaign type, without breaking what works today.
3. Propose an order to build it in: the smallest useful version first, which I would expect to be a
   list of targets, drafts I approve, tracking of replies, and a "what to do today" view.
4. Point out decisions only I can make, and any risk (legal, platform terms, privacy) you see.
