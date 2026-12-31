var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var pointsUi = require('../../utils/points-ui.js');
var definePage = require('../../utils/page.js').definePage;

var VIEW_TITLES = {
  main: '会员中心',
  upgrade: '升级进度',
  ai: 'AI 测肤',
  levels: '等级权益对比',
};

var MEMBERSHIP_CARD_BG = {
  REGULAR: '/images/membership-card-regular.webp',
  SILVER: '/images/membership-card-silver.webp',
  GOLD: '/images/membership-card-gold.webp',
  ADVANCED: '/images/membership-card-gold.webp',
  DIAMOND: '/images/membership-card-diamond.webp',
};

var MEMBERSHIP_CARD_BORDER = {
  REGULAR: 'rgba(220, 216, 206, 0.6)',
  SILVER: 'rgba(220, 216, 206, 0.7)',
  GOLD: 'rgba(176, 106, 59, 0.3)',
  ADVANCED: 'rgba(176, 106, 59, 0.3)',
  DIAMOND: 'rgba(91, 124, 174, 0.3)',
};

var TIER_SURFACE = {
  REGULAR: { surface: '#F7F3EC', border: '#E5DED3' },
  SILVER: { surface: '#EEF3F8', border: '#D5E0EB' },
  GOLD: { surface: '#FAF1E0', border: '#E6D1AA' },
  ADVANCED: { surface: '#FAF1E0', border: '#E6D1AA' },
  DIAMOND: { surface: '#EBF2F9', border: '#CBDCEB' },
};

var CHANNEL_TIP_TEXT = '官方渠道指 NIHPLOD 在天猫国际、抖音商城、小红书、快手、微信小铺等平台开设的官方旗舰店，以及经品牌正式授权的其他线上经销商与线下实体门店。';

function unwrapMembership(res) {
  var data = res || {};
  if (data && data.data && typeof data.data === 'object' && !data.currentLevel && !data.membershipLevel) {
    data = data.data;
  }
  return data || {};
}

function normalizeLevelKey(level) {
  return String(level || 'REGULAR').toUpperCase();
}

function benefitIconName(title) {
  var text = String(title || '');
  if (text === '测肤体验' || text === '测肤加赠') return 'scan-face-bronze';
  if (text === '不限次测肤') return 'star-gold';
  if (text === '肌肤档案留存' || text === '档案永久保留') return 'notebook-pen-bronze';
  if (text === '专属AI护肤顾问' || text === '专属 AI 护肤顾问' || text === '专属 AI 护肤顾问') return 'message-circle-heart';
  if (text === '积分兑礼' || text === '生日礼遇') return 'gift-bronze';
  if (text === '消费积分') return 'gauge';
  if (text === '会员升级') return 'chart-spline-bronze';
  return 'check-charcoal';
}

function decorateBenefits(list, assetBase) {
  return (Array.isArray(list) ? list : []).map(function (item) {
    var title = item && item.title ? String(item.title) : '';
    return {
      title: title,
      desc: item && item.desc ? String(item.desc) : '',
      iconUrl: assetBase + '/mp-assets/icons/' + benefitIconName(title) + '.png',
    };
  });
}

function formatNum(value) {
  var n = Number(value);
  if (!isFinite(n)) return '0';
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function buildAiState(data, currentLevelName) {
  var info = data || {};
  var usage = info.usage;
  var state = {
    usageAvailable: !!usage,
    aiUnlimited: false,
    aiRemainingText: '—',
    aiPrimaryLabel: '当前可用',
    aiShowRemaining: false,
    aiDailyLimit: null,
    aiLifetimeLimit: null,
    aiTotalUsed: 0,
    aiTodayUsed: 0,
    aiLifetimePercent: null,
    aiDailyPercent: null,
    aiDailyLimitText: '',
    aiLifetimeLimitText: '',
    aiUnlimitedNote: '',
    aiRemainingNote: '',
    aiExhausted: false,
    aiExhaustedTitle: '',
    aiExhaustedDesc: '',
    aiCanTest: false,
    aiEntryText: '暂不可用',
    aiEntryTone: 'muted',
    aiLifetimeExhausted: false,
    aiDailyExhausted: false,
    currentLevelName: currentLevelName || '',
  };
  if (!usage) return state;
  var levelKey = normalizeLevelKey(info.level || (currentLevelName ? '' : ''));
  var totalUsed = Number(usage.totalUsed) || 0;
  var todayUsed = Number(usage.todayUsed) || 0;
  var lifetimeLimit = usage.lifetimeLimit != null ? Number(usage.lifetimeLimit) : null;
  var dailyLimit = usage.dailyLimit != null ? Number(usage.dailyLimit) : null;
  var lifetimeRemaining = lifetimeLimit != null ? Math.max(0, lifetimeLimit - totalUsed) : null;
  var dailyRemaining = dailyLimit != null ? Math.max(0, dailyLimit - todayUsed) : null;
  var bounds = [];
  if (lifetimeRemaining !== null) bounds.push(lifetimeRemaining);
  if (dailyRemaining !== null) bounds.push(dailyRemaining);
  var remaining = bounds.length ? Math.min.apply(null, bounds) : null;
  var unlimited = !!usage.unlimited || bounds.length === 0;
  var lifetimeExhausted = !usage.unlimited && lifetimeLimit !== null && lifetimeRemaining === 0;
  var dailyExhausted = dailyRemaining === 0 && !lifetimeExhausted;
  var adminRestricted = !!(info.accountDisabled || info.adminQuotaRestricted);
  var canTest = info.canTest === true || (info.canTest === undefined && (unlimited || (remaining !== null && remaining > 0)));
  state.usageAvailable = true;
  state.aiUnlimited = unlimited;
  state.aiPrimaryLabel = usage.unlimited && !unlimited ? '今日可用' : '当前可用';
  state.aiRemainingText = unlimited ? '不限次' : String(Math.max(0, remaining || 0));
  state.aiShowRemaining = !unlimited;
  state.aiDailyLimit = dailyLimit;
  state.aiLifetimeLimit = lifetimeLimit;
  state.aiTotalUsed = totalUsed;
  state.aiTodayUsed = todayUsed;
  state.aiDailyLimitText = dailyLimit !== null ? '每日 ' + dailyLimit + ' 次' : '';
  state.aiLifetimeLimitText = lifetimeLimit !== null ? '累计 ' + lifetimeLimit + ' 次' : '';
  state.aiUnlimitedNote = unlimited
    ? (dailyLimit !== null ? '每日最多 ' + dailyLimit + ' 次，次日 0 点重置' : '当前等级专享权益')
    : '';
  state.aiRemainingNote = !unlimited
    ? (dailyLimit !== null ? '每日 0 点重置' : '当前可用测肤次数')
    : '';
  state.aiLifetimePercent = lifetimeLimit !== null ? Math.min(100, Math.round((totalUsed / Math.max(1, lifetimeLimit)) * 100)) : null;
  state.aiDailyPercent = dailyLimit !== null ? Math.min(100, Math.round((todayUsed / Math.max(1, dailyLimit)) * 100)) : null;
  state.aiExhausted = remaining !== null && remaining <= 0;
  state.aiLifetimeExhausted = lifetimeExhausted;
  state.aiDailyExhausted = dailyExhausted;
  if (state.aiExhausted) {
    if (adminRestricted) {
      state.aiExhaustedTitle = '账号测肤次数已受限';
      state.aiExhaustedDesc = '当前账号的测肤额度已被管理员限制，请联系客服处理';
    } else if (dailyExhausted) {
      state.aiExhaustedTitle = '今日测肤次数已用完';
      state.aiExhaustedDesc = '每日额度将于明日 0 点重置';
    } else {
      state.aiExhaustedTitle = '测肤次数已用完';
      state.aiExhaustedDesc = levelKey === 'SILVER' ? '升级金卡会员可享不限次 AI 测肤' : '升级银卡会员可获更多测肤次数';
    }
  }
  state.aiCanTest = canTest && !state.aiExhausted;
  if (unlimited) {
    state.aiEntryText = '不限次';
    state.aiEntryTone = 'normal';
  } else if (state.aiExhausted) {
    state.aiEntryText = '已用完';
    state.aiEntryTone = 'warn';
  } else {
    state.aiEntryText = '剩 ' + Math.max(0, remaining || 0) + ' 次';
    state.aiEntryTone = 'normal';
  }
  return state;
}

function decorateLevels(allLevels, currentLevelKey, totalSpent, assetBase) {
  return (Array.isArray(allLevels) ? allLevels : []).map(function (item) {
    var key = normalizeLevelKey(item && item.level);
    var style = TIER_SURFACE[key] || TIER_SURFACE.REGULAR;
    var minSpent = Number(item && item.minSpent) || 0;
    var isCurrent = key === currentLevelKey;
    var isUnlocked = !isCurrent && minSpent <= totalSpent;
    var isLocked = !isCurrent && !isUnlocked;
    var missing = Math.max(0, minSpent - totalSpent);
    var progressText = isLocked ? '还差 ¥' + formatNum(missing) : '';
    return {
      level: key,
      name: (item && item.name) || key,
      minSpent: minSpent,
      rangeText: minSpent > 0 ? '累计消费满 ¥' + formatNum(minSpent) : '注册即可享有',
      benefits: decorateBenefits(item && item.benefits, assetBase),
      isCurrent: isCurrent,
      isUnlocked: isUnlocked,
      isLocked: isLocked,
      progressText: progressText,
      surface: isLocked ? 'rgba(245, 240, 231, 0.45)' : style.surface,
      border: isLocked ? 'rgba(220, 216, 206, 0.55)' : style.border,
      expanded: false,
    };
  });
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    loading: true,
    notLoggedIn: false,
    error: '',
    view: 'main',
    viewTitle: VIEW_TITLES.main,
    membership: null,
    cardBg: config.ADVISORY_BASE_URL + MEMBERSHIP_CARD_BG.REGULAR,
    cardBorder: MEMBERSHIP_CARD_BORDER.REGULAR,
    memberId: '',
    levelKey: 'REGULAR',
    levelName: '普通会员',
    totalSpentText: '0',
    nextLevel: null,
    upgradeReady: false,
    nextLevelBenefits: [],
    pointsText: '—',
    benefits: [],
    benefitCount: 0,
    ai: {
      usageAvailable: false,
      aiUnlimited: false,
      aiRemainingText: '—',
      aiPrimaryLabel: '当前可用',
      aiShowRemaining: false,
      aiDailyLimit: null,
      aiLifetimeLimit: null,
      aiTotalUsed: 0,
      aiTodayUsed: 0,
      aiLifetimePercent: null,
      aiDailyPercent: null,
      aiDailyLimitText: '',
      aiLifetimeLimitText: '',
      aiExhausted: false,
      aiExhaustedTitle: '',
      aiExhaustedDesc: '',
      aiCanTest: false,
      aiEntryText: '暂不可用',
      aiEntryTone: 'muted',
    aiLifetimeExhausted: false,
    aiDailyExhausted: false,
    aiUnlimitedNote: '',
    aiRemainingNote: '',
    currentLevelName: '',
  },
    levels: [],
    expandedLevelKeys: [],
    showChannelTip: false,
    channelTipText: CHANNEL_TIP_TEXT,
    aiRefreshing: false,
  },

  onLoad: function () {
    this._loaded = false;
    this._unloaded = false;
    this._loadSeq = 0;
    this._aiSeq = 0;
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this.setData({ loading: false, notLoggedIn: true });
      return;
    }
    if (this.data.notLoggedIn) this.setData({ notLoggedIn: false });
    this.loadAll(!this._loaded);
  },

  loadAll: function (showLoading) {
    var self = this;
    var seq = ++this._loadSeq;
    if (showLoading) self.setData({ loading: true, error: '' });
    return Promise.all([
      request({ base: 'official', url: '/api/oauth/membership', method: 'GET', showError: false }),
      request({ base: 'official', url: '/api/oauth/points', method: 'GET', showError: false }).catch(function () { return null; }),
      request({ base: 'advisory', url: '/api/advisor/test-limit', method: 'GET', showError: false }).catch(function () { return null; }),
    ]).then(function (results) {
      if (self._unloaded || seq !== self._loadSeq) return;
      var assetBase = config.ADVISORY_BASE_URL;
      var raw = unwrapMembership(results[0]);
      if (!raw || !raw.currentLevel) throw new Error('会员信息暂不可用');
      var levelKey = normalizeLevelKey(raw.membershipLevel || raw.currentLevel.level);
      var cardBg = assetBase + (MEMBERSHIP_CARD_BG[levelKey] || MEMBERSHIP_CARD_BG.REGULAR);
      var cardBorder = MEMBERSHIP_CARD_BORDER[levelKey] || MEMBERSHIP_CARD_BORDER.REGULAR;
      var benefits = decorateBenefits(raw.currentLevel.benefits, assetBase);
      var totalSpent = Number(raw.totalSpent) || 0;
      var nextLevelRaw = raw.nextLevel || null;
      var nextSpentNeeded = nextLevelRaw ? Math.max(0, Number(nextLevelRaw.spentNeeded) || 0) : 0;
      var nextLevel = nextLevelRaw ? {
        name: nextLevelRaw.name || '',
        spentNeeded: nextSpentNeeded,
        spentNeededText: formatNum(nextSpentNeeded),
        targetText: formatNum(totalSpent + nextSpentNeeded),
        progress: Math.max(0, Math.min(100, Math.round(Number(nextLevelRaw.progress) || 0))),
      } : null;
      var pointsRaw = results[1] ? pointsUi.unwrap(results[1]) : {};
      var pointsText = results[1] && pointsRaw && typeof pointsRaw.available === 'number'
        ? pointsUi.formatPoints(pointsRaw.available)
        : '—';
      var ai = buildAiState(results[2], raw.currentLevel.name || '');
      ai.currentLevelName = raw.currentLevel.name || '';
      var levels = decorateLevels(raw.allLevels, levelKey, totalSpent, assetBase);
      var nextLevelBenefits = [];
      if (nextLevel) {
        var nextLevelInfo = levels.filter(function (lv) {
          return lv.name === nextLevel.name;
        })[0];
        nextLevelBenefits = nextLevelInfo && Array.isArray(nextLevelInfo.benefits)
          ? nextLevelInfo.benefits.slice(0, 3)
          : [];
      }
      var upgradeReady = !!(nextLevel && (nextLevel.spentNeeded <= 0 || nextLevel.progress >= 100));
      var expandedLevelKeys = Array.isArray(self.data.expandedLevelKeys)
        ? self.data.expandedLevelKeys.slice()
        : [];
      var validLevelKeys = {};
      levels.forEach(function (lv) { validLevelKeys[lv.level] = true; });
      expandedLevelKeys = expandedLevelKeys.filter(function (key) { return validLevelKeys[key]; });
      if (!expandedLevelKeys.length && levels.length) expandedLevelKeys = [levelKey];
      levels.forEach(function (lv) {
        lv.expanded = expandedLevelKeys.indexOf(lv.level) !== -1;
      });
      self._loaded = true;
      self.setData({
        loading: false,
        error: '',
        membership: raw,
        cardBg: cardBg,
        cardBorder: cardBorder,
        memberId: raw.memberId || '—',
        levelKey: levelKey,
        levelName: raw.currentLevel.name || '',
        totalSpentText: formatNum(totalSpent),
        nextLevel: nextLevel,
        upgradeReady: upgradeReady,
        nextLevelBenefits: nextLevelBenefits,
        pointsText: pointsText,
        benefits: benefits,
        benefitCount: benefits.length,
        ai: ai,
        levels: levels,
        expandedLevelKeys: expandedLevelKeys,
      });
    }).catch(function (err) {
      if (self._unloaded || seq !== self._loadSeq) return;
      if (self.data.membership) {
        wx.showToast({ title: '刷新失败，当前展示为缓存数据', icon: 'none', duration: 2000 });
        return;
      }
      self.setData({
        loading: false,
        error: (err && err.message) || '会员信息加载失败，请稍后重试',
      });
    });
  },

  onRetry: function () {
    if (this.data.loading) return;
    this.loadAll(true);
  },

  changeView: function (view) {
    this.setData({ view: view, viewTitle: VIEW_TITLES[view] || VIEW_TITLES.main });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
  },

  onHeaderBack: function () {
    if (this.data.view !== 'main') this.changeView('main');
  },

  onBackToMain: function () {
    this.changeView('main');
  },

  onOpenUpgrade: function () {
    this.changeView('upgrade');
  },

  onOpenAi: function () {
    this.changeView('ai');
  },

  onOpenLevels: function () {
    this.changeView('levels');
  },

  onToggleLevel: function (e) {
    var key = e.currentTarget.dataset.level;
    if (!key) return;
    var keys = (this.data.expandedLevelKeys || []).slice();
    var index = keys.indexOf(key);
    if (index >= 0) keys.splice(index, 1);
    else keys.push(key);
    var levels = (this.data.levels || []).map(function (lv) {
      lv.expanded = keys.indexOf(lv.level) !== -1;
      return lv;
    });
    this.setData({ expandedLevelKeys: keys, levels: levels });
  },

  onToggleChannelTip: function () {
    this.setData({ showChannelTip: !this.data.showChannelTip });
  },

  onRefreshAi: function () {
    var self = this;
    if (this.data.aiRefreshing) return;
    var seq = ++this._aiSeq;
    this.setData({ aiRefreshing: true });
    request({
      base: 'advisory',
      url: '/api/advisor/test-limit',
      method: 'GET',
      showError: false,
      timeout: 15000,
    }).then(function (data) {
      if (self._unloaded || seq !== self._aiSeq) return;
      var ai = buildAiState(data, self.data.levelName);
      ai.currentLevelName = self.data.levelName;
      self.setData({ ai: ai, aiRefreshing: false });
      wx.showToast({ title: '已刷新', icon: 'none', duration: 1200 });
    }).catch(function () {
      if (self._unloaded || seq !== self._aiSeq) return;
      self.setData({ aiRefreshing: false });
      wx.showToast({ title: '测肤用量暂时无法获取', icon: 'none' });
    });
  },

  onStartTest: function () {
    try { wx.setStorageSync('mp_home_autostart', '1'); } catch (e) {}
    wx.reLaunch({
      url: '/pages/index/index',
      fail: function () {
        wx.showToast({ title: '暂时无法进入测肤，请重试', icon: 'none' });
      },
    });
  },

  onOpenMall: function () {
    wx.navigateTo({ url: '/pages/points/points' });
  },

  navigateToSubpage: function (url) {
    var self = this;
    if (this._subNavigating) return;
    this._subNavigating = true;
    wx.navigateTo({
      url: url,
      fail: function () {
        wx.showToast({ title: '暂时无法进入，请重试', icon: 'none' });
      },
      complete: function () {
        setTimeout(function () { self._subNavigating = false; }, 300);
      },
    });
  },

  onOpenSpentForm: function () {
    this.navigateToSubpage('/pages/spent-adjustment-new/spent-adjustment-new');
  },

  onOpenSpentHistory: function () {
    this.navigateToSubpage('/pages/spent-adjustments/spent-adjustments');
  },

  onGoArchive: function () {
    var self = this;
    if (this._archiveNavigating) return;
    this._archiveNavigating = true;
    wx.switchTab({
      url: '/pages/archive/archive',
      fail: function () {
        wx.showToast({ title: '暂时无法打开护肤档案，请重试', icon: 'none' });
      },
      complete: function () {
        setTimeout(function () { self._archiveNavigating = false; }, 300);
      },
    });
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  onUnload: function () {
    this._unloaded = true;
    this._loadSeq += 1;
    this._aiSeq += 1;
  },
});
