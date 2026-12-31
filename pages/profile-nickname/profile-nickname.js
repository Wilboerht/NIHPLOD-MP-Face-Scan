var auth = require('../../utils/auth.js');
var account = require('../../utils/account.js');
var keyboardUtil = require('../../utils/keyboard.js');
var definePage = require('../../utils/page.js').definePage;

definePage({
  data: {
    nickname: '',
    draft: '',
    saving: false,
    canSave: false,
    keyboardLift: 0,
  },

  onLoad: function () {
    var self = this;
    this._edited = false;
    keyboardUtil.initPageKeyboard(this);
    var user = auth.getUser() || {};
    var nickname = user.name || '';
    this.setData({ nickname: nickname, draft: nickname, canSave: false });
    account.fetchProfile().then(function (profile) {
      if (self._edited || self._unloaded) return;
      var latest = typeof profile.nickname === 'string' ? profile.nickname : nickname;
      self.setData({ nickname: latest, draft: latest, canSave: false });
    }).catch(function () {});
  },

  onHide: function () {
    keyboardUtil.resetPageKeyboard(this);
  },

  onUnload: function () {
    this._unloaded = true;
    keyboardUtil.resetPageKeyboard(this);
  },

  onFieldFocus: function (event) {
    keyboardUtil.handleFieldFocus(this, event);
  },

  onKeyboardHeightChange: function (event) {
    keyboardUtil.handleKeyboardHeightChange(this, event);
  },

  computeCanSave: function (draft) {
    var trimmed = String(draft || '').trim();
    return !!trimmed && trimmed !== this.data.nickname.trim();
  },

  onInput: function (e) {
    this._edited = true;
    var draft = String((e && e.detail && e.detail.value) || '').slice(0, 20);
    this.setData({ draft: draft, canSave: this.computeCanSave(draft) });
  },

  onCancel: function () {
    wx.navigateBack({
      delta: 1,
      fail: function () {
        wx.switchTab({ url: '/pages/profile/profile' });
      },
    });
  },

  onSave: function () {
    var self = this;
    if (self.data.saving) return;
    var name = String(self.data.draft || '').trim();
    if (!name) {
      account.toast('昵称不能为空');
      return;
    }
    if (name.length > 20) {
      account.toast('昵称最长 20 个字符');
      return;
    }
    if (name === self.data.nickname.trim()) {
      self.onCancel();
      return;
    }
    self.setData({ saving: true });
    account.updateProfile({ nickname: name }).then(function () {
      if (self._unloaded) return;
      self.setData({ saving: false, nickname: name, draft: name, canSave: false });
      account.updateLocalUser({ name: name });
      wx.showToast({ title: '已保存', icon: 'success' });
      self.onCancel();
    }).catch(function (err) {
      if (self._unloaded) return;
      self.setData({ saving: false });
      if (account.isInsufficientScope(err)) {
        account.relogin('登录状态需要更新，请重新登录');
        return;
      }
      account.toast((err && err.message) || '保存失败，请重试');
    });
  },
});
