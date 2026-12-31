var config = require('../../config.js');
var auth = require('../../utils/auth.js');
var navMetrics = require('../../utils/nav-metrics.js');
var keyboardUtil = require('../../utils/keyboard.js');
var definePage = require('../../utils/page.js').definePage;

var PENDING_ROUTE_TTL_MS = 10 * 60 * 1000;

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
  if (app && app.adoptPrivacyConsentForCurrentUser) app.adoptPrivacyConsentForCurrentUser();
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
    assetBase: config.ADVISORY_BASE_URL,
    statusBarHeight: 20,
    navBarHeight: 44,
    year: new Date().getFullYear(),
    loginMode: 'wechat',
    bindNotice: '',
    phone: '',
    code: '',
    agreed: false,
    agreementError: '',
    error: '',
    smsSending: false,
    smsCounting: 0,
    loading: false,
    keyboardLift: 0,
  },

  onLoad: function () {
    this._finishTimer = null;
    this._smsTimer = null;
    this._unloaded = false;
    this._smsBusy = false;
    flowOwnerChecked = false;
    flowOwnerCleared = false;
    keyboardUtil.initPageKeyboard(this);
    var metrics = navMetrics.getNavMetrics();
    this.setData({
      statusBarHeight: metrics.statusBarHeight,
      navBarHeight: metrics.navBarHeight,
    });
  },

  onHide: function () {
    keyboardUtil.resetPageKeyboard(this);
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
    keyboardUtil.resetPageKeyboard(this);
  },

  onFieldFocus: function (event) {
    keyboardUtil.handleFieldFocus(this, event);
  },

  onKeyboardHeightChange: function (event) {
    keyboardUtil.handleKeyboardHeightChange(this, event);
  },

  onBack: function () {
    if (getCurrentPages().length > 1) {
      wx.navigateBack();
      return;
    }
    wx.reLaunch({ url: '/pages/index/index' });
  },

  onToggleAgree: function () {
    this.setData({ agreed: !this.data.agreed, agreementError: '' });
  },

  onSwitchLoginMode: function (e) {
    var mode = e && e.currentTarget && e.currentTarget.dataset
      ? e.currentTarget.dataset.mode
      : '';
    if (mode !== 'code' && mode !== 'wechat') return;
    if (mode === this.data.loginMode) return;
    keyboardUtil.resetPageKeyboard(this);
    this.setData({
      loginMode: mode,
      bindNotice: '',
      error: '',
      agreementError: '',
    });
  },

  requireAgreed: function () {
    if (this.data.agreed) return true;
    this.setData({ agreementError: '请先阅读并同意《服务条款》和《隐私政策》' });
    return false;
  },

  onPhoneInput: function (e) {
    var value = String((e && e.detail && e.detail.value) || '').replace(/\D/g, '').slice(0, 11);
    this.setData({ phone: value, error: '' });
  },

  onCodeInput: function (e) {
    var value = String((e && e.detail && e.detail.value) || '').replace(/\D/g, '').slice(0, 6);
    this.setData({ code: value, error: '' });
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

  startCountdown: function () {
    var self = this;
    if (self._smsTimer) clearInterval(self._smsTimer);
    self.setData({ smsCounting: 60 });
    self._smsTimer = setInterval(function () {
      var next = self.data.smsCounting - 1;
      if (next <= 0) {
        clearInterval(self._smsTimer);
        self._smsTimer = null;
        self.setData({ smsCounting: 0 });
      } else {
        self.setData({ smsCounting: next });
      }
    }, 1000);
  },

  finishAfterSuccess: function (message) {
    var self = this;
    ensureFlowOwnerOnce();
    wx.showToast({ title: message || '登录成功', icon: 'success' });
    if (self._finishTimer) clearTimeout(self._finishTimer);
    self._finishTimer = setTimeout(function () {
      self._finishTimer = null;
      finishLogin();
    }, 800);
  },

  onSendCode: function () {
    var self = this;
    if (self._smsBusy || self.data.smsSending || self.data.smsCounting > 0) return;
    if (!self.requireAgreed()) return;
    var phone = self.data.phone;
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      self.setData({ error: '请输入正确的手机号' });
      return;
    }
    self._smsBusy = true;
    self.setData({ smsSending: true, error: '' });
    self._ensurePrivacy().then(function (ok) {
      if (self._unloaded) { self._smsBusy = false; return; }
      if (!ok) {
        self._smsBusy = false;
        self.setData({ smsSending: false });
        wx.showToast({ title: '需同意隐私政策后继续', icon: 'none' });
        return;
      }
      auth.sendAccountLoginCode(phone).then(function (res) {
        self._smsBusy = false;
        if (self._unloaded) return;
        self.setData({ smsSending: false });
        if (res && res.alreadyLoggedIn) {
          self.setData({ loading: false });
          self.finishAfterSuccess('登录成功');
          return;
        }
        self.startCountdown();
        wx.showToast({ title: '验证码已发送', icon: 'none' });
      }).catch(function (err) {
        self._smsBusy = false;
        if (self._unloaded) return;
        self.setData({
          smsSending: false,
          error: (err && err.message) || '验证码发送失败，请稍后重试',
        });
      });
    });
  },

  onSubmit: function () {
    var self = this;
    if (self.data.loading) return;
    if (!self.requireAgreed()) return;
    var phone = self.data.phone;
    var code = self.data.code;
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      self.setData({ error: '请输入正确的手机号' });
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      self.setData({ error: '请输入 6 位验证码' });
      return;
    }
    self.setData({ loading: true, error: '' });
    self._ensurePrivacy().then(function (ok) {
      if (self._unloaded) return;
      if (!ok) {
        self.setData({ loading: false });
        wx.showToast({ title: '需同意隐私政策后继续', icon: 'none' });
        return;
      }
      auth.accountLogin(phone, code).then(function () {
        if (self._unloaded) return;
        self.setData({ loading: false });
        self.finishAfterSuccess('登录成功');
      }).catch(function (err) {
        if (self._unloaded) return;
        self.setData({
          loading: false,
          error: (err && err.message) || '登录失败，请重试',
        });
      });
    });
  },

  onWechatLogin: function () {
    var self = this;
    if (self.data.loading) return;
    if (!self.requireAgreed()) return;
    self.setData({ loading: true, error: '', bindNotice: '' });
    self._ensurePrivacy().then(function (ok) {
      if (self._unloaded) return;
      if (!ok) {
        self.setData({ loading: false });
        wx.showToast({ title: '需同意隐私政策后继续', icon: 'none' });
        return;
      }
      auth.login().then(function (data) {
        if (self._unloaded) return;
        self.setData({ loading: false });
        if (data && data.needBinding) {
          self.setData({
            loginMode: 'code',
            bindNotice: '微信授权成功，请验证手机号完成账号绑定',
            error: '',
          });
          return;
        }
        self.finishAfterSuccess('登录成功');
      }).catch(function (err) {
        if (self._unloaded) return;
        self.setData({
          loading: false,
          error: (err && err.message) || '微信一键登录失败，请重试',
        });
      });
    });
  },

  onOpenPrivacy: function () {
    wx.navigateTo({ url: '/pages/legal/legal?type=privacy' });
  },

  onOpenTerms: function () {
    wx.navigateTo({ url: '/pages/legal/legal?type=terms' });
  },
});
