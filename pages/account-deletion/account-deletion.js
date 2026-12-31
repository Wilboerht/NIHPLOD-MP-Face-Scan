// 账号注销（主站 OAuth /api/oauth/account/deletion）：
// GET 查询进行中申请 / POST 提交（冷静期）/ DELETE 撤回
var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var account = require('../../utils/account.js');
var util = require('../../utils/util.js');
var keyboardUtil = require('../../utils/keyboard.js');
var definePage = require('../../utils/page.js').definePage;

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    loading: true,
    loggedIn: false,
    request: null,
    warnings: [],
    reason: '',
    smsCode: '',
    codeSending: false,
    codeCountdown: 0,
    codeSent: false,
    confirmed: false,
    submitting: false,
    error: '',
    keyboardLift: 0,
  },

  onLoad: function () {
    this._loaded = false;
    this._submitting = false;
    this._cdTimer = null;
    this._unloaded = false;
    keyboardUtil.initPageKeyboard(this);
    this.check();
  },

  onHide: function () {
    keyboardUtil.resetPageKeyboard(this);
  },

  onUnload: function () {
    this._unloaded = true;
    if (this._cdTimer) {
      clearInterval(this._cdTimer);
      this._cdTimer = null;
    }
    keyboardUtil.resetPageKeyboard(this);
  },

  onFieldFocus: function (event) {
    keyboardUtil.handleFieldFocus(this, event);
  },

  onKeyboardHeightChange: function (event) {
    keyboardUtil.handleKeyboardHeightChange(this, event);
  },

  onShow: function () {
    // 从登录页返回后重新检查；已加载过则不重复拉取
    if (this._loaded) return;
    this.check();
  },

  check: function () {
    if (!auth.isLoggedIn()) {
      this._loaded = false; // 登录返回后 onShow 需要重新检查
      this.setData({ loading: false, loggedIn: false });
      return;
    }
    this._loaded = true;
    this.load();
  },

  load: function () {
    var self = this;
    self.setData({ loading: true, error: '' });
    request({
      base: 'official',
      url: '/api/oauth/account/deletion',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      var data = (res && res.data) || {};
      self.setData({
        loading: false,
        loggedIn: true,
        request: data.request ? self.decorate(data.request) : null,
        warnings: Array.isArray(data.warnings) ? data.warnings : (self.data.warnings || []),
      });
    }).catch(function (err) {
      if (err && err.statusCode === 401) {
        self._loaded = false;
        self.setData({ loading: false, loggedIn: false });
        return;
      }
      self._loaded = false;
      self.setData({ loading: false, error: (err && err.message) || '加载失败，请稍后重试' });
    });
  },

  decorate: function (item) {
    var scheduledAt = item.scheduledAt ? new Date(item.scheduledAt).getTime() : 0;
    var pending = item.status
      ? item.status === 'PENDING'
      : (Number(item.remainingDays) > 0 || (scheduledAt && scheduledAt > Date.now()));
    return Object.assign({}, item, {
      status: item.status || (pending ? 'PENDING' : 'PROCESSING'),
      scheduledText: util.formatTime(item.scheduledAt),
    });
  },

  startCodeCountdown: function () {
    if (this._unloaded) return;
    var self = this;
    if (this._cdTimer) clearInterval(this._cdTimer);
    this.setData({ codeCountdown: 60 });
    this._cdTimer = setInterval(function () {
      var c = self.data.codeCountdown > 0 ? self.data.codeCountdown - 1 : 0;
      self.setData({ codeCountdown: c });
      if (c <= 0) {
        clearInterval(self._cdTimer);
        self._cdTimer = null;
      }
    }, 1000);
  },

  stopCodeCountdown: function () {
    if (this._cdTimer) {
      clearInterval(this._cdTimer);
      this._cdTimer = null;
    }
    this.setData({ codeCountdown: 0 });
  },

  onSmsCodeInput: function (e) {
    this.setData({
      smsCode: String(e.detail.value || '').replace(/\D/g, '').slice(0, 6),
      error: '',
    });
  },

  onSendCode: function () {
    var self = this;
    if (this.data.codeSending || this.data.codeCountdown > 0) return;
    this.setData({ codeSending: true, error: '' });
    request({
      base: 'official',
      url: '/api/oauth/account/deletion/send-code',
      method: 'POST',
      data: {},
      showError: false,
    }).then(function () {
      self.setData({ codeSending: false, codeSent: true });
      self.startCodeCountdown();
      wx.showToast({ title: '验证码已发送', icon: 'none' });
    }).catch(function (err) {
      self.setData({ codeSending: false, codeSent: false });
      if (account.isInsufficientScope(err)) {
        account.toast('当前登录未获得注销权限，请退出后重新登录');
        return;
      }
      account.toast((err && err.message) || '验证码发送失败，请稍后重试');
    });
  },

  onReasonInput: function (e) {
    this.setData({ reason: e.detail.value || '', error: '' });
  },

  onToggleConfirm: function () {
    this.setData({ confirmed: !this.data.confirmed });
  },

  submit: function () {
    var self = this;
    if (this._submitting) return;
    if (!this.data.confirmed) {
      wx.showToast({ title: '请先勾选确认', icon: 'none' });
      return;
    }
    if (!/^\d{6}$/.test(this.data.smsCode)) {
      wx.showToast({ title: '请输入 6 位短信验证码', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '确认申请注销',
      content: '冷静期内可随时撤回；生效后账号不可恢复，确定继续吗？',
      confirmText: '继续申请',
      confirmColor: '#A33A36',
      success: function (res) {
        if (res.confirm) self.doSubmit();
      },
    });
  },

  doSubmit: function () {
    var self = this;
    if (this._submitting) return;
    this._submitting = true;
    this.setData({ submitting: true, error: '' });
    var reason = (this.data.reason || '').trim();
    var payload = { smsCode: this.data.smsCode };
    if (reason) payload.reason = reason;
    request({
      base: 'official',
      url: '/api/oauth/account/deletion',
      method: 'POST',
      data: payload,
      showError: false,
    }).then(function (res) {
      var data = (res && res.data) || {};
      var warnings = Array.isArray(data.warnings) ? data.warnings : [];
      self._submitting = false;
      self.stopCodeCountdown();
      self.setData({
        submitting: false,
        confirmed: false,
        reason: '',
        smsCode: '',
        codeSent: false,
        warnings: warnings,
      });
      wx.showToast({ title: '已提交注销申请', icon: 'success' });
      keyboardUtil.resetPageKeyboard(self);
      // POST 的 request 回显不是稳定契约，以 GET 的服务端状态为准
      self.load();
    }).catch(function (err) {
      self._submitting = false;
      if (account.isInsufficientScope(err)) {
        self.setData({ submitting: false, error: '当前登录未获得注销权限，请退出后重新登录再试' });
        return;
      }
      self.setData({ submitting: false, error: (err && err.message) || '提交失败，请稍后重试' });
    });
  },

  withdraw: function () {
    var self = this;
    if (this._submitting) return;
    wx.showModal({
      title: '撤回注销申请',
      content: '撤回后账号恢复正常使用，确定撤回吗？',
      success: function (res) {
        if (res.confirm) self.doWithdraw();
      },
    });
  },

  doWithdraw: function () {
    var self = this;
    if (this._submitting) return;
    this._submitting = true;
    this.setData({ submitting: true, error: '' });
    request({
      base: 'official',
      url: '/api/oauth/account/deletion',
      method: 'DELETE',
      showError: false,
    }).then(function () {
      self._submitting = false;
      self.setData({ submitting: false, warnings: [] });
      wx.showToast({ title: '已撤回注销申请', icon: 'success' });
      self.load();
    }).catch(function (err) {
      self._submitting = false;
      if (account.isInsufficientScope(err)) {
        self.setData({ submitting: false, error: '当前登录未获得注销权限，请退出后重新登录再试' });
        return;
      }
      self.setData({ submitting: false, error: (err && err.message) || '撤回失败，请稍后重试' });
    });
  },

  goLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  onOpenPrivacy: function () {
    wx.navigateTo({ url: '/pages/legal/legal?type=privacy' });
  },

});
