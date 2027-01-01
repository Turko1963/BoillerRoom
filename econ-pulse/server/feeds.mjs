// The sources. Add, remove or switch off freely, then run: npm run check
// weight: how much the source counts when choosing the lead stories (1 = normal).
// maxAgeHours: official bodies publish rarely, so their releases stay longer.
// sharedLinks: every story in this feed points to the same page, so tell them apart by title.
export const FEEDS = [
  // Official bodies
  { id: 'fed',       name: 'Federal Reserve', lang: 'en', weight: 1.3,  maxAgeHours: 96, url: 'https://www.federalreserve.gov/feeds/press_all.xml' },
  { id: 'ecb',       name: 'ECB',             lang: 'en', weight: 1.2,  maxAgeHours: 96, url: 'https://www.ecb.europa.eu/rss/press.html' },
  { id: 'boe',       name: 'Bank of England', lang: 'en', weight: 1.1,  maxAgeHours: 96, url: 'https://www.bankofengland.co.uk/rss/news' },
  { id: 'bea',       name: 'US BEA',          lang: 'en', weight: 1.3,  maxAgeHours: 96, url: 'https://apps.bea.gov/rss/rss.xml' },
  { id: 'bis',       name: 'BIS',             lang: 'en', weight: 1.1,  maxAgeHours: 96, url: 'https://www.bis.org/doclist/all_pressrels.rss' },
  { id: 'boc',       name: 'Bank of Canada',  lang: 'en', weight: 1.1,  maxAgeHours: 96, url: 'https://www.bankofcanada.ca/content_type/press-releases/feed/' },
  { id: 'snb',       name: 'Swiss National Bank', lang: 'en', weight: 1.1, maxAgeHours: 96, url: 'https://www.snb.ch/public/en/rss/pressrel' },
  { id: 'rba',       name: 'RBA Australia',   lang: 'en', weight: 1.1,  maxAgeHours: 96, url: 'https://www.rba.gov.au/rss/rss-cb-media-releases.xml' },
  { id: 'boj',       name: 'Bank of Japan',   lang: 'en', weight: 1,    maxAgeHours: 72, url: 'https://www.boj.or.jp/en/rss/whatsnew.xml' },
  { id: 'census',    name: 'US Census',       lang: 'en', weight: 1.2,  maxAgeHours: 96, sharedLinks: true, url: 'https://www.census.gov/economic-indicators/indicator.xml' },
  { id: 'sec',       name: 'SEC',             lang: 'en', weight: 1,    maxAgeHours: 72, url: 'https://www.sec.gov/news/pressreleases.rss' },
  // World press
  { id: 'wsj-mkt',   name: 'WSJ',             lang: 'en', weight: 1.15, url: 'https://feeds.content.dowjones.io/public/rss/RSSMarketsMain' },
  { id: 'wsj-econ',  name: 'WSJ',             lang: 'en', weight: 1.15, url: 'https://feeds.content.dowjones.io/public/rss/socialeconomyfeed' },
  { id: 'mw',        name: 'MarketWatch',     lang: 'en', weight: 1,    url: 'https://feeds.content.dowjones.io/public/rss/mw_bulletins' },
  { id: 'nyt-econ',  name: 'NYT',             lang: 'en', weight: 1.1,  url: 'https://rss.nytimes.com/services/xml/rss/nyt/Economy.xml' },
  { id: 'nyt-biz',   name: 'NYT',             lang: 'en', weight: 1.05, url: 'https://rss.nytimes.com/services/xml/rss/nyt/Business.xml' },
  { id: 'guardian',  name: 'The Guardian',    lang: 'en', weight: 1,    url: 'https://www.theguardian.com/business/economics/rss' },
  { id: 'economist', name: 'The Economist',   lang: 'en', weight: 1,    url: 'https://www.economist.com/finance-and-economics/rss.xml' },
  { id: 'dw',        name: 'DW',              lang: 'en', weight: 1,    url: 'https://rss.dw.com/rdf/rss-en-bus' },
  { id: 'sky',       name: 'Sky News',        lang: 'en', weight: 1,    url: 'https://feeds.skynews.com/feeds/rss/business.xml' },
  { id: 'fortune',   name: 'Fortune',         lang: 'en', weight: .9,   url: 'https://fortune.com/feed/' },
  { id: 'coindesk',  name: 'CoinDesk',        lang: 'en', weight: .9,   url: 'https://www.coindesk.com/arc/outboundfeeds/rss/' },
  // Yahoo still publishes a feed per symbol. These two are the market's own news, not a section page.
  { id: 'yahoo-spx', name: 'Yahoo Finance',   lang: 'en', weight: 1,    url: 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=%5EGSPC&region=US&lang=en-US' },
  { id: 'yahoo-ndx', name: 'Yahoo Finance',   lang: 'en', weight: .95,  url: 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=%5EIXIC&region=US&lang=en-US' },
  // Israel
  { id: 'globes-he', name: 'גלובס',           lang: 'he', weight: 1.05, url: 'https://www.globes.co.il/webservice/rss/rssfeeder.asmx/FeederNode?iID=585' },
  { id: 'globes-en', name: 'Globes',          lang: 'en', weight: 1.05, url: 'https://www.globes.co.il/webservice/rss/rssfeeder.asmx/FeederNode?iID=1725' },
  // Globes publishes a feed per section. Checked from the server: these answer with 15 stories each.
  { id: 'globes-world', name: 'גלובס',        lang: 'he', weight: 1.05, url: 'https://www.globes.co.il/webservice/rss/rssfeeder.asmx/FeederNode?iID=1225' },
  { id: 'globes-tech',  name: 'גלובס',        lang: 'he', weight: .95,  url: 'https://www.globes.co.il/webservice/rss/rssfeeder.asmx/FeederNode?iID=594' },
  { id: 'globes-re',    name: 'גלובס',        lang: 'he', weight: .9,   url: 'https://www.globes.co.il/webservice/rss/rssfeeder.asmx/FeederNode?iID=607' },

  { id: 'themarker', name: 'TheMarker',       lang: 'he', weight: 1.05, url: 'https://www.themarker.com/srv/tm-all-articles' },
  { id: 'ynet',      name: 'ynet',            lang: 'he', weight: .95,  url: 'https://www.ynet.co.il/Integration/StoryRss6.xml' },

  // Off: every one of these answers 403 from our server, with a browser user agent too, so it is the
  // data-centre address they refuse, not the client. Checked 2027-01-01 from the server itself; several
  // URLs were tried for each. They would work from a home connection, so do not switch one on from a
  // laptop and assume it runs in production. Re-test with "npm run check" on the server, never locally.
  { id: 'cnbc',      name: 'CNBC',            lang: 'en', weight: 1.05, enabled: false, url: 'https://www.cnbc.com/id/20910258/device/rss/rss.html' },
  { id: 'calcalist', name: 'כלכליסט',         lang: 'he', weight: 1.05, enabled: false, url: 'https://www.calcalist.co.il/integration/StoryRss3674.xml' },
  { id: 'bizportal', name: 'ביזפורטל',        lang: 'he', weight: 1,    enabled: false, url: 'https://www.bizportal.co.il/rss' },
  { id: 'maariv',    name: 'מעריב',           lang: 'he', weight: .9,   enabled: false, url: 'https://www.maariv.co.il/Rss/RssFeedsAsakim' },
  { id: 'israelhayom', name: 'ישראל היום',    lang: 'he', weight: .9,   enabled: false, url: 'https://www.israelhayom.co.il/rss.xml' },
  // The jobs report, CPI and PPI come from here. bls.gov refuses our address too, so the calendar still
  // carries the dates and the numbers reach us through the press (WSJ, NYT, MarketWatch) instead.
  { id: 'bls',       name: 'US BLS',          lang: 'en', weight: 1.3, maxAgeHours: 96, enabled: false, url: 'https://www.bls.gov/feed/bls_latest.rss' },
];
