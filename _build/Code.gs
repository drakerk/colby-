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

function doGet() { return out_({ ok: true, app: 'colby! Tour Book' }); }

function doPost(e) {
  try {
    var b = JSON.parse(e.postData.contents);
    if (b.token !== TOKEN) return out_({ ok: false, error: 'not_granted' });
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
    return out_({ ok: false, error: 'failed', detail: String(err) });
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
