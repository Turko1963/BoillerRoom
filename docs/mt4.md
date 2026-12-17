# MT4 bridge (Colmex): preview, approve one order, send it from your terminal

Status: built and tested with mocks only. **Live execution is off. No order has been sent. Nothing is deployed.**

## How it works

The EA is one bridge for every order the Boiler Room approves, whatever the symbol: it reports your account and the
specs of every symbol BackStage asks about, takes approved tickets for any of them, sends them and reports the answer.
XOM was only the first acceptance check.

```
Floor (a round with a Buy or a short)
  -> BackStage previews the exact order MT4 would send, from YOUR terminal's account and contract specs
  -> you approve that ONE order (live execution must be on, and you must be a trader or an admin)
  -> BackStage issues an immutable, signed execution ticket (expires after 120 s)
  -> the EA in your terminal claims it (once, ever), checks everything again, records the send, sends it
  -> the EA reports the broker's answer: filled (price, lots), placed, rejected (error), or needs review
```

A Buy vote, a ticket on the Floor, or a preview is never permission to trade. Previews are stored apart and are never
handed to the EA. An approval is bound to the exact values previewed (a hash of the order); if anything changed by the
time you approve (the size, a level, the symbol, the account), the approval is refused and the new preview is shown.

## Which setup fits this repo

BackStage runs on a remote server (DigitalOcean); MT4 runs on your Windows PC or a Windows VPS. So the bridge is a
**scoped, authenticated HTTPS endpoint** (`/api/mt4/ea/*`): the EA polls it with `WebRequest`, so nothing connects in to
your computer. A file bridge only works when both run on the same machine, which is not the case here.

- The EA authenticates with its own token (`MT4_EA_TOKEN`), separate from the room's login. The server keeps only a hash
  of it. The token opens the EA's five endpoints and nothing else.
- Every execution ticket is signed with HMAC-SHA256 under a second key (`MT4_TICKET_KEY`). The EA verifies the signature
  before anything else; a changed field breaks it. The EA checks its HMAC code against RFC 4231 at every start.
- Both secrets live in the server's `.env` and in the EA's inputs. They are never in code, never logged, never sent to the page.

## Safety, in layers

| Layer | Where | What it stops |
|---|---|---|
| The bridge | `MT4_BRIDGE=on` in `.env` | Off: no MT4 route exists at all |
| Live execution (server) | `npm run mt4 -- live on "<broker approval>"`, in the server's terminal only; asks you to type the account number | Off: previews only, approvals refused (403), no ticket handed out |
| Live execution (EA) | `LiveTrading` input, default `false` | Off: the EA only reports the account and specs; it never asks for a ticket |
| Allowlist | `npm run mt4 -- allow <login> <server>`, plus `AllowedLogin` and `AllowedServer` in the EA | Any other account or server: no preview, no ticket, refused by the EA |
| One approval, one order | the room, a trader or an admin, two taps naming the account | A vote, a ticket or a preview never sends anything |
| Expiry | 120 s from approval; the EA also refuses when its clock is more than 30 s off BackStage's | An old approval |
| Kill switch | the room's "Kill switch" button, `npm run mt4 -- kill on`, or a file `BackStage\KILL` in MT4's common files folder | No new submissions. Existing orders and positions are not touched. Only the server's terminal turns it off |
| Once only | the server hands a ticket out once ever (a unique claim); the EA writes a journal before sending and searches MT4's orders and history for the ticket's tag | A second EA, a restart, a repeated poll |
| Lost answers | the EA reconciles every unfinished send against MT4's orders and history; still nothing -> **needs review** | A retry that could double the order |

## What the preview shows

Account and server, the exact Colmex symbol, side, order type (market), quantity in lots (and whether it was rounded down
to the lot step, and from what), entry terms (at market, the deviation asked for; no fill price is promised), stop-loss and
take-profit on the broker's price grid, risk to the stop in the account's currency, margin, contract size, the broker's
quote and its time, and the expiry. It blocks, with the reason, when anything is missing or cannot be honoured:

- the terminal has not reported in 2 minutes, is not connected, or the account or AutoTrading does not allow trading (the account's
  Expert Advisor flag only warns: Colmex reports it off; the broker's answer to the first order decides)
- the account is not on the allowlist; the symbol is not mapped, not on the account, close-only, or one-sided against the order
- (market execution is sent, owner's choice 2026-12-12: Colmex uses it on every share. MT4 takes no stop with such an order, so the EA
  attaches the stop and target right after the fill, up to 3 tries; if it cannot, it closes the position at once and reports
  `protection: closed`. Every poll it also protects or closes any of its positions found without a stop, e.g. after a restart.)
- a stale quote; the broker's price more than 1% from the analysis price; a stop or target inside the broker's minimum distance
- the smallest lot risks more than the budget (0.5% of equity by default); the size is over the broker's maximum; not enough free margin

The size is never cut, rounded or changed at send time. The stop is never removed. The order type is never changed.

## Setting it up (when you decide to)

On the server, in `/root/BoillerRoom`:

```bash
npm run mt4 -- keys                       # writes new MT4_EA_TOKEN and MT4_TICKET_KEY into .env and prints them once for the EA's keys file; then pm2 restart boiler-room
npm run mt4 -- allow <your login> "<exact server name from the terminal>"
# symbols: any ticker the room trades. Previewing a ticker that is not mapped yet makes the EA list the terminal's
# matching symbols on its next report; the preview shows them. Check the right one in MT4, then map it once:
npm run mt4 -- map XOM <the Colmex symbol you checked>      # likewise for any other ticker (NVDA, AAPL, ...)
npm run mt4 -- map-colmex                 # Colmex names shares by company (Google#, Exxon#, LEUMI#): maps the 50 US and 58 Tel Aviv
                                          # shares listed in server/broker/colmex-symbols.json (read from the terminal 2026-12-12); keeps existing maps
npm run mt4 -- risk 0.5                   # % of equity to the stop, 0.1 to 1
npm run mt4 -- commission 0.1 "<source>"  # Colmex's commission a side, for the scanner's cost line (it adds the live spread)
```

Tel Aviv shares: the room analyses them in shekels, Colmex quotes them in agorot (LEUMI# 7415 = ₪74.15). The preview
picks the unit whose price matches the broker's within 1% (shekels or agorot; neither = blocked) and sends the stop and
target in that unit. For a share priced in another currency than the account, the loss per lot to the stop is taken two
ways, by MT4's tick value and by the exchange rate (Yahoo, kept 10 minutes so a preview and its approval match); the
larger one sizes the order. No rate = blocked. After the first Tel Aviv fill, compare MT4's profit per agora with the card.

Live execution stays off until you run, yourself, after Colmex confirms automated trading on the account:
`npm run mt4 -- live on "Colmex approved EA trading on <date>, <how>"`. `npm run mt4 -- live off` turns it off.

## Compile and install the EA

1. In MT4: **File > Open Data Folder**, then `MQL4\Experts`. Copy `mt4/BackStageBridge.mq4` there.
2. Open **MetaEditor** (F4), open `BackStageBridge.mq4`, press **Compile** (F7). It must end with `0 errors`. This
   creates `BackStageBridge.ex4` next to it. (It has not been compiled yet: MetaEditor does not run here. Send me any
   error it shows.)
3. In MT4: **Tools > Options > Expert Advisors**: tick **Allow automated trading** only when you go live;
   tick **Allow WebRequest for listed URL** and add your BackStage address (for example `https://161-35-208-147.sslip.io`).
4. Restart MT4 or right-click **Expert Advisors > Refresh** in the Navigator. Drag **BackStageBridge** onto any one chart.
5. Inputs: `BackStageUrl` = `https://<your BackStage host>/api/mt4/ea`; `BackStageToken` and `TicketKey` **empty**: put the two printed lines (token, then key) in `keys.txt` in MT4's common files folder,
   `...\MetaQuotes\Terminal\Common\Files\BackStage\keys.txt` (MT4 prints every input in the Experts log, so keys never go in the inputs);
   `AllowedLogin` and `AllowedServer` exactly as the terminal shows them; **`LiveTrading = false`**; `MagicNumber` 20261212.
   In **Common**, leave "Allow live trading" unticked while previewing.
6. The **Experts** tab shows `BackStage: started in PREVIEW mode`. Within a few seconds `npm run mt4 -- status` shows your
   account. Then open the XOM round in BackStage: the Decision memo shows **Order for MT4 · PREVIEW ONLY**.

Run one EA per account. A second copy is harmless (a ticket is claimed once) but pointless.

## First acceptance check: XOM on the real account

Done here with a **mock** terminal (the real one is on your computer): round `b03eea80` (Buy XOM, entry 152.54, stop 146.83,
target 188.50) previews as BUY, market, 8 lots (rounded down from 8.76 on mock specs: 1 share a lot), stop 146.83, take
profit 188.50, risk 45.68 USD; approval refused (live off); no ticket; no order. On your terminal: follow the steps above
with `LiveTrading = false`, open that round, and check that `npm run mt4 -- tickets` lists nothing and the terminal's Trade
tab shows no new order.

## What still needs verification in your terminal

- **Colmex permissions:** whether the account allows Expert Advisors and automated trading at all (some accounts do not,
  or need a request), and its written terms for EAs. The preview shows the account's own flags; the broker's agreement is yours.
- **Symbol mapping:** Colmex's exact MT4 symbol for each US share (suffixes such as `.US` or `_CFD` are common); whether it
  is a CFD, its contract size (shares per lot), lot step, minimum and maximum lot, and trading hours.
- **Execution mode:** Colmex shares use market execution: the stop goes on a moment after the fill (see above), and the fill price is the broker's.
- **Execution limits:** the stop level (minimum distance), the freeze level, the maximum deviation honoured, requotes, and
  whether stops are guaranteed (MT4 stops are not, unless the broker says so).
- **Tick value and currency:** the account currency and the tick value for each symbol (the size depends on them).
- **Comments:** whether Colmex keeps the order comment (`BS:<ticket>`); the EA finds its orders by magic number and comment.
- **Compilation:** the EA has not been compiled here; MetaEditor must report 0 errors.
- **Server time:** quote times are converted from the broker's server time with a rounded offset; check that a fresh quote
  shows as fresh in the preview.


## Automatic trading (from 2026-12-15, the owner's decision)

After each open (Tel Aviv and Wall Street), the server scans the Colmex list, asks Sonnet to review the flagged names (paid AI
at most $1 a day), runs a Rules debate on each name the review puts up for a debate, and approves the order itself ("auto").
The EA still checks and sends each ticket. Limits (in `server/engine/autotrade.js`, changed only in code): 0.5% risk per order,
at most 10 open orders in MT4, 3 new orders a day in each market (Tel Aviv, Wall Street), no new order after a 2% loss in the day, an order's value at most 20% of equity.

- `npm run mt4 -- auto on "<decision>"`, `npm run mt4 -- auto off`, `npm run mt4 -- auto` (status and the latest decisions).
- The kill switch and `live off` stop it like any order.
- It needs **EA 1.05**, which reports the open orders: replace `BackStageBridge.mq4`, compile (F7) and re-attach it (same inputs).
  Until then it does nothing and says why.
- Watchdog: `npm run watchdog` every hour from cron (`17 * * * *`). It restarts a stopped `boiler-room` or `tunnel`, checks the
  app, the tunnel, the EA and the disk, backs up the database to `data/backups` (24 hourly, 14 daily), and writes
  `data/watchdog.json`, which the room shows under the Colmex account line.

## The running record (no end date)

From the first time automatic trading is turned on (setting `auto.trial`, no end date: the owner decides when to stop), the server keeps the account's first equity
reading each day (`mt4_equity`) and every closed BackStage trade the EA reports (`mt4_closed`, EA 1.06: the last 100 days of
history with BackStage's magic number), both append-only. `GET /api/mt4/trial` and the room's line under the Colmex account show
the day, equity then and now, closed trades (wins, net after swap and commission), open positions and the AI spend. A verdict
only after 20 closed trades.
