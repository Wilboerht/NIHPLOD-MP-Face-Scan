var config = require('../../config.js');
var auth = require('../../utils/auth.js');
var definePage = require('../../utils/page.js').definePage;

var PENDING_ROUTE_TTL_MS = 10 * 60 * 1000;

// 读取并清理登录前暂存的受保护页面（如报告深链），生成 reLaunch URL
function consumePendingRoute() {
  var pending = null;
  try {
    pending = wx.getStorageSync(config.STORAGE_KEYS.PENDING_ROUTE);
    wx.removeStorageSync(config.STORAGE_KEYS.PENDING_ROUTE);
  } catch (e) {}
  if (!pending || !pending.route || pending.route === 'pages/login/login') return '';
  if (!pending.at || Date.now() - pending.at > PENDING_ROUTE_TTL_MS) return '';

  var options = pending.options || {};
  var parts = [];
  Object.keys(options).forEach(function (key) {
    var value = options[key];
    if (value === undefined || value === null || value === '') return;
    parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(value)));
  });
  return '/' + pending.route + (parts.length ? '?' + parts.join('&') : '');
}

// 登录成功后的统一收尾：优先回到登录前页面，否则返回上一页/首页
// 在途流程账号归属只校验一次：登录成功回调立即执行，避免 800ms 内退出导致跳过校验
var flowOwnerChecked = false;
var flowOwnerCleared = false;

function ensureFlowOwnerOnce() {
  if (flowOwnerChecked) return flowOwnerCleared;
  flowOwnerChecked = true;
  try {
    flowOwnerCleared = auth.ensureFlowOwnerForCurrentUser();
  } catch (e) {
    flowOwnerCleared = false;
  }
  return flowOwnerCleared;
}

function finishLogin() {
  var app = getApp();
  // 已绑定当前账号的同意记录补齐 scopes/保留同步标记；游客（userId 为空）记录不跨账号绑定
  if (app && app.adoptPrivacyConsentForCurrentUser) app.adoptPrivacyConsentForCurrentUser();
  // 自动续期失败时保留的在途流程：只有同一账号才继续恢复，不同账号直接丢弃并回首页
  var flowCleared = ensureFlowOwnerOnce();
  if (flowCleared) {
    try { wx.removeStorageSync(config.STORAGE_KEYS.PENDING_ROUTE); } catch (e) {}
  }
  if (app && app.syncPrivacyConsent) app.syncPrivacyConsent();
  try {
    var mainConsent = require('../../utils/main-consent.js');
    if (mainConsent && mainConsent.syncMainLegalConsent) {
      mainConsent.syncMainLegalConsent();
    }
  } catch (e) {}

  var pendingUrl = consumePendingRoute();
  if (pendingUrl) {
    wx.reLaunch({ url: pendingUrl });
    return;
  }
  if (getCurrentPages().length > 1) {
    wx.navigateBack();
  } else {
    wx.reLaunch({ url: '/pages/index/index' });
  }
}

definePage({
  data: {
    loading: false,
    needBinding: false,
    phone: '',
    smsCode: '',
    smsCounting: 0,
    smsSending: false,
    smsBinding: false,
  },

  onLoad: function () {
    this._finishTimer = null;
    this._unloaded = false;
    this._smsBusy = false;
    this._bindBusy = false;
    flowOwnerChecked = false;
    flowOwnerCleared = false;
  },

  onUnload: function () {
    this._unloaded = true;
    if (this._finishTimer) {
      clearTimeout(this._finishTimer);
      this._finishTimer = null;
    }
    if (this._smsTimer) {
      clearInterval(this._smsTimer);
      this._smsTimer = null;
    }
  },

  onLogin: function () {
    var self = this;
    if (self.data.loading) return;
    self.setData({ loading: true });

    function done() {
      wx.hideLoading();
      if (self._unloaded) return;
      self.setData({ loading: false });
    }

    function startLogin() {
      wx.showLoading({ title: '登录中…', mask: true });
      auth.login().then(function (data) {
        wx.hideLoading();
        if (self._unloaded) return;
        self.setData({ loading: false });
        if (data.needBinding) {
          // 新用户：切换到手机号一键绑定 UI（免短信，getPhoneNumber 直验）
          self.setData({ needBinding: true });
          return;
        }
        // 登录成功立即校验在途流程归属，避免 800ms 内退出导致跳过
        ensureFlowOwnerOnce();
        wx.showToast({ title: '登录成功', icon: 'success' });
        self._finishTimer = setTimeout(function () {
          self._finishTimer = null;
          finishLogin();
        }, 800);
      }).catch(function (err) {
        done();
        if (self._unloaded) return;
        wx.showToast({ title: (err && err.message) || '登录失败，请重试', icon: 'none' });
      });
    }

    // 深链/自动跳转可能绕过首页的隐私弹窗：登录前在用户点击栈内补一次官方授权
    if (!wx.requirePrivacyAuthorize) {
      startLogin();
      return;
    }
    wx.requirePrivacyAuthorize({
      success: startLogin,
      fail: function () {
        done();
        wx.showToast({ title: '需同意隐私政策后才能登录', icon: 'none' });
      },
    });
  },

  onSkip: function () {
    try { wx.removeStorageSync(config.STORAGE_KEYS.PENDING_ROUTE); } catch (e) {}
    if (getCurrentPages().length > 1) {
      wx.navigateBack();
    } else {
      wx.reLaunch({ url: '/pages/index/index' });
    }
  },

  onOpenPrivacy: function () {
    if (wx.openPrivacyContract) {
      wx.openPrivacyContract({
        fail: function () {
          wx.navigateTo({ url: '/pages/legal/legal?type=privacy' });
        },
      });
      return;
    }
    wx.navigateTo({ url: '/pages/legal/legal?type=privacy' });
  },

  onOpenTerms: function () {
    wx.navigateTo({ url: '/pages/legal/legal?type=terms' });
  },

  onPhoneInput: function (e) {
    this.setData({ phone: String((e && e.detail && e.detail.value) || '').replace(/\D/g, '').slice(0, 11) });
  },

  onSmsCodeInput: function (e) {
    this.setData({ smsCode: String((e && e.detail && e.detail.value) || '').replace(/\D/g, '').slice(0, 6) });
  },

  _ensurePrivacy: function () {
    if (!wx.requirePrivacyAuthorize) return Promise.resolve(true);
    return new Promise(function (resolve) {
      wx.requirePrivacyAuthorize({
        success: function () { resolve(true); },
        fail: function () { resolve(false); },
      });
    });
  },

  onSendSms: function () {
    var self = this;
    if (self._smsBusy || self.data.smsSending || self.data.smsCounting > 0) return;
    if (!/^1[3-9]\d{9}$/.test(self.data.phone)) {
      wx.showToast({ title: '请输入正确手机号', icon: 'none' });
      return;
    }
    var bindToken = auth.getBindToken();
    self._smsBusy = true;
    self._ensurePrivacy().then(function (ok) {
      if (self._unloaded) { self._smsBusy = false; return; }
      if (!ok) {
        self._smsBusy = false;
        wx.showToast({ title: '需同意隐私政策后才能继续', icon: 'none' });
        return;
      }
      self.setData({ smsSending: true });
      auth.sendBindSmsCode(self.data.phone, bindToken).then(function () {
        self._smsBusy = false;
        if (self._unloaded) return;
        self.setData({ smsSending: false, smsCounting: 60 });
        wx.showToast({ title: '验证码已发送', icon: 'none' });
        if (self._smsTimer) clearInterval(self._smsTimer);
        self._smsTimer = setInterval(function () {
          var left = Math.max(0, self.data.smsCounting - 1);
          self.setData({ smsCounting: left });
          if (left <= 0) {
            clearInterval(self._smsTimer);
            self._smsTimer = null;
          }
        }, 1000);
      }).catch(function (err) {
        self._smsBusy = false;
        if (self._unloaded) return;
        self.setData({ smsSending: false });
        wx.showToast({ title: (err && err.message) || '验证码发送失败', icon: 'none' });
      });
    });
  },

  onSmsBind: function () {
    var self = this;
    if (self._bindBusy || self.data.smsBinding) return;
    if (!/^1[3-9]\d{9}$/.test(self.data.phone) || !/^\d{6}$/.test(self.data.smsCode)) {
      wx.showToast({ title: '请输入手机号和 6 位验证码', icon: 'none' });
      return;
    }
    var bindToken = auth.getBindToken();
    self._bindBusy = true;
    self._ensurePrivacy().then(function (ok) {
      if (self._unloaded) { self._bindBusy = false; return; }
      if (!ok) {
        self._bindBusy = false;
        wx.showToast({ title: '需同意隐私政策后才能继续', icon: 'none' });
        return;
      }
      self.setData({ smsBinding: true });
      auth.bindWithSms(self.data.phone, self.data.smsCode, bindToken).then(function () {
        self._bindBusy = false;
        if (self._unloaded) return;
        self.setData({ smsBinding: false });
        ensureFlowOwnerOnce();
        wx.showToast({ title: '注册成功', icon: 'success' });
        self._finishTimer = setTimeout(function () {
          self._finishTimer = null;
          finishLogin();
        }, 800);
      }).catch(function (err) {
        self._bindBusy = false;
        if (self._unloaded) return;
        self.setData({ smsBinding: false });
        wx.showToast({ title: (err && err.message) || '绑定失败，请重试', icon: 'none' });
      });
    });
  },

  // 手机号一键绑定（getPhoneNumber 按钮回调）
  onGetPhoneNumber: function (e) {
    var self = this;
    var code = e && e.detail && e.detail.code;
    if (!code) {
      // 用户拒绝授权：停留在当前页，可重新点击
      if (e && e.detail && e.detail.errMsg && e.detail.errMsg.indexOf('cancel') === -1) {
        wx.showToast({ title: '未获得手机号授权', icon: 'none' });
      }
      return;
    }
    if (self.data.loading) return;
    self.setData({ loading: true });
    wx.showLoading({ title: '绑定中…', mask: true });

    auth.bindPhoneAndLogin(code).then(function () {
      wx.hideLoading();
      if (self._unloaded) return;
      self.setData({ loading: false });
      ensureFlowOwnerOnce();
      wx.showToast({ title: '注册成功', icon: 'success' });
      self._finishTimer = setTimeout(function () {
        self._finishTimer = null;
        finishLogin();
      }, 800);
    }).catch(function (err) {
      wx.hideLoading();
      if (self._unloaded) return;
      self.setData({ loading: false });
      wx.showToast({ title: (err && err.message) || '绑定失败，请重试', icon: 'none' });
    });
  },
});
