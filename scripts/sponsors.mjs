// Who sponsors VectorBench and when, read from site.config.mjs. A sponsor is
// { name, href, from, until, founding }, with dates as YYYY-MM-DD (UTC, both
// days included). The pages show a sponsor only inside its dates, always
// labelled "Sponsor"; /independence goes on naming one after it ends,
// because it paid.

/** Today as YYYY-MM-DD. `site.today` stands in for the clock in tests. */
export const today = (site) => site.today ?? new Date().toISOString().slice(0, 10);

const listed = (site) => (site.sponsors ?? []).filter((sponsor) => sponsor?.name && sponsor.from && sponsor.until);

/** The sponsors to show now, in the order they are listed. */
export const activeSponsors = (site) => listed(site).filter((sponsor) => sponsor.from <= today(site) && today(site) <= sponsor.until);

/** Founding places not yet taken. One is taken once its sponsor is listed, before its dates begin. */
export const foundingLeft = (site) => Math.max(0, (site.sponsorOffer?.slots ?? 0) - listed(site).filter((sponsor) => sponsor.founding).length);

const month = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Every sponsor that has started, for "Who has paid": { name, href, what }. */
export const paidSponsors = (site) =>
  listed(site)
    .filter((sponsor) => sponsor.from <= today(site))
    .map((sponsor) => ({
      name: sponsor.name,
      href: sponsor.href,
      what: sponsor.until < today(site) ? `Sponsor from ${month(sponsor.from)} to ${month(sponsor.until)}.` : `Sponsor since ${month(sponsor.from)}.`,
    }));
