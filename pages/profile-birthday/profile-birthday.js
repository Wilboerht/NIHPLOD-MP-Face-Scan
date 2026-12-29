var config = require('../../config.js');
var util = require('../../utils/util.js');
var account = require('../../utils/account.js');
var definePage = require('../../utils/page.js').definePage;

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    loading: true,
    locked: false,
    birthday: '',
    today: '',
    draft: '',
    pickerValue: '2000-01-01',
    saving: false,
    canSave: false,
  },

  onLoad: function () {
    var self = this;
    var today = util.clientDateStr(new Date());
    this.setData({ today: today });
    account.fetchProfile().then(function (profile) {
      if (self._unloaded) return;
      var birthday = typeof profile.birthday === 'string' ? profile.birthday.slice(0, 10) : '';
      self.setData({
        loading: false,
        birthday: birthday,
        locked: !!birthday,
        draft: '',
        pickerValue: birthday || '2000-01-01',
        canSave: false,
      });
    }).catch(function (err) {
      if (self._unloaded) return;
      self.setData({ loading: false });
      account.toast((err && err.message) || '资料加载失败，请稍后重试');
    });
  },

  onUnload: function () {
    this._unloaded = true;
  },

  onDateChange: function (e) {
    var value = String((e && e.detail && e.detail.value) || '');
    if (!value) return;
    this.setData({
      draft: value,
      pickerValue: value,
      canSave: !!value && value !== this.data.birthday,
    });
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
    if (self.data.saving || self.data.locked) return;
    var draft = self.data.draft;
    if (!draft) {
      account.toast('请选择生日日期');
      return;
    }
    if (draft > self.data.today) {
      account.toast('生日不能晚于今天');
      return;
    }
    self.setData({ saving: true });
    account.updateProfile({ birthday: draft }).then(function () {
      if (self._unloaded) return;
      self.setData({ saving: false, birthday: draft, locked: true, canSave: false });
      wx.showToast({ title: '已保存', icon: 'success' });
      self.onCancel();
    }).catch(function (err) {
      if (self._unloaded) return;
      self.setData({ saving: false });
      if (account.isInsufficientScope(err)) {
        account.relogin('登录状态需要更新，请重新登录');
        return;
      }
      if (err && err.data && err.data.error === 'birthday_locked') {
        account.toast('生日已设置过，如需修改请联系客服');
        self.setData({ locked: true, birthday: draft, canSave: false });
        return;
      }
      account.toast((err && err.message) || '保存失败，请重试');
    });
  },
});
