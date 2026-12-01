# Boiler Room

Seven AI desks research a stock, debate each other, vote, and hand you a decision memo with a trade ticket.
You approve the ticket and the Dealer works the order in slices.

Real market data, free and without API keys: US stocks from **Yahoo Finance** and **SEC EDGAR**, crypto from **Binance**.
Execution is **paper only**: approved tickets are simulated and saved, nothing is sent to a broker.
An offline demo mode with fictional companies is still there (`MARKET_PROVIDER=demo`).

## Where each desk gets its data

| Desk | Stocks | Crypto |
|---|---|---|
| Market Analyst | Yahoo analyst ratings, Yahoo news headlines, 1-month move vs the S&P 500 | Binance taker buy/sell share, Yahoo news, 1-month move vs Bitcoin |
| Filings Specialist | SEC 10-K figures: free cash flow vs net income, receivables vs revenue, latest 10-K/10-Q | Not applicable (no audited accounts) |
| Fundamental Analyst | Yahoo analyst target price, operating margin, return on equity, net debt / EBITDA | Price vs its own 1-year average, high and low |
| Technical Analyst | 200 and 50 day averages, RSI 14, volume on up vs down days (Yahoo candles) | Same, from Binance candles |
| M&A Specialist | SEC 13D (activist) and merger filings in the last year, EV/EBITDA, market value (an estimate) | Not applicable |
| Risk and Leverage | 30 day realised volatility: size, leverage, stop | Same, leverage always 1x |
| Dealer | 20 day average volume and dollar volume: slices, days, slippage | Same, from Binance volume |

More sources (all free, `server/data/news.js` and `server/data/coingecko.js`):

- **News for the Market Analyst**, merged and de-duplicated, newest first: Yahoo Finance, **Google News** (its official
  RSS search, per stock or coin), the **Financial Times** (markets and companies feeds) and **Investing.com** (stock
  market and crypto feeds), plus **Crypto Jungle** (cryptojungle.co.il) for coins. Section feeds are filtered to the
  headlines that name the ticker or company. A feed that fails or blocks us is skipped (Crypto Jungle's Cloudflare
  currently blocks the server, so it is skipped until they allow it).
- **CoinGecko for coins:** market cap and rank, fully diluted value, circulating, total and maximum supply, all-time
  high, volume across all exchanges, sectors and community votes. The Filings desk now reads the **token supply** (how
  much is circulating, hard cap or not, dilution still to come), Fundamental adds rank and distance from the all-time
  high, the Market Analyst weighs the community vote, M&A shows the sector and the Dealer compares Binance volume with all
  exchanges. Optional `COINGECKO_API_KEY` (a free demo key) raises the rate limit.
- Not included: Google Finance and Finviz have no API and do not allow scraping (Finviz Elite's paid export could be
  added later).

**Second layer** (all free and keyless; each one optional, time-capped, and paused for 6 hours after a block, so a slow
or blocked source is skipped, never fatal):

| Desk | Stocks | Crypto |
|---|---|---|
| Market Analyst | StockTwits bullish/bearish tags, GDELT tone of world news (7 days) | Crypto Fear & Greed (alternative.me), StockTwits, GDELT |
| Filings Specialist | SEC Form 4 insider buys and sales (read from the filings), 8-K red flags (restatement, auditor change, delisting, bankruptcy), Yahoo insider summary | Token supply (CoinGecko) |
| Fundamental Analyst | Earnings surprises (last 4 quarters), this year's EPS estimate revisions, forward P/E against the biggest companies in the same industry (Yahoo screener) | DefiLlama TVL and fees (chains and protocols) |
| Technical Analyst | Weekly trend, 3-month strength against the SPDR sector ETF, options put/call ratio | Perpetual funding and open interest (Binance futures, then Bybit, then OKX) |
| M&A Specialist | SEC full-text search for deal language, Google News deal search, FTC early termination notices, new 13G holders | Sector (CoinGecko) |
| Risk and Leverage | VIX curve (9 day, 3 month), options implied volatility, overlap with tickets approved in the last 90 days (size cut by a third above 0.7 correlation) | Deribit DVOL (BTC, ETH), Binance long share, overlap with our tickets |
| Dealer | Bid/ask spread, FINRA short volume, volume by hour | Binance order-book depth within 1% and 2%, CoinGecko depth across exchanges |

The AI brains get the same data. Check every source live with `npm run check:sources` (on the server; it needs the
network). From our DigitalOcean server, StockTwits and FINRA are behind Cloudflare blocks and pause themselves, and
DefiLlama's venture raises need a paid plan, so they are not used.

Each desk shows what it is doing while it works, and its report lists the sources it used (tap a desk).
The debate and the vote run on these real reports; the opinions are rule-based (no AI model yet).

## Hebrew (עברית)

The **עב / EN** button (header of the room, bottom corner of the code screen) switches both pages to Hebrew, right to left,
remembered in the browser. `public/i18n.js` translates the interface in place: a dictionary of phrases and sentence
templates (the most specific first; a generic shape is used only when all its parts translate), a MutationObserver for
text that appears later, and left-to-right isolates around signed numbers, percentages and prices. The round's own text
(desk reports, debate, memo, ticket) is translated on the server: `POST /api/rounds` with `lang: 'he'` builds the round in
English, saves it in English, and returns it in Hebrew (`server/engine/translate.js`, Claude at low effort, Gemini if only
that key is set). Every sentence is cached in the `translations` table, so repeated phrases cost nothing. Without an AI key
the round stays in English and says so. Switching language mid-round fetches `GET /api/rounds/:id?lang=he`. Briefs can be
written in Hebrew ("לקנות את בנק לאומי?", "מה עם אנבידיה?").

## Tel Aviv Stock Exchange

Ask about Tel Aviv shares by Hebrew name ("בנק לאומי", "טבע"), English name ("Bank Leumi"), Yahoo symbol (`LUMI.TA`) or a
Tel Aviv-only ticker (`LUMI`). The names are in `server/data/tase.js` (Yahoo cannot search in Hebrew), with each share's
New York counterpart when it is dual-listed. Yahoo quotes `.TA` shares in agorot; `server/data/yahoo.js` turns every price
into shekels, and the room writes them with ₪ (`server/engine/currency.js` sets the symbol for the desks and the ticket).
The benchmark is the TA-35, filings come from SEC EDGAR through the New York listing when there is one, and US-only
sources (FINRA, options, StockTwits) are simply missing. **Counterpart:** for a dual-listed share (Teva, Elbit, NICE, ICL,
Tower, Nova, Camtek, Ormat, Enlight, Perion, Kenon) the memo and the wire show the other listing converted at the live
dollar rate, and how far Tel Aviv trades above or below New York. A ticker typed alone (TEVA) means New York; a Hebrew name,
or a brief that mentions Tel Aviv, means the Tel Aviv share. The broker link trades US shares only.

## Market backdrop, events and chart levels

- **Regime** (`server/engine/regime.js`): VIX, the S&P 500 against its 200 day average, the 10 year yield and the
  dollar (plus the Bitcoin trend for crypto) give risk-on, neutral or risk-off. Risk-off halves the size, raises the bar
  for a Buy and trims conviction.
- **Events:** the next earnings report and ex-dividend date inside the horizon (Yahoo calendar). Earnings ahead: half
  size, and lower conviction for traders when the report is 2 days away or less.
- **Chart levels:** stops sit half an ATR beyond real support (or resistance for shorts), at least 1.5 ATR away; targets
  sit at the next real resistance (or support), or the analyst target for investors. If the reward is under 1.5 times the
  risk at those levels, the room holds.

## Scoreboard (`server/engine/scoreboard.js`)

- Every live call is graded against the real close 10 sessions later (Trader) or 60 (Investor), and so is each desk's
  stance after the debate.
- After 5 graded calls in a mode, vote weights follow the record: standard weight x (2 x hit rate), with a prior of 5
  right out of 10, limited to 0.6x to 1.5x.
- Approved tickets are replayed over real candles: target hit, stopped out, closed at the horizon (20 sessions for
  traders, 250 for investors) or still open, with P&L and book exposure.
- `GET /api/scoreboard` and `GET /api/portfolio`; the Scoreboard tab in the room shows both. Grading runs a minute
  after start and every 30 minutes.

## Brains: Rules, Claude, Gemini or Both

- **Both:** Claude and Gemini each read every desk. When they agree the desk's confidence rises (average + 5); when they
  disagree it keeps the more confident view at average - 10 and notes the other model's view. Claude writes the debate
  and the memo (Gemini if Claude fails). Needs both keys and costs about twice a single brain.


The switch in the header picks who does the thinking:

- **Rules** (default, free, instant): each desk follows fixed rules on its real data.
- **Claude** or **Gemini**: each of the seven desks is a model call that reads its own real data and the news and
  writes its view; one call writes a real debate where desks can change their minds; one call writes the
  Floor Manager's memo. A round takes roughly 20 to 60 seconds and costs a few cents.

The vote, position size, stop and ticket are always computed in code, never by the model.
If a model call fails, that step falls back to the rules version and the wire says so.
Turn a brain on by adding `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` to `.env`; without a key its button is greyed out.

Briefs can name a ticker (`NVDA`, `BTC`, `ETH-USD`) or a company or coin name (`Apple`, `Bitcoin`).

Caveats: Yahoo Finance is unofficial and can change or rate-limit without notice. SEC data covers US filers only.
Nothing here is investment advice.

## Run it

Needs **Node.js 22.13 or newer**. Nothing else (the database is SQLite, built into Node).

```bash
npm install
npm start            # http://localhost:3000
npm run dev          # same, restarts on file changes
npm test
```

Settings come from environment variables, or from a `.env` file (copy `.env.example`):

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Interface to bind |
| `DB_PATH` | `data/boilerroom.db` | SQLite file for rounds and orders |
| `MARKET_PROVIDER` | `live` | `live` (Yahoo, SEC, Binance) or `demo` (fictional, offline) |
| `SEC_USER_AGENT` | generic | SEC asks for a contact email: `BoilerRoom you@yourdomain.com` |
| `BOOK_SIZE` | `10000000` | Paper book size in dollars (Dealer slippage estimate) |
| `ANTHROPIC_API_KEY` | none | Turns on the Claude brain |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Claude model |
| `GEMINI_API_KEY` | none | Turns on the Gemini brain |
| `GEMINI_MODEL` | newest stable flash | Gemini model |
| `ACCESS_CODE` | none | **Required.** The six digit members code for the BackStage Capital gate. Unset: the room stays locked |
| `ACCESS_PASSWORD` | none | Password for the whole site (browser login box, any user name). Set it on any public server |

## Deploy to a server

**With Node directly** (keep it running with pm2, systemd or tmux):

```bash
git clone https://github.com/Turko1963/BoillerRoom.git && cd BoillerRoom
npm ci --omit=dev
cp .env.example .env        # edit if needed
npm start
# or: npx pm2 start npm --name boiler-room -- start
```

**With Docker:**

```bash
docker build -t boiler-room .
docker run -d --name boiler-room -p 3000:3000 -v boiler-room-data:/app/data boiler-room
```

Put Nginx or Caddy in front for HTTPS. Updating is `git pull` then restart.

### Automatic deploy

`scripts/deploy.sh` checks GitHub for new commits on the server's current branch. If there are any, it pulls them,
installs packages if they changed, runs the tests and restarts the pm2 app `boiler-room`, but only when the tests
pass (otherwise it rolls back). Log: `data/deploy.log`. Run it every minute from cron:

```bash
chmod +x ~/BoillerRoom/scripts/deploy.sh
(crontab -l 2>/dev/null; echo "* * * * * $HOME/BoillerRoom/scripts/deploy.sh") | crontab -
```

## The members gate

`/` is public: the BackStage Capital intro and the code screen (`public/index.html`, no room code in it).
`/room` is the Boiler Room (`server/views/room.html`), served only with a valid session.

| Method | Path | What it does |
|---|---|---|
| POST | `/api/unlock` | Body `{ code }`. Right code: 200 and a 12 hour `HttpOnly; Secure; SameSite=Lax` session cookie. Wrong: 401. More than 5 failed tries in 15 minutes from one IP: 429 |
| GET | `/api/session` | 200 with a valid session, else 401 |
| POST | `/api/logout` | Ends the session and clears the cookie (the lock button) |

A code opens the room for one page load: reloading `/room` (or opening it in another tab, or coming back with the
browser's back button) ends the session and goes back to the intro, and `/` always plays the intro and asks for the
code. The open room keeps working until then.
Every other `/api/*` route answers 401 without a session; `/room` redirects to `/`. Sessions are stored in SQLite as
SHA-256 hashes, so a deploy does not log anyone out. Every code attempt is logged (pm2 logs and the `auth_attempts` table).

### Personal codes

The same six-digit screen also takes **personal codes**. The shared `ACCESS_CODE` opens the room as a **viewer**
(everything except sending orders); a member's own code opens it with their role: **trader** (can send orders to the
broker) or **admin**. Codes are stored only as a salted scrypt hash. On the server, in the app folder:

```bash
npm run members -- add "Dana" trader    # shows Dana's code once; in a terminal, Enter clears the screen
npm run members -- reset <id>           # a new code for the same member, the old one stops working
npm run members -- list
npm run members -- disable <id>         # the code stops working, open sessions end
```

## History: Professor Bubbles

Professor Bubbles (an original underwater history teacher: a round sea sponge with glasses and a sailor cap), on the right of the floor as the Scout's mirror, opens the History class: every brief given to the room,
newest first, with its call, conviction, mode and brain, and what would have happened if we had opened the position
the room offered, approved or not. Each ticket is replayed over the real daily prices since the call with the same rules
as the paper portfolio (first touch of the stop or target closes it, else marked at the last price; closed at the end of
the holding period). Hold calls show how the price moved while we stayed flat. Demo rounds are listed without results.
The top of the class sums it up: tickets offered, won, lost, open, the result as a % of the book, best and worst.
`GET /api/history?limit=100` (`history()` and `replay()` in `server/engine/scoreboard.js`).

## Bull vs Bear (add-on)

A bull and a bear fight in a strip under the room, following what the desks say, and one is knocked out when the
Floor Manager decides (Buy: the bull wins, Short or Sell: the bear wins, Hold: a draw). In the intro, the bull knocks
the bear out before the BackStage Capital logo forms from where the bull bursts.

- **Component:** `public/bullbear/` (`bullbear.js`, `bullbear.css`, `assets/`, its own `README.md` and `demo.html`),
  unchanged from the supplied package.
- **Adapters, the only files that call it:** `bullbear-adapter.js` (room) listens to the room's `boilerroom:*` window
  events (`brief`, `scout`, `report`, `speak`, `change`, `vote`, `decision`); `bullbear-intro.js` (intro) receives hooks
  from the film. `bullbear-boilerroom.css` places the strip and maps the theme colours.
- **Score:** for each side, the sum of confidence x vote weight over the desks that have reported, in the current mode
  (learned weights when the scoreboard has them).
- **Flag:** `BULLBEAR=on|off` in `.env` (default on), or `data/features.json` with `{"bullbear": false}`, which is
  re-read every few seconds: no deploy, no restart. With it off, `/` and `/room` are served exactly as without the add-on.
- **Safety:** if the component fails to load or throws, the strip is removed and the room carries on; if the intro fight
  never finishes, the film resumes on its own after 15 seconds.
- **Pictures:** `assets/bull.webp` and `assets/bear.webp` are watermarked stock previews used as placeholders. Replace
  them with the licensed files (same size and pose) before anyone outside the company sees the site. The intro is on
  the public page.

## Volatility alert (the bell)

The bell above the Technical Analyst watches one symbol (Oil, WTI, by default; also Brent, Gold, BTC, ETH or any stock) for a big
move coming. `server/engine/volwatch.js` runs five checks, each met or not:

1. **Fear index**: OVX (oil), GVZ (gold), VIX (stocks) or Deribit DVOL (BTC, ETH) above its alarm level or up 20% in 5 days.
2. **Futures curve**: front month against the next (Yahoo contracts such as `CLZ26.NYM`), a 1 point move in 5 days or a flip.
   Without a curve: daily swings 1.8x their 60 day norm.
3. **Event calendar**: EIA and API inventories, the rig count, Fed decisions, OPEC+ meetings in the news, earnings.
4. **Crowded positioning**: CFTC managed-money net position in the top or bottom 10% of 3 years (`server/data/cftc.js`),
   or lopsided Binance futures accounts for coins.
5. **Geopolitics and news**: three or more escalation headlines in 2 days (Google News).

3 or more = alert. `public/watch.js` (on the room and the code screen) asks the server every 2 minutes with a watch key it keeps
in the browser, so it keeps working after logout while a tab is open. An alert rings like a phone (Web Audio), shows a system
notification and makes the bell ring. Browsers allow sound only after a click on the page; the notification needs no click.
API: `POST /api/watch {symbol}` (members), `GET /api/watch/:key` and `DELETE /api/watch/:key` (the key alone, nothing else).

## Accuracy: how the AI is kept honest

- **Each brain is graded on its own** (Scoreboard tab, "Brains"): Rules, Claude, Gemini and Both, calls right and the average edge.
  The AI brains are only graded going forward: a model may already know what happened in past years, so a backtest of the AI
  on history would flatter it.
- **The words, not just the numbers** (AI brains only): the Filings desk gets the risk-factor sentences that are new since
  last year's 10-K (and how many were dropped), the Fundamental desk the latest earnings press release (8-K item 2.02,
  exhibit 99.1). `server/data/sec.js`: `riskChanges`, `earningsRelease`.
- **Fact-checker:** one more AI call checks every desk finding against that desk's own data; unsupported findings are
  corrected or replaced by the rules finding, and the wire says how many (`round.brain.factCheck`).
- **Memory:** each AI desk sees its graded record in this mode, its past calls on this ticker and its latest mistakes
  (`deskMemory` in `server/engine/scoreboard.js`).
- **Devil's advocate:** the AI debate must include one desk arguing against the majority, and the majority answering.
- **Base rate** (every brain, `server/engine/baserate.js`): how the price moved over the holding period after past days that
  looked like today; shown on the wire and given to the AI debate (`round.baseRate`).
- **Disagreement means a smaller position:** with Both, if Claude and Gemini agree on fewer than 60% of the desks, the size
  is cut to 60% and the memo says so (`splitBrains` in `server/market/live.js`).

## The crowd

The crowd button (top right of the floor) lights up after the vote and shows what traders and social media
think, next to the room's call (`server/engine/crowdview.js`, `GET /api/crowd/:ticker?assetClass=&call=&name=`):

- **Reddit buzz** from ApeWisdom (WallStreetBets, r/stocks, crypto subreddits): rank, mentions and their change in 24 hours.
  It measures attention, not direction, so it counts for "buzz", not for the lean.
- **Stocks:** the options crowd (put/call ratio), news headline tone. **Coins:** CoinGecko voters, Binance futures accounts long
  against short, Fear & Greed, news tone.
- Verdict: agrees, disagrees or half agrees with the room, with a warning when the crowd is one-sided.
- Not used: X / Twitter (no free API), Reddit itself, StockTwits and Bluesky (they block servers). In their place: short sellers
  and the market mood (VIX) for stocks, Binance top traders and the funding rate for coins.

## Sounds

`public/sfx.js` is one small Web Audio synth shared by both pages; nothing is a recording and nothing is copied. It starts on
the first click or key (browser rule) and a speaker button in the header (and on the code screen) turns it on or off,
remembered in localStorage. Off silences everything except the volatility alert.

- **Alert ringtone:** an original marimba phrase in E major that repeats like an incoming call, with an incoming-call screen
  (big Silence button) and vibration on phones. It rings only on a NEW alert (calm or watch to alert), never when a watch is
  turned on, and stops on Silence or after about 30 seconds.
- **Clicks and typing:** a soft key tick. **Robots:** R2-style chirps while each desk works (a voice per desk), a blip per vote
  and a chord for the decision. **Bull vs Bear:** a whoosh on each charge, the hit, a bull snort or bear growl, a short win
  phrase (from `bullbear-adapter.js` and `bullbear-intro.js`; the component is unchanged).

## How a decision is made, and how it is checked

See `docs/audit.md` for the full flow. In short, and all of it visible in the Decision memo:

- **Checks before the debate** (`server/engine/checks.js`): a valid price, a price no older than 5 days (2 for coins), at
  least 60 days of history, no jump over 50% from the last close, a share, fund or coin (not an index), and at least $1m traded
  a day. A failed check is a deterministic veto: the call becomes Watch or No action whatever the vote, and the memo says
  which rule, its limit and the value. Headlines and filing passages that try to give instructions are dropped and listed.
- **Sources:** every round lists where its numbers come from, as of when, and how fresh (live, delayed up to 15 minutes, last
  close, filing date). Only the price and its history are critical; a missing optional source switches off what needs it.
- **The vote in full** (`round.vote`): each desk before and after the debate, its weight, its points, the weighted score,
  the buy and short lines (+0.12 and -0.12; +0.20 to buy in a risk-off market), what the vote said, and every rule that
  overruled it. The Bulls/Bears bar is Σ bull points / (Σ bull + Σ bear points); hold votes are not in the bar but count in the
  score. Conviction is the margin of the vote, not a probability. Rules is labelled as a deterministic engine; the seven
  views of one AI model are labelled as correlated.
- **Directions:** Buy; Short (Trader mode, a new short position); Sell (Investor mode: sell or avoid a holding, not a short,
  so no entry, stop or target); Watch (a vetoed trade, with the price that would make it worth it, or a lean); No action.
  The Trade plan adds the horizon, the benchmark, the trigger, the invalidation, a bullish and a bearish scenario, the data
  freshness, and the expected excess return ("not measurable yet" until enough calls are graded). An analysis, not advice.
- **Prediction log** (`server/engine/predictions.js`, table `predictions`): every decision once, with the time, the system
  version, the inputs, the outputs, and the horizon and benchmark it will be graded on. Each entry chains to the one before
  with a hash; the database refuses UPDATE and DELETE. `GET /api/predictions/verify` recomputes the chain.
- **Grading** (`server/engine/scoreboard.js`): at each decision's own horizon (the far end of the ticket's window; the near
  end for Investor tickets), against its benchmark over the same days, net of costs (0.1% a trade for stocks, 0.2% for coins,
  3% a year to borrow for a short; all three are our assumptions, `server/execution/assumptions.js`). The Scoreboard shows
  the average against the benchmark and a calibration table of conviction bands.
- **Validation** (part 2 of the spec): graded decisions are split by the date they were made, fixed in advance
  (`SPLITS` in `assumptions.js`: train before 2027-01-01, calibration to 2027-04-01, test after). Only the training period
  teaches the desks' vote weights; the bands are read on the calibration period and shown on the test period, never fitted
  to it. Delisted or vanished names are counted as ungradable, never dropped. "Against doing something simple" compares the
  room with buy and hold, the benchmark and no action, in % and in R, per brain, and with each desk left out of the logged
  vote (the crowd does not vote, so it has no ablation). Under 10 decisions a figure is "not enough data". At decision time
  the memo shows the conviction's band with its sample size and interval, or "not enough data".
- **Costs per broker:** `GET /api/rounds/:id/execution?profile=` applies an execution profile (No broker by default,
  Colmex Israel CFD by hand, every Colmex term unknown) without touching the decision: an unknown cost means no net figure and
  no claim of an edge; assumed costs are labelled a hypothesis.
- **Names:** one company whose whole name matches wins ("Apple"); several different companies get a question with the options
  (HTTP 409); a company with no prices for two weeks is reported as possibly delisted; Twitter is reported as no longer trading.

## Scanner

`server/engine/scanner.js`, `GET /api/scan`, shown in the Wire pane when the room is idle ("Scan the list").
- **Universe:** an explicit list (`UNIVERSE`, or `SCAN_UNIVERSE=AAPL,NVDA,...`), plus the watch list (`/api/watchlist`, at
  most 20 names). At most 40 names a scan.
- **Cheap stage, no AI:** the same data checks as a round (tradable, fresh, 60 days of history, $1m a day), the move against
  the name's own volatility, a catalyst with its source and time (an earnings date within 14 days from Yahoo's calendar, a
  headline from the last 48 hours that names the company; headlines that give orders are dropped), and the round-trip cost
  under the selected profile ("unknown" for Colmex, none for No broker). A Tel Aviv share and its New York twin are kept once.
- **Ranking:** hypotheses resting on a dated catalyst from a named source ("measured") first, then a bare unusual move
  ("unverified", cause unknown), each by attention. No expected value, no recommendation.
- **Debate:** only the top N (`SCAN_TOP_N`, default 3), only when a person clicks. A debate from the scanner with an AI
  brain counts against a daily budget (`SCAN_AI_BUDGET`, default 3; shown on the page; 429 when used up). Rules is free.

### Opportunity engine (in progress)
- **Universes:** `core`, `us-large` and `ta35`, files in `server/universes/` with their source, date and status. A list
  marked unverified says so on the page.
- **Stage 1:** six frozen rules (breakout, pullback, relative strength, gap-and-hold, oversold, breakdown), allowed or
  blocked by the regime of each market (from SPY, TA-35, BTC). With nothing allowed: "No opportunity today" and why.
- **Signal log:** every setup, once per name, rule and completed session, append-only with a hash chain; graded 10 sessions
  later against the benchmark after assumed costs. Per rule version: sample size, hit rate, win and loss, expectancy with a
  95% interval, drawdown. A rule whose interval is wholly below the benchmark after 30 signals is demoted (blocked).
  `GET /api/signals`, `/api/signals/stats`, `/api/signals/verify`. The server scans every universe every 4 hours.

## Trade plan

Every round carries `round.tradePlan` (`server/engine/plan.js`): what a person, or another agent at the broker, needs to
place and manage the trade by hand. Nothing is sent anywhere. The **Trade plan** tab shows it next to the memo:

- **Entry** at market (or a limit zone of ±0.25R), **stop loss** from the ticket, and the size for your account: risk 1% of
  it on 1R (account and risk % are typed in the tab and remembered in the browser).
- **All in, managed** (method C of the backtest): take profit 1 on half at +1.5R, stop to break-even after a close at +1R,
  take profit 2 at the target or a trailing stop 2 ATR behind the best close, time stop after 10 sessions under +0.5R, out
  after 30.
- **Scale in** (method D): half now, the second half if the price moves 0.5R against us with the same stop (the whole trade
  then risks 0.75R), everything off at the target, time stop after 10 sessions.
- The 10 year test result of each method, a price ladder, and warnings (earnings within 5 sessions, coins, investor mode,
  a thin reward). A Hold shows the levels the desks are watching instead.
- **Copy for the broker agent** copies the plan as plain English text; **Save image** downloads it as a PNG (in the language
  on screen). 1R is the distance from the entry to the stop.

The broker link below is on hold: it is off unless `BROKER=paper` or `BROKER=ctrader` is set.

## The broker (paper first, then cTrader demo)

`BROKER=paper` runs the broker link on a **paper broker** (`server/broker/paper.js`): the same interface as
cTrader, filled on real prices, in its own database (`data/paper.db`, starting at `PAPER_BALANCE`, $1,000). Every rule, the
position manager and the Scoreboard run unchanged, so the demo weeks start before cTrader approves the app. Fills are
cautious: buyers pay half a 0.04% spread, $0.02 a share commission each way, orders only while the US market is open, and a
price through the stop closes at that price (checked every 5 minutes). The header chip and the order card say PAPER.
`BROKER=ctrader` switches to the cTrader account below (the paper history stays in `data/paper.db`).

### cTrader demo

`server/broker/ctrader.js` talks to the cTrader Open API (JSON over WebSocket, `wss://demo.ctraderapi.com:5036`);
`server/broker/service.js` holds the rules and the position manager. It is used only with the live market and when
`CTRADER_CLIENT_ID`, `CTRADER_CLIENT_SECRET` and `CTRADER_REDIRECT_URI` are in `.env`. `CTRADER_ENV=demo` (the default) links
demo accounts only; going live is an owner decision (`CTRADER_ENV=live`), not a code change. `CTRADER_LOGIN` picks one account
when there are several.

- **Connect:** an admin (own code) taps the DEMO chip in the header, or "Connect cTrader demo" in the Positions tab. cTrader asks
  the account owner in a new tab and sends the browser back to `/api/broker/callback`. The tokens stay on the server, encrypted
  with a key from the app secret, and are refreshed before they expire. Keys and tokens never reach the page.
- **Send:** the Decision memo shows the order at the broker under the ticket: symbol, size, stop, risk, position value, and the
  plan. "Send to broker" asks for a second tap to confirm, then places a market order with its stop at the broker.
  "Paper only" keeps the old paper fill. Viewers (the shared code) see everything but cannot send.
- **Rules on every order** (checked again at send, at the price then): risk 1% of the balance, at most 5% open risk and 5 open
  trades, no new trade after -3% today or -6% this week, none within 5 sessions of earnings (Yahoo's calendar), no crypto
  (no edge in the backtest), trader mode only, position value at most 4 times the balance. If the smallest size the broker
  allows risks more than 1%, the order is blocked rather than enlarged.
- **Position manager** (every 5 minutes in market hours): method C by default, as backtested in `server/engine/manage.js`.
  Half off at +1.5R during the day; in the last 15 minutes of the session, stop to break-even after +1R, trailing 2 ATR once
  half is off, time stop after 10 sessions under +0.5R, out after 30, out the session before earnings. These protective moves
  are automatic. Method B (safe mode, `POST /api/broker/method`) starts with half and asks before adding the second half.
- **Positions tab:** balance, equity, today and this week, open risk, each position with a stop-to-target bar and the next step,
  Close half / Close / Close all. Fills, stop moves and closes (also the manager's) appear as toasts with a sound.
- **Room vs benchmark** (top of the Scoreboard, once the broker is linked): the account since the first day of the demo against
  the S&P 500 over the same days (with a day-by-day line), and the closed trades in R (win rate, average, profit factor,
  worst drawdown) next to the 10 year backtest of the same method. P&L comes from the broker's own deals (swap and commission
  included). It gives a verdict only after 4 weeks and 20 closed trades; live money stays the owner's decision.

## How it fits together

```
public/index.html        Public: the BackStage Capital intro and members code screen
server/views/room.html   The Boiler Room (one file, no build), served at /room behind a session
server/auth.js           Members gate: code check, sessions, rate limit, attempt log
server/index.js          Entry point: config, database, starts the server
server/app.js            Express app: serves public/ and the /api routes
server/engine/case.js    Demo desk reports, and decide(): debate, vote, decision, ticket (shared)
server/engine/desks.js   The seven desks on real data, one function each
server/engine/indicators.js  RSI, moving averages, volatility
server/market/live.js    Live provider: finds the ticker, gathers data in parallel, runs the desks
server/data/             Data clients (with caching): Yahoo Finance, Binance, SEC EDGAR, news feeds, CoinGecko,
                         crowd (StockTwits, GDELT, Fear & Greed), DefiLlama, derivatives (futures, DVOL, order
                         books), FINRA, FTC
server/ai/               Claude (official SDK) and Gemini (REST) clients: one structured JSON call each
server/engine/ai.js      The AI brain: desk prompts and data, the debate, the memo, fallbacks
server/engine/team.js    The seven desks, modes and vote weights
server/engine/execute.js Paper fills for an approved ticket
server/engine/random.js  Seeded random helpers (same brief = same round)
server/market/demo.js    Demo provider: fictional names, prices, movers, candles
server/broker/           cTrader Open API client, and the broker service (rules, sizing, position manager)
server/store/db.js       SQLite: rounds and orders
test/                    API and engine tests (node --test)
```

## API

| Method | Path | What it does |
|---|---|---|
| GET | `/api/health` | `{ ok, market, brains }`: market is `live` or `demo`; brains lists which are set up |
| GET | `/api/market/movers` | Top stock and crypto gainers and losers for the tape |
| GET | `/api/market/chart/:ticker` | 56 daily candles, last price, session open |
| GET | `/api/market/performance/:ticker` (`?assetClass=stock` or `crypto`) | Asset performance: today, this week, month to date, 1/3/6 months, year to date, 1, 2, 3 and 5 years and since the first day (IPO, or the Binance listing for coins), against the S&P 500 or Bitcoin, plus the 52 week range |
| POST | `/api/rounds` | Body `{ brief, mode, brain, lang?, idempotencyKey?, origin? }` (`mode` is `trader` or `investor`; `brain` is `rules`, `claude`, `gemini` or `both`; `origin: 'scan'` counts an AI debate against the scanner's budget). Runs the room and returns the full round. Saved once per idempotency key. 422 if no ticker is found, 409 when a name is ambiguous, 429 when the scanner's AI budget is used up, 502 if a data source is down. |
| GET | `/api/rounds?limit=20` | Recent rounds (summary) |
| GET | `/api/rounds/:id` | One round, with its order if executed |
| POST | `/api/rounds/:id/execute` | Approve the ticket: paper fill in slices at the current price. 409 if the call was Hold or it was already executed. |
| GET | `/api/orders?limit=50` | Executed paper orders |
| GET | `/api/predictions?limit=50`, `/api/predictions/:roundId` | The prediction log: latest entries; one decision's full input and output |
| GET | `/api/predictions/verify` | Recomputes the hash chain: `{ ok, n, brokenAt }` |
| GET | `/api/execution/profiles`, `/api/rounds/:id/execution?profile=` | The execution profiles (default `nobroker`); one decision under one profile, computed on demand, never saved into the round or the log |
| GET | `/api/scan?profile=&symbols=` | The scanner's cheap stage (live data only; 400 in demo): ranked candidates, what was left out and why, the AI budget |
| GET, POST, DELETE | `/api/watchlist`, `/api/watchlist/:symbol` | The watch list (POST `{ symbol, note? }`) |
| GET | `/api/broker/status` | Broker link: demo or live, linked, balance, equity, today and this week, open risk, limits, the viewer's role |
| GET | `/api/broker/connect`, `/api/broker/callback` | Admin: link the cTrader account (OAuth, with a one-time state) |
| POST | `/api/broker/preview` | Body `{ roundId }`: the order the broker would get, with every rule checked (`blocked` lists what stops it) |
| POST | `/api/broker/orders` | Trader or admin. Body `{ roundId, previewId }`: send it (all rules again). 409 if blocked, expired or moved |
| GET | `/api/broker/positions` | Open positions with R, P&L and the next step; recently closed |
| POST | `/api/broker/positions/:id/close` | Trader or admin. Body `{ part: 'half' or 'all' }` |
| POST | `/api/broker/positions/:id/add` | Trader or admin. Method B: the second half, once the plan says so |
| POST | `/api/broker/close-all`, `/api/broker/method`, `/api/broker/disconnect` | Close every position; method `B` or `C` (admin); unlink (admin) |
| GET | `/api/broker/benchmark` | The demo against the S&P 500 since its first day, trades in R against the backtest, and a verdict once there is enough |
| GET | `/api/broker/log?since=` | What the broker link did, for the toasts |

A round contains: `tk`, `name`, `p` (last price), `R` (each desk's report: stance, confidence, headline, findings),
`M` (the tile value and format for each desk), `ANN` (chart lines), `debate`, `changes`, `tally`, `call`, `conv`, `why` and `ticket`.

## Roadmap

1. **More data:** Finnhub (free key) for richer news and earnings dates; non-US filings.
2. **Live streaming:** stream AI desk results to the page as each finishes, instead of after the whole round.
3. **History and portfolio views** in the frontend, on top of `/api/rounds` and `/api/orders`.
