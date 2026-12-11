var config = require('../../config.js');
var auth = require('../../utils/auth.js');
var subscribe = require('../../utils/subscribe.js');
var analytics = require('../../utils/analytics.js');
var reportView = require('../../utils/report-view.js');
var util = require('../../utils/util.js');
var definePage = require('../../utils/page.js').definePage;

definePage({
  data: {
    isLoggedIn: false,
    user: null,
    statusBarHeight: 20,
    privacyReady: false,
    privacyChecking: true,
    prepOpen: false,
    showConsentSheet: false,
    consentTerms: false,
    consentSensitive: false,
    latestReport: null,
  },

  onLoad: function () {
    this._starting = false;
    this._startAfterLogin = false;
    this._privacyOwnerId = undefined;
    // index.json 的 navigationStyle: custom：取状态栏高度做导航栏占位
    var info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this.setData({ statusBarHeight: (info && info.statusBarHeight) || 20 });
    if (!this._analyticsStarted) {
      this._analyticsStarted = true;
      analytics.startNewFlow();
      analytics.track('session_start');
    }
  },

  onShow: function () {
    if (this.data.showConsentSheet) this.hideTabBar();
    else this.showTabBar();
    var app = getApp();
    if (app && app.hasPrivacyConsentForCurrentUser && app.hasPrivacyConsentForCurrentUser()) {
      this.setData({ privacyReady: true, privacyChecking: false });
    }
    this.setData({
      isLoggedIn: auth.isLoggedIn(),
      user: auth.getUser(),
    });
    this.refreshPrivacy();
    this.loadLatestReport();
  },

  onHide: function () {
    this.showTabBar();
  },

  onUnload: function () {
    this.showTabBar();
  },

  hideTabBar: function () {
    if (!wx.hideTabBar) return;
    wx.hideTabBar({ animation: false, fail: function () {} });
  },

  showTabBar: function () {
    if (!wx.showTabBar) return;
    wx.showTabBar({ animation: false, fail: function () {} });
  },

  // 查询微信侧隐私授权 + 服务端同意状态；官方隐私弹窗只在实际开始测肤时触发
  refreshPrivacy: function () {
    var self = this;
    var app = getApp();
    var ownerId = app && app.currentUserId ? app.currentUserId() : '';
    if (this._privacyOwnerId !== undefined && this._privacyOwnerId !== ownerId) {
      this.setData({ showConsentSheet: false, consentTerms: false, consentSensitive: false });
    }
    this._privacyOwnerId = ownerId;

    var finish = function (ready) {
      if (self._unloaded) return;
      self.setData({ privacyReady: ready, privacyChecking: false });
      self.maybeResumeStart();
    };

    if (app && app.refreshPrivacyAuthorization) {
      app.refreshPrivacyAuthorization(function (needAuthorization) {
        if (needAuthorization) {
          finish(false);
          return;
        }
        finish(true);
        if (app.hasPrivacyConsentForCurrentUser && app.hasPrivacyConsentForCurrentUser() &&
            app.reconcilePrivacyConsent) {
          app.reconcilePrivacyConsent(function (ok) {
            if (!ok) {
              wx.showToast({ title: '隐私授权已失效，请重新同意', icon: 'none' });
            }
          });
        }
      });
      return;
    }
    finish(true);
  },

  // 最近一次测肤摘要：优先读 ReportView 缓存，没有缓存只展示入口，避免首页额外请求
  loadLatestReport: function () {
    if (!auth.isLoggedIn()) {
      this.setData({ latestReport: null });
      return;
    }
    var sessionId = '';
    try { sessionId = wx.getStorageSync(config.STORAGE_KEYS.LATEST_SESSION) || ''; } catch (e) {}
    if (!sessionId) {
      this.setData({ latestReport: null });
      return;
    }
    var currentUser = auth.getUser() || {};
    var owner = currentUser.id ? String(currentUser.id) : '';
    var storedOwner = '';
    try {
      storedOwner = String(wx.getStorageSync(config.STORAGE_KEYS.LATEST_SESSION_OWNER) || '');
    } catch (e) {}
    if (owner && storedOwner && owner !== storedOwner) {
      this.setData({ latestReport: null });
      return;
    }
    var view = reportView.getCachedView(sessionId);
    var meta = view && view.meta ? view.meta : null;
    this.setData({
      latestReport: {
        sessionId: sessionId,
        score: meta && typeof meta.overallScore === 'number' ? Math.round(meta.overallScore) : null,
        skinTypeLabel: (meta && meta.skinTypeLabel) || '',
        analyzedAt: meta && meta.analyzedAt ? util.formatTime(meta.analyzedAt) : '',
      },
    });
  },

  // 登录返回后继续用户刚才的「开始测肤」意图；跳过登录则丢弃
  maybeResumeStart: function () {
    if (!this._startAfterLogin) return;
    if (!auth.isLoggedIn()) {
      this._startAfterLogin = false;
      return;
    }
    this._startAfterLogin = false;
    this.startAfterPrivacy();
  },

  onStart: function () {
    var self = this;
    if (this._starting) return;
    if (!this.data.privacyReady) {
      this._starting = true;
      this.requestOfficialPrivacy(function (ok) {
        self._starting = false;
        if (!ok) return;
        var app = getApp();
        if (app.hasPrivacyConsentForCurrentUser && app.hasPrivacyConsentForCurrentUser()) {
          wx.showToast({ title: '隐私政策已同意，请再次点击开始测肤', icon: 'none' });
          return;
        }
        self.startAfterPrivacy();
      });
      return;
    }
    this.startAfterPrivacy();
  },

  requestOfficialPrivacy: function (callback) {
    var self = this;
    if (!wx.requirePrivacyAuthorize) {
      self.setData({ privacyReady: true, privacyChecking: false });
      callback(true);
      return;
    }
    wx.requirePrivacyAuthorize({
      success: function () {
        self.setData({ privacyReady: true, privacyChecking: false });
        callback(true);
      },
      fail: function () {
        self.setData({ privacyReady: false, privacyChecking: false });
        wx.showToast({ title: '同意隐私政策后才能开始测肤', icon: 'none' });
        callback(false);
      },
    });
  },

  // 官方隐私确认后：未登录先去登录（回来后再收敏感信息同意），已登录则开底部同意 Sheet
  startAfterPrivacy: function () {
    if (!auth.isLoggedIn()) {
      this._startAfterLogin = true;
      wx.navigateTo({ url: '/pages/login/login' });
      return;
    }
    var app = getApp();
    if (app.hasPrivacyConsentForCurrentUser && app.hasPrivacyConsentForCurrentUser()) {
      this.proceedStart();
      return;
    }
    this.openConsentSheet();
  },

  openConsentSheet: function () {
    this.hideTabBar();
    this.setData({
      showConsentSheet: true,
      consentTerms: false,
      consentSensitive: false,
    });
  },

  onConsentClose: function () {
    this.showTabBar();
    this.setData({ showConsentSheet: false });
  },

  onToggleConsentTerms: function () {
    this.setData({ consentTerms: !this.data.consentTerms });
  },

  onToggleConsentSensitive: function () {
    this.setData({ consentSensitive: !this.data.consentSensitive });
  },

  onConsentConfirm: function () {
    if (!this.data.consentTerms) {
      wx.showToast({ title: '请先阅读并同意隐私政策与服务条款', icon: 'none' });
      return;
    }
    if (!this.data.consentSensitive) {
      wx.showToast({ title: '请先单独同意处理面部照片与健康信息', icon: 'none' });
      return;
    }
    var app = getApp();
    if (app.recordPrivacyConsent) app.recordPrivacyConsent({ pendingSync: true });
    if (app.syncPrivacyConsent) app.syncPrivacyConsent();
    this.setData({ showConsentSheet: false });
    this.showTabBar();
    this.proceedStart();
  },

  // 必须在用户点击调用栈内触发订阅消息授权
  proceedStart: function () {
    if (!auth.isLoggedIn()) {
      this._startAfterLogin = true;
      wx.navigateTo({ url: '/pages/login/login' });
      return;
    }
    subscribe.requestSubscription(function () {
      wx.navigateTo({ url: '/pages/questionnaire/questionnaire' });
    });
  },

  onTogglePrep: function () {
    this.setData({ prepOpen: !this.data.prepOpen });
  },

  onOpenLatestReport: function () {
    var report = this.data.latestReport;
    if (!report || !report.sessionId) return;
    wx.navigateTo({ url: '/pages/result/result?sessionId=' + encodeURIComponent(report.sessionId) });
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

  onEditProfile: function () {
    wx.switchTab({ url: '/pages/profile/profile' });
  },

  onShareAppMessage: function () {
    return {
      title: '肌智派 AI 测肤 · 一张照片读懂你的肌肤',
      path: '/pages/index/index',
    };
  },

  onShareTimeline: function () {
    return {
      title: '肌智派 AI 测肤 · 一张照片读懂你的肌肤',
    };
  },
});
