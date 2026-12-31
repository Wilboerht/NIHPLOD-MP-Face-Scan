var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var account = require('../../utils/account.js');
var keyboardUtil = require('../../utils/keyboard.js');
var definePage = require('../../utils/page.js').definePage;

definePage({
  data: {
    phone: '',
    code: '',
    password: '',
    confirmPassword: '',
    showPassword: false,
    countdown: 0,
    sendingCode: false,
    submitting: false,
    error: '',
    keyboardLift: 0,
  },

  onLoad: function () {
    this._timer = null;
    this._reloginTimer = null;
    this._unloaded = false;
    keyboardUtil.initPageKeyboard(this);
  },

  onHide: function () {
    keyboardUtil.resetPageKeyboard(this);
  },

  onUnload: function () {
    this._unloaded = true;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    if (this._reloginTimer) {
      clearTimeout(this._reloginTimer);
      this._reloginTimer = null;
    }
    keyboardUtil.resetPageKeyboard(this);
  },

  onFieldFocus: function (event) {
    keyboardUtil.handleFieldFocus(this, event);
  },

  onKeyboardHeightChange: function (event) {
    keyboardUtil.handleKeyboardHeightChange(this, event);
  },

  onPhoneInput: function (e) {
    var value = String((e && e.detail && e.detail.value) || '').replace(/\D/g, '').slice(0, 11);
    this.setData({ phone: value, error: '' });
  },

  onCodeInput: function (e) {
    var value = String((e && e.detail && e.detail.value) || '').replace(/\D/g, '').slice(0, 6);
    this.setData({ code: value, error: '' });
  },

  onPasswordInput: function (e) {
    this.setData({ password: (e && e.detail && e.detail.value) || '', error: '' });
  },

  onConfirmInput: function (e) {
    this.setData({ confirmPassword: (e && e.detail && e.detail.value) || '', error: '' });
  },

  onTogglePassword: function () {
    this.setData({ showPassword: !this.data.showPassword });
  },

  startCountdown: function () {
    var self = this;
    if (self._timer) clearInterval(self._timer);
    self.setData({ countdown: 60 });
    self._timer = setInterval(function () {
      var next = self.data.countdown - 1;
      if (next <= 0) {
        clearInterval(self._timer);
        self._timer = null;
        self.setData({ countdown: 0 });
      } else {
        self.setData({ countdown: next });
      }
    }, 1000);
  },

  onSendCode: function () {
    var self = this;
    if (self.data.sendingCode || self.data.submitting || self.data.countdown > 0) return;
    var phone = self.data.phone;
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      self.setData({ error: '请输入正确的手机号' });
      return;
    }
    self.setData({ sendingCode: true, error: '' });
    request({
      base: 'advisory',
      url: '/api/account/password-reset/send-code',
      method: 'POST',
      skipAuth: true,
      showError: false,
      data: { phone: phone },
    }).then(function (res) {
      if (self._unloaded) return;
      if (res && res.success === false) {
        throw new Error((res.error && res.error.message) || '验证码发送失败');
      }
      self.setData({ sendingCode: false });
      self.startCountdown();
      wx.showToast({ title: '验证码已发送', icon: 'none' });
    }).catch(function (err) {
      if (self._unloaded) return;
      self.setData({
        sendingCode: false,
        error: (err && err.message) || '验证码发送失败，请稍后重试',
      });
    });
  },

  onSubmit: function () {
    var self = this;
    if (self.data.submitting) return;
    var phone = self.data.phone;
    var code = self.data.code;
    var password = self.data.password;
    var confirmPassword = self.data.confirmPassword;
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      self.setData({ error: '请输入正确的手机号' });
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      self.setData({ error: '请输入 6 位验证码' });
      return;
    }
    var passwordError = account.validatePassword(password);
    if (passwordError) {
      self.setData({ error: passwordError });
      return;
    }
    if (password !== confirmPassword) {
      self.setData({ error: '两次输入的密码不一致' });
      return;
    }
    self.setData({ submitting: true, error: '' });
    request({
      base: 'advisory',
      url: '/api/account/password-reset',
      method: 'POST',
      skipAuth: true,
      showError: false,
      data: {
        phone: phone,
        code: code,
        password: password,
        confirmPassword: confirmPassword,
      },
    }).then(function (res) {
      if (self._unloaded) return;
      if (res && res.success === false) {
        throw new Error((res.error && res.error.message) || '密码重置失败');
      }
      wx.showToast({ title: '密码已重置，请重新登录', icon: 'none', duration: 2000 });
      var wasLoggedIn = auth.isLoggedIn();
      self._reloginTimer = setTimeout(function () {
        self._reloginTimer = null;
        if (wasLoggedIn) auth.clearSession();
        wx.reLaunch({
          url: '/pages/login/login',
          fail: function () {
            if (self._unloaded) return;
            self.setData({ submitting: false });
            wx.showToast({ title: '返回登录页失败，请重试', icon: 'none' });
          },
        });
      }, 700);
    }).catch(function (err) {
      if (self._unloaded) return;
      self.setData({
        submitting: false,
        error: (err && err.message) || '密码重置失败，请稍后重试',
      });
    });
  },
});
