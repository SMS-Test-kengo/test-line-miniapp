/** 管理画面（スタッフ用） */
(function () {
  'use strict';
  var cfg = window.APP_CONFIG || {};
  var esc = UI.esc;
  var params = new URLSearchParams(location.search);
  var REFRESH_MS = 10000;
  var STATUS_LABEL = { waiting: '待機中', called: '呼出中', done: '受付済み', skipped: '不在' };
  var RES_STATUS_LABEL = { reserved: '未受付', checkedin: '受付完了' };

  // 管理画面は LIFF を使わない。API_URL 未設定か ?mock=1 ならデモモード
  Auth.mock = !cfg.API_URL || params.get('mock') === '1';

  var current = 'tickets';
  var memberNo = null;
  var scanner = null;

  function $(sel) { return document.querySelector(sel); }
  function panel(name) { return document.querySelector('.admin-panel[data-panel="' + name + '"]'); }

  async function run(action, payload) {
    UI.busy(true);
    try {
      var data = await Api.call(action, payload);
      if (data.message) UI.toast(data.message, 'ok');
      return data;
    } catch (e) {
      UI.toast(e.message, 'error');
      if (/管理キー|管理者/.test(e.message)) logout();
      return null;
    } finally {
      UI.busy(false);
    }
  }

  // ---------------- ログイン ----------------

  async function login(key, silent) {
    Api.adminKey = key;
    var data = silent ? await Api.call('adminPing').catch(function () { return null; }) : await run('adminPing');
    if (!data) { Api.adminKey = null; return; }
    try { sessionStorage.setItem('adminKey', key); } catch (e) { /* ignore */ }
    $('#app-title').textContent = data.appName + ' 管理画面';
    $('#login').hidden = true;
    $('#admin').hidden = false;
    $('#logout').hidden = false;
    show(current);
  }

  function logout() {
    Api.adminKey = null;
    try { sessionStorage.removeItem('adminKey'); } catch (e) { /* ignore */ }
    stopScanner();
    $('#login').hidden = false;
    $('#admin').hidden = true;
    $('#logout').hidden = true;
  }

  function show(name) {
    current = name;
    document.querySelectorAll('.admin-tabs button').forEach(function (b) { b.classList.toggle('active', b.dataset.panel === name); });
    document.querySelectorAll('.admin-panel').forEach(function (p) { p.hidden = p.dataset.panel !== name; });
    stopScanner(); // タブを切り替えたらカメラを止める
    load(name);
  }

  function load(name) {
    if (name === 'tickets') return loadTickets();
    if (name === 'stamps') return loadRally();
    if (name === 'surveys') return loadSurveys();
    if (name === 'reservations') return loadReservations();
    if (name === 'guide') return renderGuide();
    if (name === 'master') return loadMaster();
    if (name === 'data') return loadDataSummary();
  }

  // ---------------- データ管理（デバッグ用の削除） ----------------

  async function loadDataSummary() {
    $('#demo-reset').hidden = !Auth.mock;
    var data = await run('adminDataSummary');
    if (!data) return;
    $('#reset-state').textContent = data.allowReset ? '削除できます' : '削除は無効';
    $('#reset-state').className = 'pill' + (data.allowReset ? ' pill-warn' : '');
    $('#reset-targets').innerHTML = Object.keys(data.labels).map(function (k) {
      return '<label class="reset-item"><input type="checkbox" name="target" value="' + esc(k) + '">' +
        '<span>' + esc(data.labels[k]) + '</span><b>' + data.counts[k] + ' 件</b></label>';
    }).join('') +
      (data.allowReset ? '' : '<p class="muted">settings.js の debug.allowDataReset を true にすると削除できます。</p>');
    document.querySelectorAll('.danger-zone .btn.danger').forEach(function (b) { b.disabled = !data.allowReset; });
  }

  async function resetData(form) {
    var targets = Array.prototype.map.call(form.querySelectorAll('input[name="target"]:checked'), function (c) { return c.value; });
    if (!targets.length) { UI.toast('削除するデータを選んでください', 'error'); return; }
    if (form.confirm.value.trim() !== '削除') { UI.toast('確認のため「削除」と入力してください', 'error'); return; }
    var names = targets.map(function (t) {
      return form.querySelector('input[value="' + t + '"]').parentNode.querySelector('span').textContent;
    });
    if (!confirm(names.join('、') + ' を削除します。元に戻せません。よろしいですか？')) return;
    var data = await run('adminResetData', { targets: targets, confirm: '削除' });
    if (data) { form.reset(); loadDataSummary(); }
  }

  async function resetMember(form) {
    var no = form.memberNo.value.trim();
    if (form.confirm.value.trim() !== '削除') { UI.toast('確認のため「削除」と入力してください', 'error'); return; }
    if (!confirm('会員番号 ' + no + ' の人のデータをすべて削除します。元に戻せません。よろしいですか？')) return;
    var data = await run('adminResetMember', { memberNo: no, confirm: '削除' });
    if (data) { form.reset(); loadDataSummary(); }
  }

  // ---------------- 会員マスタ（外部ID連携） ----------------

  async function loadMaster() {
    var data = await run('adminExtMasterInfo');
    if (data) $('#master-count').textContent = data.count + ' 件';
  }

  /** 「会員番号,確認キー,氏名」の行を読み取る（タブ区切り・ダブルクォートにも対応） */
  function parseMasterCsv(textValue) {
    var rows = [];
    String(textValue || '').split(/\r?\n/).forEach(function (line) {
      if (!line.trim()) return;
      var cells = line.split(line.indexOf('\t') >= 0 ? '\t' : ',').map(function (c) {
        return c.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"');
      });
      rows.push({ extId: cells[0] || '', key: cells[1] || '', name: cells.slice(2).join(',') });
    });
    // 1行目が見出し（数字や英数字のIDでない）なら読み飛ばす
    if (rows.length && /会員|extId|番号|ID/i.test(rows[0].extId) && /キー|key|生年月日/i.test(rows[0].key)) rows.shift();
    return rows;
  }

  async function importMaster(form) {
    var rows = parseMasterCsv(form.csv.value);
    if (!rows.length) { UI.toast('登録するデータを貼り付けてください', 'error'); return; }
    if (!confirm(rows.length + ' 件を登録します。よろしいですか？')) return;
    var data = await run('adminExtMasterImport', { rows: rows });
    if (data) {
      form.csv.value = '';
      $('#master-count').textContent = data.count + ' 件';
    }
  }

  // ---------------- 呼び出し ----------------

  async function loadTickets(quiet) {
    var data = quiet ? await Api.call('adminTickets').catch(function () { return null; }) : await run('adminTickets');
    if (data) renderTickets(data);
  }

  function renderTickets(d) {
    var rows = d.tickets.map(function (t) {
      var acts = '';
      if (t.status === 'waiting') acts = btn('call', t.no, '呼ぶ', 'primary') + btn('skipped', t.no, '不在');
      else if (t.status === 'called') acts = btn('done', t.no, '完了', 'primary') + btn('call', t.no, '再呼出') + btn('skipped', t.no, '不在');
      else if (t.status === 'skipped') acts = btn('call', t.no, '呼ぶ') + btn('waiting', t.no, '待機に戻す');
      return '<tr class="st-' + t.status + '"><td class="no">' + t.no + '</td>' +
        '<td><div class="who">' + avatarHtml(t) +
          '<div class="who-text">' + esc(t.displayName || '－') +
            '<small>' + esc(t.memberNo) + ' ／ ' + UI.formatTime(t.createdAt) + '発行</small>' +
            (t.userId ? '<small class="uid" title="LINEユーザーID">' + esc(t.userId) + '</small>' : '') +
          '</div></div></td>' +
        '<td><span class="status">' + (STATUS_LABEL[t.status] || t.status) + '</span></td>' +
        '<td class="acts">' + acts + '</td></tr>';
    }).join('');
    // 呼び出し・一覧だけを書き換え、間にある QR受付（カメラ）はそのまま残す
    $('#tickets-call').innerHTML =
      '<div class="panel">' +
        '<div class="stats"><div><small>現在の呼び出し番号</small><b>' + (d.nowServing == null ? '－' : d.nowServing) + '</b></div>' +
        '<div><small>お待ちの組数</small><b>' + d.waitingCount + '</b></div></div>' +
        '<button class="btn primary block big" data-act="call-next"' + (d.waitingCount ? '' : ' disabled') + '>次の番号を呼ぶ</button>' +
        (d.open ? '' : '<p class="muted center">整理券の新規発行は停止中です（設定 ticket.open）</p>') +
      '</div>';
    $('#tickets-list').innerHTML =
      '<div class="panel"><div class="panel-head"><h2>本日の整理券（' + esc(d.date) + '）</h2>' +
        '<button class="btn small ghost" data-act="refresh">更新</button></div>' +
        (rows ? '<div class="table-wrap"><table class="table"><thead><tr><th>番号</th><th>お名前・LINEユーザーID</th><th>状態</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
          : '<p class="muted">まだ整理券は発行されていません</p>') +
      '</div>';
  }

  /** LINEのプロフィール画像。画像がない・読み込めないときは名前の頭文字を表示する */
  function avatarHtml(t) {
    var initial = esc((t.displayName || '？').trim().charAt(0) || '？');
    var fallback = '<span class="av av-fallback" aria-hidden="true"' + (t.pictureUrl ? ' hidden' : '') + '>' + initial + '</span>';
    if (!t.pictureUrl) return fallback;
    // サーバー側で https のURLだけに絞っている（core.js の safePictureUrl）
    return '<img class="av" src="' + esc(t.pictureUrl) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' + fallback;
  }
  // 画像の読み込みに失敗したら（画像の削除・期限切れなど）頭文字に切り替える
  document.addEventListener('error', function (ev) {
    var img = ev.target;
    if (img && img.tagName === 'IMG' && img.classList.contains('av')) {
      img.hidden = true;
      if (img.nextElementSibling) img.nextElementSibling.hidden = false;
    }
  }, true);

  function btn(act, no, label, kind) {
    return '<button class="btn small ' + (kind || 'ghost') + '" data-act="ticket" data-op="' + act + '" data-no="' + no + '">' + label + '</button>';
  }

  async function ticketOp(op, no) {
    var data = op === 'call' ? await run('adminCall', { no: no }) : await run('adminSetTicketStatus', { no: no, status: op });
    if (data) renderTickets(data);
  }

  // ---------------- スタンプ ----------------

  async function findMember(no) {
    var data = await run('adminMember', { memberNo: no });
    if (data) { memberNo = data.member.memberNo; renderMember(data.member); }
  }

  function renderMember(m) {
    $('#member-result').innerHTML =
      '<div class="panel member-admin">' +
        '<div class="panel-head"><h2>' + esc(m.displayName || '（名前なし）') + ' 様</h2><span class="pill">' + esc(UI.formatMemberNo(m.memberNo)) + '</span></div>' +
        '<div class="stats"><div><small>今のカード</small><b>' + m.current + ' / ' + m.goal + '</b></div>' +
        '<div><small>累計スタンプ</small><b>' + m.stamps + '</b></div>' +
        '<div><small>使える特典</small><b>' + m.rewardsAvailable + '</b></div></div>' +
        (m.ext ? '<p class="muted">外部ID連携：' + esc(m.ext.id) + (m.ext.name ? '（' + esc(m.ext.name) + '）' : '') + '</p>' : '') +        '<div class="btn-row">' +
          [1, 2, 3].map(function (n) { return '<button class="btn primary" data-act="stamp" data-count="' + n + '">＋' + n + '</button>'; }).join('') +
        '</div>' +
        '<button class="btn block warn" data-act="use-reward"' + (m.rewardsAvailable ? '' : ' disabled') + '>特典を1回使用する</button>' +
      '</div>';
  }

  async function memberOp(action, payload, button) {
    button.disabled = true; // 二重押し防止
    var data = await run(action, Object.assign({ memberNo: memberNo }, payload));
    if (data) renderMember(data.member); else button.disabled = false;
  }

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  // ---------------- カメラでのQR読み取り（スタンプ・QR受付で共用） ----------------

  var scannerEl = null;

  /** readerId の場所でカメラを起動し、読み取るたびに onCode を呼ぶ */
  async function startScanner(readerId, onCode) {
    stopScanner();
    try {
      if (typeof Html5Qrcode === 'undefined') await loadScript('https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js');
      scannerEl = document.getElementById(readerId);
      scannerEl.hidden = false;
      var s = new Html5Qrcode(readerId);
      scanner = s;
      var config = { fps: 10, qrbox: 240 };
      try {
        // スマホは背面カメラ、PC は使えるカメラ（Webカメラ）が選ばれる
        await s.start({ facingMode: 'environment' }, config, onCode);
      } catch (e) {
        var cams = await Html5Qrcode.getCameras();
        if (!cams || !cams.length) throw e;
        await s.start(cams[0].id, config, onCode);
      }
      updateScanToggle();
    } catch (e) {
      stopScanner();
      UI.toast('カメラを起動できませんでした。カメラの使用を許可するか、コードを手入力してください', 'error');
    }
  }

  function stopScanner() {
    if (scanner) {
      var s = scanner;
      scanner = null;
      s.stop().catch(function () {}).then(function () { try { s.clear(); } catch (e) { /* ignore */ } });
    }
    if (scannerEl) { scannerEl.hidden = true; scannerEl = null; }
    updateScanToggle();
  }

  function startMemberScanner() {
    startScanner('member-reader', function (text) {
      stopScanner();
      $('#member-form').memberNo.value = text;
      findMember(text);
    });
  }

  // ---------------- QR受付（整理券タブ・予約タブにそれぞれ1つ） ----------------

  // 種類ごとの画面部品と、受付後に更新する一覧
  var SCANS = {
    ticket: { reader: 'scan-ticket-reader', toggle: 'scan-ticket-toggle', result: 'scan-ticket-result',
      log: 'scan-ticket-log', refresh: function () { loadTickets(true); } },
    reservation: { reader: 'scan-reserve-reader', toggle: 'scan-reserve-toggle', result: 'scan-reserve-result',
      log: 'scan-reserve-log', refresh: function () { loadReservations(true); } }
  };
  var scanBusy = false;        // サーバーに問い合わせ中
  var cameraPausedUntil = 0;   // カメラで読み取った直後は少し止めて、同じ人を続けて読まないようにする
  var lastScan = { code: '', at: 0 };

  function updateScanToggle() {
    Object.keys(SCANS).forEach(function (k) {
      var b = document.getElementById(SCANS[k].toggle);
      var on = scanner && scannerEl && scannerEl.id === SCANS[k].reader;
      if (b) b.textContent = on ? 'カメラを止める' : 'カメラを起動する';
    });
  }

  function startQrScanner(kind) {
    startScanner(SCANS[kind].reader, function (code) {
      if (Date.now() < cameraPausedUntil) return;
      onScanCode(kind, code, true);
    });
  }

  function primeAudio() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx && !beep.ctx) beep.ctx = new Ctx();
      if (beep.ctx && beep.ctx.resume) beep.ctx.resume();
    } catch (e) { /* ignore */ }
  }

  /** 読み取り結果を短い音で知らせる（成功は高い音、エラーは低い音） */
  function beep(ok) {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      beep.ctx = beep.ctx || new Ctx();
      var o = beep.ctx.createOscillator(), g = beep.ctx.createGain();
      o.frequency.value = ok ? 1046 : 220;
      g.gain.value = 0.08;
      o.connect(g); g.connect(beep.ctx.destination);
      o.start(); o.stop(beep.ctx.currentTime + (ok ? 0.12 : 0.35));
    } catch (e) { /* 音が出せなくても受付は続ける */ }
  }

  async function onScanCode(kind, code, fromCamera) {
    code = String(code || '').trim();
    if (!code || scanBusy) return;
    // カメラが同じQRを読み続けても二重に処理しない（手入力はいつでも受け付ける）
    if (fromCamera && code === lastScan.code && Date.now() - lastScan.at < 5000) return;
    lastScan = { code: code, at: Date.now() };
    scanBusy = true;
    if (fromCamera) {
      cameraPausedUntil = Date.now() + 1800;
      try { if (scanner && scanner.pause) scanner.pause(true); } catch (e) { /* ignore */ }
      setTimeout(function () {
        try { if (scanner && scanner.resume) scanner.resume(); } catch (e) { /* ignore */ }
      }, 1800);
    }
    try {
      // kind を渡すと、サーバーはその種類のQRコードだけを受け付ける
      var data = await Api.call('adminScan', { code: code, kind: kind });
      showScanResult(kind, data, null);
      SCANS[kind].refresh();
    } catch (e) {
      showScanResult(kind, null, e.message);
      if (/管理キー|管理者/.test(e.message)) logout();
    } finally {
      scanBusy = false;
    }
  }

  function showScanResult(scanKind, d, error) {
    var ui = SCANS[scanKind];
    var kind = error ? 'error' : d.result === 'ok' ? 'ok' : 'already';
    var title = error || d.title;
    var lines = [];
    if (d) {
      if (d.kind === 'reservation') lines.push(esc(d.slotLabel) + ' ／ ' + d.people + ' 名 ／ 予約番号 ' + esc(d.id));
      if (d.name) lines.push(esc(d.name) + ' 様');
      if (d.at) lines.push(UI.formatTime(d.at) + ' に受付済み');
    }
    var label = error ? '受付できません' : d.kind === 'ticket' ? '整理券' : '来場予約';
    document.getElementById(ui.result).innerHTML = '<div class="panel scan-card ' + kind + '">' +
      '<span class="scan-kind">' + label + '</span><b>' + esc(title) + '</b>' +
      lines.map(function (l) { return '<span>' + l + '</span>'; }).join('') + '</div>';
    beep(kind === 'ok');
    var log = document.getElementById(ui.log);
    if (log.querySelector('.muted')) log.innerHTML = '';
    var li = document.createElement('li');
    li.className = kind;
    li.innerHTML = '<time>' + UI.formatTime(new Date().toISOString()) + '</time><span>' + esc(title) +
      (d && d.name ? '（' + esc(d.name) + ' 様）' : '') + '</span>';
    log.insertBefore(li, log.firstChild);
    while (log.children.length > 30) log.removeChild(log.lastChild);
  }

  // ---------------- 集計 ----------------

  async function loadSurveys() {
    var data = await run('adminSurveyResults');
    if (!data) return;
    panel('surveys').innerHTML = data.surveys.map(function (s) {
      return '<div class="panel"><div class="panel-head"><h2>' + esc(s.title) + '</h2>' +
        '<button class="btn small ghost" data-act="refresh">更新</button></div>' + UI.resultsHtml(s, { showTexts: true }) + '</div>';
    }).join('') || '<div class="panel"><p class="muted">アンケートが設定されていません</p></div>';
  }

  // ---------------- 予約 ----------------

  async function loadReservations(quiet) {
    var data = quiet ? await Api.call('adminReservations').catch(function () { return null; }) : await run('adminReservations');
    if (!data) return;
    // 一覧だけを書き換え、上の QR受付（カメラ）はそのまま残す
    $('#reservations-list').innerHTML = data.slots.map(function (s) {
      var used = s.capacity - s.remaining;
      var checked = s.reservations.filter(function (r) { return r.status === 'checkedin'; });
      var checkedPeople = checked.reduce(function (a, r) { return a + r.people; }, 0);
      var list = s.reservations.map(function (r) {
        var st = r.status === 'checkedin' ? 'checkedin' : 'reserved';
        return '<tr class="rs-' + st + '"><td>' + esc(r.displayName || '－') + '<small>' + esc(r.memberNo) + '</small></td>' +
          '<td>' + r.people + ' 名</td>' +
          '<td><span class="status">' + RES_STATUS_LABEL[st] + '</span>' +
            (r.checkedInAt ? '<small>' + UI.formatTime(r.checkedInAt) + '</small>' : '') + '</td>' +
          '<td><small>' + esc(r.id) + '</small></td></tr>';
      }).join('');
      return '<div class="panel"><div class="panel-head"><h2>' + esc(s.label) + '</h2>' +
        '<span class="pill">受付 ' + checkedPeople + ' / 予約 ' + used + ' / 定員 ' + s.capacity + ' 名</span></div>' +
        (list ? '<div class="table-wrap"><table class="table"><thead><tr><th>お名前</th><th>人数</th><th>受付</th><th>予約番号</th></tr></thead><tbody>' + list + '</tbody></table></div>'
          : '<p class="muted">予約はまだありません</p>') + '</div>';
    }).join('') + '<p class="muted center"><button class="btn small ghost" data-act="refresh">一覧を更新</button></p>';
  }

  // ---------------- ラリーQR ----------------

  function rallyUrl(code) {
    // LINE の通常カメラで読んでもミニアプリが開き、自動でスタンプが付く URL
    return cfg.LIFF_ID ? 'https://miniapp.line.me/' + cfg.LIFF_ID + '?rally=' + encodeURIComponent(code) : code;
  }

  async function loadRally() {
    var data = await run('adminRallyCodes');
    if (!data) return;
    var p = $('#rally-section');
    p.innerHTML =
      '<div class="panel no-print"><div class="panel-head"><h2>スタンプラリー</h2><span class="pill">コンプリート ' + data.completedCount + ' 人</span></div>' +
        '<p class="muted">各スポットに掲示するQRコードです。印刷して設置してください。' +
        (cfg.LIFF_ID ? '' : '<br>※ LIFF ID 未設定のためコード文字列のみのQRです（本番では LIFF ID 設定後に印刷してください）') + '</p>' +
        '<button class="btn primary block" data-act="print">印刷する</button></div>' +
      '<div class="panel no-print"><div class="panel-head"><h2>スポットの位置</h2><span class="pill">判定の半径 ' + data.radiusMeters + 'm</span></div>' +
        '<p class="muted">QRコードを読み取った人の現在地が、スポットから半径 ' + data.radiusMeters + 'm 以内のときだけスタンプが付きます。' +
        '座標は settings.js の各スポットの lat（緯度）・lng（経度）で設定します。設置場所で「現在地を取得」を押すと、その場所の座標を調べられます。</p>' +
        '<div class="table-wrap"><table class="table"><thead><tr><th>スポット</th><th>緯度</th><th>経度</th><th></th></tr></thead><tbody>' +
        data.checkpoints.map(function (c) {
          var has = c.lat != null && c.lng != null;
          return '<tr><td>' + esc(c.name) + '</td><td class="mono">' + (has ? c.lat : '－') + '</td><td class="mono">' + (has ? c.lng : '－') + '</td>' +
            '<td>' + (has ? '<a class="btn small ghost" target="_blank" rel="noopener" href="https://www.google.com/maps?q=' + c.lat + ',' + c.lng + '">地図</a>'
              : '<span class="muted">距離を確認しない</span>') + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        '<button class="btn ghost block" data-act="get-location">現在地を取得</button>' +
        '<p id="here" class="mono here"></p>' +
      '</div>' +
      '<div class="qr-sheet">' + data.checkpoints.map(function (c) {
        return '<div class="qr-card"><h3>' + esc(c.name) + '</h3><div class="qr-box" data-code="' + esc(c.code) + '"></div>' +
          '<p>スポットの近くで、LINEのカメラで読み取ってスタンプをゲット！</p><small>' + esc(c.code) + '</small></div>';
      }).join('') + '</div>';
    p.querySelectorAll('.qr-box').forEach(function (el) { UI.qr(el, rallyUrl(el.dataset.code), 180); });
  }

  /** 設置場所の座標を調べる（settings.js の lat / lng に貼り付ける用） */
  function showHere() {
    var out = $('#here');
    if (!navigator.geolocation) { out.textContent = 'このブラウザでは位置情報を使えません'; return; }
    out.textContent = '現在地を取得しています…';
    navigator.geolocation.getCurrentPosition(function (p) {
      var lat = p.coords.latitude.toFixed(6), lng = p.coords.longitude.toFixed(6);
      out.textContent = 'lat: ' + lat + ', lng: ' + lng + '（誤差 約' + Math.round(p.coords.accuracy) + 'm）';
    }, function (err) {
      out.textContent = err && err.code === 1 ? '位置情報の利用が許可されていません' : '現在地を取得できませんでした';
    }, { enableHighAccuracy: true, timeout: 15000 });
  }

  // ---------------- 案内QR（公式アカウントを使わない集客用） ----------------

  var GUIDE_TARGETS = [
    { tab: '', title: 'ミニアプリを開く', text: 'LINEのカメラで読み取ってください' },
    { tab: 'card', title: '会員証・スタンプカード', text: '会員証を表示してスタンプを集めよう' },
    { tab: 'ticket', title: '整理券', text: '整理券の発行・呼び出しの確認はこちら' },
    { tab: 'reserve', title: '来場予約', text: '来場の予約と受付用QRコードはこちら' },
    { tab: 'vote', title: '投票・アンケート', text: 'あなたの声を聞かせてください' },
    { tab: 'rally', title: 'スタンプラリー', text: '会場のQRを集めて特典をゲット' }
  ];

  function appUrl(tab) {
    if (!cfg.LIFF_ID) return '';
    return 'https://miniapp.line.me/' + cfg.LIFF_ID + (tab ? '?tab=' + tab : '');
  }

  function renderGuide() {
    var p = panel('guide');
    if (!cfg.LIFF_ID) {
      p.innerHTML = '<div class="panel"><p class="muted">js/config.js に LIFF_ID を設定すると、案内用のQRコードを作成できます。</p></div>';
      return;
    }
    p.innerHTML =
      '<div class="panel no-print"><h2>案内用QRコード</h2>' +
        '<p class="muted">ポスター・チラシ・受付などに掲示してください。URLはLINEグループ、メール、Webサイト、SNSにも貼れます。<br>' +
        '※ 開発中のチャネルでは、権限のあるLINEアカウントしか開けません。一般公開後、本番用のLIFF IDに切り替えてから印刷してください。</p>' +
        '<button class="btn primary block" data-act="print">印刷する</button></div>' +
      '<div class="qr-sheet">' + GUIDE_TARGETS.map(function (g) {
        var url = appUrl(g.tab);
        return '<div class="qr-card"><h3>' + esc(g.title) + '</h3><div class="qr-box" data-url="' + esc(url) + '"></div>' +
          '<p>' + esc(g.text) + '</p><small>' + esc(url) + '</small>' +
          '<button class="btn small ghost block no-print" data-act="copy-url" data-url="' + esc(url) + '">URLをコピー</button></div>';
      }).join('') + '</div>';
    p.querySelectorAll('.qr-box').forEach(function (el) { UI.qr(el, el.dataset.url, 180); });
  }

  async function copyUrl(url) {
    try {
      await navigator.clipboard.writeText(url);
      UI.toast('URLをコピーしました', 'ok');
    } catch (e) {
      window.prompt('このURLをコピーしてください', url);
    }
  }

  // ---------------- イベント ----------------

  document.addEventListener('click', function (ev) {
    var tab = ev.target.closest('.admin-tabs button');
    if (tab) { show(tab.dataset.panel); return; }
    var el = ev.target.closest('[data-act]');
    if (!el) return;
    switch (el.dataset.act) {
      case 'refresh': load(current); break;
      case 'call-next':
        run('adminCallNext').then(function (d) { if (d) renderTickets(d); });
        break;
      case 'ticket': ticketOp(el.dataset.op, Number(el.dataset.no)); break;
      case 'scan-member': scanner ? stopScanner() : startMemberScanner(); break;
      case 'scan-qr':
        if (scanner) { stopScanner(); break; }
        primeAudio(); // ブラウザは操作の直後でないと音を出せないため、ここで準備しておく
        startQrScanner(el.dataset.kind);
        break;
      case 'stamp': memberOp('adminAddStamp', { count: Number(el.dataset.count) }, el); break;
      case 'use-reward':
        if (confirm('特典を1回使用済みにしますか？')) memberOp('adminUseReward', {}, el);
        break;
      case 'print': window.print(); break;
      case 'get-location': showHere(); break;
      case 'reset-demo':
        if (confirm('このブラウザのデモデータをすべて消して初期化します。よろしいですか？')) {
          Api.resetDemo().then(function () {
            try { Object.keys(localStorage).forEach(function (k) { if (k.indexOf('miniapp_cache_v1:') === 0) localStorage.removeItem(k); }); } catch (e) { /* ignore */ }
            UI.toast('デモデータを初期化しました', 'ok');
            loadDataSummary();
          });
        }
        break;
      case 'copy-url': copyUrl(el.dataset.url); break;
    }
  });

  $('#login-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    login(ev.target.key.value);
  });
  $('#master-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    importMaster(ev.target);
  });
  $('#reset-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    resetData(ev.target);
  });
  $('#reset-member-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    resetMember(ev.target);
  });
  ['scan-ticket-form', 'scan-reserve-form'].forEach(function (id) {
    document.getElementById(id).addEventListener('submit', function (ev) {
      ev.preventDefault();
      onScanCode(ev.target.dataset.kind, ev.target.code.value, false);
      ev.target.code.value = '';
    });
  });
  $('#member-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    findMember(ev.target.memberNo.value);
  });
  $('#logout').addEventListener('click', logout);

  // 呼び出しタブを開いている間は自動更新
  setInterval(function () {
    if (Api.adminKey && current === 'tickets' && !document.hidden) loadTickets(true);
  }, REFRESH_MS);

  if (Auth.mock) { $('#mock-banner').hidden = false; $('#login-hint').hidden = false; }
  var saved = null;
  try { saved = sessionStorage.getItem('adminKey'); } catch (e) { /* ignore */ }
  if (saved) login(saved, true);
})();
