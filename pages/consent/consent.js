// 隐私与授权管理：查看/撤回主站隐私政策、服务条款与护肤顾问 AI 处理同意
var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var util = require('../../utils/util.js');
var definePage = require('../../utils/page.js').definePage;

var ADVISOR_LEVELS = { SILVER: true, GOLD: true, DIAMOND: true };

function normalizeMembershipLevel(level) {
  return level === 'ADVANCED' ? 'GOLD' : level;
}

definePage({
  data: {
    loading: true,
    error: '',
    notLoggedIn: false,
    legalGranted: false,
    legalStatusText: '待同意',
    aiVisible: false,
    aiGranted: false,
    aiVersion: '',
    aiGrantedAtText: '',
    aiNotice: '',
    showAiNotice: false,
    actionLoading: false,
    revokingLegal: false,
    revokingAi: false,
    aiLoadError: false,
  },

  onLoad: function () {
    this._unloaded = false;
    this._loadSeq = 0;
  },

  onUnload: function () {
    this._unloaded = true;
    this._loadSeq += 1;
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this.setData({ loading: false, notLoggedIn: true });
      return;
    }
    this.setData({ notLoggedIn: false });
    this.load();
  },

  load: function () {
    var self = this;
    var seq = ++this._loadSeq;
    self.setData({ loading: true, error: '' });
    var user = auth.getUser() || {};
    Promise.all([self.fetchLegalStatus(), self.fetchAiConsent()]).then(function (results) {
      if (self._unloaded || seq !== self._loadSeq) return;
      var legal = results[0] || {};
      var ai = results[1] || null;
      var aiLoadError = !!(ai && ai.__failed);
      var missing = Array.isArray(legal.missing) ? legal.missing : [];
      var labels = missing.map(function (doc) {
        if (doc === 'PRIVACY') return '隐私政策';
        if (doc === 'TERMS') return '服务条款';
        return doc;
      });
      self.setData({
        loading: false,
        legalGranted: !legal.required,
        legalStatusText: legal.required
          ? (labels.length ? '待同意：' + labels.join('、') : '待同意')
          : '已同意',
        aiVisible: !!(ai && (ai.granted || ai.required || ai.notice || ai.version)) ||
          !!ADVISOR_LEVELS[normalizeMembershipLevel(user.membershipLevel || '')],
        aiGranted: !!(ai && ai.granted),
        aiVersion: (ai && ai.version) || '',
        aiGrantedAtText: ai && ai.grantedAt ? util.formatTime(ai.grantedAt) : '',
        aiNotice: (ai && ai.notice) || '',
        aiLoadError: aiLoadError,
      });
    }).catch(function (err) {
      if (self._unloaded || seq !== self._loadSeq) return;
      self.setData({ loading: false, error: (err && err.message) || '加载失败，请稍后重试' });
    });
  },

  fetchLegalStatus: function () {
    return request({
      base: 'official',
      url: '/api/oauth/consent',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      return (res && res.data) || {};
    });
  },

  fetchAiConsent: function () {
    return request({
      base: 'official',
      url: '/api/advisor/consent',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      return (res && res.data) || null;
    }).catch(function () {
      return { __failed: true };
    });
  },

  onRetry: function () {
    if (this.data.loading) return;
    this.load();
  },

  onOpenPrivacy: function () {
    if (this.data.actionLoading) return;
    wx.navigateTo({ url: '/pages/legal/legal?type=privacy' });
  },

  onOpenTerms: function () {
    if (this.data.actionLoading) return;
    wx.navigateTo({ url: '/pages/legal/legal?type=terms' });
  },

  onToggleAiNotice: function () {
    this.setData({ showAiNotice: !this.data.showAiNotice });
  },

  onGoReconsent: function () {
    if (this.data.actionLoading) return;
    wx.reLaunch({ url: '/pages/index/index' });
  },

  onGoLogin: function () {
    if (this.data.actionLoading) return;
    wx.navigateTo({ url: '/pages/login/login' });
  },

  onGoAdvisor: function () {
    if (this.data.actionLoading) return;
    wx.switchTab({ url: '/pages/advisor/advisor' });
  },

  onRevokeLegal: function () {
    var self = this;
    if (self.data.actionLoading) return;
    wx.showModal({
      title: '撤回隐私政策与服务条款同意',
      content: '撤回后，测肤、护肤顾问等需要处理个人信息的功能将无法继续使用；可随时回到首页重新同意。是否撤回？',
      confirmText: '撤回',
      confirmColor: '#b84b47',
      success: function (result) {
        if (!result.confirm) return;
        self.setData({ actionLoading: true, revokingLegal: true });
        request({
          base: 'official',
          url: '/api/oauth/consent?document=ALL',
          method: 'DELETE',
          showError: false,
          timeout: 30000,
        }).then(function () {
          if (self._unloaded) return;
          try { wx.removeStorageSync(config.STORAGE_KEYS.PRIVACY_AGREED); } catch (e) {}
          self.setData({ actionLoading: false, revokingLegal: false });
          wx.showToast({ title: '已撤回，可回首页重新同意', icon: 'none', duration: 2500 });
          self.load();
        }).catch(function (err) {
          if (self._unloaded) return;
          self.setData({ actionLoading: false, revokingLegal: false });
          var code = err && err.data && err.data.error && err.data.error.code;
          if (code === 'SUBSITE_SYNC_FAILED') {
            // 主站同意已撤回、数据服务同步失败：本地同步失效并引导重试
            try { wx.removeStorageSync(config.STORAGE_KEYS.PRIVACY_AGREED); } catch (e) {}
            wx.showModal({
              title: '撤回部分完成',
              content: '主站同意已撤回，但数据服务同步失败，请稍后重试以完成全量撤回。',
              showCancel: false,
            });
          } else {
            wx.showToast({
              title: (err && err.message) || '撤回失败，请重试',
              icon: 'none',
              duration: 2500,
            });
          }
          self.load();
        });
      },
    });
  },

  onRevokeAi: function () {
    var self = this;
    if (self.data.actionLoading) return;
    wx.showModal({
      title: '撤回 AI 处理同意',
      content: '撤回后，护肤顾问将停止使用 AI 生成建议；钻石卡人工专属顾问不受影响，可随时重新同意。是否撤回？',
      confirmText: '撤回',
      confirmColor: '#b84b47',
      success: function (result) {
        if (!result.confirm) return;
        self.setData({ actionLoading: true, revokingAi: true });
        request({
          base: 'official',
          url: '/api/advisor/consent',
          method: 'DELETE',
          showError: false,
          timeout: 30000,
        }).then(function () {
          if (self._unloaded) return;
          self.setData({ actionLoading: false, revokingAi: false });
          wx.showToast({ title: '已撤回 AI 处理同意', icon: 'none' });
          self.load();
        }).catch(function (err) {
          if (self._unloaded) return;
          self.setData({ actionLoading: false, revokingAi: false });
          wx.showToast({
            title: (err && err.message) || '撤回失败，请重试',
            icon: 'none',
            duration: 2500,
          });
          self.load();
        });
      },
    });
  },
});
