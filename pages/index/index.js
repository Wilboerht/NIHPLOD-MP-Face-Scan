var config = require('../../config.js');
var auth = require('../../utils/auth.js');
var request = require('../../utils/request.js').request;
var subscribe = require('../../utils/subscribe.js');
var analytics = require('../../utils/analytics.js');
var navMetrics = require('../../utils/nav-metrics.js');
var definePage = require('../../utils/page.js').definePage;

var DESIGN_WIDTH = 430;
var DESIGN_HEIGHT = 716;
var PHONE_CONTENT_HEIGHT_RATIO = 0.81;
var CONTENT_SAFE_RATIO = 0.92;
var CONTENT_CENTER_OFFSET_RATIO = 0.01;

var GIFT_STEPS = [
  { num: '01', title: '登录完成测肤', desc: '获取您的肌智派测肤结果及所属派系形象海报' },
  { num: '02', title: '分享肌智派形象海报', desc: '发布海报并 @NIHPLOD' },
  { num: '03', title: '赢取好礼', desc: '参与活动即可获得抽奖机会' },
];

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    statusBarHeight: 20,
    headerHeight: 64,
    privacyReady: false,
    privacyChecking: true,
    starting: false,
    showConsentSheet: false,
    consentTerms: false,
    consentSensitive: false,
    showGiftSheet: false,
    giftSteps: GIFT_STEPS,
    giftSheetDragY: 0,
    giftSheetDragging: false,
    giftBodyHeight: 0,
    heroReady: false,
    heroLeft: 0,
    heroTop: 0,
    heroScale: 1,
    centerLeft: 44,
    centerWidth: 386,
  },

  onLoad: function () {
    this._starting = false;
    this._startRunId = 0;
    this._pageVisible = true;
    this._startAfterLogin = false;
    this._giftSheetDrag = null;
    this._privacyOwnerId = undefined;
    var metrics = navMetrics.getNavMetrics();
    this.setData({
      statusBarHeight: metrics.statusBarHeight,
      headerHeight: metrics.headerHeight,
    });
    if (!this._analyticsStarted) {
      this._analyticsStarted = true;
      analytics.startNewFlow();
      analytics.track('session_start');
    }
  },

  onReady: function () {
    this.measureHero();
  },

  onResize: function () {
    var self = this;
    if (this._resizeTimer) clearTimeout(this._resizeTimer);
    this._resizeTimer = setTimeout(function () {
      self.measureHero();
    }, 80);
  },

  onShow: function () {
    this._pageVisible = true;
    this._starting = false;
    if (this.data.starting) this.setData({ starting: false });
    if (this.data.showConsentSheet || this.data.showGiftSheet) this.hideTabBar();
    else this.showTabBar();
    var app = getApp();
    if (app && app.hasPrivacyConsentForCurrentUser && app.hasPrivacyConsentForCurrentUser()) {
      this.setData({ privacyReady: true, privacyChecking: false });
    }
    try {
      if (wx.getStorageSync('mp_force_consent_prompt') === '1') {
        wx.removeStorageSync('mp_force_consent_prompt');
        if (!(app && app.hasPrivacyConsentForCurrentUser && app.hasPrivacyConsentForCurrentUser())) {
          this.openConsentSheet();
        }
      }
    } catch (e) {}
    try {
      if (wx.getStorageSync('mp_home_autostart') === '1') {
        wx.removeStorageSync('mp_home_autostart');
        this._autoStart = true;
      }
    } catch (e) {}
    this.refreshPrivacy();
    if (!this.data.heroReady) {
      var self = this;
      wx.nextTick(function () {
        self.measureHero();
      });
    }
  },

  onHide: function () {
    this._pageVisible = false;
    this._startRunId = (this._startRunId || 0) + 1;
    this.finishStartLoading();
    this.showTabBar();
  },

  beginStartLoading: function () {
    this._startRunId = (this._startRunId || 0) + 1;
    this._starting = true;
    if (!this.data.starting) this.setData({ starting: true });
    return this._startRunId;
  },

  isStartRunActive: function (runId) {
    return !this._unloaded && this._pageVisible !== false && runId === this._startRunId;
  },

  finishStartLoading: function () {
    if (!this._starting && !this.data.starting) return;
    this._starting = false;
    if (!this._unloaded && this.data.starting) this.setData({ starting: false });
    if (this._startFromGiftScreen) {
      this._startFromGiftScreen = false;
      this.showTabBar();
    }
  },

  onUnload: function () {
    this._unloaded = true;
    this._pageVisible = false;
    this._startRunId = (this._startRunId || 0) + 1;
    if (this._resizeTimer) clearTimeout(this._resizeTimer);
    this.stopGiftMeasure();
    this.showTabBar();
  },

  measureHero: function () {
    var self = this;
    if (this._unloaded) return;
    var query = this.createSelectorQuery();
    query.select('#homeMain').boundingClientRect(function (rect) {
      if (self._unloaded) return;
      var info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      var width = rect && rect.width ? rect.width : (info && info.windowWidth) || 375;
      var height = rect && rect.height ? rect.height : Math.max(360, ((info && info.windowHeight) || 667) - self.data.statusBarHeight - 64 - 70);
      var scale = Math.min(
        width / DESIGN_WIDTH,
        (height * CONTENT_SAFE_RATIO) / (DESIGN_HEIGHT * PHONE_CONTENT_HEIGHT_RATIO),
        1.5
      );
      if (!isFinite(scale) || scale <= 0) scale = width / DESIGN_WIDTH;
      var offset = CONTENT_CENTER_OFFSET_RATIO * DESIGN_HEIGHT * scale;
      var left = (width - DESIGN_WIDTH * scale) / 2;
      var top = height / 2 - offset - (DESIGN_HEIGHT * scale) / 2;
      var extra = Math.max(0, width / scale - DESIGN_WIDTH);
      var centerLeft = 40 / scale;
      var centerWidth = DESIGN_WIDTH + extra - centerLeft;
      self.setData({
        heroReady: true,
        heroLeft: Math.round(left * 100) / 100,
        heroTop: Math.round(top * 100) / 100,
        heroScale: Math.round(scale * 10000) / 10000,
        centerLeft: Math.round(centerLeft * 100) / 100,
        centerWidth: Math.round(centerWidth * 100) / 100,
      });
    });
    query.exec();
  },

  hideTabBar: function () {
    if (!wx.hideTabBar) return;
    wx.hideTabBar({ animation: false, fail: function () {} });
  },

  showTabBar: function () {
    if (!wx.showTabBar) return;
    wx.showTabBar({ animation: false, fail: function () {} });
  },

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
      if (self._autoStart) {
        self._autoStart = false;
        self.onStart();
      }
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

  maybeResumeStart: function () {
    if (!this._startAfterLogin) return;
    if (!auth.isLoggedIn()) {
      this._startAfterLogin = false;
      this.finishStartLoading();
      return;
    }
    this._startAfterLogin = false;
    var runId = this.beginStartLoading();
    this.startAfterPrivacy(runId);
  },

  onStart: function () {
    var self = this;
    if (this._starting) return;
    var runId = this.beginStartLoading();
    if (!this.data.privacyReady) {
      this.requestOfficialPrivacy(function (ok) {
        if (!self.isStartRunActive(runId)) return;
        if (!ok) {
          self.finishStartLoading();
          return;
        }
        var app = getApp();
        if (app.hasPrivacyConsentForCurrentUser && app.hasPrivacyConsentForCurrentUser()) {
          self.finishStartLoading();
          wx.showToast({ title: '隐私政策已同意，请再次点击开始测肤', icon: 'none' });
          return;
        }
        self.startAfterPrivacy(runId);
      });
      return;
    }
    this.startAfterPrivacy(runId);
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

  startAfterPrivacy: function (runId) {
    if (!auth.isLoggedIn()) {
      this._startAfterLogin = true;
      this.finishStartLoading();
      wx.navigateTo({ url: '/pages/login/login' });
      return;
    }
    var app = getApp();
    if (app.hasPrivacyConsentForCurrentUser && app.hasPrivacyConsentForCurrentUser()) {
      this.proceedStart(runId);
      return;
    }
    this.finishStartLoading();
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
    this.finishStartLoading();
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
    if (this._starting || !this.data.showConsentSheet) return;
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
    var runId = this.beginStartLoading();
    this.setData({ showConsentSheet: false });
    this.showTabBar();
    this.proceedStart(runId);
  },

  proceedStart: function (runId) {
    var self = this;
    if (!auth.isLoggedIn()) {
      self._startAfterLogin = true;
      self.finishStartLoading();
      wx.navigateTo({ url: '/pages/login/login' });
      return;
    }
    subscribe.requestSubscription(function () {
      if (!self.isStartRunActive(runId)) return;
      self.checkLimitAndGo(runId);
    });
  },

  startFreshQuestionnaire: function () {
    var self = this;
    try { auth.clearTestDraft(); } catch (e) {}
    wx.navigateTo({
      url: '/pages/questionnaire/questionnaire',
      fail: function () {
        self.finishStartLoading();
        wx.showToast({ title: '暂时无法进入检测，请重试', icon: 'none' });
      },
    });
  },

  checkLimitAndGo: function (runId) {
    var self = this;
    request({
      base: 'advisory',
      url: '/api/advisor/test-limit',
      method: 'GET',
      showError: false,
    }).then(function (data) {
      if (!self.isStartRunActive(runId)) return;
      if (!data || data.canTest) {
        self.startFreshQuestionnaire();
        return;
      }
      if (data.accountDisabled) {
        self.finishStartLoading();
        wx.showModal({
          title: '测肤功能已被限制',
          content: data.error || data.message || '账号已被限制使用测肤功能，请联系客服',
          showCancel: false,
          confirmText: '知道了',
        });
        return;
      }
      if (data.requireLogin) {
        self._startAfterLogin = true;
        self.finishStartLoading();
        wx.navigateTo({ url: '/pages/login/login' });
        return;
      }
      var lifetime = data.quotaPeriod === 'lifetime';
      var title = lifetime ? '测肤次数已用完' : '今日次数已用完';
      var content = data.error || data.message || '今日测试次数已用完，请明天再试。';
      self.finishStartLoading();
      wx.showModal({
        title: title,
        content: content,
        confirmText: '去会员中心',
        cancelText: '知道了',
        success: function (res) {
          if (res.confirm) wx.switchTab({ url: '/pages/profile/profile' });
        },
      });
    }).catch(function () {
      if (!self.isStartRunActive(runId)) return;
      self.finishStartLoading();
      wx.showToast({ title: '资格检查失败，请检查网络后重试', icon: 'none', duration: 2500 });
    });
  },

  onOpenAdvisor: function () {
    wx.switchTab({ url: '/pages/advisor/advisor' });
  },

  onOpenArchive: function () {
    wx.switchTab({ url: '/pages/archive/archive' });
  },

  onOpenAccount: function () {
    wx.switchTab({ url: '/pages/profile/profile' });
  },

  onHeaderTabNav: function (e) {
    var tab = e && e.detail ? e.detail.tab : 'profile';
    if (tab === 'diary') wx.switchTab({ url: '/pages/archive/archive' });
    else wx.switchTab({ url: '/pages/profile/profile' });
  },

  onOpenGift: function () {
    var self = this;
    this.hideTabBar();
    this._giftSheetDrag = null;
    this.setData({
      showGiftSheet: true,
      giftSheetDragY: 0,
      giftSheetDragging: false,
      giftBodyHeight: 0,
    }, function () {
      self.measureGiftBody();
    });
  },

  onGiftClose: function () {
    this._giftSheetDrag = null;
    this.stopGiftMeasure();
    this.showTabBar();
    this.setData({
      showGiftSheet: false,
      giftSheetDragY: 0,
      giftSheetDragging: false,
      giftBodyHeight: 0,
    });
  },

  onGiftStart: function () {
    this._giftSheetDrag = null;
    this.stopGiftMeasure();
    this.setData({
      showGiftSheet: false,
      giftSheetDragY: 0,
      giftSheetDragging: false,
      giftBodyHeight: 0,
    });
    this._startFromGiftScreen = true;
    this.onStart();
  },

  stopGiftMeasure: function () {
    if (this._giftMeasureTimer) {
      clearTimeout(this._giftMeasureTimer);
      this._giftMeasureTimer = null;
    }
  },

  measureGiftBody: function () {
    var self = this;
    self.stopGiftMeasure();
    self._giftMeasureTimer = setTimeout(function () {
      self._giftMeasureTimer = null;
      if (self._unloaded || !self.data.showGiftSheet) return;
      if (!wx.createSelectorQuery) return;
      var query = wx.createSelectorQuery().in(self);
      query.select('.gift-head').boundingClientRect();
      query.select('.gift-sheet').boundingClientRect();
      query.select('.gift-body').fields({ computedStyle: ['paddingTop', 'paddingBottom'] });
      query.exec(function (rects) {
        if (self._unloaded || !self.data.showGiftSheet) return;
        var headRect = rects && rects[0];
        var contentRect = rects && rects[1];
        var bodyStyle = (rects && rects[2]) || {};
        if (!headRect || !contentRect) return;
        var info = {};
        try {
          info = wx.getWindowInfo ? wx.getWindowInfo() : (wx.getSystemInfoSync ? wx.getSystemInfoSync() : {});
        } catch (e) {}
        var winH = info.windowHeight || 0;
        if (!winH) return;
        var padTop = parseFloat(bodyStyle.paddingTop);
        var padBottom = parseFloat(bodyStyle.paddingBottom);
        if (isNaN(padTop)) padTop = 14;
        if (isNaN(padBottom)) padBottom = 24;
        var needed = Math.ceil(contentRect.height + padTop + padBottom);
        var maxBody = Math.floor(winH * 0.85 - headRect.height);
        if (maxBody <= 0) return;
        var nextHeight = Math.max(120, Math.min(needed, maxBody));
        if (nextHeight !== self.data.giftBodyHeight) {
          self.setData({ giftBodyHeight: nextHeight });
        }
      });
    }, 30);
  },

  onGiftSheetTouchStart: function (e) {
    var touch = e.touches && e.touches[0];
    if (!touch) return;
    var now = Date.now();
    this._giftSheetDrag = {
      startY: touch.clientY,
      lastY: touch.clientY,
      lastT: now,
      velocity: 0,
      dy: 0,
      active: false,
    };
    this._giftSheetDragMoveAt = 0;
  },

  onGiftSheetTouchMove: function (e) {
    var drag = this._giftSheetDrag;
    if (!drag) return;
    var touch = e.touches && e.touches[0];
    if (!touch) return;
    var now = Date.now();
    var dt = Math.max(1, now - drag.lastT);
    var instant = (touch.clientY - drag.lastY) / dt;
    drag.velocity = drag.velocity * 0.55 + instant * 0.45;
    drag.lastY = touch.clientY;
    drag.lastT = now;
    var dy = touch.clientY - drag.startY;
    if (dy < 0) dy = 0;
    if (!drag.active && dy > 4) drag.active = true;
    drag.dy = dy;
    if (!drag.active) return;
    if (now - (this._giftSheetDragMoveAt || 0) < 16) return;
    this._giftSheetDragMoveAt = now;
    this.setData({ giftSheetDragY: Math.round(dy), giftSheetDragging: true });
  },

  onGiftSheetTouchEnd: function () {
    var drag = this._giftSheetDrag;
    this._giftSheetDrag = null;
    if (!drag) return;
    var now = Date.now();
    this.setData({ giftSheetDragY: 0, giftSheetDragging: false });
    if (!drag.active) return;
    var velocity = drag.velocity * 1000;
    var recentMove = now - drag.lastT < 120;
    var shouldClose = drag.dy >= 100 || (recentMove && velocity > 600 && drag.dy > 4);
    if (shouldClose) this.onGiftClose();
  },

  onGiftSheetTouchCancel: function () {
    this._giftSheetDrag = null;
    if (!this.data.giftSheetDragging && !this.data.giftSheetDragY) return;
    this.setData({ giftSheetDragY: 0, giftSheetDragging: false });
  },

  noop: function () {},

  onOpenPrivacy: function () {
    wx.navigateTo({ url: '/pages/legal/legal?type=privacy' });
  },

  onOpenTerms: function () {
    wx.navigateTo({ url: '/pages/legal/legal?type=terms' });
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
