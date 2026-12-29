var config = require('../../config.js');
var account = require('../../utils/account.js');
var definePage = require('../../utils/page.js').definePage;

function normalizeGender(value) {
  return value === 'male' || value === 'female' ? value : '';
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    loading: true,
    gender: '',
    selected: '',
    saving: false,
    canSave: false,
    options: [
      { key: 'male', value: 'male', label: '男' },
      { key: 'female', value: 'female', label: '女' },
      { key: 'none', value: '', label: '保密' },
    ],
  },

  onLoad: function () {
    var self = this;
    account.fetchProfile().then(function (profile) {
      if (self._unloaded) return;
      var gender = normalizeGender(profile.gender);
      self.setData({
        loading: false,
        gender: gender,
        selected: gender,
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

  onSelect: function (e) {
    if (this.data.saving) return;
    var value = normalizeGender(e.currentTarget.dataset.value);
    this.setData({
      selected: value,
      canSave: value !== this.data.gender,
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
    if (self.data.saving) return;
    var selected = normalizeGender(self.data.selected);
    if (selected === self.data.gender) {
      self.onCancel();
      return;
    }
    var payload = selected === 'male' || selected === 'female' ? selected : null;
    self.setData({ saving: true });
    account.updateProfile({ gender: payload }).then(function () {
      if (self._unloaded) return;
      self.setData({ saving: false, gender: selected, canSave: false });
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
