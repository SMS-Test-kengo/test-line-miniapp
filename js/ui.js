/** 利用者画面・管理画面で共通の小さな UI 部品 */
var UI = (function () {
  'use strict';
  var toastTimer = null;
  var busyCount = 0;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function toast(message, kind) {
    var el = document.getElementById('toast');
    el.textContent = message;
    el.className = 'toast show' + (kind ? ' ' + kind : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast'; }, 3500);
  }

  function busy(on) {
    busyCount = Math.max(0, busyCount + (on ? 1 : -1));
    document.getElementById('loading').classList.toggle('show', busyCount > 0);
  }

  /** M12345678 → M1234 5678 */
  function formatMemberNo(no) {
    return String(no || '').replace(/^(M\d{4})(\d{4})$/, '$1 $2');
  }

  function formatTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }

  /** 投票・アンケートの集計結果 */
  function resultsHtml(res, opts) {
    opts = opts || {};
    var html = '<p class="muted">回答数 <b>' + res.total + '</b></p>';
    res.questions.forEach(function (q) {
      html += '<div class="result-q"><h3>' + esc(q.label) + '</h3>';
      if (q.type === 'text') {
        if (!opts.showTexts) { html += '</div>'; return; }
        html += q.texts.length
          ? '<ul class="text-answers">' + q.texts.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>'
          : '<p class="muted">まだ回答がありません</p>';
      } else {
        q.counts.forEach(function (c) {
          var pct = res.total ? Math.round(c.count * 100 / res.total) : 0;
          html += '<div class="bar-row"><div class="bar-label"><span>' + esc(c.option) + '</span>' +
            '<span>' + c.count + '票（' + pct + '%）</span></div>' +
            '<div class="bar"><i style="width:' + pct + '%"></i></div></div>';
        });
      }
      html += '</div>';
    });
    return html;
  }

  function qr(el, text, size) {
    el.innerHTML = '';
    if (typeof QRCode === 'undefined') { el.textContent = text; return; }
    new QRCode(el, { text: text, width: size, height: size, colorDark: '#111111', colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.M });
  }

  // ---------------- 下から出る確認シート（ブラウザ標準の confirm / prompt の代わり） ----------------
  // 標準のダイアログは「〇〇.github.io の内容」のようにURLが表示され、Webページらしく見えるため使わない

  var sheetOpen = null;

  /**
   * opts: { title, message, ok, cancel, danger, input: { placeholder, inputmode } }
   * 確認なら true / false、入力ありなら入力文字列 / null で解決する
   */
  function sheet(opts) {
    if (sheetOpen) sheetOpen(false);
    return new Promise(function (resolve) {
      var lastFocus = document.activeElement;
      var wrap = document.createElement('div');
      wrap.className = 'sheet-wrap';
      wrap.innerHTML =
        '<div class="sheet-backdrop" data-sheet="cancel"></div>' +
        '<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">' +
          '<div class="sheet-grip" aria-hidden="true"></div>' +
          '<h2 id="sheet-title">' + esc(opts.title) + '</h2>' +
          (opts.message ? '<p>' + esc(opts.message).replace(/\n/g, '<br>') + '</p>' : '') +
          (opts.input ? '<input class="sheet-input" type="text" placeholder="' + esc(opts.input.placeholder || '') + '"' +
            (opts.input.inputmode ? ' inputmode="' + esc(opts.input.inputmode) + '"' : '') + ' autocomplete="off">' : '') +
          '<div class="sheet-actions">' +
            '<button type="button" class="btn block ' + (opts.danger ? 'danger' : 'primary') + '" data-sheet="ok">' + esc(opts.ok || 'OK') + '</button>' +
            '<button type="button" class="btn block ghost" data-sheet="cancel">' + esc(opts.cancel || 'キャンセル') + '</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(wrap);
      document.documentElement.classList.add('sheet-lock');
      var input = wrap.querySelector('.sheet-input');

      function close(ok) {
        if (sheetOpen !== close) return;
        sheetOpen = null;
        document.removeEventListener('keydown', onKey);
        wrap.classList.remove('show');
        document.documentElement.classList.remove('sheet-lock');
        var done = function () { wrap.remove(); };
        wrap.addEventListener('transitionend', done, { once: true });
        setTimeout(done, 400); // アニメーションが無効な環境でも必ず消す
        if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
        if (input) resolve(ok ? input.value.trim() || null : null);
        else resolve(!!ok);
      }
      function onKey(e) {
        if (e.key === 'Escape') close(false);
        else if (e.key === 'Enter' && input && document.activeElement === input) close(true);
      }
      sheetOpen = close;
      wrap.addEventListener('click', function (e) {
        var t = e.target.closest('[data-sheet]');
        if (t) close(t.dataset.sheet === 'ok');
      });
      document.addEventListener('keydown', onKey);
      // 次のフレームで表示クラスを付けて、下からせり上がるアニメーションにする
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          wrap.classList.add('show');
          // 取り消しなどの操作では、誤って決定しないよう「やめる」側に焦点を置く
          (input || wrap.querySelector(opts.danger ? '.sheet-actions [data-sheet="cancel"]' : '[data-sheet="ok"]')).focus({ preventScroll: true });
        });
      });
    });
  }

  return { esc: esc, toast: toast, busy: busy, formatMemberNo: formatMemberNo, formatTime: formatTime,
    resultsHtml: resultsHtml, qr: qr, sheet: sheet };
})();
