var config = require('../../config.js');
var auth = require('../../utils/auth.js');
var subscribe = require('../../utils/subscribe.js');
var analytics = require('../../utils/analytics.js');
var definePage = require('../../utils/page.js').definePage;

// 未登录进入受保护页面：记录目标页，登录成功后直接回到目标页
function goLoginWithPending(route) {
  try {
    wx.setStorageSync(config.STORAGE_KEYS.PENDING_ROUTE, {
      route: route,
      options: {},
      at: Date.now(),
    });
  } catch (e) {}
  wx.navigateTo({ url: '/pages/login/login' });
}

definePage({
  data: {
    isLoggedIn: false,
    user: null,
    statusBarHeight: 20, // 自定义导航栏状态栏高度占位，onLoad 时更新
    privacyReady: false,
    privacyChecking: true,
    termsAgreed: false,
    sensitiveAgreed: false,
  },

  onLoad: function () {
    this._sensitiveTouched = false;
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
    this.setData({
      isLoggedIn: auth.isLoggedIn(),
      user: auth.getUser(),
    });
    // 隐私授权前置到页面展示阶段：同意后再点「开始测肤」，
    // 订阅消息 requestSubscribeMessage 才能留在用户点击调用栈内。
    // 同时检查微信侧授权是否已被撤回，避免本地旧记录继续放行。
    var self = this;
    var app = getApp();
    if (app && app.refreshPrivacyAuthorization) {
      app.refreshPrivacyAuthorization(function (needAuthorization) {
        if (needAuthorization) {
          self._privacyPrompted = false;
          self._sensitiveTouched = false;
          self.setData({ privacyReady: false, termsAgreed: false, sensitiveAgreed: false });
        }
        self.ensurePrivacy();
      });
      return;
    }
    this.ensurePrivacy();
  },

  ensurePrivacy: function () {
    var self = this;
    var ownerId = getApp().currentUserId ? getApp().currentUserId() : '';
    if (self._privacyOwnerId !== undefined && self._privacyOwnerId !== ownerId) {
      // 登录/切换账号后，上一位用户的同意状态不能继续复用
      self._privacyPrompted = false;
      self._privacyPrompting = false;
      self._sensitiveTouched = false;
      self.setData({ privacyReady: false, privacyChecking: true, sensitiveAgreed: false });
    }
    self._privacyOwnerId = ownerId;

    if (getApp().hasPrivacyConsentForCurrentUser && getApp().hasPrivacyConsentForCurrentUser()) {
      self.setData({ privacyReady: true, privacyChecking: false, termsAgreed: true, sensitiveAgreed: true });
      // 后台核对服务端同意状态：被其他端/后台撤回时取消自动勾选，要求重新同意
      if (getApp().reconcilePrivacyConsent) {
        getApp().reconcilePrivacyConsent(function (ok) {
          if (ok) return;
          self._privacyPrompted = false;
          self._sensitiveTouched = false;
          self.setData({ privacyReady: false, privacyChecking: false, termsAgreed: false, sensitiveAgreed: false });
          wx.showToast({ title: '隐私授权已失效，请重新同意', icon: 'none' });
        });
      }
      return;
    }
    if (!wx.requirePrivacyAuthorize) {
      // 低版本基础库：以页面「开始测肤即表示同意」的明示文案为准
      self.setData({ privacyReady: true, privacyChecking: false });
      return;
    }
    // 每次进入页面只自动弹一次；用户拒绝后由内联提示的「去同意」按钮再次触发
    if (self._privacyPrompted) {
      self.setData({ privacyChecking: false });
      return;
    }
    self._privacyPrompted = true;
    self._privacyPrompting = true;
    wx.requirePrivacyAuthorize({
      success: function () {
        // 微信平台弹窗不等同于敏感个人信息单独同意；真正写入同意记录由下方复选框触发
        self._privacyPrompting = false;
        self._sensitiveTouched = false;
        self.setData({ privacyReady: true, privacyChecking: false, termsAgreed: false, sensitiveAgreed: false });
      },
      fail: function () {
        self._privacyPrompting = false;
        self.setData({ privacyReady: false, privacyChecking: false });
      },
    });
  },

  // 用户主动点击「去同意」/未授权时点「开始测肤」：在用户点击栈内触发官方隐私弹窗
  onAgreePrivacy: function () {
    var self = this;
    if (!wx.requirePrivacyAuthorize) {
      // 低版本没有官方隐私弹窗：这里只放行隐私政策，敏感信息同意仍由下方复选框给出
      self._sensitiveTouched = false;
      self.setData({ privacyReady: true, privacyChecking: false, termsAgreed: false, sensitiveAgreed: false });
      return;
    }
    if (self._privacyPrompting) return;
    self._privacyPrompting = true;
    wx.requirePrivacyAuthorize({
      success: function () {
        self._privacyPrompting = false;
        self._sensitiveTouched = false;
        self.setData({ privacyReady: true, privacyChecking: false, termsAgreed: false, sensitiveAgreed: false });
        wx.showToast({ title: '已同意隐私政策，请勾选敏感信息授权后开始测肤', icon: 'none', duration: 2500 });
      },
      fail: function () {
        self._privacyPrompting = false;
        self.setData({ privacyReady: false, privacyChecking: false });
        wx.showToast({ title: '同意隐私政策后才能开始测肤', icon: 'none' });
      },
    });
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

  onToggleSensitive: function () {
    this._sensitiveTouched = true;
    this.setData({ sensitiveAgreed: !this.data.sensitiveAgreed });
  },

  onToggleTerms: function () {
    this.setData({ termsAgreed: !this.data.termsAgreed });
  },

  onStart: function () {
    if (!this.data.privacyReady) {
      this.onAgreePrivacy();
      return;
    }
    if (!this.data.termsAgreed) {
      wx.showToast({ title: '请先阅读并同意隐私政策与服务条款', icon: 'none' });
      return;
    }
    if (!this.data.sensitiveAgreed) {
      wx.showToast({ title: '请先单独同意处理面部照片与健康信息', icon: 'none' });
      return;
    }
    // 只在实际开始测肤时写入/同步全量 scopes，避免未勾选就记录敏感信息同意。
    // 只有本次页面里主动勾选过复选框，才把这次同意标记为待同步（防止覆盖服务端撤回）。
    getApp().recordPrivacyConsent({ pendingSync: this._sensitiveTouched === true });
    this._sensitiveTouched = false;
    getApp().syncPrivacyConsent();
    if (!auth.isLoggedIn()) {
      wx.navigateTo({ url: '/pages/login/login' });
      return;
    }
    // 隐私授权已在页面展示阶段完成，这里的订阅请求处于用户点击调用栈内
    subscribe.requestSubscription(function () {
      wx.navigateTo({ url: '/pages/questionnaire/questionnaire' });
    });
  },

  onGoAdvisor: function () {
    if (!auth.isLoggedIn()) {
      goLoginWithPending('/pages/advisor/advisor');
      return;
    }
    wx.navigateTo({ url: '/pages/advisor/advisor' });
  },

  onGoArchive: function () {
    if (!auth.isLoggedIn()) {
      goLoginWithPending('/pages/archive/archive');
      return;
    }
    wx.navigateTo({ url: '/pages/archive/archive' });
  },

  onGoPointsMall: function () {
    /** @type {{ appid?: string, path?: string }} */
    var points = config.POINTS_MP || {};
    if (!points.appid) return;
    wx.navigateToMiniProgram({
      appId: points.appid,
      path: points.path || undefined,
      fail: function () {
        wx.showToast({ title: '打开积分商城失败，请稍后重试', icon: 'none' });
      },
    });
  },

  onEditProfile: function () {
    wx.navigateTo({ url: '/pages/profile/profile' });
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
