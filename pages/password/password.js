// 密码管理：修改（旧密码验证）/ 首次设置（短信验证码）
// 成功后主站撤销全部 OAuth 会话 → 清本地态回登录页
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var account = require('../../utils/account.js');
var keyboardUtil = require('../../utils/keyboard.js');
var definePage = require('../../utils/page.js').definePage;

definePage({
  data: {
    loading: true,
    notLoggedIn: false,
    loadError: false,
    hasPassword: null,
    mode: 'change', // change（修改）| set（短信验证码设置）
    oldPassword: '',
    newPassword: '',
    confirmPassword: '',
    code: '',
    countdown: 0,
    sending: false,
    submitting: false,
    showPassword: false,
    keyboardLift: 0,
  },

  onLoad: function () {
    this._cdTimer = null;
    this._reloginTimer = null;
    this._unloaded = false;
    keyboardUtil.initPageKeyboard(this);
    if (!auth.isLoggedIn()) {
      this.setData({ loading: false, notLoggedIn: true });
      return;
    }
    this.loadProfile();
  },

  onShow: function () {
    if (!this.data.notLoggedIn) return;
    if (!auth.isLoggedIn()) return;
    this.setData({ notLoggedIn: false, loading: true });
    this.loadProfile();
  },

  onRetryLoad: function () {
    if (this.data.loading) return;
    this.setData({ loading: true, loadError: false });
    this.loadProfile();
  },

  onGoPasswordReset: function () {
    if (this.data.submitting) return;
    wx.navigateTo({ url: '/pages/password-reset/password-reset' });
  },

  onCancel: function () {
    if (this.data.submitting) return;
    wx.navigateBack({
      delta: 1,
      fail: function () {
        wx.switchTab({ url: '/pages/profile/profile' });
      },
    });
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  loadProfile: function () {
    var self = this;
    account.fetchProfile().then(function (p) {
      if (self._unloaded) return;
      self.setData({
        loading: false,
        loadError: false,
        hasPassword: p.hasPassword,
        mode: p.hasPassword === false ? 'set' : 'change',
      });
    }).catch(function () {
      if (self._unloaded) return;
      self.setData({ loading: false, loadError: true });
    });
  },

  onUnload: function () {
    this._unloaded = true;
    if (this._cdTimer) {
      clearInterval(this._cdTimer);
      this._cdTimer = null;
    }
    if (this._reloginTimer) {
      clearTimeout(this._reloginTimer);
      this._reloginTimer = null;
    }
    keyboardUtil.resetPageKeyboard(this);
  },

  onHide: function () {
    keyboardUtil.resetPageKeyboard(this);
  },

  onFieldFocus: function (event) {
    keyboardUtil.handleFieldFocus(this, event);
  },

  onKeyboardHeightChange: function (event) {
    keyboardUtil.handleKeyboardHeightChange(this, event);
  },

  onOldInput: function (e) { this.setData({ oldPassword: e.detail.value || '' }); },
  onNewInput: function (e) { this.setData({ newPassword: e.detail.value || '' }); },
  onConfirmInput: function (e) { this.setData({ confirmPassword: e.detail.value || '' }); },
  onCodeInput: function (e) { this.setData({ code: String(e.detail.value || '').replace(/\D/g, '') }); },

  onTogglePassword: function () {
    this.setData({ showPassword: !this.data.showPassword });
  },

  startCountdown: function () {
    if (this._unloaded) return;
    var self = this;
    this.setData({ countdown: 60 });
    if (this._cdTimer) return;
    this._cdTimer = setInterval(function () {
      var c = self.data.countdown > 0 ? self.data.countdown - 1 : 0;
      self.setData({ countdown: c });
      if (c <= 0) {
        clearInterval(self._cdTimer);
        self._cdTimer = null;
      }
    }, 1000);
  },

  // 设置密码验证码：发送到当前账号手机号（主站按 token 解析，无需传参）
  onSendCode: function () {
    var self = this;
    if (this.data.sending || this.data.submitting || this.data.countdown > 0) return;
    this.setData({ sending: true });
    request({
      base: 'official',
      url: '/api/oauth/user/password/send-code',
      method: 'POST',
      data: {},
      showError: false,
    }).then(function (res) {
      if (self._unloaded) return;
      self.setData({ sending: false });
      if (res && res.success) {
        self.startCountdown();
        wx.showToast({ title: '验证码已发送', icon: 'none' });
      } else {
        account.toast((res && res.error && res.error.message) || '验证码发送失败');
      }
    }).catch(function (err) {
      if (self._unloaded) return;
      self.setData({ sending: false });
      if (account.isInsufficientScope(err)) {
        account.toast('当前登录未获得密码管理权限，请退出后重新登录；仍失败请联系客服');
        return;
      }
      account.toast((err && err.message) || '网络异常，验证码发送失败，请稍后再试');
    });
  },

  // 业务错误兜底：PASSWORD_NOT_SET 切换到短信设置模式
  handleBizError: function (code, message) {
    if (code === 'PASSWORD_NOT_SET') {
      this.setData({ mode: 'set' });
      account.toast('该账号尚未设置密码，请通过短信验证码设置');
      return;
    }
    account.toast(message || '操作失败，请重试');
  },

  onSubmit: function () {
    var self = this;
    if (this.data.submitting) return;
    if (this.data.newPassword !== this.data.confirmPassword) {
      account.toast('两次输入的密码不一致');
      return;
    }
    var strengthError = account.validatePassword(this.data.newPassword);
    if (strengthError) {
      account.toast(strengthError);
      return;
    }
    if (this.data.mode === 'change') {
      if (!this.data.oldPassword) {
        account.toast('请输入旧密码');
        return;
      }
      if (this.data.newPassword === this.data.oldPassword) {
        account.toast('新密码不能与旧密码相同');
        return;
      }
    } else if (!/^\d{6}$/.test(this.data.code)) {
      account.toast('请输入 6 位数字验证码');
      return;
    }

    this.setData({ submitting: true });
    var reqOptions = this.data.mode === 'change'
      ? {
          url: '/api/oauth/user/password',
          method: 'PUT',
          data: {
            oldPassword: this.data.oldPassword,
            newPassword: this.data.newPassword,
            confirmPassword: this.data.confirmPassword,
          },
        }
      : {
          url: '/api/oauth/user/password/set',
          method: 'POST',
          data: {
            code: this.data.code,
            password: this.data.newPassword,
            confirmPassword: this.data.confirmPassword,
          },
        };
    reqOptions.base = 'official';
    reqOptions.showError = false;

    request(reqOptions).then(function (res) {
      if (self._unloaded) return;
      if (res && res.success) {
        self._reloginTimer = account.relogin('密码已更新，请重新登录');
        return;
      }
      self.setData({ submitting: false });
      self.handleBizError(res && res.error && res.error.code, res && res.error && res.error.message);
    }).catch(function (err) {
      if (self._unloaded) return;
      self.setData({ submitting: false });
      if (account.isInsufficientScope(err)) {
        account.toast('当前登录未获得密码管理权限，请退出后重新登录；仍失败请联系客服');
        return;
      }
      var body = err && err.data;
      if (body && body.error && body.error.code) {
        self.handleBizError(body.error.code, body.error.message);
        return;
      }
      account.toast((err && err.message) || '网络异常，操作结果未知，请稍后重新登录确认');
    });
  },
});
