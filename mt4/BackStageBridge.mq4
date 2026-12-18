//+------------------------------------------------------------------+
//| BackStageBridge.mq4                                              |
//| Sends ONE approved BackStage order at a time, after checking it  |
//| again here. Preview mode (LiveTrading = false) never sends.      |
//|                                                                  |
//| Flow, every PollSeconds:                                         |
//|   1. hello: report this account, its flags and the contract      |
//|      specs BackStage asks for (it previews orders on them)       |
//|   2. reconcile: any ticket this EA was sending without a result  |
//|      is looked up in MT4 orders and history; never re-sent       |
//|   3. next: at most one approved ticket, handed out once ever     |
//|   4. verify the signature, account, server, expiry, live switch, |
//|      kill switch, AutoTrading, lot step and stop distances       |
//|   5. journal (atomic file) -> server "submitting" -> OrderSend   |
//|   6. report: filled (price, lots), placed, rejected or error     |
//|   7. manage (1.07): BackStage's signed protective actions for     |
//|      its open positions: a tighter stop, half off, or a close.   |
//|      Checked here: never a wider stop, never more lots.          |
//|   From 1.09 every decision is BackStage's: this EA only checks  |
//|   and executes signed orders (market, limit, stop) and actions   |
//|   (stop, target, partial, close, cancel), and sends BackStage    |
//|   the broker's own candles and symbol list when asked. New rules |
//|   need no new EA.                                                |
//|   1.10: it can also read a page of the Tel Aviv exchange's       |
//|   disclosure site for BackStage (signed, read-only).             |
//|   The owner's hard caps (inputs below, set only in MT4): risk    |
//|   and margin per order, BackStage orders open, daily loss. The   |
//|   server can never go past them, whatever it signs.              |
//|                                                                  |
//| Secrets: the keys file (or inputs), never in code,               |
//| never printed. Add the BackStage URL in Tools > Options > Expert |
//| Advisors > "Allow WebRequest for listed URL".                    |
//+------------------------------------------------------------------+
#property copyright "BackStage"
#property version   "1.10"
#property strict
#include <stdlib.mqh>   // ErrorDescription(): the broker's reason in words, for diagnosing a rejection (EA 1.07)

input string BackStageUrl    = "https://your-backstage-host/api/mt4/ea"; // the EA endpoint (https only)
input string BackStageUrl2   = "";      // 1.09: a second address for the same server (optional); used after 3 failed polls, and back again the same way
string g_url = ""; int g_fail = 0;
input string BackStageToken  = "";      // leave empty: read from the keys file (MT4 prints inputs in the Experts log)
input string TicketKey       = "";      // leave empty: read from the keys file
string g_token = "", g_key = "";      // the keys in use: the inputs, or Common\Files\BackStage\keys.txt (line 1 token, line 2 key)
input long   AllowedLogin    = 0;       // the only account this EA may trade (must match AccountNumber())
input string AllowedServer   = "";      // the exact server name (must match AccountServer())
input bool   LiveTrading     = false;   // false = preview mode: reports the account and specs, never sends
input int    MagicNumber     = 20261212;// must match BackStage's
input int    PollSeconds     = 5;
input int    MaxClockSkewSec = 30;      // the terminal's clock against BackStage's
// 1.08: the owner's hard caps, checked here before any order that adds risk (protective actions are never blocked)
input double MaxRiskPct         = 3.0;  // the most one order may lose at its stop, % of equity
input double MaxMarginPct       = 25.0; // the most margin one order may take, % of equity
input int    MaxBackStageOrders = 12;   // BackStage's open positions and pending orders together
input double MaxDailyLossPct    = 5.0;  // no new order once equity is this far below the day's first reading

string   g_instance;
string   g_dir;
datetime g_lastWarn = 0;

//--- small helpers -----------------------------------------------------------------------------------------------------
// control characters (a tab or a newline in a broker's description) would break the JSON: they become spaces
string JsonEsc(string s) { StringReplace(s, "\\", "\\\\"); StringReplace(s, "\"", "\\\""); for(int i = 0; i < StringLen(s); i++) if(StringGetCharacter(s, i) < 32) StringSetCharacter(s, i, ' '); return s; }
string Q(string s) { return "\"" + JsonEsc(s) + "\""; }
string B(bool b) { return b ? "true" : "false"; }
// a value MT4 could not compute (NaN, inf: a closed market) goes as null, never as text that breaks the JSON
string D(double v, int d = 8) { return MathIsValidNumber(v) ? DoubleToString(v, d) : "null"; }

// StringSubstr with a length of 0 returns the rest of the string in MQL4: this returns "" instead
string Sub(string s, int start, int len) { return len > 0 ? StringSubstr(s, start, len) : ""; }
// the value of "key" in a flat JSON text: a quoted string, or a bare literal (number, true, false, null)
string JsonGet(string json, string key) {
   int p = StringFind(json, "\"" + key + "\":");
   if(p < 0) return "";
   p += StringLen(key) + 3;
   while(p < StringLen(json) && StringGetCharacter(json, p) == ' ') p++;
   if(StringGetCharacter(json, p) == '"') {
      int e = p + 1;
      while(e < StringLen(json) && StringGetCharacter(json, e) != '"') { if(StringGetCharacter(json, e) == '\\') e++; e++; }
      return Sub(json, p + 1, e - p - 1);
   }
   int e = p;
   while(e < StringLen(json)) { ushort c = StringGetCharacter(json, e); if(c == ',' || c == '}' || c == ']') break; e++; }
   return Sub(json, p, e - p);
}
// the object under "key" ({...}), or "" when it is null or missing
string JsonObj(string json, string key) {
   int p = StringFind(json, "\"" + key + "\":{");
   if(p < 0) return "";
   p += StringLen(key) + 3;
   int depth = 0;
   for(int i = p; i < StringLen(json); i++) {
      ushort c = StringGetCharacter(json, i);
      if(c == '{') depth++;
      if(c == '}') { depth--; if(depth == 0) return StringSubstr(json, p, i - p + 1); }
   }
   return "";
}
// the strings of the array under "key" (["a","b"])
int JsonStrings(string json, string key, string &out[]) {
   ArrayResize(out, 0);
   int p = StringFind(json, "\"" + key + "\":[");
   if(p < 0) return 0;
   p += StringLen(key) + 4;
   int e = StringFind(json, "]", p);
   if(e < 0) return 0;
   string body = Sub(json, p, e - p), parts[];
   if(body == "") return 0;
   int n = StringSplit(body, ',', parts);
   for(int i = 0; i < n; i++) {
      string s = StringTrimLeft(StringTrimRight(parts[i])); // in MQL4 the trim functions return the trimmed copy
      if(StringLen(s) >= 2) { int k = ArraySize(out); ArrayResize(out, k + 1); out[k] = Sub(s, 1, StringLen(s) - 2); }
   }
   return ArraySize(out);
}

// the objects of the array under "key" ([{...},{...}])
int JsonObjs(string json, string key, string &out[]) {
   ArrayResize(out, 0);
   int p = StringFind(json, "\"" + key + "\":[");
   if(p < 0) return 0;
   p += StringLen(key) + 4;
   int depth = 0, start = -1;
   for(int i = p; i < StringLen(json); i++) {
      ushort c = StringGetCharacter(json, i);
      if(c == '"') { i++; while(i < StringLen(json) && StringGetCharacter(json, i) != '"') { if(StringGetCharacter(json, i) == '\\') i++; i++; } continue; }
      if(c == '{') { if(depth == 0) start = i; depth++; }
      else if(c == '}') { depth--; if(depth == 0 && start >= 0) { int k = ArraySize(out); ArrayResize(out, k + 1); out[k] = StringSubstr(json, start, i - start + 1); start = -1; } }
      else if(c == ']' && depth == 0) break;
   }
   return ArraySize(out);
}

//--- HMAC-SHA256 (RFC 2104) on MQL4's SHA-256 ---------------------------------------------------------------------------
void Utf8(string s, uchar &out[]) { StringToCharArray(s, out, 0, WHOLE_ARRAY, CP_UTF8); int n = ArraySize(out); if(n > 0 && out[n - 1] == 0) ArrayResize(out, n - 1); }
bool Sha256(const uchar &data[], uchar &out[]) { uchar nokey[]; return CryptEncode(CRYPT_HASH_SHA256, data, nokey, out) == 32; }
string Hex(const uchar &b[]) { string s = ""; for(int i = 0; i < ArraySize(b); i++) s += StringFormat("%02x", b[i]); return s; }
string HmacSha256(string key, string msg) {
   uchar k[], m[], kp[64], inner[], outer[], ih[], oh[];
   Utf8(key, k); Utf8(msg, m);
   if(ArraySize(k) > 64) { uchar h[]; if(!Sha256(k, h)) return ""; ArrayCopy(k, h); ArrayResize(k, 32); }
   ArrayInitialize(kp, 0); ArrayCopy(kp, k, 0, 0, ArraySize(k));
   ArrayResize(inner, 64 + ArraySize(m)); ArrayResize(outer, 64 + 32);
   for(int i = 0; i < 64; i++) { inner[i] = (uchar)(kp[i] ^ 0x36); outer[i] = (uchar)(kp[i] ^ 0x5c); }
   ArrayCopy(inner, m, 64, 0, ArraySize(m));
   if(!Sha256(inner, ih)) return "";
   ArrayCopy(outer, ih, 64, 0, 32);
   if(!Sha256(outer, oh)) return "";
   return Hex(oh);
}

//--- HTTPS --------------------------------------------------------------------------------------------------------------
int Post(string path, string body, string &resp) {
   char data[], result[]; string rh;
   StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8);
   int n = ArraySize(data); if(n > 0 && data[n - 1] == 0) ArrayResize(data, n - 1);
   string headers = "Content-Type: application/json\r\nAuthorization: Bearer " + g_token + "\r\n";
   ResetLastError();
   int code = WebRequest("POST", g_url + path, headers, 10000, data, result, rh);
   if(code == -1) {
      int err = GetLastError();
      if(TimeCurrent() - g_lastWarn > 60) { g_lastWarn = TimeCurrent(); Print("BackStage: WebRequest failed (", err, "). Is the URL in Tools > Options > Expert Advisors > Allow WebRequest?"); }
      return -1;
   }
   resp = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   if(code != 200 && TimeCurrent() - g_lastWarn > 60) {
      g_lastWarn = TimeCurrent();
      if(code == 401 || code == 403) Print("BackStage: the server refused the EA (", code, "). The token must be the current MT4_EA_TOKEN (keys file or input).");
      else Print("BackStage: the server answered ", code, " on ", path, ": ", StringSubstr(resp, 0, 160));
   }
   return code;
}

//--- the journal: one file per ticket in the common files folder, replaced atomically ----------------------------------
string JPath(string id) { return g_dir + id + ".txt"; }
bool JWrite(string id, string state) {
   string tmp = g_dir + id + ".tmp";
   int h = FileOpen(tmp, FILE_WRITE | FILE_TXT | FILE_COMMON);
   if(h == INVALID_HANDLE) return false;
   FileWriteString(h, state + "|" + IntegerToString((long)TimeGMT()));
   FileFlush(h); FileClose(h);
   return FileMove(tmp, FILE_COMMON, JPath(id), FILE_COMMON | FILE_REWRITE);
}
string JRead(string id) {
   if(!FileIsExist(JPath(id), FILE_COMMON)) return "";
   int h = FileOpen(JPath(id), FILE_READ | FILE_TXT | FILE_COMMON);
   if(h == INVALID_HANDLE) return "?";
   string s = FileReadString(h); FileClose(h);
   return s;
}
// the ticket's stop and target, kept beside the journal so a restart can still protect the position
bool SWrite(string id, double sl, double tp) {
   int h = FileOpen(g_dir + id + ".sl", FILE_WRITE | FILE_TXT | FILE_COMMON);
   if(h == INVALID_HANDLE) return false;
   FileWriteString(h, DoubleToString(sl, 8) + "|" + DoubleToString(tp, 8)); FileFlush(h); FileClose(h); return true;
}
bool SRead(string id, double &sl, double &tp) {
   if(!FileIsExist(g_dir + id + ".sl", FILE_COMMON)) return false;
   int h = FileOpen(g_dir + id + ".sl", FILE_READ | FILE_TXT | FILE_COMMON);
   if(h == INVALID_HANDLE) return false;
   string v = FileReadString(h), parts[]; FileClose(h);
   if(StringSplit(v, '|', parts) != 2) return false;
   sl = StringToDouble(parts[0]); tp = StringToDouble(parts[1]); return sl > 0;
}
bool KillFile() { return FileIsExist("BackStage\\KILL", FILE_COMMON); }
// a pending order's end time (UTC seconds), beside its journal
bool UWrite(string id, long until) {
   int h = FileOpen(g_dir + id + ".until", FILE_WRITE | FILE_TXT | FILE_COMMON);
   if(h == INVALID_HANDLE) return false;
   FileWriteString(h, IntegerToString(until)); FileFlush(h); FileClose(h); return true;
}
long URead(string id) {
   if(!FileIsExist(g_dir + id + ".until", FILE_COMMON)) return 0;
   int h = FileOpen(g_dir + id + ".until", FILE_READ | FILE_TXT | FILE_COMMON);
   if(h == INVALID_HANDLE) return 0;
   string v = FileReadString(h); FileClose(h);
   return (long)StringToInteger(v);
}

//--- the order in MT4 for a ticket (open orders, then history), by magic number and comment ----------------------------
bool FindOrder(string id, int &ticket, int &type, double &price, double &lots) {
   string tag = "BS:" + id;
   for(int i = OrdersTotal() - 1; i >= 0; i--)
      if(OrderSelect(i, SELECT_BY_POS, MODE_TRADES) && OrderMagicNumber() == MagicNumber && StringFind(OrderComment(), tag) >= 0) { ticket = OrderTicket(); type = OrderType(); price = OrderOpenPrice(); lots = OrderLots(); return true; }
   for(int i = OrdersHistoryTotal() - 1; i >= 0; i--)
      if(OrderSelect(i, SELECT_BY_POS, MODE_HISTORY) && OrderMagicNumber() == MagicNumber && StringFind(OrderComment(), tag) >= 0) { ticket = OrderTicket(); type = OrderType(); price = OrderOpenPrice(); lots = OrderLots(); return true; }
   return false;
}
string Outcome(int type) { return (type == OP_BUY || type == OP_SELL) ? "filled" : "placed"; }
string TypeName(int type) { string n[] = {"BUY", "SELL", "BUYLIMIT", "SELLLIMIT", "BUYSTOP", "SELLSTOP"}; return type >= 0 && type < 6 ? n[type] : "OTHER"; }

// the broker's time less GMT, rounded to the half hour. TimeCurrent() is the last tick's time and stands still on a closed
// market, so the offset is measured only when a new tick has come in, and kept (also across restarts) in between
long g_off = 0; datetime g_offTick = 0; bool g_offSet = false;
long Offset() {
   datetime tc = TimeCurrent();
   string nm = "BS_off_" + IntegerToString(AccountNumber());
   if(!g_offSet) { g_offSet = true; g_offTick = tc; g_off = GlobalVariableCheck(nm) ? (long)GlobalVariableGet(nm) : (long)MathRound((double)(tc - TimeGMT()) / 1800.0) * 1800; }
   else if(tc != g_offTick) { g_offTick = tc; g_off = (long)MathRound((double)(tc - TimeGMT()) / 1800.0) * 1800; GlobalVariableSet(nm, (double)g_off); }
   return g_off;
}
//--- every open order in the account (ours or not), for the server's limit of 10 open at once (EA 1.05) ----------------
string Positions() {
   string s = ""; int n = 0;
   for(int i = OrdersTotal() - 1; i >= 0 && n < 50; i--)
      if(OrderSelect(i, SELECT_BY_POS, MODE_TRADES)) { s += (s == "" ? "" : ",") + "{\"symbol\":" + Q(OrderSymbol()) + ",\"type\":" + Q(TypeName(OrderType())) + ",\"lots\":" + D(OrderLots(), 4) + ",\"magic\":" + IntegerToString(OrderMagicNumber())
         // 1.07: what the position manager needs; the entry time in UTC (the broker's time less its offset)
         + ",\"ticket\":" + IntegerToString(OrderTicket()) + ",\"comment\":" + Q(OrderComment()) + ",\"openTime\":" + IntegerToString((long)OrderOpenTime() - Offset())
         + ",\"openPrice\":" + D(OrderOpenPrice()) + ",\"sl\":" + D(OrderStopLoss()) + ",\"tp\":" + D(OrderTakeProfit()) + ",\"price\":" + D(OrderClosePrice()) + ",\"profit\":" + D(OrderProfit(), 2) + "}"; n++; }
   return "[" + s + "]";
}

//--- BackStage's closed trades of the last 100 days (its magic number), for the trial's results (EA 1.06) -------------------
string Closed() {
   string s = ""; int n = 0; datetime from = TimeCurrent() - 100 * 86400;
   for(int i = OrdersHistoryTotal() - 1; i >= 0 && n < 200; i--)
      if(OrderSelect(i, SELECT_BY_POS, MODE_HISTORY) && OrderMagicNumber() == MagicNumber && (OrderType() == OP_BUY || OrderType() == OP_SELL) && OrderCloseTime() >= from) {
         s += (s == "" ? "" : ",") + "{\"ticket\":" + IntegerToString(OrderTicket()) + ",\"symbol\":" + Q(OrderSymbol()) + ",\"type\":" + Q(TypeName(OrderType())) + ",\"lots\":" + D(OrderLots(), 4)
            + ",\"magic\":" + IntegerToString(OrderMagicNumber()) + ",\"comment\":" + Q(OrderComment()) + ",\"openTime\":" + IntegerToString((long)OrderOpenTime() - Offset()) + ",\"openPrice\":" + D(OrderOpenPrice())
            + ",\"closeTime\":" + IntegerToString((long)OrderCloseTime() - Offset()) + ",\"closePrice\":" + D(OrderClosePrice()) + ",\"sl\":" + D(OrderStopLoss()) + ",\"tp\":" + D(OrderTakeProfit())
            + ",\"profit\":" + D(OrderProfit(), 2) + ",\"swap\":" + D(OrderSwap(), 2) + ",\"commission\":" + D(OrderCommission(), 2) + "}"; n++; }
   return "[" + s + "]";
}

//--- 1. hello -----------------------------------------------------------------------------------------------------------
string TradeMode(string s) {
   long m = SymbolInfoInteger(s, SYMBOL_TRADE_MODE);
   if(m == SYMBOL_TRADE_MODE_DISABLED) return "disabled";
   if(m == SYMBOL_TRADE_MODE_LONGONLY) return "longonly";
   if(m == SYMBOL_TRADE_MODE_SHORTONLY) return "shortonly";
   if(m == SYMBOL_TRADE_MODE_CLOSEONLY) return "closeonly";
   return "full";
}
string ExecMode(string s) {
   long m = SymbolInfoInteger(s, SYMBOL_TRADE_EXEMODE);
   if(m == SYMBOL_TRADE_EXECUTION_REQUEST) return "request";
   if(m == SYMBOL_TRADE_EXECUTION_INSTANT) return "instant";
   if(m == SYMBOL_TRADE_EXECUTION_MARKET) return "market";
   return "exchange";
}
string Spec(string s) {
   if(!SymbolSelect(s, true)) return "";
   // the quote time in UTC: the broker's server time less its offset from GMT (rounded to the half hour)
   long off = Offset();
   long qt = (long)MarketInfo(s, MODE_TIME) - off;
   return Q(s) + ":{\"digits\":" + IntegerToString((int)MarketInfo(s, MODE_DIGITS)) + ",\"point\":" + D(MarketInfo(s, MODE_POINT), 10)
      + ",\"tickSize\":" + D(MarketInfo(s, MODE_TICKSIZE), 10) + ",\"tickValue\":" + D(MarketInfo(s, MODE_TICKVALUE), 10)
      + ",\"contractSize\":" + D(MarketInfo(s, MODE_LOTSIZE), 4) + ",\"minLot\":" + D(MarketInfo(s, MODE_MINLOT), 4)
      + ",\"maxLot\":" + D(MarketInfo(s, MODE_MAXLOT), 4) + ",\"lotStep\":" + D(MarketInfo(s, MODE_LOTSTEP), 4)
      + ",\"stopLevel\":" + IntegerToString((int)MarketInfo(s, MODE_STOPLEVEL)) + ",\"freezeLevel\":" + IntegerToString((int)MarketInfo(s, MODE_FREEZELEVEL))
      + ",\"bid\":" + D(MarketInfo(s, MODE_BID), 8) + ",\"ask\":" + D(MarketInfo(s, MODE_ASK), 8) + ",\"quoteTime\":" + IntegerToString(qt)
      + ",\"tradeMode\":" + Q(TradeMode(s)) + ",\"execMode\":" + Q(ExecMode(s)) + ",\"marginPerLot\":" + D(MarketInfo(s, MODE_MARGINREQUIRED), 4)
      + ",\"currencyProfit\":" + Q(SymbolInfoString(s, SYMBOL_CURRENCY_PROFIT)) + "}";
}
string g_wanted[], g_search[], g_inflight[];
long   g_skew = 0;

void Manage(string a); // below: the position manager's actions (1.07)
bool g_kill = false, g_live = false;
// 1.09: this EA's pending orders never outlive their end time or the kill switch, with or without the server
void PendingSweep() {
   for(int i = OrdersTotal() - 1; i >= 0; i--) {
      if(!OrderSelect(i, SELECT_BY_POS, MODE_TRADES) || OrderMagicNumber() != MagicNumber || OrderType() == OP_BUY || OrderType() == OP_SELL) continue;
      int ticket = OrderTicket(), p = StringFind(OrderComment(), "BS:");
      string id = p >= 0 ? StringSubstr(OrderComment(), p + 3, 12) : "";
      long until = id == "" ? 0 : URead(id);
      bool stop = g_kill || KillFile(), late = until <= 0 || (long)TimeGMT() > until;
      if(!stop && !late) continue;
      if(!IsConnected() || !IsTradeAllowed() || IsTradeContextBusy()) continue;
      ResetLastError();
      if(OrderDelete(ticket, clrNONE)) Print("BackStage: pending #", ticket, " deleted: ", stop ? "the kill switch is on" : "its end time passed");
      else Print("BackStage: could not delete pending #", ticket, " (error ", GetLastError(), ")");
   }
}
void Bars2(string q);
void Fetch(string q);
void Catalog();
double DayStart();
bool Hello() {
   DayStart();
   string specs = "";
   for(int i = 0; i < ArraySize(g_wanted); i++) { string sp = Spec(g_wanted[i]); if(sp != "") specs += (specs == "" ? "" : ",") + sp; }
   string search = "";
   for(int j = 0; j < ArraySize(g_search); j++) {
      string hits = "";
      int found = 0;
      string want = g_search[j]; StringToUpper(want);
      // Colmex names shares by company (Google#, Exxon#): match the name or the description, ignoring case
      for(int k = 0; k < SymbolsTotal(false) && found < 20; k++) { string nm = SymbolName(k, false), up = nm, ds = SymbolInfoString(nm, SYMBOL_DESCRIPTION); StringToUpper(up); StringToUpper(ds);
         if(StringFind(up, want) >= 0 || StringFind(ds, want) >= 0) { hits += (hits == "" ? "" : ",") + Q(nm); found++; } }
      search += (search == "" ? "" : ",") + Q(g_search[j]) + ":[" + hits + "]";
   }
   string body = "{\"instance\":" + Q(g_instance) + ",\"login\":" + IntegerToString(AccountNumber()) + ",\"server\":" + Q(AccountServer()) + ",\"company\":" + Q(AccountCompany())
      + ",\"currency\":" + Q(AccountCurrency()) + ",\"equity\":" + D(AccountEquity(), 2) + ",\"balance\":" + D(AccountBalance(), 2) + ",\"freeMargin\":" + D(AccountFreeMargin(), 2)
      + ",\"leverage\":" + IntegerToString(AccountLeverage()) + ",\"tradeAllowed\":" + B(AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) != 0)
      + ",\"expertEnabled\":" + B(AccountInfoInteger(ACCOUNT_TRADE_EXPERT) != 0) + ",\"terminalTradeAllowed\":" + B(TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) != 0)
      + ",\"connected\":" + B(IsConnected()) + ",\"liveInput\":" + B(LiveTrading) + ",\"eaVersion\":\"1.10\",\"openOrders\":" + IntegerToString(OrdersTotal()) + ",\"positions\":" + Positions() + ",\"closed\":" + Closed() + ",\"specs\":{" + specs + "},\"search\":{" + search + "}}";
   string resp;
   if(Post("/hello", body, resp) != 200) return false;
   JsonStrings(resp, "wanted", g_wanted);
   JsonStrings(resp, "search", g_search);
   JsonStrings(resp, "inflight", g_inflight);
   g_skew = (long)StringToInteger(JsonGet(resp, "serverTime")) - (long)TimeGMT();
   g_kill = JsonGet(resp, "kill") == "true";
   g_live = JsonGet(resp, "live") == "true";
   string acts[]; int na = JsonObjs(resp, "manage", acts);
   if(LiveTrading) for(int m = 0; m < na; m++) Manage(acts[m]);
   // 1.08: the broker's candles and its symbol list, when BackStage asks for them
   string bq[]; int nb = JsonObjs(resp, "bars", bq);
   for(int b = 0; b < nb && b < 5; b++) Bars2(bq[b]);
   if(JsonGet(resp, "catalog") == "true") Catalog();
   // 1.10: one page of the Tel Aviv exchange's disclosure site, when BackStage asks (signed; those addresses only)
   string fq[]; if(JsonObjs(resp, "fetch", fq) > 0) Fetch(fq[0]);
   return true;
}

//--- 2. reconcile: what was being sent, looked up in MT4; still unknown -> needs review (never a retry) -----------------
void Reconcile() {
   string ids[]; ArrayCopy(ids, g_inflight);
   string name; long h = FileFindFirst(g_dir + "*.txt", name, FILE_COMMON);
   if(h != INVALID_HANDLE) { do { string id = StringSubstr(name, 0, StringLen(name) - 4); string st = JRead(id); if(StringFind(st, "submitting|") == 0) { int k = ArraySize(ids); ArrayResize(ids, k + 1); ids[k] = id; } } while(FileFindNext(h, name)); FileFindClose(h); }
   string found = "", uncertain = "", done[];
   for(int i = 0; i < ArraySize(ids); i++) {
      string id = ids[i]; bool seen = false;
      for(int d = 0; d < ArraySize(done); d++) if(done[d] == id) seen = true;
      if(seen) continue;
      int k = ArraySize(done); ArrayResize(done, k + 1); done[k] = id;
      int t, type; double price, lots;
      if(FindOrder(id, t, type, price, lots)) {
         found += (found == "" ? "" : ",") + "{\"ticketId\":" + Q(id) + ",\"outcome\":" + Q(Outcome(type)) + ",\"brokerTicket\":" + IntegerToString(t) + ",\"orderType\":" + Q(TypeName(type)) + ",\"openPrice\":" + D(price) + ",\"lots\":" + D(lots, 4) + "}";
         JWrite(id, "reconciled");
      } else {
         // give a fresh send a minute to appear in MT4 before calling it uncertain
         string st = JRead(id), parts[]; long at = 0;
         if(StringSplit(st, '|', parts) == 2) at = (long)StringToInteger(parts[1]);
         if(at == 0 || (long)TimeGMT() - at > 60) { uncertain += (uncertain == "" ? "" : ",") + Q(id); JWrite(id, "review"); }
      }
   }
   if(found == "" && uncertain == "") return;
   string resp;
   Post("/reconcile", "{\"instance\":" + Q(g_instance) + ",\"found\":[" + found + "],\"uncertain\":[" + uncertain + "]}", resp);
   if(uncertain != "") Print("BackStage: NEEDS REVIEW, no answer and nothing found in MT4 for ", uncertain, ". Not retried. Check the terminal's Trade and History tabs.");
}

//--- 4. the checks before a send: any failure -> refused, with the reason, and nothing sent ------------------------------
void Refuse(string id, string reason) {
   string resp;
   Post("/refused", "{\"ticketId\":" + Q(id) + ",\"instance\":" + Q(g_instance) + ",\"reason\":" + Q(reason) + "}", resp);
   Print("BackStage: ticket ", id, " NOT sent: ", reason);
}
//--- market execution: the stop and target go on right after the fill; if they cannot, the position is closed at once ---
// returns how the position ended up: attached, attached-stop-only, closed, or unprotected (both failed: the owner must act)
string Protect(int ticket, double sl, double tp) {
   for(int a = 0; a < 3; a++) {
      RefreshRates();
      if(!OrderSelect(ticket, SELECT_BY_TICKET)) { Sleep(300); continue; }
      if(OrderCloseTime() > 0) return "closed";
      string sym = OrderSymbol(); int dir = OrderType() == OP_BUY ? 1 : -1;
      double pt = MarketInfo(sym, MODE_POINT), minDist = MarketInfo(sym, MODE_STOPLEVEL) * pt, ref = dir > 0 ? MarketInfo(sym, MODE_BID) : MarketInfo(sym, MODE_ASK);
      if(OrderStopLoss() > 0 && MathAbs(OrderStopLoss() - sl) < pt / 2) return OrderTakeProfit() > 0 ? "attached" : "attached-stop-only";
      if(dir * (ref - sl) <= minDist) break; // the price is already at or through the stop: close instead
      double tpUse = dir * (tp - ref) > minDist ? tp : 0; // a target the price already passed is left off; the stop never is
      if(OrderModify(ticket, OrderOpenPrice(), sl, tpUse, 0, clrNONE)) return tpUse > 0 ? "attached" : "attached-stop-only";
      Print("BackStage: could not attach the stop to #", ticket, " (error ", GetLastError(), "), try ", a + 1, " of 3");
      Sleep(300);
   }
   for(int c = 0; c < 3; c++) {
      RefreshRates();
      if(!OrderSelect(ticket, SELECT_BY_TICKET)) { Sleep(500); continue; }
      if(OrderCloseTime() > 0) return "closed";
      double cp = OrderType() == OP_BUY ? MarketInfo(OrderSymbol(), MODE_BID) : MarketInfo(OrderSymbol(), MODE_ASK);
      if(OrderClose(ticket, OrderLots(), cp, 50, clrNONE)) { Print("BackStage: #", ticket, " CLOSED: its stop could not be attached"); return "closed"; }
      Print("BackStage: could not close #", ticket, " (error ", GetLastError(), "), try ", c + 1, " of 3");
      Sleep(500);
   }
   Alert("BackStage: position #", ticket, " has NO STOP and could not be closed. Close it or set its stop by hand now.");
   return "unprotected";
}
// every poll: any open position of this EA without a stop (a restart between the fill and the stop) gets its stop, or is closed
void Guard() {
   for(int i = OrdersTotal() - 1; i >= 0; i--) {
      if(!OrderSelect(i, SELECT_BY_POS, MODE_TRADES) || OrderMagicNumber() != MagicNumber || OrderStopLoss() > 0) continue;
      if(OrderType() != OP_BUY && OrderType() != OP_SELL) continue;
      int ticket = OrderTicket(), p = StringFind(OrderComment(), "BS:");
      string id = p >= 0 ? StringSubstr(OrderComment(), p + 3, 12) : "";
      double sl = 0, tp = 0;
      if(id == "" || !SRead(id, sl, tp)) { sl = 0; tp = 0; }
      Print("BackStage: #", ticket, " is open without a stop: ", sl > 0 ? "attaching it" : "its stop is unknown, closing it");
      if(sl > 0) Protect(ticket, sl, tp);
      else Protect(ticket, OrderType() == OP_BUY ? 1e12 : 0, 0); // an impossible stop: goes straight to closing
   }
}
bool OnGrid(double v, double step) { return step > 0 && MathAbs(MathRound(v / step) * step - v) < step * 1e-6; }

//--- 1.08: the owner's hard caps ----------------------------------------------------------------------------------------
// the day's first equity reading (UTC day), kept in a terminal global variable so a restart does not reset it
double DayStart() {
   datetime t = TimeGMT();
   string nm = "BS_day_" + IntegerToString(AccountNumber()) + "_" + IntegerToString(TimeYear(t) * 10000 + TimeMonth(t) * 100 + TimeDay(t));
   if(!GlobalVariableCheck(nm) && AccountEquity() > 0) GlobalVariableSet(nm, AccountEquity());
   return GlobalVariableCheck(nm) ? GlobalVariableGet(nm) : 0;
}
// "" when the order fits every cap, else the reason
string Caps(string sym, double lots, double entry, double sl) {
   double eq = AccountEquity(), ts = MarketInfo(sym, MODE_TICKSIZE), tv = MarketInfo(sym, MODE_TICKVALUE), mpl = MarketInfo(sym, MODE_MARGINREQUIRED);
   if(!(eq > 0)) return "the equity is unknown";
   if(!(ts > 0) || !(tv > 0)) return "the symbol's tick value is unknown now: the risk cannot be checked";
   double risk = MathAbs(entry - sl) / ts * tv * lots;
   // a share quoted in the account's own currency: the plain sum as well, in case the broker's tick value is understated
   if(SymbolInfoString(sym, SYMBOL_CURRENCY_PROFIT) == AccountCurrency()) risk = MathMax(risk, MathAbs(entry - sl) * lots * MarketInfo(sym, MODE_LOTSIZE));
   if(risk > eq * MaxRiskPct / 100) return "the risk at the stop (" + DoubleToString(risk, 2) + ") is over the EA's cap of " + DoubleToString(MaxRiskPct, 1) + "% of equity";
   if(mpl > 0 && lots * mpl > eq * MaxMarginPct / 100) return "the margin (" + DoubleToString(lots * mpl, 2) + ") is over the EA's cap of " + DoubleToString(MaxMarginPct, 1) + "% of equity";
   int n = 0;
   for(int i = OrdersTotal() - 1; i >= 0; i--) if(OrderSelect(i, SELECT_BY_POS, MODE_TRADES) && OrderMagicNumber() == MagicNumber) n++;
   if(n >= MaxBackStageOrders) return "BackStage already has " + IntegerToString(n) + " orders open (the EA's cap is " + IntegerToString(MaxBackStageOrders) + ")";
   double d0 = DayStart();
   if(d0 > 0 && eq < d0 * (1 - MaxDailyLossPct / 100)) return "equity is down more than " + DoubleToString(MaxDailyLossPct, 1) + "% today (the EA's daily cap)";
   return "";
}

//--- 1.08: data BackStage asks for -------------------------------------------------------------------------------------
// the broker's candles for one symbol and timeframe (minutes), oldest first, times in UTC seconds
void Bars2(string q) {
   string sym = JsonGet(q, "symbol"); int tf = (int)StringToInteger(JsonGet(q, "tf")), cnt = (int)StringToInteger(JsonGet(q, "count"));
   if(sym == "" || !SymbolSelect(sym, true)) return;
   if(tf != 1 && tf != 5 && tf != 15 && tf != 30 && tf != 60 && tf != 240 && tf != 1440 && tf != 10080) return;
   int have = iBars(sym, tf);
   if(have <= 0) return; // MT4 is still loading this history: the request stays open and is tried again on the next poll
   int n = (int)MathMin(MathMax(cnt, 1), MathMin(have, 1000)), dg = (int)MarketInfo(sym, MODE_DIGITS);
   long off = Offset();
   string s = "";
   for(int i = n - 1; i >= 0; i--)
      s += (s == "" ? "" : ",") + "[" + IntegerToString((long)iTime(sym, tf, i) - off) + "," + D(iOpen(sym, tf, i), dg) + "," + D(iHigh(sym, tf, i), dg) + "," + D(iLow(sym, tf, i), dg) + "," + D(iClose(sym, tf, i), dg) + "," + IntegerToString((long)iVolume(sym, tf, i)) + "]";
   string resp;
   Post("/bars", "{\"instance\":" + Q(g_instance) + ",\"symbol\":" + Q(sym) + ",\"tf\":" + IntegerToString(tf) + ",\"have\":" + IntegerToString(have) + ",\"bars\":[" + s + "]}", resp);
}
// 1.10: GET one page for BackStage. Only a signed request, only the Tel Aviv exchange's disclosure addresses, read-only:
// nothing in the answer is acted on here, it is passed to BackStage as text.
string g_doneFetch = "";
void Fetch(string q) {
   string id = JsonGet(q, "id"), url = JsonGet(q, "url"), expS = JsonGet(q, "expires"), sig = JsonGet(q, "signature");
   if(id == "" || id == g_doneFetch || StringLen(sig) != 64 || HmacSha256(g_key, "f1|" + id + "|" + url + "|" + expS) != sig) return;
   if(StringFind(url, "https://mayaapi.tase.co.il/") != 0 && StringFind(url, "https://maya.tase.co.il/") != 0) return;
   if((long)StringToInteger(expS) < (long)TimeGMT() + g_skew) return;
   g_doneFetch = id;
   char data[], result[]; string rh;
   ResetLastError();
   int code = WebRequest("GET", url, "User-Agent: Mozilla/5.0\r\nAccept: application/json, text/html\r\nAccept-Language: he-IL,he;q=0.9,en;q=0.8\r\n", 15000, data, result, rh);
   string body = "";
   if(code == -1) body = "WebRequest failed (" + IntegerToString(GetLastError()) + "): add the address in Tools > Options > Expert Advisors > Allow WebRequest";
   else body = CharArrayToString(result, 0, (int)MathMin(ArraySize(result), 250000), CP_UTF8);
   string resp;
   Post("/fetched", "{\"instance\":" + Q(g_instance) + ",\"id\":" + Q(id) + ",\"status\":" + IntegerToString(code) + ",\"body\":" + Q(body) + "}", resp);
}
// every symbol this account offers: name, description, profit currency, trade mode
void Catalog() {
   string s = ""; int n = SymbolsTotal(false);
   for(int k = 0; k < n && k < 6000; k++) { string nm = SymbolName(k, false);
      s += (s == "" ? "" : ",") + "[" + Q(nm) + "," + Q(StringSubstr(SymbolInfoString(nm, SYMBOL_DESCRIPTION), 0, 60)) + "," + Q(SymbolInfoString(nm, SYMBOL_CURRENCY_PROFIT)) + "," + Q(TradeMode(nm)) + "]"; }
   string resp;
   Post("/catalog", "{\"instance\":" + Q(g_instance) + ",\"symbols\":[" + s + "]}", resp);
}

//--- 7. the position manager's actions (1.07): signed, for this EA's positions only, and only ever reducing risk -------------
string g_doneActs[];
void Managed(string id, bool ok, int err, string msg, int newTicket) {
   string resp;
   Post("/managed", "{\"instance\":" + Q(g_instance) + ",\"id\":" + Q(id) + ",\"ok\":" + B(ok) + ",\"error\":" + (err > 0 ? IntegerToString(err) : "null")
      + ",\"message\":" + Q(msg) + ",\"newTicket\":" + (newTicket > 0 ? IntegerToString(newTicket) : "null") + "}", resp);
   int k = ArraySize(g_doneActs); ArrayResize(g_doneActs, k + 1); g_doneActs[k] = id;
   if(ArraySize(g_doneActs) > 200) ArrayResize(g_doneActs, 0); // the server never hands out an action twice once answered
}
void Manage(string a) {
   string id = JsonGet(a, "id"), tk = JsonGet(a, "ticket"), kind = JsonGet(a, "kind"), slS = JsonGet(a, "sl"), lotsS = JsonGet(a, "lots"), fromS = JsonGet(a, "fromLots"), expS = JsonGet(a, "expires"), sig = JsonGet(a, "signature");
   for(int i = 0; i < ArraySize(g_doneActs); i++) if(g_doneActs[i] == id) return;
   if(id == "" || StringLen(sig) != 64 || HmacSha256(g_key, "m1|" + id + "|" + tk + "|" + kind + "|" + slS + "|" + lotsS + "|" + fromS + "|" + expS) != sig) { Print("BackStage: a manage action's signature does not verify: ignored"); return; }
   if((long)StringToInteger(expS) <= (long)TimeGMT()) return;
   int ticket = (int)StringToInteger(tk);
   if(!OrderSelect(ticket, SELECT_BY_TICKET) || OrderCloseTime() > 0) { Managed(id, false, 0, "the position is not open", 0); return; }
   if(OrderMagicNumber() != MagicNumber) { Managed(id, false, 0, "not a BackStage order", 0); return; }
   if(!IsConnected() || !IsTradeAllowed() || IsTradeContextBusy()) return; // tried again on the next poll while the action is valid
   // 1.08: a pending order (limit or stop) is only ever cancelled
   if(OrderType() != OP_BUY && OrderType() != OP_SELL) {
      if(kind != "cancel") { Managed(id, false, 0, "a pending order can only be cancelled", 0); return; }
      ResetLastError();
      bool okc = OrderDelete(ticket, clrNONE); int ec = okc ? 0 : GetLastError();
      Managed(id, okc, ec, okc ? "pending order cancelled" : ErrorDescription(ec), 0);
      Print("BackStage: pending #", ticket, okc ? " cancelled" : " not cancelled (error " + IntegerToString(ec) + ")");
      return;
   }
   if(kind == "cancel") { Managed(id, false, 0, "an open position is closed, not cancelled", 0); return; }
   string sym = OrderSymbol(); int dir = OrderType() == OP_BUY ? 1 : -1;
   RefreshRates();
   double pt = MarketInfo(sym, MODE_POINT), minDist = MarketInfo(sym, MODE_STOPLEVEL) * pt, ref = dir > 0 ? MarketInfo(sym, MODE_BID) : MarketInfo(sym, MODE_ASK), cur = OrderStopLoss();
   ResetLastError();
   if(kind == "stop") {
      double sl = StringToDouble(slS);
      if(!(sl > 0) || (cur > 0 && dir * (sl - cur) <= pt / 2)) { Managed(id, false, 0, "not a tighter stop: refused here", 0); return; }
      if(dir * (ref - sl) <= minDist) { Managed(id, false, 0, "the price is at the new stop: left to the current stop", 0); return; }
      bool ok = OrderModify(ticket, OrderOpenPrice(), sl, OrderTakeProfit(), 0, clrNONE); int e = ok ? 0 : GetLastError();
      Managed(id, ok, e, ok ? "stop moved to " + slS : ErrorDescription(e), 0);
      Print("BackStage: #", ticket, " stop ", ok ? "moved to " + slS : "not moved (error " + IntegerToString(e) + ")");
   } else if(kind == "target") {
      // a new target (the level travels in the "sl" field of the signed action): on the profit side, outside the minimum distance
      double tp = StringToDouble(slS);
      if(!(tp > 0) || dir * (tp - ref) <= minDist) { Managed(id, false, 0, "the target is not beyond the price by the broker's minimum distance", 0); return; }
      bool ok = OrderModify(ticket, OrderOpenPrice(), cur, tp, 0, clrNONE); int e = ok ? 0 : GetLastError();
      Managed(id, ok, e, ok ? "target moved to " + slS : ErrorDescription(e), 0);
      Print("BackStage: #", ticket, " target ", ok ? "moved to " + slS : "not moved (error " + IntegerToString(e) + ")");
   } else if(kind == "partial" || kind == "close") {
      double lots = kind == "close" ? OrderLots() : StringToDouble(lotsS), step = MarketInfo(sym, MODE_LOTSTEP);
      if(kind == "partial" && (MathAbs(OrderLots() - StringToDouble(fromS)) > step / 2 || !(lots > 0) || lots >= OrderLots() || !OnGrid(lots, step))) { Managed(id, false, 0, "the position's size changed or the part does not fit: not closed", 0); return; }
      double px = dir > 0 ? MarketInfo(sym, MODE_BID) : MarketInfo(sym, MODE_ASK);
      bool ok = OrderClose(ticket, lots, px, 50, clrNONE); int e = ok ? 0 : GetLastError(), nt = 0;
      // after a partial close MT4 gives the rest a new ticket, commented "from #<old ticket>"
      if(ok && kind == "partial") for(int j = OrdersTotal() - 1; j >= 0; j--) if(OrderSelect(j, SELECT_BY_POS, MODE_TRADES) && OrderMagicNumber() == MagicNumber && OrderComment() == "from #" + tk) { nt = OrderTicket(); break; }
      Managed(id, ok, e, ok ? kind + " " + DoubleToString(lots, 2) : ErrorDescription(e), nt);
      Print("BackStage: #", ticket, " ", kind, ok ? " done" : " failed (error " + IntegerToString(e) + ")");
   }
}
void Process(string t) {
   string id = JsonGet(t, "id"), login = JsonGet(t, "login"), server = JsonGet(t, "server"), sym = JsonGet(t, "symbol"), side = JsonGet(t, "side"), type = JsonGet(t, "type");
   string lotsS = JsonGet(t, "lots"), devS = JsonGet(t, "deviation"), slS = JsonGet(t, "sl"), tpS = JsonGet(t, "tp"), expS = JsonGet(t, "expires"), magicS = JsonGet(t, "magic"), sig = JsonGet(t, "signature");
   // 1.08: v2 carries the entry price of a pending order (limit or stop); v1 is a market order
   // "until" (UTC seconds) is when this EA itself deletes the pending order if it has not filled, server or no server
   string ver = JsonGet(t, "v"), priceS = JsonGet(t, "price"), untilS = JsonGet(t, "until");
   string canon = ver == "2" ? "v2|" + id + "|" + login + "|" + server + "|" + sym + "|" + side + "|" + type + "|" + lotsS + "|" + priceS + "|" + untilS + "|" + devS + "|" + slS + "|" + tpS + "|" + expS + "|" + magicS
                             : "v1|" + id + "|" + login + "|" + server + "|" + sym + "|" + side + "|" + type + "|" + lotsS + "|" + devS + "|" + slS + "|" + tpS + "|" + expS + "|" + magicS;
   if(id == "" || StringLen(sig) != 64 || HmacSha256(g_key, canon) != sig) { if(id != "") Refuse(id, "the ticket's signature does not verify"); return; }
   if(login != IntegerToString(AccountNumber()) || login != IntegerToString(AllowedLogin)) { Refuse(id, "the account does not match the ticket or AllowedLogin"); return; }
   if(server != AccountServer() || server != AllowedServer) { Refuse(id, "the server does not match the ticket or AllowedServer"); return; }
   if(MathAbs((double)g_skew) > MaxClockSkewSec) { Refuse(id, "the terminal's clock is " + IntegerToString(g_skew) + " s off BackStage's"); return; }
   if((long)StringToInteger(expS) <= (long)TimeGMT()) { Refuse(id, "the ticket expired"); return; }
   if(!LiveTrading) { Refuse(id, "LiveTrading is off in the EA (preview mode)"); return; }
   if(g_kill || KillFile()) { Refuse(id, "the kill switch is on"); return; }
   if(!g_live) { Refuse(id, "live execution is off in BackStage"); return; }
   if(StringToInteger(magicS) != MagicNumber) { Refuse(id, "the magic number does not match"); return; }
   bool pending = ver == "2" && (type == "LIMIT" || type == "STOP");
   if(pending && (long)StringToInteger(untilS) <= (long)TimeGMT()) { Refuse(id, "the pending order's own end time has passed"); return; }
   if((type != "MARKET" && !pending) || (side != "BUY" && side != "SELL")) { Refuse(id, "an order type this EA does not send"); return; }
   if(!IsConnected() || !IsTradeAllowed() || !TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) || !AccountInfoInteger(ACCOUNT_TRADE_ALLOWED)) { Refuse(id, "trading is not allowed now (connection, AutoTrading, or the account)"); return; }
   if(IsTradeContextBusy()) { Refuse(id, "the trade context is busy"); return; }
   if(!SymbolSelect(sym, true)) { Refuse(id, "the symbol " + sym + " is not on this account"); return; }
   double lots = StringToDouble(lotsS), sl = StringToDouble(slS), tp = StringToDouble(tpS), step = MarketInfo(sym, MODE_LOTSTEP);
   if(lots < MarketInfo(sym, MODE_MINLOT) || lots > MarketInfo(sym, MODE_MAXLOT) || !OnGrid(lots, step)) { Refuse(id, "the size " + lotsS + " does not fit the symbol's lots now (it is never rounded here)"); return; }
   if(TradeMode(sym) != "full" && !((side == "BUY" && TradeMode(sym) == "longonly") || (side == "SELL" && TradeMode(sym) == "shortonly"))) { Refuse(id, "the symbol does not allow this side now"); return; }
   bool twoStep = !pending && ExecMode(sym) == "market"; // market execution takes no stop or target with a market order
   RefreshRates();
   int cmd = side == "BUY" ? OP_BUY : OP_SELL;
   double price = cmd == OP_BUY ? MarketInfo(sym, MODE_ASK) : MarketInfo(sym, MODE_BID), ref = cmd == OP_BUY ? MarketInfo(sym, MODE_BID) : MarketInfo(sym, MODE_ASK);
   double minDist = MarketInfo(sym, MODE_STOPLEVEL) * MarketInfo(sym, MODE_POINT), dir = cmd == OP_BUY ? 1 : -1;
   if(pending) {
      // a limit waits for a better price, a stop for a breakout; either at least the broker's minimum distance away
      double at = StringToDouble(priceS);
      bool lim = type == "LIMIT";
      if(!(at > 0) || (lim ? dir * (price - at) : dir * (at - price)) < minDist) { Refuse(id, "the pending price is on the wrong side of the market or inside the broker's minimum distance"); return; }
      cmd = side == "BUY" ? (lim ? OP_BUYLIMIT : OP_BUYSTOP) : (lim ? OP_SELLLIMIT : OP_SELLSTOP);
      price = at; ref = at;
   }
   if(!(sl > 0) || !(tp > 0) || dir * (ref - sl) < minDist || dir * (tp - ref) < minDist) { Refuse(id, "the stop or target is now inside the broker's minimum distance or on the wrong side"); return; }
   string cap = Caps(sym, lots, price, sl);
   if(cap != "") { Refuse(id, cap); return; }
   // never twice: this terminal's journal and its orders and history
   int ot, oty; double op, ol;
   if(JRead(id) != "" || FindOrder(id, ot, oty, op, ol)) { Print("BackStage: ticket ", id, " already sent: reconciling instead"); return; }
   // 5. durable before the send: the journal, then BackStage's record; either missing -> nothing sent
   if(!JWrite(id, "submitting")) { Refuse(id, "could not write the journal file"); return; }
   if(!SWrite(id, sl, tp)) { JWrite(id, "not-sent"); Refuse(id, "could not write the journal file"); return; }
   if(pending && !UWrite(id, (long)StringToInteger(untilS))) { JWrite(id, "not-sent"); Refuse(id, "could not write the journal file"); return; }
   string resp;
   // 1.07: what is about to be sent, and the symbol's lot rules now, kept on the server for diagnosing a rejection
   string diag = "{\"symbol\":" + Q(sym) + ",\"side\":" + Q(side) + ",\"lots\":" + D(lots, 4) + ",\"price\":" + D(price) + ",\"sl\":" + D(sl) + ",\"tp\":" + D(tp) + ",\"twoStep\":" + B(twoStep)
      + ",\"minLot\":" + D(MarketInfo(sym, MODE_MINLOT), 4) + ",\"lotStep\":" + D(MarketInfo(sym, MODE_LOTSTEP), 4) + ",\"maxLot\":" + D(MarketInfo(sym, MODE_MAXLOT), 4) + ",\"contractSize\":" + D(MarketInfo(sym, MODE_LOTSIZE), 4)
      + ",\"tradeMode\":" + Q(TradeMode(sym)) + ",\"execMode\":" + Q(ExecMode(sym)) + ",\"freeMargin\":" + D(AccountFreeMargin(), 2) + ",\"marginNeeded\":" + D(lots * MarketInfo(sym, MODE_MARGINREQUIRED), 2) + "}";
   if(Post("/submitting", "{\"ticketId\":" + Q(id) + ",\"instance\":" + Q(g_instance) + ",\"diag\":" + diag + "}", resp) != 200) { JWrite(id, "not-sent"); Print("BackStage: ticket ", id, " not sent: ", JsonGet(resp, "why")); return; }
   ResetLastError();
   int ticket = OrderSend(sym, cmd, lots, price, (int)StringToInteger(devS), twoStep ? 0 : sl, twoStep ? 0 : tp, "BS:" + id, MagicNumber, 0, clrNONE);
   int err = GetLastError();
   string protection = twoStep ? "unprotected" : "with-order";
   if(ticket > 0 && twoStep) protection = Protect(ticket, sl, tp);
   // 6. the answer: a market order that returns a ticket is an open position (filled); an unclear error is reconciled
   string rep;
   if(ticket > 0) {
      string outcome = "placed", oT = "", oP = "null", oL = "null";
      if(OrderSelect(ticket, SELECT_BY_TICKET)) { outcome = Outcome(OrderType()); oT = TypeName(OrderType()); oP = D(OrderOpenPrice()); oL = D(OrderLots(), 4); }
      rep = "{\"ticketId\":" + Q(id) + ",\"instance\":" + Q(g_instance) + ",\"outcome\":" + Q(outcome) + ",\"brokerTicket\":" + IntegerToString(ticket) + ",\"orderType\":" + Q(oT) + ",\"openPrice\":" + oP + ",\"lots\":" + oL + ",\"protection\":" + Q(protection) + (protection == "closed" ? ",\"message\":\"filled, then closed: the stop could not be attached\"" : "") + "}";
   } else if(err == 0 || err == 1 || err == 2 || err == 128 || err == 142 || err == 143 || err == 6 || err == 4) {
      Print("BackStage: ticket ", id, " send unclear (error ", err, "): will be reconciled against MT4, never re-sent");
      return; // the journal says "submitting": Reconcile() decides from MT4's orders and history
   } else
      rep = "{\"ticketId\":" + Q(id) + ",\"instance\":" + Q(g_instance) + ",\"outcome\":\"rejected\",\"error\":" + IntegerToString(err) + ",\"message\":" + Q("OrderSend error " + IntegerToString(err) + ": " + ErrorDescription(err)) + "}";
   if(Post("/result", rep, resp) == 200) JWrite(id, "done");
   else Print("BackStage: ticket ", id, " result not delivered: it will be reconciled on the next poll");
   Print("BackStage: ticket ", id, " ", ticket > 0 ? "sent, broker ticket " + IntegerToString(ticket) : "rejected, error " + IntegerToString(err));
}

// the keys from a file in the common files folder, so they never appear in the Experts log
void ReadKeys() {
   int h = FileOpen("BackStage\\keys.txt", FILE_READ | FILE_TXT | FILE_COMMON);
   if(h == INVALID_HANDLE) return;
   string a = FileReadString(h), b = FileIsEnding(h) ? "" : FileReadString(h); FileClose(h);
   if(StringFind(a, "=") >= 0) a = StringSubstr(a, StringFind(a, "=") + 1);
   if(StringFind(b, "=") >= 0) b = StringSubstr(b, StringFind(b, "=") + 1);
   a = StringTrimLeft(StringTrimRight(a)); b = StringTrimLeft(StringTrimRight(b)); // in MQL4 the trim functions return the trimmed copy
   if(g_token == "") g_token = a;
   if(g_key == "") g_key = b;
   Print("BackStage: keys read from the keys file");
}
//--- lifecycle ----------------------------------------------------------------------------------------------------------
int OnInit() {
   if(HmacSha256("Jefe", "what do ya want for nothing?") != "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843") { Print("BackStage: HMAC self-test FAILED: not starting"); return INIT_FAILED; }
   if(StringFind(BackStageUrl, "https://") != 0) { Print("BackStage: BackStageUrl must start with https://"); return INIT_PARAMETERS_INCORRECT; }
   if(BackStageUrl2 != "" && StringFind(BackStageUrl2, "https://") != 0) { Print("BackStage: BackStageUrl2 must start with https:// (or be empty)"); return INIT_PARAMETERS_INCORRECT; }
   g_url = BackStageUrl;
   g_token = BackStageToken; g_key = TicketKey;
   if(g_token == "" || g_key == "") ReadKeys();
   if(StringLen(g_token) < 16 || StringLen(g_key) < 16) { Print("BackStage: no keys. Put them in Common\\Files\\BackStage\\keys.txt (line 1 MT4_EA_TOKEN, line 2 MT4_TICKET_KEY), or in the inputs"); return INIT_PARAMETERS_INCORRECT; }
   g_instance = "mt4-" + IntegerToString(AccountNumber()) + "-" + IntegerToString(ChartID());
   g_dir = "BackStage\\" + IntegerToString(AccountNumber()) + "\\";
   Print("BackStage: started in ", LiveTrading ? "LIVE mode (sends only approved tickets)" : "PREVIEW mode (never sends)", ", account ", AccountNumber(), " on ", AccountServer());
   EventSetTimer(MathMax(2, PollSeconds));
   return INIT_SUCCEEDED;
}
void OnDeinit(const int reason) { EventKillTimer(); }
void OnTimer() {
   // first, and whether or not the server answers: no position without a stop, no pending order past its time
   if(LiveTrading) { Guard(); PendingSweep(); }
   if(!Hello()) {
      // 1.09: after 3 failed polls, the other address (if one is set); the same way back
      g_fail++;
      if(g_fail >= 3 && BackStageUrl2 != "") { g_url = g_url == BackStageUrl ? BackStageUrl2 : BackStageUrl; g_fail = 0; Print("BackStage: no answer, trying the other address"); }
      return;
   }
   g_fail = 0;
   Reconcile();
   if(!LiveTrading || g_kill || KillFile() || !g_live) return; // preview mode, or stopped: report only
   string resp;
   if(Post("/next", "{\"instance\":" + Q(g_instance) + ",\"login\":" + IntegerToString(AccountNumber()) + ",\"server\":" + Q(AccountServer()) + "}", resp) != 200) return;
   string t = JsonObj(resp, "ticket");
   if(t != "") Process(t);
}
void OnTick() {}
