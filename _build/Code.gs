/**
 * colby! Tour Book – App Data backend (Google Apps Script web app).
 *
 * Set up (on a computer, about 5 minutes):
 *  1. Create a Google Sheet named "colby! Tour Book – App Data" in the touring folder.
 *  2. Extensions > Apps Script. Delete what's there, paste this whole file, Save.
 *  3. Deploy > New deployment > gear > Web app. Execute as: Me. Who has access: Anyone. Deploy.
 *  4. Authorize (Advanced > Go to project (unsafe) > Allow). Copy the /exec URL and send it to Claude.
 * The Guests and Travel tabs are created on first use.
 *
 * Budget (management only): BUDGET_TOKEN gates the budget* actions. The tour budgets
 * live in the "colby! – Tour Budgets" folder; the index sheet lists one row per tour.
 * After changing this file: Deploy > Manage deployments > edit (pencil) > Version: New version > Deploy.
 *
 * People, Send an alert, Demo dump and email sign-in (Dec 12, 2026): management-token actions
 *  people*, pushSendTo and demo*, plus authStart/authVerify/authCheck/authSignOut (no token, used by the
 *  sign-in screen). People and Sessions tabs are created on first use and are NOT reachable with the app token.
 *  Script properties: APP_PASSWORD (the app password, for email sign-in), ONESIGNAL_APP_ID + ONESIGNAL_KEY (alerts).
 *  After pasting, run demoTest once (Drive access) and testSignIn once (Gmail access).
 *
 * Optional: Project Settings > Script properties > ANTHROPIC_API_KEY reads travel
 * screenshots instantly (paid, about a cent each). Without it, screenshots are saved
 * as "pending" rows and filed by the daily refresh.
 */
var TOKEN = 'REPLACE_WITH_TOKEN';            // same value as api.json "token"
var FOLDER_NAME = 'colby! Tour Book – Travel Screenshots';
var MODEL = 'claude-haiku-5-5';
var COLS = {
  Guests: ['id', 'date', 'name', 'company', 'category', 'plus', 'status', 'addedBy', 'addedAt', 'source', 'synced'],
  Travel: ['id', 'kind', 'date', 'endDate', 'title', 'from', 'to', 'start', 'end', 'address', 'conf', 'who', 'notes',
           'imageId', 'imageUrl', 'addedBy', 'addedAt', 'source', 'status']
};
var HIDDEN_TRAVEL = { duplicate: 1, unreadable: 1 };
var BUDGET_TOKEN = 'REPLACE_WITH_BUDGET_TOKEN';   // management-only, never the band token
var BUDGET_ID = '1LEOa7ySax2umzWR-xB1QVY0btbPfjS6j468n1MNNWrY';     // colby! – Tour Budgets (index)
var BUDGET_FOLDER = '14IwYAT8aDpEhUjjqf-EV4SG6J6J7XDUK';            // colby! – Tour Budgets folder
var DEMOS_FOLDER = '1OsSwfUgX8fZPpAcp_bz2-LxpsvYutqda';             // colby! shared drive > ALL SONGS / DEMOS
var APP_URL = 'https://drakerk.github.io/colby-/';
function ONESIGNAL_APP_ID_() { return PropertiesService.getScriptProperties().getProperty('ONESIGNAL_APP_ID') || ''; }   // script property, set once
function NOTIFY_TO() { return Session.getEffectiveUser().getEmail(); }   // the account that deployed this script (Drake)

function doGet() { return out_({ ok: true, app: 'colby! Tour Book' }); }

function doPost(e) {
  try {
    var b = JSON.parse(e.postData.contents);
    var a = b.action || '';
    // Email sign-in: these run before the app is unlocked, so they don't use the app token.
    if (a === 'authStart') return out_(authStart(b.email));
    if (a === 'authVerify') return out_(authVerify(b.email, b.code, b.device));
    if (a === 'authCheck') return out_(authCheck(b.session));
    if (a === 'authSignOut') { authSignOut(b.session); return out_({ ok: true }); }
    if (b.token !== TOKEN) return out_({ ok: false, error: 'not_granted' });
    // Management only (People, Send an alert, Demo dump): gated by the management token.
    if (a.indexOf('people') === 0 || a === 'pushSendTo' || a.indexOf('demo') === 0) {
      if (!b.mgmt || b.mgmt !== BUDGET_TOKEN || BUDGET_TOKEN.indexOf('REPLACE') === 0) return out_({ ok: false, error: 'unauthorized' });
      if (a === 'peopleList') return out_({ ok: true, people: peopleList() });
      if (a === 'peopleSave') return out_({ ok: true, id: peopleSave(b.person || {}) });
      if (a === 'peopleRemove') { peopleRemove(b.id); return out_({ ok: true }); }
      if (a === 'pushSendTo') return out_(Object.assign({ ok: true }, pushSendTo(b.title, b.body, b.groups || [], b.people || [])));
      if (a === 'demoList') return out_({ ok: true, demos: demoList(), folder: 'https://drive.google.com/drive/folders/' + DEMOS_FOLDER });
      if (a === 'demoStart') return out_({ ok: true, uid: demoStart(b.name, b.type, b.size, b.from) });
      if (a === 'demoChunk') return out_(Object.assign({ ok: true }, demoChunk(b.uid, b.offset, b.total, b.data)));
      if (a === 'demoGet') return out_(Object.assign({ ok: true }, demoGet(b.id, b.offset, b.len)));
    }
    if (/^budget/.test(b.action || '')) return out_(budget_(b));
    switch (b.action) {
      case 'list':   return out_({ ok: true, rows: list_(b.table, b.date) });
      case 'add':    return out_({ ok: true, id: add_(b.table, b.row || {}) });
      case 'update': update_(b.table, b.id, b.patch || {}); return out_({ ok: true });
      case 'remove': remove_(b.table, b.id); return out_({ ok: true });
      case 'upload': return out_(upload_(b.data, b.type));
      case 'read':   return out_(read_(b.prompt, b.data, b.type));
    }
    return out_({ ok: false, error: 'bad_action' });
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message || err) });
  }
}

function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function sheet_(table) {
  if (!COLS[table]) throw new Error('bad table');
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(table);
  if (!sh) { sh = ss.insertSheet(table); sh.appendRow(COLS[table]); sh.setFrozenRows(1); }
  return sh;
}

function rows_(table) {
  var sh = sheet_(table), v = sh.getDataRange().getDisplayValues(), head = v[0], res = [];
  for (var i = 1; i < v.length; i++) {
    var o = { _row: i + 1 };
    for (var j = 0; j < head.length; j++) o[head[j]] = v[i][j];
    if (o.id) res.push(o);
  }
  return res;
}

function clean_(o) { var c = {}; for (var k in o) if (k !== '_row') c[k] = o[k]; return c; }

function list_(table, date) {
  return rows_(table).filter(function (r) {
    if (table === 'Guests') return r.date === date;
    return !HIDDEN_TRAVEL[r.status];
  }).map(clean_);
}

function add_(table, row) {
  var lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    var id = Utilities.getUuid().slice(0, 12);
    row.id = id;
    sheet_(table).appendRow(COLS[table].map(function (c) { return row[c] == null ? '' : String(row[c]); }));
    return id;
  } finally { lock.releaseLock(); }
}

function find_(table, id) {
  var r = rows_(table).filter(function (x) { return x.id === id; })[0];
  if (!r) throw new Error('not found');
  return r;
}

function update_(table, id, patch) {
  var sh = sheet_(table), r = find_(table, id);
  COLS[table].forEach(function (c, j) {
    if (c !== 'id' && c in patch) sh.getRange(r._row, j + 1).setValue(String(patch[c]));
  });
}

function remove_(table, id) { sheet_(table).deleteRow(find_(table, id)._row); }

function folder_() {
  var it = DriveApp.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
}

function upload_(data, type) {
  var blob = Utilities.newBlob(Utilities.base64Decode(data), type || 'image/jpeg',
    'travel-' + Utilities.formatDate(new Date(), 'GMT', 'yyyyMMdd-HHmmss') + '.jpg');
  var f = folder_().createFile(blob);
  f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return { ok: true, id: f.getId(), url: 'https://drive.google.com/thumbnail?id=' + f.getId() + '&sz=w1600' };
}

function read_(prompt, data, type) {
  var key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!key) return { ok: false, error: 'no_key' };
  var res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    payload: JSON.stringify({
      model: MODEL, max_tokens: 2000,
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: type || 'image/jpeg', data: data } },
        { type: 'text', text: prompt }
      ] }]
    })
  });
  if (res.getResponseCode() === 429) return { ok: false, error: 'rate_limited' };
  if (res.getResponseCode() !== 200) return { ok: false, error: 'failed' };
  var text = JSON.parse(res.getContentText()).content.map(function (c) { return c.text || ''; }).join('');
  var m = text.match(/\{[\s\S]*\}/);
  return { ok: true, value: m ? JSON.parse(m[0]) : { bookings: [] } };
}


// ---------------------------------------------------------------- Touring budget
// Management only. The app sends the band token plus b.mgmt (the budget token, which
// sits inside the management-encrypted part of the app). Only sheets on the index
// registry can be opened. Formula columns (Shows H, K-U; Costs B, H) are never written.
var BUD_DOC_HEAD = ['Added', 'Type', 'Show date', "What it's for", 'From / to', 'Amount ($)', 'Paid', 'Notes', 'File', 'File ID', 'File type', 'Added by', 'Status'];
var BUD_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD'];

function budget_(b) {
  if (!b.mgmt || b.mgmt !== BUDGET_TOKEN || BUDGET_TOKEN.indexOf('REPLACE') === 0) return { ok: false, error: 'unauthorized' };
  try {
    if (b.action === 'budgetGet') return budGet_();
    return budWrite_(b);
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
}

function budWrite_(b) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    switch (b.action) {
      case 'budgetCost':       return budCost_(b);
      case 'budgetCostDelete': return budCostDelete_(b);
      case 'budgetShow':       return budShow_(b);
      case 'budgetDocAdd':     return budDocAdd_(b);
      case 'budgetDocUpdate':  return budDocUpdate_(b);
      case 'budgetDocDelete':  return budDocDelete_(b);
    }
    return { ok: false, error: 'unknown action' };
  } finally { lock.releaseLock(); }
}

function budRegistry_() {
  var v = SpreadsheetApp.openById(BUDGET_ID).getSheetByName('Tour sheets').getDataRange().getDisplayValues(), out = [];
  for (var i = 1; i < v.length; i++) {
    var name = String(v[i][0] || '').trim(), id = String(v[i][1] || '').trim();
    if (!name || !id || name.toUpperCase() === 'TEMPLATE') continue;
    out.push({ name: name, id: id, notes: v[i][3] || '' });
  }
  return out;
}

function budOpen_(id) {
  if (!id || !budRegistry_().some(function (r) { return r.id === id; })) throw new Error('that sheet is not on the budget index');
  return SpreadsheetApp.openById(id);
}

function budTz_(ss) { return ss.getSpreadsheetTimeZone() || 'America/Chicago'; }
function budKey_(v, tz) {
  if (v instanceof Date) return Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  var m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[0] : '';
}
function budDate_(k) { var p = String(k).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
function budNum_(v) {
  if (v === '' || v == null) return '';
  var n = Number(String(v).replace(/[$,\s]/g, ''));
  if (isNaN(n)) throw new Error('"' + v + '" is not a number');
  return n;
}
function budStr_(v) { return v == null ? '' : String(v).trim(); }
function budCats_(ss) {
  return ss.getSheetByName('Settings').getRange('A15:A21').getDisplayValues().map(function (r) { return r[0]; }).filter(String);
}
function budFeedKV_(ss) {
  var kv = {}; ss.getSheetByName('App feed').getRange('K1:L8').getDisplayValues().forEach(function (r) { if (r[0]) kv[r[0]] = r[1]; });
  return kv;
}
function budLastRow_(sh, col) {
  var v = sh.getRange(4, col, Math.max(sh.getMaxRows() - 3, 1), 1).getValues(), last = 3;
  for (var i = 0; i < v.length; i++) if (v[i][0] !== '' && v[i][0] !== null) last = i + 4;
  return last;
}
function budRange_(lo, hi) {
  var f = function (k, o) { return Utilities.formatDate(budDate_(k), 'GMT', o); };
  if (!lo) return '';
  if (lo === hi) return f(lo, 'MMM d, yyyy');
  return f(lo, 'MMM d') + (lo.slice(0, 4) !== hi.slice(0, 4) ? f(lo, ', yyyy') : '') + ' – ' + f(hi, 'MMM d, yyyy');
}

function budGet_() {
  var reg = budRegistry_(), byId = {}, order = [];
  reg.forEach(function (r) { if (!byId[r.id]) { byId[r.id] = []; order.push(r.id); } byId[r.id].push(r); });
  var tours = [], shows = [], costs = [], feed = [], docs = [], cats = null;
  order.forEach(function (id) {
    var ss = SpreadsheetApp.openById(id), tz = budTz_(ss), names = byId[id].map(function (r) { return r.name; });
    var group = names.length > 1 ? ss.getName().replace(/^.*?Budget\s*[–-]\s*/, '') : names[0];
    if (!cats) cats = budCats_(ss);
    var sh = ss.getSheetByName('Shows'), n = budLastRow_(sh, 1) - 3, mine = [];
    if (n > 0) {
      var raw = sh.getRange(4, 1, n, 24).getValues(), disp = sh.getRange(4, 1, n, 24).getDisplayValues();
      for (var i = 0; i < n; i++) {
        var k = budKey_(raw[i][0], tz); if (!k) continue;
        var tour = disp[i][1];
        if (names.indexOf(tour) < 0 && names.length > 1) continue;
        var s = { sheet: id, row: i + 4, date: k, tour: tour, group: group, city: disp[i][2], venue: disp[i][3], status: disp[i][4],
          fee: raw[i][5] === '' ? '' : raw[i][5], currency: disp[i][6], feeUsd: disp[i][7], merch: raw[i][8] === '' ? '' : raw[i][8],
          other: raw[i][9] === '' ? '' : raw[i][9], income: disp[i][10], costs: disp[i][19], net: disp[i][20], notes: disp[i][21], booking: disp[i][22] };
        shows.push(s); mine.push(s);
      }
    }
    var ch = ss.getSheetByName('Costs'), cn = budLastRow_(ch, 1) - 3;
    if (cn > 0) {
      var cr = ch.getRange(4, 1, cn, 12).getValues(), cd = ch.getRange(4, 1, cn, 12).getDisplayValues();
      for (var j = 0; j < cn; j++) {
        var ck = budKey_(cr[j][0], tz); if (!ck) continue;
        costs.push({ sheet: id, row: j + 4, date: ck, tour: cd[j][1], category: cd[j][2], what: cd[j][3], paidTo: cd[j][4],
          budget: cr[j][5] === '' ? '' : cr[j][5], actual: cr[j][6] === '' ? '' : cr[j][6], counts: (cr[j][5] === '' && cr[j][6] === '') ? '' : cd[j][7],
          paid: cr[j][8] === true, notes: cd[j][9], source: cd[j][10], sourceId: cd[j][11] });
      }
    }
    var fv = ss.getSheetByName('App feed').getDataRange().getDisplayValues(), fh = fv[0];
    for (var f = 1; f < fv.length; f++) {
      if (!fv[f][0]) continue; var o = { sheet: id };
      for (var c = 0; c < 9; c++) o[fh[c]] = fv[f][c];
      feed.push(o);
    }
    var dsh = ss.getSheetByName('Receipts & invoices');
    if (dsh && dsh.getLastRow() > 1) {
      var dr = dsh.getRange(2, 1, dsh.getLastRow() - 1, 13).getValues(), dd = dsh.getRange(2, 1, dsh.getLastRow() - 1, 13).getDisplayValues();
      for (var d = 0; d < dr.length; d++) {
        if (!dd[d][9] && !dd[d][3]) continue;
        docs.push({ sheet: id, row: d + 2, added: dr[d][0] instanceof Date ? Utilities.formatDate(dr[d][0], tz, "yyyy-MM-dd'T'HH:mm") : dd[d][0],
          kind: dd[d][1], date: budKey_(dr[d][2], tz), what: dd[d][3], party: dd[d][4], amount: dr[d][5] === '' ? '' : dr[d][5],
          paid: dr[d][6] === true || /^(true|yes|paid)$/i.test(dd[d][6]), notes: dd[d][7], url: dd[d][8], fileId: dd[d][9],
          fileType: dd[d][10], addedBy: dd[d][11], status: dd[d][12] });
      }
    }
    var kv = budFeedKV_(ss), dates = mine.map(function (s) { return s.date; }).sort();
    var pct = Number(kv.contingency_pct || 0);
    // [name, dates, shows, gross, costs, net, notes, costs_missing, sheet, url, includes, booking, contingency, contingency label, commission]
    tours.push([group, budRange_(dates[0], dates[dates.length - 1]), String(mine.length), kv.gross || '', kv.costs || '', kv.net || '', byId[id][0].notes,
      kv.costs_missing || '0', id, 'https://docs.google.com/spreadsheets/d/' + id + '/edit', names.length > 1 ? names.join(', ') : '', '',
      kv.contingency || '', pct ? Math.round(pct * 1000) / 10 + '%' : '', kv.commission || '', dates[0] || '']);
  });
  tours.sort(function (a, b) { return String(a[15]).localeCompare(String(b[15])); });
  return { ok: true, tours: tours, shows: shows, costs: costs, feed: feed, docs: docs, categories: cats || [],
    currencies: BUD_CURRENCIES, asOf: Utilities.formatDate(new Date(), 'America/Chicago', "MMM d 'at' h:mm a") };
}

function budSheetFor_(b, date) {
  if (b.sheet) return budOpen_(b.sheet);
  var reg = budRegistry_(), seen = {};
  for (var i = 0; i < reg.length; i++) {
    if (seen[reg[i].id]) continue; seen[reg[i].id] = 1;
    var ss = SpreadsheetApp.openById(reg[i].id);
    if (budShowDates_(ss).indexOf(date) >= 0) return ss;
  }
  throw new Error('no tour sheet has a show on ' + date);
}
function budShowDates_(ss) {
  var sh = ss.getSheetByName('Shows'), n = budLastRow_(sh, 1) - 3, tz = budTz_(ss);
  if (n < 1) return [];
  return sh.getRange(4, 1, n, 1).getValues().map(function (r) { return budKey_(r[0], tz); }).filter(String);
}

function budCost_(b) {
  var f = b.fields || {}, date = budKey_(f.date), ss = budSheetFor_(b, date), sh = ss.getSheetByName('Costs');
  if (budShowDates_(ss).indexOf(date) < 0) throw new Error('pick one of the tour\'s show dates');
  if (budCats_(ss).indexOf(f.category) < 0) throw new Error('pick a category from the list');
  if (!budStr_(f.what)) throw new Error('say what the cost is for');
  var row = Number(b.row) || 0;
  if (row && row < 4) throw new Error('bad row');
  if (!row) {
    var v = sh.getRange(4, 1, Math.max(sh.getMaxRows() - 3, 1), 7).getValues();
    for (var i = 0; i < v.length; i++) {
      if (v[i][0] === '' && v[i][2] === '' && v[i][3] === '' && v[i][5] === '' && v[i][6] === '') { row = i + 4; break; }
    }
    if (!row) { sh.insertRowAfter(sh.getMaxRows()); row = sh.getMaxRows(); }
  }
  sh.getRange(row, 1).setValue(budDate_(date));
  sh.getRange(row, 3, 1, 5).setValues([[f.category, budStr_(f.what), budStr_(f.paidTo), budNum_(f.budget), budNum_(f.actual)]]);
  sh.getRange(row, 9, 1, 2).setValues([[!!f.paid, budStr_(f.notes)]]);
  if (f.source != null) sh.getRange(row, 11).setValue(budStr_(f.source));
  if (f.sourceId != null) sh.getRange(row, 12).setValue(budStr_(f.sourceId));
  return { ok: true, row: row };
}

function budCostDelete_(b) {
  var row = Number(b.row); if (!(row >= 4)) throw new Error('bad row');
  var ss = budOpen_(b.sheet), sh = ss.getSheetByName('Costs');
  sh.getRange(row, 1).clearContent();
  sh.getRange(row, 3, 1, 5).clearContent();
  sh.getRange(row, 9).setValue(false);
  sh.getRange(row, 10, 1, 3).clearContent();
  return { ok: true };
}

function budShow_(b) {
  var row = Number(b.row); if (!(row >= 4)) throw new Error('bad row');
  var ss = budOpen_(b.sheet), sh = ss.getSheetByName('Shows'), f = b.fields || {};
  if (!budKey_(sh.getRange(row, 1).getValue(), budTz_(ss))) throw new Error('no show on that row');
  var cur = budStr_(f.currency) || 'USD';
  if (BUD_CURRENCIES.indexOf(cur) < 0) throw new Error('pick a currency from the list');
  sh.getRange(row, 6, 1, 2).setValues([[budNum_(f.fee), cur]]);
  sh.getRange(row, 9, 1, 2).setValues([[budNum_(f.merch), budNum_(f.other)]]);
  sh.getRange(row, 22).setValue(budStr_(f.notes));
  return { ok: true };
}

function budDocSheet_(ss) {
  var sh = ss.getSheetByName('Receipts & invoices');
  if (!sh) {
    sh = ss.insertSheet('Receipts & invoices');
    sh.getRange(1, 1, 1, BUD_DOC_HEAD.length).setValues([BUD_DOC_HEAD]).setFontWeight('bold').setBackground('#171A28').setFontColor('#F3E9E2');
    sh.setFrozenRows(1); sh.setColumnWidth(4, 260); sh.setColumnWidth(8, 220);
  }
  return sh;
}
function budDocFolder_(ss) {
  var parent = DriveApp.getFolderById(BUDGET_FOLDER), name = ss.getName() + ' – Receipts & invoices', it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
function budDocStatus_(kind, what, amount) { return kind && what && amount !== '' ? 'filed' : 'pending'; }

function budDocAdd_(b) {
  var ss = budOpen_(b.sheet), f = b.fields || {}, sh = budDocSheet_(ss);
  if (!b.data) throw new Error('add a photo or PDF');
  var type = b.type === 'application/pdf' ? 'application/pdf' : 'image/jpeg';
  var date = budKey_(f.date), base = (budStr_(f.what) || budStr_(f.kind) || 'upload').replace(/[^\w .&-]+/g, '').slice(0, 60);
  var name = (date || Utilities.formatDate(new Date(), 'America/Chicago', 'yyyy-MM-dd')) + ' ' + base + (type === 'application/pdf' ? '.pdf' : '.jpg');
  var file = budDocFolder_(ss).createFile(Utilities.newBlob(Utilities.base64Decode(b.data), type, name)); // stays private
  var amount = budNum_(f.amount), kind = budStr_(f.kind);
  var row = Math.max(sh.getLastRow(), 1) + 1;
  sh.getRange(row, 1, 1, 13).setValues([[new Date(), kind, date ? budDate_(date) : '', budStr_(f.what), budStr_(f.party), amount, !!f.paid,
    budStr_(f.notes), file.getUrl(), file.getId(), type, 'App', budDocStatus_(kind, budStr_(f.what), amount)]]);
  return { ok: true, row: row, fileId: file.getId() };
}

function budDocUpdate_(b) {
  var ss = budOpen_(b.sheet), sh = budDocSheet_(ss), row = Number(b.row), f = b.fields || {};
  if (!(row >= 2) || row > sh.getLastRow()) throw new Error('bad row');
  var date = budKey_(f.date), amount = budNum_(f.amount), kind = budStr_(f.kind);
  sh.getRange(row, 2, 1, 7).setValues([[kind, date ? budDate_(date) : '', budStr_(f.what), budStr_(f.party), amount, !!f.paid, budStr_(f.notes)]]);
  if (sh.getRange(row, 13).getValue() === 'pending') sh.getRange(row, 13).setValue(budDocStatus_(kind, budStr_(f.what), amount));
  return { ok: true };
}

function budDocDelete_(b) {
  var ss = budOpen_(b.sheet), sh = budDocSheet_(ss), row = Number(b.row);
  if (!(row >= 2) || row > sh.getLastRow()) throw new Error('bad row');
  var id = sh.getRange(row, 10).getValue();
  if (id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) {} }
  sh.deleteRow(row);
  return { ok: true };
}


// ---------------------------------------------------------------- Email sign-in, People, alerts
// (ported from the Hyphen tour app kit, Dec 12, 2026)
function cleanVal(v) {
  if (v === undefined || v === null) return '';
  v = String(v).slice(0, 2000);
  return /^[=+\-@]/.test(v) ? "'" + v : v;   // never let a value run as a formula
}
// Setup (once): Project Settings (gear) > Script Properties > Add property APP_PASSWORD = the app password
// (the same one the app uses today). Signing in by email hands that password to the phone, so nobody has to type it.
// People and Sessions are their own tabs in this sheet. They are NOT in COLS, so the app token can't read or change them.
const PEOPLE_COLS = ["id", "name", "email", "group", "status", "addedAt", "lastSignIn", "addedBy"];
const SESSION_COLS = ["hash", "personId", "created", "lastSeen", "device"];
const GROUPS = ["Artist", "Band", "Crew", "Management", "Other"];
function tab(name, cols) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.appendRow(cols); sh.setFrozenRows(1); sh.getRange(1, 1, 1, cols.length).setFontWeight("bold"); }
  return sh;
}
function rowsOf(sh, cols) {
  const v = sh.getDataRange().getValues(); v.shift();
  return v.map((r, i) => { const o = { _row: i + 2 }; cols.forEach((c, j) => o[c] = r[j] instanceof Date ? r[j].toISOString() : String(r[j] == null ? "" : r[j])); return o; });
}
const normEmail = e => String(e || "").trim().toLowerCase();
function sha(s) { return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s)).map(b => ("0" + (b & 255).toString(16)).slice(-2)).join(""); }
function personByEmail(email) { email = normEmail(email); return rowsOf(tab("People", PEOPLE_COLS), PEOPLE_COLS).find(p => p.email && normEmail(p.email) === email && p.status !== "removed"); }
function publicPerson(p) { return { id: p.id, name: p.name, group: p.group, email: p.email }; }
function authStart(email) {
  email = normEmail(email);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, error: "bad_email" };
  const c = CacheService.getScriptCache(), rk = "authrate:" + email, n = Number(c.get(rk) || 0);
  if (n >= 5) return { ok: false, error: "too_many" };
  c.put(rk, String(n + 1), 900);
  const p = personByEmail(email);
  console.log("authStart " + email + (p ? " -> " + p.name : " -> not on the People list"));
  if (p) {   // same answer either way, so the form doesn't reveal who's on the list
    const code = String(Math.floor(100000 + Math.random() * 900000));
    c.put("authcode:" + email, JSON.stringify({ h: sha(code + email), t: 0 }), 600);
    MailApp.sendEmail({ to: email, name: "Drake Kennedy · colby! tour book", replyTo: NOTIFY_TO(), subject: "colby! tour book sign-in",
      body: "Hi " + (String(p.name || "").split(" ")[0] || "there") + ",\n\nHere's your code for the colby! tour book app: " + code + "\n\nType it on the sign-in screen within 10 minutes.\nIf you didn't try to sign in, you can ignore this.\n\nDrake",
      htmlBody: "<p>Hi " + (String(p.name || "").split(" ")[0] || "there") + ",</p><p>Here's your code for the colby! tour book app:</p><p style=\"font-size:26px;letter-spacing:4px;font-weight:600\">" + code + "</p><p>Type it on the sign-in screen within 10 minutes. If you didn't try to sign in, you can ignore this.</p><p>Drake</p>" });
  }
  return { ok: true };
}
// Run from the editor (function menu > testSignIn > Run) to check sign-in setup. It emails Drake a real code.
function testSignIn() {
  const all = rowsOf(tab("People", PEOPLE_COLS), PEOPLE_COLS), p = personByEmail(NOTIFY_TO());
  console.log("People rows: " + all.length + " · match for " + NOTIFY_TO() + ": " + (p ? p.name : "none") +
    " · APP_PASSWORD set: " + !!PropertiesService.getScriptProperties().getProperty("APP_PASSWORD") + " · mail quota left: " + MailApp.getRemainingDailyQuota());
  CacheService.getScriptCache().remove("authrate:" + normEmail(NOTIFY_TO()));
  console.log("authStart result: " + JSON.stringify(authStart(NOTIFY_TO())));
}
function authVerify(email, code, device) {
  email = normEmail(email); code = String(code || "").replace(/\D/g, "");
  const c = CacheService.getScriptCache(), k = "authcode:" + email, raw = c.get(k);
  if (!raw) return { ok: false, error: "expired" };
  const st = JSON.parse(raw);
  if (st.h !== sha(code + email)) {
    st.t++; if (st.t >= 5) c.remove(k); else c.put(k, JSON.stringify(st), 600);
    return { ok: false, error: st.t >= 5 ? "expired" : "wrong_code" };
  }
  c.remove(k);
  const p = personByEmail(email); if (!p) return { ok: false, error: "expired" };
  const key = PropertiesService.getScriptProperties().getProperty("APP_PASSWORD");
  if (!key) return { ok: false, error: "not_set_up" };
  const session = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, ""), now = new Date();
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    tab("Sessions", SESSION_COLS).appendRow([sha(session), p.id, now, now, cleanVal(String(device || "").slice(0, 120))]);
    tab("People", PEOPLE_COLS).getRange(p._row, PEOPLE_COLS.indexOf("lastSignIn") + 1).setValue(now);
  } finally { lock.releaseLock(); }
  return { ok: true, key: key, session: session, person: publicPerson(p) };
}
function authCheck(session) {
  if (!session) return { ok: false, error: "revoked" };
  const sh = tab("Sessions", SESSION_COLS), h = sha(session), s = rowsOf(sh, SESSION_COLS).find(x => x.hash === h);
  if (!s) return { ok: false, error: "revoked" };
  const p = rowsOf(tab("People", PEOPLE_COLS), PEOPLE_COLS).find(x => x.id === s.personId);
  if (!p || p.status === "removed") return { ok: false, error: "revoked" };
  if (Date.now() - new Date(s.lastSeen).getTime() > 86400000) sh.getRange(s._row, 4).setValue(new Date());
  return { ok: true, person: publicPerson(p) };
}
function authSignOut(session) {
  if (!session) return;
  const sh = tab("Sessions", SESSION_COLS), h = sha(session), s = rowsOf(sh, SESSION_COLS).find(x => x.hash === h);
  if (s) sh.deleteRow(s._row);
}
function peopleList() {
  const sess = rowsOf(tab("Sessions", SESSION_COLS), SESSION_COLS), cnt = {};
  sess.forEach(s => cnt[s.personId] = (cnt[s.personId] || 0) + 1);
  return rowsOf(tab("People", PEOPLE_COLS), PEOPLE_COLS).filter(p => p.id && p.status !== "removed")
    .map(p => ({ id: p.id, name: p.name, email: p.email, group: p.group, lastSignIn: p.lastSignIn, phones: cnt[p.id] || 0 }));
}
function peopleSave(f) {
  const name = cleanVal(String(f.name || "").trim()), email = normEmail(f.email), group = GROUPS.indexOf(f.group) >= 0 ? f.group : "Other";
  if (!name) throw new Error("add a name");
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("that email doesn't look right");
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const sh = tab("People", PEOPLE_COLS), all = rowsOf(sh, PEOPLE_COLS);
    if (email && all.some(p => p.status !== "removed" && normEmail(p.email) === email && p.id !== f.id)) throw new Error("that email is already on the list");
    if (f.id) {
      const p = all.find(x => x.id === f.id); if (!p) throw new Error("person not found");
      sh.getRange(p._row, 2, 1, 3).setValues([[name, email, group]]); return p.id;
    }
    const id = "p" + Utilities.getUuid().replace(/-/g, "").slice(0, 10);
    sh.appendRow([id, name, email, group, "active", new Date(), "", "App"]); return id;
  } finally { lock.releaseLock(); }
}
function peopleRemove(id) {
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const sh = tab("People", PEOPLE_COLS), p = rowsOf(sh, PEOPLE_COLS).find(x => x.id === id);
    if (!p) throw new Error("person not found");
    sh.getRange(p._row, PEOPLE_COLS.indexOf("status") + 1).setValue("removed");
    const ss = tab("Sessions", SESSION_COLS), rs = rowsOf(ss, SESSION_COLS).filter(s => s.personId === id).map(s => s._row).sort((a, b) => b - a);
    rs.forEach(r => ss.deleteRow(r));   // signs them out on their next open
  } finally { lock.releaseLock(); }
}
// Push to people or groups. Each signed-in phone is linked to its person id (OneSignal external id).
function pushSendTo(title, body, groups, ids) {
  title = String(title || "").slice(0, 80); body = String(body || "").slice(0, 300);
  if (!body) throw new Error("write a message");
  const all = peopleList(), set = {};
  all.forEach(p => { if (ids.indexOf(p.id) >= 0 || groups.indexOf("Everyone") >= 0 || groups.indexOf(p.group) >= 0) set[p.id] = 1; });
  const to = Object.keys(set); if (!to.length) throw new Error("pick who gets it");
  const key = PropertiesService.getScriptProperties().getProperty("ONESIGNAL_KEY");
  if (!key) throw new Error("Add the ONESIGNAL_KEY script property first.");
  const res = UrlFetchApp.fetch("https://api.onesignal.com/notifications?c=push", {
    method: "post", contentType: "application/json", muteHttpExceptions: true, headers: { Authorization: "Key " + key },
    payload: JSON.stringify({ app_id: ONESIGNAL_APP_ID_(), target_channel: "push", include_aliases: { external_id: to },
      headings: { en: title || "colby!" }, contents: { en: body }, web_url: APP_URL.replace(/#.*$/, "") })
  });
  if (res.getResponseCode() >= 300) throw new Error("OneSignal " + res.getResponseCode() + ": " + res.getContentText().slice(0, 200));
  return { people: to.length };
}

// Run once from the editor (function menu > testPush > Run): sends a test alert to the Management group's phones.
function testPush() { return pushSendTo('colby!', 'Test alert from the tour app. Alerts are working.', ['Management'], []); }

// ---------------------------------------------------------------- Demo dump (colby! shared drive > ALL SONGS / DEMOS)
const DEMO_EXT = /\.(mp3|m4a|wav|aif|aiff|aac|flac|ogg|mp4|mov|caf)$/i;
const DEMO_CHUNK_MAX = 8 * 1024 * 1024;
function demoAuth() { return { Authorization: "Bearer " + ScriptApp.getOAuthToken() }; }
function demoList() {
  const it = DriveApp.getFolderById(DEMOS_FOLDER).getFiles(), rows = [];
  while (it.hasNext()) {
    const f = it.next(), m = f.getMimeType();
    if (!/^audio\/|^video\//.test(m) && !DEMO_EXT.test(f.getName())) continue;
    rows.push({ id: f.getId(), name: f.getName(), type: m, size: f.getSize(), added: f.getDateCreated().toISOString(), note: f.getDescription() || "", url: f.getUrl() });
  }
  return rows.sort((a, b) => a.added < b.added ? 1 : -1);
}
function demoStart(name, type, size, from) {
  name = String(name || "").replace(/[\\/:*?"<>|]/g, "-").trim().slice(0, 150); size = Number(size);
  if (!name || !(size > 0)) throw new Error("pick an audio file");
  if (size > 300 * 1024 * 1024) throw new Error("that file is over 300 MB");
  type = String(type || "application/octet-stream");
  const note = [from ? "From: " + String(from).slice(0, 200) : "", "Added in the tour app " + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "MMM d, yyyy")].filter(String).join(" · ");
  const r = UrlFetchApp.fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true", {
    method: "post", contentType: "application/json; charset=UTF-8", muteHttpExceptions: true,
    headers: Object.assign(demoAuth(), { "X-Upload-Content-Type": type, "X-Upload-Content-Length": String(size) }),
    payload: JSON.stringify({ name: name, parents: [DEMOS_FOLDER], description: note })
  });
  const loc = r.getHeaders()["Location"] || r.getHeaders()["location"];
  if (r.getResponseCode() !== 200 || !loc) throw new Error("Drive wouldn't start the upload (" + r.getResponseCode() + ")");
  const uid = Utilities.getUuid();
  CacheService.getScriptCache().put("demo:" + uid, loc, 21600);
  return uid;
}
function demoChunk(uid, offset, total, b64) {
  const loc = CacheService.getScriptCache().get("demo:" + uid);
  if (!loc) throw new Error("upload expired, start again");
  const bytes = Utilities.base64Decode(b64 || ""); offset = Number(offset); total = Number(total);
  if (!bytes.length || bytes.length > DEMO_CHUNK_MAX) throw new Error("bad piece");
  const r = UrlFetchApp.fetch(loc, { method: "put", muteHttpExceptions: true, contentType: "application/octet-stream", payload: bytes,
    headers: { "Content-Range": "bytes " + offset + "-" + (offset + bytes.length - 1) + "/" + total } });
  const c = r.getResponseCode();
  if (c === 308) return { done: false };
  if (c === 200 || c === 201) { CacheService.getScriptCache().remove("demo:" + uid); return { done: true, id: JSON.parse(r.getContentText()).id }; }
  throw new Error("Drive refused a piece (" + c + ")");
}
function demoGet(id, offset, len) {
  const f = DriveApp.getFileById(String(id)), ps = f.getParents(); let inFolder = false;
  while (ps.hasNext()) if (ps.next().getId() === DEMOS_FOLDER) inFolder = true;
  if (!inFolder) throw new Error("not a demo");
  offset = Math.max(0, Number(offset) || 0); len = Math.min(DEMO_CHUNK_MAX, Number(len) || DEMO_CHUNK_MAX);
  const size = f.getSize();
  if (offset >= size) return { data: "", size: size };
  const r = UrlFetchApp.fetch("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(f.getId()) + "?alt=media&supportsAllDrives=true", {
    muteHttpExceptions: true, headers: Object.assign(demoAuth(), { Range: "bytes=" + offset + "-" + Math.min(size - 1, offset + len - 1) }) });
  const c = r.getResponseCode();
  if (c !== 206 && c !== 200) throw new Error("Drive wouldn't send the file (" + c + ")");
  return { data: Utilities.base64Encode(r.getContent()), size: size, type: f.getMimeType() };
}
// Run once after pasting (function menu > demoTest > Run) to allow the new Drive access; it lists the DEMOS folder in the log.
function demoTest() { const d = demoList(); console.log(d.length + " demos: " + d.map(x => x.name).join(", ")); return d.length; }
