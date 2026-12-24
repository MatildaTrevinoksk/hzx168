/* 套餐到期续费提醒：仅一级团队（/home 下），到期前 7 天内每天弹出一次（按北京时间日期计）。客服（/agent、/hw）不弹。 */
(function () {
  'use strict';
  var SESSION_KEY = 'hzx-session-v2';
  var SHOWN_PREFIX = 'hzx-plan-renew-remind:';
  var WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
  var CHECK_INTERVAL_MS = 60 * 1000;
  var checking = false;
  var visible = false;

  function isTeamPage() {
    var p = location.pathname;
    return p === '/home' || p.indexOf('/home/') === 0;
  }

  function readSession() {
    try {
      var raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (!s || !s.token || !s.user) return null;
      return s;
    } catch (e) {
      return null;
    }
  }

  function shanghaiDay(d) {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    } catch (e) {
      var t = new Date(d.getTime() + 8 * 3600 * 1000);
      return t.toISOString().slice(0, 10);
    }
  }

  function shanghaiText(d) {
    var day = shanghaiDay(d);
    var hm = '';
    try {
      hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
    } catch (e) {}
    var parts = day.split('-');
    var txt = parts[0] + '年' + Number(parts[1]) + '月' + Number(parts[2]) + '日';
    if (hm && hm !== '23:59' && hm !== '24:00' && hm !== '00:00') txt += ' ' + hm;
    return txt;
  }

  function shownKey(userId) {
    return SHOWN_PREFIX + userId;
  }

  function alreadyShownToday(userId) {
    try {
      return localStorage.getItem(shownKey(userId)) === shanghaiDay(new Date());
    } catch (e) {
      return false;
    }
  }

  function markShownToday(userId) {
    try {
      localStorage.setItem(shownKey(userId), shanghaiDay(new Date()));
    } catch (e) {}
  }

  function shouldRemind(u) {
    if (!u || u.role !== 'user') return false;
    if (u.planPermanent) return false;
    if (!u.planExpiresAt) return false;
    var exp = new Date(u.planExpiresAt).getTime();
    if (!isFinite(exp)) return false;
    var now = Date.now();
    if (exp <= now) return false; // 已到期：沿用现有到期逻辑，不再弹续费提醒
    return exp - now <= WINDOW_MS;
  }

  function close(mask) {
    if (mask && mask.parentNode) mask.parentNode.removeChild(mask);
    visible = false;
  }

  function show(u) {
    if (visible || document.getElementById('hzx-plan-renew-mask')) return;
    visible = true;
    var exp = new Date(u.planExpiresAt);
    var daysLeft = Math.max(1, Math.ceil((exp.getTime() - Date.now()) / (24 * 3600 * 1000)));

    var mask = document.createElement('div');
    mask.id = 'hzx-plan-renew-mask';
    mask.setAttribute('role', 'dialog');
    mask.setAttribute('aria-modal', 'true');
    mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:16px;';

    var box = document.createElement('div');
    box.style.cssText = 'background:#fff;border-radius:14px;max-width:420px;width:100%;box-shadow:0 20px 50px rgba(0,0,0,.25);padding:24px 24px 20px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#1f2937;';

    var title = document.createElement('div');
    title.textContent = '套餐即将到期';
    title.style.cssText = 'font-size:18px;font-weight:600;margin-bottom:12px;';

    var msg = document.createElement('div');
    msg.style.cssText = 'font-size:14px;line-height:1.7;color:#374151;';
    msg.textContent = '您的套餐将于 ' + shanghaiText(exp) + '（北京时间）到期，剩余约 ' + daysLeft + ' 天。为避免到期后对话、客服与域名等功能不可用，请及时续费。';

    var actions = document.createElement('div');
    actions.style.cssText = 'display:flex;justify-content:flex-end;gap:10px;margin-top:20px;';

    var later = document.createElement('button');
    later.type = 'button';
    later.textContent = '稍后再说';
    later.style.cssText = 'border:1px solid #d1d5db;background:#fff;color:#374151;border-radius:8px;padding:8px 16px;font-size:14px;cursor:pointer;';
    later.onclick = function () { close(mask); };

    var renew = document.createElement('button');
    renew.type = 'button';
    renew.textContent = '立即续费';
    renew.style.cssText = 'border:0;background:#2563eb;color:#fff;border-radius:8px;padding:8px 18px;font-size:14px;cursor:pointer;';
    renew.onclick = function () {
      close(mask);
      if (location.pathname !== '/home/plan') {
        try {
          history.pushState({}, '', '/home/plan');
          window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
        } catch (e) {
          location.href = '/home/plan';
        }
        setTimeout(function () {
          if (location.pathname !== '/home/plan') location.href = '/home/plan';
        }, 300);
      }
    };

    actions.appendChild(later);
    actions.appendChild(renew);
    box.appendChild(title);
    box.appendChild(msg);
    box.appendChild(actions);
    mask.appendChild(box);
    document.body.appendChild(mask);
  }

  function check() {
    if (checking || visible) return;
    if (!isTeamPage()) {
      var old = document.getElementById('hzx-plan-renew-mask');
      if (old) close(old);
      return;
    }
    var s = readSession();
    if (!s || s.user.role !== 'user') return;
    if (alreadyShownToday(s.user.id)) return;
    checking = true;
    fetch('/api/auth/me', { headers: { Authorization: 'Bearer ' + s.token }, cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        checking = false;
        if (!j || j.code !== 0 || !j.data) return;
        var u = j.data;
        if (!isTeamPage()) return;
        if (!shouldRemind(u)) return;
        if (alreadyShownToday(u.id)) return;
        markShownToday(u.id);
        show(u);
      })
      .catch(function () { checking = false; });
  }

  function schedule() { setTimeout(check, 800); }

  ['pushState', 'replaceState'].forEach(function (fn) {
    var orig = history[fn];
    if (typeof orig !== 'function') return;
    history[fn] = function () {
      var ret = orig.apply(this, arguments);
      schedule();
      return ret;
    };
  });
  window.addEventListener('popstate', schedule);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) schedule(); });
  window.addEventListener('storage', function (e) { if (e.key === SESSION_KEY) schedule(); });
  setInterval(check, CHECK_INTERVAL_MS);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedule);
  else schedule();
})();
