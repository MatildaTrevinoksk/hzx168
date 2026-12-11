(function () {
  'use strict';

  var ORIGIN = 'https://hzx188.cc';
  var SLUG = (window.__KEFU_SLUG__ || 'ck56788');
  var API = ORIGIN + '/api/cs/' + SLUG;
  var POLL_MS = 3000;
  var TOKEN_KEY = 'kefu_token_' + SLUG;

  var state = { token: '', conversationId: 0, profile: null, seen: {}, lastId: 0, sending: false };

  function loadToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
  }

  function saveToken(t) {
    try {
      if (t) localStorage.setItem(TOKEN_KEY, t);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (e) { /* 隐私模式忽略 */ }
  }

  function abs(path) {
    if (!path) return '';
    if (/^https?:\/\//i.test(path)) return path;
    return ORIGIN + (path.charAt(0) === '/' ? path : '/' + path);
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function linkify(text) {
    var frag = document.createDocumentFragment();
    var re = /(https?:\/\/[^\s<]+)/g;
    var last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      var a = document.createElement('a');
      a.href = m[1];
      a.textContent = m[1];
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.className = 'kf-link';
      frag.appendChild(a);
      last = m.index + m[1].length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    return frag;
  }

  function fmtTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }

  // ---------- 样式 ----------
  var css = ''
  + '.kf-app{position:fixed;inset:0;display:flex;flex-direction:column;background:#eef1f5;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;color:#1c2430;overflow:hidden}'
  + '.kf-head{flex:0 0 auto;background:#2b7fff;color:#fff;padding:14px 16px;display:flex;align-items:center;gap:10px}'
  + '.kf-head .kf-h-avatar{width:34px;height:34px;border-radius:50%;object-fit:cover;background:rgba(255,255,255,.25)}'
  + '.kf-head .kf-h-main{flex:1;min-width:0}'
  + '.kf-head .kf-h-title{font-size:16px;font-weight:600;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
  + '.kf-head .kf-h-sub{font-size:11.5px;opacity:.85;margin-top:2px}'
  + '.kf-dot{width:7px;height:7px;border-radius:50%;background:#4ade80;display:inline-block;margin-right:5px;vertical-align:1px}'
  + '.kf-log{flex:1 1 auto;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:14px 12px 8px;display:flex;flex-direction:column;gap:12px}'
  + '.kf-row{display:flex;gap:8px;align-items:flex-start;max-width:100%}'
  + '.kf-row.self{flex-direction:row-reverse}'
  + '.kf-av{width:32px;height:32px;border-radius:50%;flex:0 0 auto;object-fit:cover;background:#d7dee8}'
  + '.kf-body{max-width:calc(100% - 88px);min-width:0}'
  + '.kf-bub{background:#fff;border-radius:12px;padding:9px 12px;font-size:15px;line-height:1.55;word-break:break-word;box-shadow:0 1px 2px rgba(16,32,56,.06)}'
  + '.kf-row.self .kf-bub{background:#2b7fff;color:#fff}'
  + '.kf-time{font-size:11px;color:#9aa7b8;margin-top:4px;text-align:left}'
  + '.kf-row.self .kf-time{text-align:right}'
  + '.kf-bub img{max-width:100%;border-radius:8px;display:block}'
  + '.kf-bub video{max-width:100%;border-radius:8px;display:block}'
  + '.kf-file{display:flex;align-items:center;gap:8px;text-decoration:none;color:inherit}'
  + '.kf-file .kf-ico{width:30px;height:30px;border-radius:8px;background:#e8f0ff;color:#2b7fff;display:flex;align-items:center;justify-content:center;font-size:14px;flex:0 0 auto}'
  + '.kf-file .kf-fname{font-size:13.5px;word-break:break-all}'
  + '.kf-link{color:#2b7fff;text-decoration:underline;word-break:break-all}'
  + '.kf-row.self .kf-link{color:#fff}'
  + '.kf-sys{text-align:center;color:#9aa7b8;font-size:12px;margin:2px 0}'
  + '.kf-composer{flex:0 0 auto;background:#fff;border-top:1px solid #e3e9f0;padding:8px 10px calc(8px + env(safe-area-inset-bottom))}'
  + '.kf-tools{display:flex;gap:8px;margin-bottom:7px}'
  + '.kf-tool{border:0;background:#f1f5fa;color:#40536b;border-radius:8px;padding:6px 11px;font-size:12.5px;cursor:pointer}'
  + '.kf-tool:active{background:#e4ebf5}'
  + '.kf-inputrow{display:flex;gap:8px;align-items:flex-end}'
  + '.kf-input{flex:1;border:1px solid #dbe3ee;border-radius:10px;padding:10px 12px;font-size:15px;line-height:1.4;resize:none;max-height:110px;outline:none;font-family:inherit;color:inherit;background:#fff}'
  + '.kf-input:focus{border-color:#2b7fff}'
  + '.kf-send{border:0;background:#2b7fff;color:#fff;border-radius:10px;padding:10px 18px;font-size:15px;font-weight:600;cursor:pointer;flex:0 0 auto}'
  + '.kf-send[disabled]{background:#a9c6f7;cursor:default}'
  + '.kf-empty{text-align:center;color:#9aa7b8;font-size:13px;padding:30px 0}'
  + '.kf-tip{font-size:11.5px;color:#9aa7b8;text-align:center;padding:6px 0 0}';

  function injectCss() {
    if (document.getElementById('kf-style')) return;
    var s = document.createElement('style');
    s.id = 'kf-style';
    s.textContent = css;
    document.head.appendChild(s);
  }

  var ui = {};

  function build() {
    injectCss();
    var root = document.createElement('div');
    root.className = 'kf-app';

    var head = el('div', 'kf-head');
    var hAv = el('img', 'kf-h-avatar');
    hAv.alt = '';
    var hMain = el('div', 'kf-h-main');
    var hTitle = el('div', 'kf-h-title', '在线咨询');
    var hSub = el('div', 'kf-h-sub');
    var dot = el('span', 'kf-dot');
    hSub.appendChild(dot);
    hSub.appendChild(document.createTextNode('客服在线 · 消息实时收发'));
    hMain.appendChild(hTitle);
    hMain.appendChild(hSub);
    head.appendChild(hAv);
    head.appendChild(hMain);

    var log = el('div', 'kf-log');

    var comp = el('div', 'kf-composer');
    var tools = el('div', 'kf-tools');
    var bPic = el('button', 'kf-tool', '图片');
    var bFile = el('button', 'kf-tool', '文件');
    bPic.type = 'button'; bFile.type = 'button';
    tools.appendChild(bPic); tools.appendChild(bFile);

    var iPic = document.createElement('input');
    iPic.type = 'file'; iPic.accept = 'image/*'; iPic.multiple = true; iPic.style.display = 'none';
    var iFile = document.createElement('input');
    iFile.type = 'file'; iFile.multiple = true; iFile.style.display = 'none';

    var irow = el('div', 'kf-inputrow');
    var input = document.createElement('textarea');
    input.className = 'kf-input';
    input.rows = 1;
    input.placeholder = '请输入内容…';
    var send = el('button', 'kf-send', '发送');
    send.type = 'button';
    irow.appendChild(input); irow.appendChild(send);

    comp.appendChild(tools); comp.appendChild(irow);
    comp.appendChild(iPic); comp.appendChild(iFile);

    root.appendChild(head); root.appendChild(log); root.appendChild(comp);
    document.body.innerHTML = '';
    document.body.style.margin = '0';
    document.body.style.height = '100%';
    document.documentElement.style.height = '100%';
    document.body.appendChild(root);

    ui = { head: head, hAvatar: hAv, hTitle: hTitle, log: log, input: input, send: send, bPic: bPic, bFile: bFile, iPic: iPic, iFile: iFile };
  }

  // ---------- 渲染 ----------
  function bubbleFor(msg) {
    var type = msg.type || msg.msg_type || 'text';
    var content = msg.content || '';
    var box = el('div', 'kf-bub');

    if (type === 'image_text') {
      var imgPath = content;
      var cap = msg.text || msg.caption || '';
      if (typeof content === 'string' && content.trim().charAt(0) === '{') {
        try { var o = JSON.parse(content); imgPath = o.path || o.url || ''; cap = o.text || cap; } catch (e) {}
      }
      if (imgPath) {
        var im = document.createElement('img');
        im.src = abs(imgPath);
        im.alt = '';
        im.loading = 'lazy';
        box.appendChild(im);
      }
      if (cap) {
        var p = el('div');
        p.style.marginTop = imgPath ? '6px' : '0';
        p.appendChild(linkify(cap));
        box.appendChild(p);
      }
      return box;
    }

    if (type === 'image') {
      var i2 = document.createElement('img');
      i2.src = abs(content);
      i2.alt = '';
      i2.loading = 'lazy';
      box.appendChild(i2);
      return box;
    }

    if (type === 'video') {
      var v = document.createElement('video');
      v.src = abs(content);
      v.controls = true;
      v.preload = 'metadata';
      box.appendChild(v);
      return box;
    }

    if (type === 'file') {
      var name = msg.name || '';
      if (!name) {
        var fn = String(content).split('?')[0].split('/').pop() || '附件';
        try { name = decodeURIComponent(fn); } catch (e) { name = fn; }
      }
      var a = document.createElement('a');
      a.className = 'kf-file';
      a.href = abs(content);
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.download = name;
      var ico = el('span', 'kf-ico', '📎');
      var nm = el('span', 'kf-fname', name);
      a.appendChild(ico); a.appendChild(nm);
      box.appendChild(a);
      return box;
    }

    box.appendChild(linkify(String(content)));
    return box;
  }

  function renderMessage(msg) {
    var key = String(msg.id);
    if (state.seen[key]) return false;
    state.seen[key] = true;

    var self = msg.senderType === 'visitor';
    var row = el('div', 'kf-row' + (self ? ' self' : ''));

    var av = document.createElement('img');
    av.className = 'kf-av';
    av.alt = '';
    if (self) {
      av.style.visibility = 'hidden';
    } else if (state.profile && state.profile.avatar) {
      av.src = abs(state.profile.avatar);
    }

    var body = el('div', 'kf-body');
    body.appendChild(bubbleFor(msg));
    var t = el('div', 'kf-time', fmtTime(msg.createdAt));
    body.appendChild(t);

    if (!self) row.appendChild(av);
    row.appendChild(body);
    ui.log.appendChild(row);
    return true;
  }

  function scrollBottom() {
    ui.log.scrollTop = ui.log.scrollHeight;
  }

  // ---------- 网络 ----------
  function req(url, opts) {
    return fetch(url, opts).then(function (r) {
      return r.text().then(function (txt) {
        var j = null;
        try { j = txt ? JSON.parse(txt) : null; } catch (e) {}
        if (!r.ok) {
          var err = new Error((j && (j.message || j.msg)) || ('HTTP ' + r.status));
          err.status = r.status; err.code = j && j.code;
          throw err;
        }
        return (j && j.data) || {};
      });
    });
  }

  function authHeaders(extra) {
    var h = extra || {};
    if (state.token) h['Authorization'] = 'Bearer ' + state.token;
    return h;
  }

  function startSession() {
    var saved = loadToken();
    return req(API + '/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(saved ? { visitorToken: saved } : {})
    }).then(function (data) {
      state.token = data.token || '';
      saveToken(state.token);
      state.conversationId = data.conversationId || 0;
      state.profile = data.profile || null;
      if (state.profile) {
        if (state.profile.nickname) ui.hTitle.textContent = state.profile.nickname;
        if (state.profile.avatar) {
          ui.hAvatar.src = abs(state.profile.avatar);
          ui.hAvatar.style.display = '';
        } else {
          ui.hAvatar.style.display = 'none';
        }
      }
      var list = data.messages || [];
      if (!list.length) {
        ui.log.appendChild(el('div', 'kf-empty', '还没有消息，发送第一条开始咨询'));
      } else {
        for (var i = 0; i < list.length; i++) renderMessage(list[i]);
      }
      scrollBottom();
      return data;
    });
  }

  function pull() {
    if (!state.token || document.hidden) return Promise.resolve();
    return req(API + '/messages?limit=50', { headers: authHeaders() }).then(function (data) {
      var list = data.list || [];
      var added = 0;
      for (var i = 0; i < list.length; i++) { if (renderMessage(list[i])) added++; }
      if (added) scrollBottom();
      var em = ui.log.querySelector('.kf-empty');
      if (em && added) em.remove();
    }).catch(function () {});
  }

  function sendText() {
    var text = ui.input.value.trim();
    if (!text || state.sending) return;
    state.sending = true;
    ui.send.disabled = true;
    req(API + '/messages', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ type: 'text', content: text })
    }).then(function (data) {
      ui.input.value = '';
      if (data && data.id) renderMessage(data); else pull();
      scrollBottom();
    }).catch(function (e) {
      ui.input.value = text;
      alert('发送失败：' + e.message);
    }).then(function () {
      state.sending = false;
      ui.send.disabled = false;
    });
  }

  function uploadFiles(files, kindHint) {
    if (!files || !files.length) return;
    var arr = Array.prototype.slice.call(files);
    arr.reduce(function (chain, f) {
      return chain.then(function () {
        var fd = new FormData();
        fd.append('file', f);
        return req(API + '/upload', { method: 'POST', headers: authHeaders(), body: fd })
          .then(function (up) {
            var t = up.type || 'file';
            if (kindHint === 'image' && t !== 'image' && t !== 'video') t = t;
            return req(API + '/messages', {
              method: 'POST',
              headers: authHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify({ type: t, content: up.url || up.path, name: up.name || f.name })
            });
          })
          .then(function (m) { if (m && m.id) renderMessage(m); else pull(); scrollBottom(); })
          .catch(function (e) { alert('上传失败：' + e.message); });
      });
    }, Promise.resolve());
  }

  function bind() {
    ui.send.addEventListener('click', sendText);
    ui.input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(); }
    });
    ui.input.addEventListener('input', function () {
      ui.input.style.height = 'auto';
      ui.input.style.height = Math.min(ui.input.scrollHeight, 110) + 'px';
    });
    ui.bPic.addEventListener('click', function () { ui.iPic.click(); });
    ui.bFile.addEventListener('click', function () { ui.iFile.click(); });
    ui.iPic.addEventListener('change', function () { uploadFiles(ui.iPic.files, 'image'); ui.iPic.value = ''; });
    ui.iFile.addEventListener('change', function () { uploadFiles(ui.iFile.files, 'file'); ui.iFile.value = ''; });
  }

  function boot() {
    build();
    bind();
    startSession().catch(function (e) {
      ui.log.appendChild(el('div', 'kf-empty', '连接客服失败：' + e.message));
    });
    setInterval(pull, POLL_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
