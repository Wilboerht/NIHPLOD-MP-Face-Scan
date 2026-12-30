// 用户中心（原「编辑资料」页升级）：头像/昵称/性别/生日 + 手机号/密码/收货地址入口 + 会员用量
// 资料读写直连主站 OAuth userinfo（Bearer）；手机号/密码/地址在子页面操作
var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var util = require('../../utils/util.js');
var account = require('../../utils/account.js');
var uploadAvatar = require('../../utils/upload.js').uploadAvatar;
var navMetrics = require('../../utils/nav-metrics.js');
var definePage = require('../../utils/page.js').definePage;

// 会员等级文案（对齐 H5 member-badges.ts；历史值 ADVANCED 归一为 GOLD）
var ADVISOR_LEVELS = { SILVER: true, GOLD: true, DIAMOND: true };

function normalizeMembershipLevel(level) {
  return level === 'ADVANCED' ? 'GOLD' : level;
}
var VIP_LEVEL_LABELS = {
  REGULAR: '普通会员',
  SILVER: '银卡会员',
  GOLD: '金卡会员',
  DIAMOND: '钻石会员',
  ADVANCED: '金卡会员',
};
var VIP_LEVEL_CLASSES = {
  REGULAR: 'pf-level-regular',
  SILVER: 'pf-level-silver',
  GOLD: 'pf-level-gold',
  DIAMOND: 'pf-level-diamond',
  ADVANCED: 'pf-level-gold',
};

function formatDuration(iso) {
  if (!iso) return '';
  var start = new Date(iso);
  if (isNaN(start.getTime())) return '';
  var days = Math.max(0, Math.floor((Date.now() - start.getTime()) / 86400000));
  if (days < 1) return '今日加入';
  if (days < 30) return days + ' 天';
  var totalMonths = Math.floor(days / 30);
  if (totalMonths < 12) return totalMonths + ' 个月';
  var years = Math.floor(totalMonths / 12);
  var months = totalMonths % 12;
  return months > 0 ? years + ' 年 ' + months + ' 个月' : years + ' 年';
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    headerHeight: 64,
    loading: true,
    notLoggedIn: false,
    // 基础资料
    nickname: '',
    avatarUrl: '',
    avatarChar: '我',
    displayAvatar: '',
    avatarFailed: false,
    levelLabel: '普通会员',
    levelClass: 'pf-level-regular',
    accountDuration: '',
    showLogoutConfirm: false,
    gender: null,
    genderLabel: '保密',
    birthday: '',
    phoneLabel: '—',
    passwordLabel: '—',
    addressLabel: '—',
    // 行内编辑态
    editingNickname: false,
    nicknameDraft: '',
    editingGender: false,
    editingBirthday: false,
    birthdayDraft: '',
    today: '',
    saving: false,
    vip: null,
    version: '开发版',
  },

  onLoad: function () {
    this.setData({ headerHeight: navMetrics.getNavMetrics().headerHeight });
    this._saving = false;
    this._seq = { profile: 0, address: 0, vip: 0 };
    var user = auth.getUser() || {};
    var avatar = util.absUrl(user.avatarUrl || '', 'official');
    var version = '开发版';
    try {
      var accountInfo = wx.getAccountInfoSync && wx.getAccountInfoSync();
      version = (accountInfo && accountInfo.miniProgram && accountInfo.miniProgram.version) || version;
    } catch (e) {}
    this.setData({
      version: version,
      nickname: user.name || '',
      avatarUrl: avatar,
      displayAvatar: avatar,
      avatarChar: this.firstChar(user.name),
      today: util.clientDateStr(new Date()),
    });
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this.setData({ loading: false, notLoggedIn: true });
      return;
    }
    if (this.data.notLoggedIn) this.setData({ notLoggedIn: false, loading: true });
    // 首次进入/返回页面时刷新，但正在编辑或保存中不覆盖，避免覆盖头像预览和中间态
    if (this._saving || this.data.editingNickname || this.data.editingGender || this.data.editingBirthday) return;
    this.loadAddressLabel();
    // 先刷新主站资料/等级，再拉测肤用量，避免 webhook 刚落库时用量接口读到旧等级
    this.loadProfile();
  },

  // 未登录点击底部 tab：直接把登录页推到最上层（登录成功后返回本页）
  onTabItemTap: function () {
    if (auth.isLoggedIn()) return;
    if (this._loginOpening) return;
    this._loginOpening = true;
    var self = this;
    wx.navigateTo({
      url: '/pages/login/login',
      complete: function () {
        setTimeout(function () { self._loginOpening = false; }, 300);
      },
    });
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  // 拉取主站资料（BFF 同源：GET /api/oauth/userinfo，按 token scope 裁剪返回）
  loadProfile: function () {
    var self = this;
    var seq = ++self._seq.profile;
    return account.fetchProfile().then(function (p) {
      if (seq !== self._seq.profile) return;
      var displayAvatar = self.data.displayAvatar;
      if (p.avatarUrl) displayAvatar = p.avatarUrl;
      var level = normalizeMembershipLevel(p.membershipLevel || 'REGULAR');
      if (p.avatarUrl && self.data.avatarFailed) {
        displayAvatar = p.avatarUrl;
      }
      self.setData({
        loading: false,
        nickname: p.nickname || self.data.nickname,
        avatarUrl: p.avatarUrl || self.data.avatarUrl,
        displayAvatar: displayAvatar,
        avatarFailed: false,
        avatarChar: self.firstChar(p.nickname || self.data.nickname),
        levelLabel: VIP_LEVEL_LABELS[level] || '普通会员',
        levelClass: VIP_LEVEL_CLASSES[level] || 'pf-level-regular',
        accountDuration: formatDuration(p.accountCreatedAt || ''),
        gender: p.gender,
        genderLabel: p.gender === 'male' ? '男' : p.gender === 'female' ? '女' : '保密',
        birthday: p.birthday,
        phoneLabel: p.phoneMasked || '未绑定',
        passwordLabel: p.hasPassword === true ? '已设置' : p.hasPassword === false ? '未设置' : '—',
      });
      // 服务端已设置生日（锁定）时关闭可能残留的编辑态（拉取慢于用户点击的竞态）
      if (p.birthday && self.data.editingBirthday) {
        self.setData({ editingBirthday: false });
      }
      var localPatch = {};
      if (p.nickname) localPatch.name = p.nickname;
      if (p.avatarUrl) localPatch.avatarUrl = p.avatarUrl;
      if (p.membershipLevel) localPatch.membershipLevel = p.membershipLevel;
      if (Object.keys(localPatch).length > 0) {
        account.updateLocalUser(localPatch);
      }
    }).catch(function () {
      if (seq !== self._seq.profile) return;
      self.setData({ loading: false }); // 拉取失败保持本地缓存展示
    });
  },

  // 收货地址行：已设置 / 未设置（轻量 count 查询，与 H5 口径一致）
  loadAddressLabel: function () {
    var self = this;
    var seq = ++this._seq.address;
    request({
      base: 'official',
      url: '/api/oauth/addresses',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (seq !== self._seq.address) return;
      var list = res && res.data && res.data.addresses;
      if (Array.isArray(list)) self.setData({ addressLabel: list.length > 0 ? '已设置' : '未设置' });
    }).catch(function (err) {
      if (seq !== self._seq.address) return;
      // 地址接口可能因 OAuth scope/allowlist/主站同意缺失被拒绝，不能静默显示为未设置
      var label = '加载失败';
      if (account.isConsentRequired(err)) label = '需同意隐私政策';
      else if (err && err.statusCode === 403) label = '暂不可用';
      self.setData({ addressLabel: label });
    });
  },

  // 会员等级 + AI 测肤用量（对齐 H5 VipPanel loadSkinTestUsage 的展示口径）
  checkVipUsage: function () {
    var self = this;
    var seq = ++this._seq.vip;
    request({
      base: 'advisory',
      url: '/api/advisor/test-limit',
      method: 'GET',
      showError: false,
    }).then(function (data) {
      if (seq !== self._seq.vip) return;
      var usage = data && data.usage;
      if (!usage) return;
      var level = normalizeMembershipLevel(data.level || 'REGULAR');
      var totalUsed = usage.totalUsed || 0;
      var todayUsed = usage.todayUsed || 0;
      var lifetimeLimit = usage.lifetimeLimit != null ? usage.lifetimeLimit : null;
      var dailyLimit = usage.dailyLimit != null ? usage.dailyLimit : null;
      var lifetimeRemaining = lifetimeLimit != null ? Math.max(0, lifetimeLimit - totalUsed) : null;
      var dailyRemaining = dailyLimit != null ? Math.max(0, dailyLimit - todayUsed) : null;
      var bounded = [lifetimeRemaining, dailyRemaining].filter(function (value) { return value !== null; });
      var remaining = bounded.length > 0 ? Math.min.apply(null, bounded) : null;
      var unlimited = remaining === null;
      var lifetimeExhausted = !usage.unlimited && lifetimeLimit != null && lifetimeRemaining === 0;
      var dailyExhausted = dailyRemaining === 0 && !lifetimeExhausted;
      var primaryNum = totalUsed;
      var primaryUnit = ' 次 · 不限次';
      var primaryPercent = null;
      if (!unlimited) {
        if (lifetimeLimit != null) {
          primaryNum = totalUsed;
          primaryUnit = ' / 共 ' + lifetimeLimit + ' 次';
          primaryPercent = Math.min(100, Math.round((totalUsed / Math.max(1, lifetimeLimit)) * 100));
        } else if (dailyLimit != null) {
          primaryNum = dailyRemaining;
          primaryUnit = ' 次 · 今日可用';
          primaryPercent = Math.min(100, Math.round((dailyRemaining / Math.max(1, dailyLimit)) * 100));
        }
      }
      var exhaustedText = '';
      if (remaining != null && remaining <= 0) {
        if (dailyExhausted) {
          exhaustedText = '今日测肤次数已用完，每日 0 点重置';
        } else if (level === 'SILVER') {
          exhaustedText = '测肤次数已用完，升级金卡会员可享不限次 AI 测肤';
        } else {
          exhaustedText = '测肤次数已用完，升级银卡会员可获更多测肤次数';
        }
      }
      self.setData({
        vip: {
          levelKey: level,
          levelLabel: VIP_LEVEL_LABELS[level] || '普通会员',
          levelClass: VIP_LEVEL_CLASSES[level] || 'pf-level-regular',
          unlocked: !!ADVISOR_LEVELS[level],
          unlimited: unlimited,
          totalUsed: totalUsed,
          lifetimeLimit: lifetimeLimit,
          remaining: remaining,
          primaryNum: primaryNum,
          primaryUnit: primaryUnit,
          primaryPercent: primaryPercent,
          todayUsed: todayUsed,
          dailyLimit: dailyLimit,
          todayPercent: dailyLimit ? Math.min(100, Math.round((todayUsed / Math.max(1, dailyLimit)) * 100)) : 0,
          todayText: dailyLimit != null ? '今日已用 ' + todayUsed + '/' + dailyLimit : '',
          exhaustedText: exhaustedText,
        },
      });
    }).catch(function () {
      // 用量加载失败静默：不展示卡片（H5 VipPanel 同口径）
    });
  },

  firstChar: function (name) {
    var n = (name || '').trim();
    return n ? n.charAt(0) : '我';
  },

  // --------------------------------------------------------------------------
  // 资料保存（PUT 别名：wx.request method 白名单不含 PATCH）
  // --------------------------------------------------------------------------

  saveProfile: function (body, onOk) {
    var self = this;
    if (this._saving) return;
    this._saving = true;
    this._seq.profile += 1;
    this.setData({ saving: true });
    function done() {
      self._saving = false;
      self.setData({ saving: false });
    }
    account.updateProfile(body).then(function () {
      done();
      if (onOk) onOk();
      wx.showToast({ title: '已保存', icon: 'success' });
    }).catch(function (err) {
      done();
      if (account.isInsufficientScope(err)) {
        account.relogin('登录状态需要更新，请重新登录');
        return;
      }
      // 生日已被主站锁定（如 H5/官网已设置）：收起编辑态并回源刷新（对齐 H5 saveBirthday 失败分支）
      if (err && err.data && err.data.error === 'birthday_locked') {
        self.setData({ editingBirthday: false });
        self.loadProfile();
        account.toast('生日已设置过，如需修改请联系客服');
        return;
      }
      account.toast((err && err.message) || '保存失败，请重试');
    });
  },

  // 头像：chooseAvatar → 主站 /api/oauth/userinfo/avatar → PUT userinfo
  onChooseAvatar: function (e) {
    var self = this;
    var path = e.detail.avatarUrl;
    if (!path || this._saving) return;
    this._saving = true;
    this._seq.profile += 1;
    this.setData({ saving: true, displayAvatar: path });
    wx.showLoading({ title: '上传中…', mask: true });
    uploadAvatar(path).then(function (url) {
      return account.updateProfile({ avatar: url }).then(function () {
        wx.hideLoading();
        self._saving = false;
        self.setData({ saving: false, displayAvatar: url, avatarUrl: url });
        account.updateLocalUser({ avatarUrl: url });
        wx.showToast({ title: '已保存', icon: 'success' });
      });
    }).catch(function (err) {
      wx.hideLoading();
      self._saving = false;
      self.setData({ saving: false, displayAvatar: self.data.avatarUrl });
      if (account.isInsufficientScope(err)) {
        account.relogin('登录状态需要更新，请重新登录');
        return;
      }
      account.toast((err && err.message) || '头像上传失败，请重试');
    });
  },

  // 昵称 / 性别 / 生日：各自独立页面编辑
  onNicknameEdit: function () {
    wx.navigateTo({ url: '/pages/profile-nickname/profile-nickname' });
  },

  onGenderToggle: function () {
    wx.navigateTo({ url: '/pages/profile-gender/profile-gender' });
  },

  onBirthdayEdit: function () {
    wx.navigateTo({ url: '/pages/profile-birthday/profile-birthday' });
  },

  // --------------------------------------------------------------------------
  // 子页面入口与退出登录
  // --------------------------------------------------------------------------

  onGoPhone: function () {
    wx.navigateTo({ url: '/pages/phone-rebind/phone-rebind' });
  },

  onGoPassword: function () {
    wx.navigateTo({ url: '/pages/password/password' });
  },

  onGoAddresses: function () {
    wx.navigateTo({ url: '/pages/addresses/addresses' });
  },

  onGoNotifications: function () {
    wx.navigateTo({ url: '/pages/notifications/notifications' });
  },

  onGoSpentAdjustments: function () {
    wx.navigateTo({ url: '/pages/spent-adjustments/spent-adjustments' });
  },

  onGoArchive: function () {
    wx.switchTab({ url: '/pages/archive/archive' });
  },

  onGoAdvisor: function () {
    wx.switchTab({ url: '/pages/advisor/advisor' });
  },

  onGoPointsMall: function () {
    wx.navigateTo({ url: '/pages/points/points' });
  },

  onGoAccountDeletion: function () {
    wx.navigateTo({ url: '/pages/account-deletion/account-deletion' });
  },

  onGoConsent: function () {
    wx.navigateTo({ url: '/pages/consent/consent' });
  },

  onGoPrivacy: function () {
    wx.navigateTo({ url: '/pages/legal/legal?type=privacy' });
  },

  onGoTerms: function () {
    wx.navigateTo({ url: '/pages/legal/legal?type=terms' });
  },

  onAvatarError: function () {
    this.setData({ avatarFailed: true, displayAvatar: '', avatarUrl: '', avatarChar: this.firstChar(this.data.nickname) });
  },

  onLevelTap: function () {
    wx.navigateTo({ url: '/pages/membership/membership' });
  },

  onGoMembership: function () {
    wx.navigateTo({ url: '/pages/membership/membership' });
  },

  onCopyBeian: function () {
    wx.setClipboardData({
      data: '沪公网安备31010702010178号',
      success: function () {
        wx.showToast({ title: '已复制备案号', icon: 'none' });
      },
      fail: function () {
        wx.showToast({ title: '复制失败，请重试', icon: 'none' });
      },
    });
  },

  onCopyIcp: function () {
    wx.setClipboardData({
      data: '沪ICP备2026014764号-1',
      success: function () {
        wx.showToast({ title: '已复制备案号', icon: 'none' });
      },
      fail: function () {
        wx.showToast({ title: '复制失败，请重试', icon: 'none' });
      },
    });
  },

  onLogoutTap: function () {
    if (this._loggingOut) return;
    if (wx.hideTabBar) wx.hideTabBar({ animation: false, fail: function () {} });
    this.setData({ showLogoutConfirm: true });
  },

  onLogoutCancel: function () {
    if (this._loggingOut) return;
    if (wx.showTabBar) wx.showTabBar({ animation: false, fail: function () {} });
    this.setData({ showLogoutConfirm: false });
  },

  onLogoutConfirm: function () {
    var self = this;
    if (this._loggingOut) return;
    this._loggingOut = true;
    self.setData({ showLogoutConfirm: false });
    try {
      var logoutTask = auth.logout();
      if (logoutTask && typeof logoutTask.catch === 'function') {
        logoutTask.catch(function () {});
      }
    } catch (e) {}
    wx.showToast({ title: '已退出登录', icon: 'none', duration: 1200 });
    if (this._logoutTimer) clearTimeout(this._logoutTimer);
    this._logoutTimer = setTimeout(function () {
      self._logoutTimer = null;
      if (self._unloaded) return;
      wx.reLaunch({
        url: '/pages/index/index',
        fail: function () {
          self._loggingOut = false;
          if (wx.showTabBar) wx.showTabBar({ animation: false, fail: function () {} });
          wx.showToast({ title: '返回首页失败，请重试', icon: 'none' });
        },
      });
    }, 450);
  },

  onUnload: function () {
    this._unloaded = true;
    if (this._logoutTimer) {
      clearTimeout(this._logoutTimer);
      this._logoutTimer = null;
    }
  },
});
