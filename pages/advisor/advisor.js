// 专属护肤顾问：主站会话 API + 小程序轮询；AI 生成由主站调用 Skin 完成
var auth = require('../../utils/auth.js');
var request = require('../../utils/request.js').request;
var analytics = require('../../utils/analytics.js');
var upload = require('../../utils/upload.js');
var handoff = require('../../utils/handoff.js');
var util = require('../../utils/util.js');
var config = require('../../config.js');
var navMetrics = require('../../utils/nav-metrics.js');
var definePage = require('../../utils/page.js').definePage;

var MESSAGE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

var STATUS_LABELS = {
  AI_ACTIVE: 'AI 顾问在线',
  HUMAN_REQUESTED: '等待人工',
  HUMAN_ACTIVE: '人工顾问接待中',
  CLOSED: '会话已结束',
};

function statusLabelFor(status, humanServiceOpen) {
  if (status === 'HUMAN_REQUESTED') {
    return humanServiceOpen ? '已转接，等待人工' : '已记录，等待人工';
  }
  return STATUS_LABELS[status] || status;
}

var PRODUCT_PLATFORM_KEYS = ['wechat-shop', 'tmall', 'xiaohongshu', 'douyin'];

function isMiniProgramShortLink(value) {
  return typeof value === 'string' &&
    (value.indexOf('#小程序://') === 0 || value.indexOf('#微信小店://') === 0);
}

function productImageUrl(value) {
  var url = util.absUrl(value || '', 'advisory');
  return /^https?:\/\//i.test(url) ? url : '';
}

function normalizeProductCard(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var id = typeof raw.id === 'string' ? raw.id.trim() : '';
  var name = util.plainText(raw.name || '');
  var price = util.plainText(raw.price || '');
  if (!id || !name) return null;
  var image = productImageUrl(raw.image);
  var benefits = Array.isArray(raw.benefits)
    ? raw.benefits.map(function (item) { return util.plainText(item); }).filter(Boolean).slice(0, 4)
    : [];
  var keyIngredients = Array.isArray(raw.keyIngredients)
    ? raw.keyIngredients.map(function (item) { return util.plainText(item); }).filter(Boolean).slice(0, 5)
    : [];
  var purchaseLinks = Array.isArray(raw.purchaseLinks)
    ? raw.purchaseLinks.map(function (link) {
        if (!link || PRODUCT_PLATFORM_KEYS.indexOf(link.platformKey) === -1) return null;
        var url = typeof link.url === 'string' && /^https?:\/\//i.test(link.url) ? link.url : '';
        var shortLink = isMiniProgramShortLink(link.miniProgramShortLink)
          ? link.miniProgramShortLink
          : '';
        if (!url && !shortLink) return null;
        return {
          platformKey: link.platformKey,
          platform: util.plainText(link.platform || ''),
          url: url,
          miniProgramShortLink: shortLink,
        };
      }).filter(Boolean).slice(0, 4)
    : [];
  return {
    id: id,
    name: name,
    category: util.plainText(raw.category || ''),
    price: price,
    priceText: price ? (/^[¥￥]/.test(price) ? price : '¥' + price) : '',
    capacity: util.plainText(raw.capacity || ''),
    image: image,
    benefits: benefits,
    keyIngredients: keyIngredients,
    description: util.plainText(raw.description || ''),
    howToUse: util.plainText(raw.howToUse || ''),
    reason: util.plainText(raw.reason || ''),
    purchaseLinks: purchaseLinks,
  };
}

function normalizeProductCards(payload) {
  if (!payload || typeof payload !== 'object' || payload.version !== 1) return [];
  var items = Array.isArray(payload.items) ? payload.items : [];
  var seen = {};
  return items.map(normalizeProductCard).filter(function (item) {
    if (!item || seen[item.id]) return false;
    seen[item.id] = true;
    return true;
  }).slice(0, 3);
}

var SENDER_LABELS = {
  USER: '我',
  AI: '护肤顾问',
  ADMIN: '人工顾问',
  SYSTEM: '系统',
};

var MEMBERSHIP_LABELS = {
  REGULAR: '普通会员',
  SILVER: '银卡会员',
  GOLD: '金卡会员',
  DIAMOND: '钻石会员',
  ADVANCED: '金卡会员',
};

function normalizeMembershipLevel(level) {
  return level === 'ADVANCED' ? 'GOLD' : level;
}

function splitConsentParagraphs(text) {
  return String(text || '').split(/\r?\n+/).map(function (item) {
    return item.trim();
  }).filter(Boolean);
}

function countIncomingMessages(messages, previousIds) {
  return (messages || []).filter(function (message) {
    return message && message.id && !previousIds[message.id] &&
      !message.isUser && !message.failed && !message.aiFailed;
  }).length;
}

function messageSignature(list) {
  return (list || []).map(function (message) {
    return [
      message.id,
      message.senderType,
      message.content,
      message.failed ? 1 : 0,
      message.aiFailed ? 1 : 0,
      message.imageInvalid ? 1 : 0,
      message.dateLabel || '',
      message.showTime ? 1 : 0,
      (message.attachments || []).map(function (item) { return item.url; }).join(','),
      (message.productCards || []).length,
    ].join('|');
  }).join('##');
}

var POLL_MS = 6000;
var TIME_GAP_MS = 5 * 60 * 1000;
var REPORT_CONTEXT_TTL_MS = 10 * 60 * 1000;

function formatClock(iso) {
  if (!iso) return '';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  var p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return p(d.getHours()) + ':' + p(d.getMinutes());
}

function dayKey(value) {
  var d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return '';
  var p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function dayLabel(value) {
  var d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return '';
  var now = new Date();
  var key = dayKey(d);
  if (key === dayKey(now)) return '今天';
  var yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (key === dayKey(yesterday)) return '昨天';
  if (d.getFullYear() === now.getFullYear()) {
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }
  return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

function detectSystemKind(content) {
  var text = String(content || '');
  var ended = /已结束本次会话|会话已结束|人工会话已结束|人工服务已结束/.test(text);
  var resumed = /已恢复\s*AI\s*顾问/.test(text);
  if (ended && resumed) return 'combined';
  if (ended) return 'ended';
  if (resumed) return 'resumed';
  return 'other';
}

function normalizeSystemMessage(message, kind) {
  if (kind === 'ended') message.content = '人工会话已结束，可继续留言或转人工';
  else if (kind === 'resumed') message.content = '已恢复 AI 顾问';
  else if (kind === 'combined') message.content = '人工会话已结束，已恢复 AI 顾问';
  if (message.isSystem) message.copyText = '';
}

function compactSystemMessages(messages) {
  var list = [];
  (messages || []).forEach(function (message) {
    if (!message) return;
    if (!message.isSystem) {
      list.push(message);
      return;
    }
    var detected = detectSystemKind(message.content);
    var kind = detected !== 'other'
      ? detected
      : (message.systemKind === 'combined' ? 'combined' : message.systemKind || 'other');
    message.systemKind = kind;
    normalizeSystemMessage(message, kind);
    var prev = list.length ? list[list.length - 1] : null;
    if (kind === 'resumed') {
      if (prev && prev.isSystem && prev.systemKind === 'ended') {
        prev.systemKind = 'combined';
        normalizeSystemMessage(prev, 'combined');
      }
      return;
    } else if (kind === 'ended') {
      if (prev && prev.isSystem && prev.systemKind === 'ended') return;
    } else if (kind === 'combined') {
      if (prev && prev.isSystem && (prev.systemKind === 'combined' || prev.systemKind === 'resumed')) {
        return;
      }
    } else if (prev && prev.isSystem && prev.content === message.content) {
      return;
    }
    list.push(message);
  });
  return list;
}

// 折叠重复系统提示 + 日期分隔 + 5 分钟内合并时间 + 连续同发送者合并头像。
function decorateTimes(messages) {
  var display = compactSystemMessages(messages);
  var lastDay = '';
  var lastTs = 0;
  var prevVisible = null;
  var prevVisibleTs = 0;
  display.forEach(function (message) {
    var ts = message.createdAt ? new Date(message.createdAt).getTime() : 0;
    if (Number.isNaN(ts)) ts = 0;
    var key = ts ? dayKey(new Date(ts)) : '';
    if (key && key !== lastDay) {
      message.dateLabel = dayLabel(new Date(ts));
      lastDay = key;
      lastTs = 0;
    } else {
      message.dateLabel = '';
    }
    message.showTime = !message.isSystem && !!ts && (!lastTs || ts - lastTs >= TIME_GAP_MS);
    if (ts) lastTs = ts;
    if (message.isSystem) {
      message.showAvatar = false;
      prevVisible = null;
      prevVisibleTs = 0;
      return;
    }
    if (message.isUser) {
      message.showAvatar = false;
      prevVisible = message;
      prevVisibleTs = ts;
      return;
    }
    var sameSender = !!(prevVisible && !prevVisible.isUser && prevVisible.senderType === message.senderType);
    var gap = !!(prevVisibleTs && ts && ts - prevVisibleTs >= TIME_GAP_MS);
    message.showAvatar = !sameSender || gap || !!message.dateLabel;
    prevVisible = message;
    prevVisibleTs = ts;
  });
  return display;
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    headerHeight: 64,
    headerTitle: '护肤顾问',
    loading: true,
    error: '',
    notLoggedIn: false,
    membershipDenied: false,
    membershipLevel: '',
    membershipLabel: '',
    status: 'AI_ACTIVE',
    statusLabel: 'AI 顾问在线',
    queuePosition: null,
    messages: [],
    copiedMessageId: '',
    showWelcome: false,
    input: '',
    sending: false,
    sendingImage: false,
    pendingImage: null,
    imageQuota: null,
    handoffLoading: false,
    canHandoff: false,
    humanAdvisor: false,
    humanServiceOpen: true,
    humanServiceLabel: '工作日 10:30–18:00',
    handoffButtonLabel: '转人工',
    scrollIntoView: '',
    hasReportContext: false,
    legalConsentRequired: false,
    legalConsentLoading: false,
    consentRequired: false,
    consentFullscreen: false,
    legalFullscreen: false,
    consentNotice: '',
    consentParagraphs: [],
    consentVersion: '',
    consentNoticeHash: '',
    consentLoading: false,
    hasMoreHistory: false,
    loadingEarlier: false,
    showProductSheet: false,
    detailProduct: null,
    showJumpLatest: false,
    jumpLatestCount: 0,
    offline: false,
  },

  onLoad: function (options) {
    var self = this;
    this.setData({ headerHeight: navMetrics.getNavMetrics().headerHeight });
    this._reportSessionId = (options && options.reportSessionId) || '';
    this._pollTimer = null;
    this._polling = false;
    this._pollDelay = POLL_MS;
    this._fetchSeq = 0;
    this._fetching = false;
    this._sending = false;
    this._sendSeq = 0;
    this._pendingHandoffAt = 0;
    this._failedPayloads = {};
    this._openedTracked = false;
    this._nextCursor = '';
    this._loadedEarlier = false;
    this._reachedStart = false;
    this._unloaded = false;
    this._chatAtBottom = true;
    this._chatViewHeight = 0;
    this._pendingImageSeq = 0;
    this._imageScrollTimer = null;
    this._measureTimer = null;
    this._copyResetTimer = null;
    this._messagesSig = null;
    this._imageRefreshAt = 0;
    this._renewingAttachments = {};
    this._sessionEpoch = auth.getSessionEpoch ? auth.getSessionEpoch() : null;
    this._advisorNavTitle = '';
    var currentUser = auth.getUser ? auth.getUser() : null;
    this._userId = currentUser && currentUser.id ? String(currentUser.id) : '';
    this._onWindowResize = function () {
      self.measureChatView();
    };
    if (wx.onWindowResize) wx.onWindowResize(this._onWindowResize);
    this._onNetworkStatusChange = function (res) {
      if (self._unloaded) return;
      self.setData({ offline: !(res && res.isConnected) }, function () {
        self.scheduleMeasureChatView();
      });
    };
    if (wx.onNetworkStatusChange) wx.onNetworkStatusChange(this._onNetworkStatusChange);
    if (wx.getNetworkType) {
      wx.getNetworkType({
        success: function (res) {
          if (self._unloaded) return;
          self.setData({ offline: res && res.networkType === 'none' }, function () {
            self.scheduleMeasureChatView();
          });
        },
      });
    }
    this.setData({ hasReportContext: !!this._reportSessionId });
  },

  onReady: function () {
    this.measureChatView();
  },

  // 缓存聊天区域高度，用于判断用户是否停留在底部
  measureChatView: function () {
    var self = this;
    wx.createSelectorQuery()
      .select('.chat-scroll')
      .boundingClientRect(function (rect) {
        if (rect && rect.height) self._chatViewHeight = rect.height;
      })
      .exec();
  },

  scheduleMeasureChatView: function () {
    var self = this;
    if (this._measureTimer) clearTimeout(this._measureTimer);
    this._measureTimer = setTimeout(function () {
      self._measureTimer = null;
      self.measureChatView();
    }, 60);
  },

  // 用户翻看历史时不要被新消息强制拉到底部。
  // detail 不含 scrollHeight 的极老基础库保持 _chatAtBottom=true（回退为始终自动滚底）。
  onChatScroll: function (event) {
    var detail = (event && event.detail) || {};
    var scrollHeight = Number(detail.scrollHeight) || 0;
    var scrollTop = Number(detail.scrollTop) || 0;
    var viewHeight = this._chatViewHeight || 0;
    if (!scrollHeight || !viewHeight) return;
    var atBottom = scrollHeight - scrollTop - viewHeight < 80;
    if (atBottom === this._chatAtBottom) return;
    this._chatAtBottom = atBottom;
    this.setData({
      showJumpLatest: !atBottom,
      jumpLatestCount: atBottom ? 0 : this.data.jumpLatestCount,
    });
  },

  onChatScrollToLower: function () {
    if (this._chatAtBottom) return;
    this._chatAtBottom = true;
    this.setData({ showJumpLatest: false, jumpLatestCount: 0 });
  },

  onJumpToLatest: function () {
    this.scrollToBottom();
  },

  // 账号切换/重新登录时清空上一账号的会话、档案、草稿和失败消息，避免串号。
  // 游客登录时保留路由带入的 reportSessionId，避免丢掉“从本次报告进入顾问”的上下文。
  resetForAccountSwitch: function (options) {
    options = options || {};
    this.invalidateFetches();
    this._sending = false;
    this._sendSeq += 1;
    this._pendingHandoffAt = 0;
    this._failedPayloads = {};
    this._openedTracked = false;
    this._pendingImageSeq += 1;
    this._nextCursor = '';
    this._loadedEarlier = false;
    this._reachedStart = false;
    this._chatAtBottom = true;
    this._chatViewHeight = 0;
    this._pollDelay = POLL_MS;
    if (!options.preserveReportContext) this._reportSessionId = '';
    if (this._imageScrollTimer) {
      clearTimeout(this._imageScrollTimer);
      this._imageScrollTimer = null;
    }
    if (this._measureTimer) {
      clearTimeout(this._measureTimer);
      this._measureTimer = null;
    }
    this._imageRefreshAt = 0;
    this._messagesSig = null;
    if (this._copyResetTimer) {
      clearTimeout(this._copyResetTimer);
      this._copyResetTimer = null;
    }
    this.setData({
      loading: true,
      error: '',
      copiedMessageId: '',
      notLoggedIn: false,
      membershipDenied: false,
      membershipLevel: '',
      membershipLabel: '',
      status: 'AI_ACTIVE',
      statusLabel: 'AI 顾问在线',
      queuePosition: null,
      messages: [],
      showWelcome: false,
      input: '',
      sending: false,
      sendingImage: false,
      pendingImage: null,
      imageQuota: null,
      handoffLoading: false,
      canHandoff: false,
      humanAdvisor: false,
      humanServiceOpen: true,
      humanServiceLabel: '工作日 10:30–18:00',
      handoffButtonLabel: '转人工',
      scrollIntoView: '',
      hasReportContext: !!this._reportSessionId,
      legalConsentRequired: false,
      legalConsentLoading: false,
      consentRequired: false,
      consentFullscreen: false,
      legalFullscreen: false,
      consentNotice: '',
      consentVersion: '',
      consentNoticeHash: '',
      consentLoading: false,
      hasMoreHistory: false,
      loadingEarlier: false,
      showProductSheet: false,
      detailProduct: null,
      showJumpLatest: false,
      jumpLatestCount: 0,
    });
    this.syncConsentChrome();
  },

  // 同一账号重新登录时只清理在途请求的 loading 状态，保留消息和草稿。
  resetTransientLoadingState: function () {
    this._sending = false;
    this._sendSeq += 1;
    this._pendingHandoffAt = 0;
    this.setData({
      sending: false,
      sendingImage: false,
      handoffLoading: false,
      consentLoading: false,
      legalConsentLoading: false,
      loadingEarlier: false,
      // 新会话已登录，清掉上一会话遗留的加载/登录态，后续 fetchChat 会重新置位。
      loading: false,
      notLoggedIn: false,
      error: '',
    });
  },

  // 退出登录/401：清理头部敏感信息、在途请求与待发图片；消息可按场景选择是否保留。
  clearSignedOutState: function (options) {
    options = options || {};
    this.stopPolling();
    this.invalidateFetches();
    this._sending = false;
    this._sendSeq += 1;
    this._pendingHandoffAt = 0;
    if (!options.preserveFailedPayloads) this._failedPayloads = {};
    this._pendingImageSeq += 1;
    this._openedTracked = false;
    if (this._imageScrollTimer) {
      clearTimeout(this._imageScrollTimer);
      this._imageScrollTimer = null;
    }
    if (this._measureTimer) {
      clearTimeout(this._measureTimer);
      this._measureTimer = null;
    }
    this._imageRefreshAt = 0;
    if (options.clearIdentity) this._userId = '';
    if (options.syncEpoch) {
      this._sessionEpoch = auth.getSessionEpoch ? auth.getSessionEpoch() : this._sessionEpoch;
    }
    if (options.clearReportContext) this._reportSessionId = '';

    this._messagesSig = null;
    if (this._copyResetTimer) {
      clearTimeout(this._copyResetTimer);
      this._copyResetTimer = null;
    }
    var data = {
      notLoggedIn: true,
      loading: false,
      error: '',
      copiedMessageId: '',
      membershipDenied: false,
      membershipLevel: '',
      membershipLabel: '',
      status: 'AI_ACTIVE',
      statusLabel: 'AI 顾问在线',
      queuePosition: null,
      handoffLoading: false,
      canHandoff: false,
      humanAdvisor: false,
      humanServiceOpen: true,
      humanServiceLabel: '工作日 10:30–18:00',
      handoffButtonLabel: '转人工',
      consentRequired: false,
      consentFullscreen: false,
      consentLoading: false,
      consentNotice: '',
      consentParagraphs: [],
      consentVersion: '',
      consentNoticeHash: '',
      legalConsentRequired: false,
      legalFullscreen: false,
      legalConsentLoading: false,
      showProductSheet: false,
      detailProduct: null,
      loadingEarlier: false,
      showJumpLatest: false,
      jumpLatestCount: 0,
      pendingImage: null,
      sending: false,
      sendingImage: false,
      imageQuota: null,
      showWelcome: false,
      // 未登录时头部不展示会员/报告信息，登录后由 fetchChat 重新计算。
      hasReportContext: false,
    };
    if (options.clearMessages) {
      data.messages = [];
      data.input = '';
    }
    this.setData(data);
    this.syncConsentChrome();
  },

  // tabBar 不能带 query：从报告页进入顾问时通过本地暂存交接报告上下文。
  consumePendingReportContext: function () {
    var pending = null;
    try {
      pending = wx.getStorageSync(config.STORAGE_KEYS.ADVISOR_REPORT_CONTEXT);
    } catch (e) {
      return;
    }
    if (!pending || !pending.sessionId) return;
    try { wx.removeStorageSync(config.STORAGE_KEYS.ADVISOR_REPORT_CONTEXT); } catch (e) {}
    if (!pending.at || Date.now() - pending.at > REPORT_CONTEXT_TTL_MS) return;
    var currentUser = auth.getUser ? auth.getUser() : null;
    var currentUserId = currentUser && currentUser.id ? String(currentUser.id) : '';
    // 必须已登录且上下文归属当前用户，避免共享设备上把上一用户报告带入新用户会话
    if (!currentUserId || !pending.owner || String(pending.owner) !== currentUserId) return;
    this._reportSessionId = String(pending.sessionId);
    this.setData({ hasReportContext: true });
  },

  hideTabBar: function () {
    if (wx.hideTabBar) wx.hideTabBar({ animation: false, fail: function () {} });
  },

  showTabBar: function () {
    if (wx.showTabBar) wx.showTabBar({ animation: false, fail: function () {} });
  },

  // 全屏确认页（AI 处理说明 / 服务条款确认）：隐藏原生 tabBar、切换导航标题；退出全屏后恢复
  syncConsentChrome: function () {
    if (this._unloaded) return;
    var aiActive = !!(this.data.consentRequired && !this.data.loading && !this.data.notLoggedIn &&
      !this.data.membershipDenied && !this.data.legalConsentRequired && !this.data.error);
    var legalActive = !!(this.data.legalConsentRequired && !this.data.loading && !this.data.notLoggedIn &&
      !this.data.membershipDenied && !this.data.error);
    var updates = {};
    if (this.data.consentFullscreen !== aiActive) updates.consentFullscreen = aiActive;
    if (this.data.legalFullscreen !== legalActive) updates.legalFullscreen = legalActive;
    if (Object.keys(updates).length) this.setData(updates);
    var title = aiActive ? '开始前请确认' : legalActive ? '使用前请确认' : '护肤顾问';
    if (title !== this._advisorNavTitle || this.data.headerTitle !== title) {
      this._advisorNavTitle = title;
      this.setData({ headerTitle: title });
    }
    var hide = aiActive || legalActive || !!this.data.showProductSheet;
    if (hide) this.hideTabBar();
    else this.showTabBar();
  },

  onShow: function () {
    this.consumePendingReportContext();
    this.syncConsentChrome();
    if (!auth.isLoggedIn()) {
      var hadUser = !!this._userId;
      this.clearSignedOutState({
        clearMessages: true,
        clearReportContext: hadUser,
        clearIdentity: true,
        syncEpoch: true,
      });
      return;
    }
    var currentEpoch = auth.getSessionEpoch ? auth.getSessionEpoch() : null;
    var currentUser = auth.getUser ? auth.getUser() : null;
    var currentUserId = currentUser && currentUser.id ? String(currentUser.id) : '';
    // 只有账号真的变了才清空会话；同一账号重新登录保留聊天与报告上下文。
    if (currentUserId !== this._userId) {
      var previousUserId = this._userId;
      this._sessionEpoch = currentEpoch;
      this._userId = currentUserId;
      this.resetForAccountSwitch({ preserveReportContext: !previousUserId });
      if (!this._openedTracked) {
        this._openedTracked = true;
        analytics.track('advisor_open', { withReport: !!this._reportSessionId }, this._reportSessionId);
      }
      this.fetchChat();
      this.startPolling();
      return;
    }
    if (currentEpoch !== this._sessionEpoch) {
      this._sessionEpoch = currentEpoch;
      // 旧会话在途请求会被 epoch guard 丢弃，这里同步清掉对应 loading，避免按钮卡死。
      this.resetTransientLoadingState();
    }
    if (this.data.messages.length) {
      // 跨午夜后重新计算“今天/昨天”等日期分隔。
      this.setData({ messages: decorateTimes(this.data.messages) });
    }
    if (!this._openedTracked) {
      this._openedTracked = true;
      analytics.track('advisor_open', { withReport: !!this._reportSessionId }, this._reportSessionId);
    }
    // 返回已有会话时静默刷新，避免每次切回页面都闪一次骨架屏。
    // AI 生成中的页面返回：避免并发 GET 覆盖乐观消息，等发送结束后由轮询接管。
    if (!this._sending && !this.data.loadingEarlier) {
      this.fetchChat({ silent: this.data.messages.length > 0 });
    }
    this.startPolling();
  },

  onHide: function () {
    this.stopPolling();
    this.showTabBar();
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

  onUnload: function () {
    this._unloaded = true;
    this._fetching = false;
    this.showTabBar();
    if (this._imageScrollTimer) {
      clearTimeout(this._imageScrollTimer);
      this._imageScrollTimer = null;
    }
    if (this._measureTimer) {
      clearTimeout(this._measureTimer);
      this._measureTimer = null;
    }
    if (this._copyResetTimer) {
      clearTimeout(this._copyResetTimer);
      this._copyResetTimer = null;
    }
    if (wx.offWindowResize && this._onWindowResize) {
      wx.offWindowResize(this._onWindowResize);
    }
    if (wx.offNetworkStatusChange && this._onNetworkStatusChange) {
      wx.offNetworkStatusChange(this._onNetworkStatusChange);
    }
    this.stopPolling();
  },

  onPullDownRefresh: function () {
    var self = this;
    if (this._sending || this.data.handoffLoading || this.data.loadingEarlier) {
      wx.stopPullDownRefresh();
      return;
    }
    self.fetchChat({ silent: true }).then(function () {
      wx.stopPullDownRefresh();
      if (!self._polling && !self.data.error && !self.data.notLoggedIn &&
          !self.data.membershipDenied && !self.data.legalConsentRequired) {
        self.startPolling();
      }
    });
  },

  // 轮询改为“上一次结束后再排下一次”：避免慢请求叠加；429/5xx 自动退避。
  startPolling: function () {
    // 已在轮询时保留退避值，避免每次 onShow 把 429/弱网退避重置成 6s。
    if (!this._polling) this._pollDelay = POLL_MS;
    this._polling = true;
    this.schedulePoll();
  },

  stopPolling: function () {
    this._polling = false;
    this.clearPollTimer();
  },

  clearPollTimer: function () {
    if (this._pollTimer) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
    }
  },

  // 人工接待无需 6s 高频轮询；AI 模式保持较低延迟
  currentPollDelay: function () {
    if (this.data.status === 'HUMAN_REQUESTED' || this.data.status === 'HUMAN_ACTIVE') {
      // 人工接待基础 15s；429/5xx 退避时仍要生效，避免后端故障时每 15s 重试。
      return Math.max(15000, this._pollDelay || 15000);
    }
    return this._pollDelay || POLL_MS;
  },

  schedulePoll: function () {
    var self = this;
    self.clearPollTimer();
    if (!self._polling) return;
    self._pollTimer = setTimeout(function () {
      self._pollTimer = null;
      if (!self._polling) return;
      if (self._sending || self._fetching || self.data.loadingEarlier) {
        self.schedulePoll();
        return;
      }
      self.fetchChat({ silent: true }).then(function () {
        self.schedulePoll();
      });
    }, self.currentPollDelay());
  },

  // 使在途 GET 失效：发送/转人工/同意成功后的新状态优先于旧轮询响应
  invalidateFetches: function () {
    this._fetchSeq += 1;
    this._fetching = false;
  },

  fetchChat: function (options) {
    options = options || {};
    var self = this;
    if (!options.silent) self.setData({ loading: true, error: '' });
    var seq = ++this._fetchSeq;
    var requestEpoch = auth.getSessionEpoch ? auth.getSessionEpoch() : null;
    this._fetching = true;
    return request({
      base: 'official',
      url: '/api/advisor/chat',
      method: 'GET',
      showError: false,
      timeout: 30000,
    }).then(function (res) {
      if (seq !== self._fetchSeq) return;
      if (self._unloaded) return;
      if (auth.getSessionEpoch && auth.getSessionEpoch() !== requestEpoch) return;
      var data = (res && res.data) || {};
      var previousLastId = self.data.messages.length
        ? self.data.messages[self.data.messages.length - 1].id
        : '';
      self._pollDelay = POLL_MS;
      self.applyChat(data);
      self.setData({ notLoggedIn: false, membershipDenied: false, error: '', loading: false }, function () {
        self.syncConsentChrome();
      });
      var nextMessages = (data.messages || []);
      var nextLastId = nextMessages.length ? nextMessages[nextMessages.length - 1].id : '';
      if (self._chatAtBottom && (!previousLastId || (nextLastId && nextLastId !== previousLastId))) {
        self.scrollToBottom();
      }
    }).catch(function (err) {
      if (seq !== self._fetchSeq) return;
      if (self._unloaded) return;
      if (auth.getSessionEpoch && auth.getSessionEpoch() !== requestEpoch) return;
      if (err && err.statusCode === 429) {
        self._pollDelay = Math.min(60000, (self._pollDelay || POLL_MS) * 2);
      } else if (options.silent && !(err && err.statusCode)) {
        // 静默轮询的临时网络错误：温和退避，避免弱网下持续叠加请求
        self._pollDelay = Math.min(30000, (self._pollDelay || POLL_MS) + POLL_MS);
      } else if (options.silent && err && err.statusCode >= 500) {
        // 上游 5xx 同样退避，避免后端故障时每 6s 持续打满
        self._pollDelay = Math.min(60000, (self._pollDelay || POLL_MS) * 2);
      }
      self.handleError(err, options);
    }).then(function () {
      if (seq === self._fetchSeq) self._fetching = false;
      if (options.done) options.done();
    });
  },

  applyChat: function (data) {
    var status = (data.conversation && data.conversation.status) || 'AI_ACTIVE';
    var consent = data.consent || {};
    var history = data.history || {};
    var isAiMode = status === 'AI_ACTIVE' || status === 'CLOSED';
    var level = normalizeMembershipLevel((data.access && data.access.membershipLevel) || '');
    var humanAdvisor = !!(data.access && data.access.humanAdvisor);
    var humanService = (data.access && data.access.humanService) || null;
    var humanServiceOpen = humanService ? !!humanService.open : true;
    var humanServiceLabel =
      (humanService && humanService.label) || this.data.humanServiceLabel || '工作日 10:30–18:00';
    // 服务端确认已回到 AI/关闭状态时，清掉本地的转人工保护窗口。
    if (status === 'AI_ACTIVE' || status === 'CLOSED') {
      this._pendingHandoffAt = 0;
    }

    if (!this._loadedEarlier) {
      this._nextCursor = history.nextCursor || '';
      this._reachedStart = !history.hasMore;
    }
    var previousIds = {};
    this.data.messages.forEach(function (message) {
      if (message.id) previousIds[message.id] = true;
    });
    var serverMessages = (data.messages || []).map(this.mapMessage.bind(this));
    var self = this;
    var mergedMessages = this.mergeMessages(serverMessages);
    var incomingCount = countIncomingMessages(mergedMessages, previousIds);
    var nextSig = messageSignature(mergedMessages);
    var messagesChanged = nextSig !== this._messagesSig;
    if (messagesChanged) this._messagesSig = nextSig;

    this.setData({
      ...(messagesChanged
        ? { messages: mergedMessages, showWelcome: mergedMessages.length === 0 }
        : {}),
      status: status,
      statusLabel: statusLabelFor(status, humanServiceOpen),
      queuePosition:
        status === 'HUMAN_REQUESTED' &&
        data.conversation &&
        Number(data.conversation.queuePosition) > 0
          ? Number(data.conversation.queuePosition)
          : null,
      canHandoff: isAiMode && humanAdvisor,
      humanAdvisor: humanAdvisor,
      humanServiceOpen: humanServiceOpen,
      humanServiceLabel: humanServiceLabel,
      handoffButtonLabel: humanServiceOpen ? '转人工' : '留言人工',
      membershipLevel: level,
      membershipLabel: MEMBERSHIP_LABELS[level] || level,
      imageQuota: data.imageQuota || this.data.imageQuota,
      // URL 带入或会话已关联报告时展示，避免 AI 使用了报告但界面无提示。
      hasReportContext: !!this._reportSessionId ||
        !!(data.conversation && data.conversation.latestReportId),
      hasMoreHistory: this._reachedStart
        ? false
        : (this._loadedEarlier ? this.data.hasMoreHistory : !!history.hasMore),
      jumpLatestCount: this._chatAtBottom
        ? 0
        : (incomingCount > 0 ? this.data.jumpLatestCount + incomingCount : this.data.jumpLatestCount),
      legalConsentRequired: false,
      // 人工接待不经过 AI，不要求 AI 处理同意，也不禁用输入框
      consentRequired: !!consent.required && isAiMode,
      ...(consent.required && isAiMode
        ? { showProductSheet: false, detailProduct: null }
        : {}),
      consentNotice: consent.notice || '',
      consentParagraphs: splitConsentParagraphs(consent.notice || ''),
      consentVersion: consent.version || this.data.consentVersion || '',
      consentNoticeHash: consent.noticeHash || this.data.consentNoticeHash || '',
    }, function () {
      // 同意卡/档案展开会改变聊天区高度，每次都要重新测量
      self.measureChatView();
      self.syncConsentChrome();
      // 全屏同意页期间无需继续轮询会话，同意后再恢复
      if (self.data.consentRequired) self.stopPolling();
    });
  },

  // 合并消息：已加载的更早历史 + 服务端最新页 + 本地待重试消息（按 id/clientMessageId 去重）
  mergeMessages: function (serverMessages) {
    var failedPayloads = this._failedPayloads || {};
    var serverMessageIds = {};
    var serverClientIds = {};
    serverMessages.forEach(function (msg, index) {
      if (msg.id) serverMessageIds[msg.id] = true;
      if (!msg.clientMessageId) return;
      serverClientIds[msg.clientMessageId] = true;
      if (!failedPayloads[msg.clientMessageId]) return;
      // 服务端已出现后续 AI/人工回复：说明发送实际成功（客户端可能曾超时），清掉失败重试标记
      var replied = false;
      for (var i = index + 1; i < serverMessages.length; i += 1) {
        var sender = serverMessages[i].senderType;
        if (sender === 'AI' || sender === 'ADMIN') {
          replied = true;
          break;
        }
      }
      if (replied) {
        delete failedPayloads[msg.clientMessageId];
      } else if (failedPayloads[msg.clientMessageId]) {
        // 已确认服务端返回 AI 失败：立即展示重试；
        // 客户端超时等未知结果：先观察 90s（服务端可能仍在生成），避免重复触发 AI
        var meta = failedPayloads[msg.clientMessageId];
        var ageMs = msg.createdAt ? Date.now() - new Date(msg.createdAt).getTime() : 0;
        var recentlySent = ageMs > 0 && ageMs < 90000;
        if (meta.persisted === true || !recentlySent) {
          msg.aiFailed = true;
        }
      }
    });
    var firstCreatedAt = serverMessages.length ? serverMessages[0].createdAt : '';
    var existing = this.data.messages || [];
    var older = existing.filter(function (msg) {
      return msg.createdAt && !msg.failed && !msg.aiFailed &&
        !serverMessageIds[msg.id] &&
        !(msg.clientMessageId && serverClientIds[msg.clientMessageId]) &&
        (!firstCreatedAt || msg.createdAt < firstCreatedAt);
    });
    // 发送中的乐观消息（local_ 前缀）可能尚未落库：不能被在途轮询响应吞掉。
    var localPending = existing.filter(function (msg) {
      return msg.id.indexOf('local_') === 0 && !msg.failed && !msg.aiFailed &&
        !serverMessageIds[msg.id] &&
        !(msg.clientMessageId && serverClientIds[msg.clientMessageId]);
    });
    var pendingFailed = existing.filter(function (msg) {
      return (msg.failed || msg.aiFailed) && msg.clientMessageId &&
        !serverClientIds[msg.clientMessageId] && !serverMessageIds[msg.id];
    });
    var merged = older.concat(serverMessages, localPending, pendingFailed).sort(function (a, b) {
      var at = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      var bt = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      if (Number.isNaN(at)) at = 0;
      if (Number.isNaN(bt)) bt = 0;
      return at - bt;
    });
    return decorateTimes(merged);
  },

  mapMessage: function (message) {
    var attachments = (message.attachments || []).map(function (attachment) {
      var url = attachment && attachment.url ? String(attachment.url) : '';
      if (url && url.charAt(0) === '/') url = config.OFFICIAL_BASE_URL + url;
      return {
        id: attachment && attachment.id ? String(attachment.id) : '',
        type: 'image',
        url: url,
        width: Number(attachment && attachment.width) || 0,
        height: Number(attachment && attachment.height) || 0,
      };
    }).filter(function (attachment) {
      return !!attachment.url;
    });
    var content = message.content || '';
    var isImage = attachments.length > 0;
    var productCards =
      message.senderType === 'AI' || message.senderType === 'ADMIN'
        ? normalizeProductCards(message.productCards)
        : [];
    return {
      id: message.id,
      senderType: message.senderType,
      clientMessageId: message.clientMessageId || '',
      senderLabel: SENDER_LABELS[message.senderType] || message.senderType,
      content: content,
      copyText: message.senderType !== 'USER' && message.senderType !== 'SYSTEM' &&
        content && content !== '[图片]' ? content : '',
      attachments: attachments,
      productCards: productCards,
      hasProducts: productCards.length > 0,
      isImage: isImage,
      showText: !isImage || (!!content && content !== '[图片]'),
      createdAt: message.createdAt || '',
      timeLabel: formatClock(message.createdAt),
      systemKind: message.senderType === 'SYSTEM' ? detectSystemKind(content) : '',
      isUser: message.senderType === 'USER',
      isSystem: message.senderType === 'SYSTEM',
      failed: false,
      aiFailed: false,
    };
  },

  handleError: function (err, options) {
    options = options || {};
    var rawErr = err && err.data && err.data.error;
    var code = typeof rawErr === 'object' && rawErr
      ? rawErr.code
      : (typeof rawErr === 'string' ? rawErr : (err && err.data && err.data.code)) || '';
    if (String(code).toLowerCase() === 'consent_required') code = 'CONSENT_REQUIRED';
    if (err && err.statusCode === 401) {
      // 保留消息与失败 payload（同一账号重新登录后可继续），但清掉头部权益/报告、待发图片与 loading。
      this.clearSignedOutState({ syncEpoch: true, preserveFailedPayloads: true });
      return;
    }
    if (err && err.statusCode === 403 && code === 'ADVISOR_MEMBERSHIP_REQUIRED') {
      this.stopPolling();
      var level = normalizeMembershipLevel((err.data && err.data.data && err.data.data.membershipLevel) || '');
      this.setData({
        membershipDenied: true,
        loading: false,
        error: '',
        membershipLevel: level,
        membershipLabel: MEMBERSHIP_LABELS[level] || level,
        showProductSheet: false,
        detailProduct: null,
      });
      this.syncConsentChrome();
      return;
    }
    if (err && err.statusCode === 403 && code === 'CONSENT_REQUIRED') {
      this.stopPolling();
      this.setData({
        legalConsentRequired: true,
        loading: false,
        error: '',
        showProductSheet: false,
        detailProduct: null,
      });
      this.syncConsentChrome();
      return;
    }
    if (err && err.statusCode === 403 && code === 'ADVISOR_HUMAN_MEMBER_REQUIRED') {
      this.setData({ handoffLoading: false, canHandoff: false });
      wx.showToast({
        title: (err && err.message) || '人工顾问仅钻石卡会员可用',
        icon: 'none',
      });
      return;
    }
    if (err && err.statusCode === 403 && code === 'ADVISOR_AI_CONSENT_REQUIRED') {
      var consentError = (err.data && err.data.error) || {};
      var currentStatus = this.data.status;
      this.setData({
        consentRequired: currentStatus === 'AI_ACTIVE' || currentStatus === 'CLOSED',
        consentNotice: consentError.notice || '',
        consentParagraphs: splitConsentParagraphs(consentError.notice || ''),
        consentVersion: consentError.version || this.data.consentVersion || '',
        consentNoticeHash: consentError.noticeHash || this.data.consentNoticeHash || '',
        loading: false,
        error: '',
      });
      this.syncConsentChrome();
      return;
    }
    if (!options.silent) {
      if (this.data.messages && this.data.messages.length > 0) {
        // 会话第二条消息转人工/发图/加载更早历史等失败只提示不清空接管会话页面替换成“加载失败”。
        this.setData({ loading: false, error: '' });
        wx.showToast({
          title: (err && err.message) || '加载失败，请稍后重试',
          icon: 'none',
          duration: 2500,
        });
      } else {
        this.setData({ loading: false, error: (err && err.message) || '加载失败，请稍后重试' });
      }
      this.syncConsentChrome();
    }
  },

  onLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  onRetryLoad: function () {
    var self = this;
    this.fetchChat().then(function () {
      if (!self.data.error && !self.data.notLoggedIn && !self.data.membershipDenied &&
          !self.data.legalConsentRequired) {
        self.startPolling();
      }
    });
  },

  onGoProfile: function () {
    wx.switchTab({ url: '/pages/profile/profile' });
  },

  onOpenPrivacy: function () {
    wx.navigateTo({ url: '/pages/legal/legal?type=privacy' });
  },

  onOpenTerms: function () {
    wx.navigateTo({ url: '/pages/legal/legal?type=terms' });
  },

  onAgreeLegalConsent: function () {
    var self = this;
    if (this.data.legalConsentLoading) return;
    function submit() {
      var requestEpoch = auth.getSessionEpoch ? auth.getSessionEpoch() : null;
      self.setData({ legalConsentLoading: true });
      request({
        base: 'official',
        url: '/api/oauth/consent',
        method: 'POST',
        data: { privacy: true, terms: true, marketing: false },
        showError: false,
        timeout: 30000,
      }).then(function () {
        if (self._unloaded) return;
        if (auth.getSessionEpoch && auth.getSessionEpoch() !== requestEpoch) return;
        self.invalidateFetches();
        // 注意：此处只完成主站 PRIVACY/TERMS 法律同意（主站已同步子站 privacy/terms）。
        // 不在顾问页自动写全量本地同意并授予 face/health/ai，避免绕过首页对面部照片/健康信息的单独同意；
        // 若本地无完整同意记录，后续测肤流程会由 ensureConsent 引导到首页同意弹层重新确认。
        // 先落状态再刷新，避免刷新失败时同意卡一直停在“提交中”并无法再次提交。
        self.setData({ legalConsentRequired: false, legalConsentLoading: false, error: '' }, function () {
          self.syncConsentChrome();
          self.scrollToBottom();
        });
        analytics.track('advisor_legal_consent', {}, self._reportSessionId);
        wx.showToast({ title: '已同意，可以开始咨询', icon: 'none' });
        self.fetchChat({ silent: true });
        self.startPolling();
      }).catch(function (err) {
        if (self._unloaded) return;
        if (auth.getSessionEpoch && auth.getSessionEpoch() !== requestEpoch) return;
        self.setData({ legalConsentLoading: false });
        if (err && (err.statusCode === 401 || err.statusCode === 403)) {
          self.handleError(err, {});
          // 403 无业务 code（如 insufficient_scope）时错误卡被同意卡遮挡，补 toast 反馈
          if (self.data.legalConsentRequired) {
            wx.showToast({ title: (err && err.message) || '操作失败，请重试', icon: 'none' });
          }
        } else {
          wx.showToast({ title: (err && err.message) || '操作失败，请重试', icon: 'none' });
        }
      });
    }
    if (!wx.requirePrivacyAuthorize) {
      submit();
      return;
    }
    wx.requirePrivacyAuthorize({
      success: submit,
      fail: function () {
        wx.showToast({ title: '需同意隐私政策后才能继续', icon: 'none' });
      },
    });
  },


  onCopyMessage: function (event) {
    var self = this;
    var id = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.id
      : '';
    if (!id) return;
    var message = (this.data.messages || []).find(function (item) {
      return item.id === id;
    });
    var text = message && message.copyText;
    if (!text) return;
    wx.setClipboardData({
      data: text,
      success: function () {
        if (self._unloaded) return;
        self.setData({ copiedMessageId: id });
        wx.showToast({ title: '已复制', icon: 'none', duration: 1400 });
        if (self._copyResetTimer) clearTimeout(self._copyResetTimer);
        self._copyResetTimer = setTimeout(function () {
          self._copyResetTimer = null;
          if (!self._unloaded) self.setData({ copiedMessageId: '' });
        }, 1600);
      },
      fail: function () {
        wx.showToast({ title: '复制失败，请重试', icon: 'none' });
      },
    });
  },

  onConsentDecline: function () {
    this.showTabBar();
    this._advisorNavTitle = '护肤顾问';
    this.setData({ headerTitle: '护肤顾问' });
    wx.switchTab({ url: '/pages/index/index' });
  },

  onSuggestionTap: function (event) {
    if (this._sending || this.data.sending) return;
    if (this.data.consentRequired || this.data.legalConsentRequired) return;
    var text = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.text
      : '';
    if (!text) return;
    var self = this;
    this.setData({ input: text }, function () {
      self.onSend();
    });
  },

  onInput: function (event) {
    this.setData({ input: event.detail.value });
    this.scheduleMeasureChatView();
  },

  onInputLineChange: function () {
    this.scheduleMeasureChatView();
  },

  onChooseImage: function () {
    var self = this;
    if (this.data.sending || this.data.consentRequired || this.data.legalConsentRequired) return;
    if (this.data.pendingImage && this.data.pendingImage.uploading) return;

    function onChooseFail(err) {
      var errMsg = (err && err.errMsg) || '';
      if (errMsg.indexOf('cancel') !== -1) return;
      if ((err && err.errno === 112) || errMsg.indexOf('privacy agreement') !== -1) {
        wx.showModal({
          title: '无法选择图片',
          content: '小程序隐私保护指引尚未声明相册/相机权限。请先在微信公众平台「设置 → 服务内容声明 → 用户隐私保护指引」中补充「选中的照片或视频信息」后重试。',
          showCancel: false,
          confirmText: '知道了',
        });
        return;
      }
      wx.showToast({ title: '选择图片失败，请重试', icon: 'none' });
    }

    function choose() {
      if (wx.chooseMedia) {
        wx.chooseMedia({
          count: 1,
          mediaType: ['image'],
          sourceType: ['album', 'camera'],
          sizeType: ['compressed'],
          success: function (res) {
            var file = res.tempFiles && res.tempFiles[0];
            if (!file || !file.tempFilePath) return;
            self.prepareImage(file.tempFilePath, file.size, file.width, file.height);
          },
          fail: onChooseFail,
        });
        return;
      }
      if (wx.chooseImage) {
        wx.chooseImage({
          count: 1,
          sourceType: ['album', 'camera'],
          sizeType: ['compressed'],
          success: function (res) {
            var file = res.tempFiles && res.tempFiles[0];
            var path = typeof file === 'string' ? file : (file && file.path);
            if (!path) return;
            self.prepareImage(path, (file && file.size) || 0, 0, 0);
          },
          fail: onChooseFail,
        });
        return;
      }
      wx.showToast({ title: '当前环境不支持选择图片', icon: 'none' });
    }

    if (wx.requirePrivacyAuthorize) {
      wx.requirePrivacyAuthorize({
        success: choose,
        fail: function () {
          wx.showToast({ title: '需同意隐私政策后才能选择图片', icon: 'none' });
        },
      });
      return;
    }
    choose();
  },

  prepareImage: function (localPath, size, width, height) {
    var self = this;
    if (!localPath) return;
    if (Number(size) > MESSAGE_IMAGE_MAX_BYTES) {
      wx.showToast({ title: '图片不能超过 5MB', icon: 'none' });
      return;
    }
    if (!wx.compressImage) {
      this.checkAndStartImageUpload(localPath, width, height);
      return;
    }
    wx.compressImage({
      src: localPath,
      quality: 80,
      success: function (res) {
        self.checkAndStartImageUpload(res.tempFilePath || localPath, width, height);
      },
      fail: function () {
        self.checkAndStartImageUpload(localPath, width, height);
      },
    });
  },

  checkAndStartImageUpload: function (path, width, height) {
    var self = this;
    var fs = wx.getFileSystemManager && wx.getFileSystemManager();
    function start() {
      self.startImageUpload(path, width, height);
    }
    if (fs && fs.getFileInfo) {
      fs.getFileInfo({
        filePath: path,
        success: function (info) {
          if (info && Number(info.size) > MESSAGE_IMAGE_MAX_BYTES) {
            wx.showToast({ title: '图片不能超过 5MB', icon: 'none' });
            return;
          }
          start();
        },
        fail: start,
      });
      return;
    }
    start();
  },

  startImageUpload: function (localPath, width, height) {
    var self = this;
    var seq = ++this._pendingImageSeq;
    this.setData({
      pendingImage: {
        localPath: localPath,
        width: width || 0,
        height: height || 0,
        uploading: true,
        progress: 0,
        attachmentId: '',
        error: false,
      },
    }, function () {
      self.scheduleMeasureChatView();
      if (self._chatAtBottom) self.scrollToBottom();
    });

    upload.uploadAdvisorChatImage(localPath, function (progress) {
      if (seq !== self._pendingImageSeq) return;
      var current = self.data.pendingImage;
      if (!current) return;
      var percent = Math.max(0, Math.min(100, Math.round(Number(progress) || 0)));
      self.setData({ pendingImage: Object.assign({}, current, { progress: percent }) });
    }).then(function (data) {
      if (seq !== self._pendingImageSeq || self._unloaded) return;
      var attachment = (data && data.attachment) || {};
      self.setData({
        pendingImage: {
          localPath: localPath,
          width: attachment.width || width || 0,
          height: attachment.height || height || 0,
          uploading: false,
          progress: 100,
          attachmentId: attachment.id || '',
          error: !attachment.id,
        },
        imageQuota: (data && data.imageQuota) || self.data.imageQuota,
      }, function () {
        self.scheduleMeasureChatView();
        if (self._chatAtBottom) self.scrollToBottom();
      });
      if (!attachment.id) {
        wx.showToast({ title: '图片上传失败，请重试', icon: 'none' });
      }
    }).catch(function (err) {
      if (seq !== self._pendingImageSeq || self._unloaded) return;
      var current = self.data.pendingImage;
      if (current) {
        self.setData({
          pendingImage: Object.assign({}, current, { uploading: false, error: true }),
        }, function () {
          self.scheduleMeasureChatView();
          if (self._chatAtBottom) self.scrollToBottom();
        });
      }
      if (err && err.statusCode === 401) return;
      wx.showToast({ title: (err && err.message) || '图片上传失败，请重试', icon: 'none' });
    });
  },

  onRemovePendingImage: function () {
    var self = this;
    this._pendingImageSeq += 1;
    this.setData({ pendingImage: null }, function () {
      self.scheduleMeasureChatView();
      if (self._chatAtBottom) self.scrollToBottom();
    });
  },

  onRetryPendingImage: function () {
    var pending = this.data.pendingImage;
    if (!pending || pending.uploading) return;
    this.startImageUpload(pending.localPath, pending.width, pending.height);
  },

  onPreviewImage: function (event) {
    var url = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.url
      : '';
    if (!url) return;
    wx.previewImage({ current: url, urls: [url] });
  },

  onPreviewPendingImage: function () {
    var pending = this.data.pendingImage;
    if (!pending || !pending.localPath) return;
    wx.previewImage({ current: pending.localPath, urls: [pending.localPath] });
  },

  onImageLoad: function () {
    if (!this._chatAtBottom) return;
    if (this._imageScrollTimer) return;
    var self = this;
    this._imageScrollTimer = setTimeout(function () {
      self._imageScrollTimer = null;
      if (self._chatAtBottom) self.scrollToBottom();
    }, 80);
  },

  onImageError: function (event) {
    var attachmentId = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.attachmentId
      : '';
    if (attachmentId && !this._renewingAttachments[attachmentId]) {
      var self = this;
      this._renewingAttachments[attachmentId] = true;
      request({
        base: 'official',
        url: '/api/advisor/chat/media/' + encodeURIComponent(attachmentId) + '/renew',
        method: 'POST',
        showError: false,
        timeout: 15000,
      }).then(function (res) {
        if (self._unloaded) return;
        var url = res && res.data && res.data.url ? String(res.data.url) : '';
        if (!url) throw new Error('NO_URL');
        if (url.charAt(0) === '/') url = config.OFFICIAL_BASE_URL + url;
        var messages = (self.data.messages || []).map(function (message) {
          if (!message.attachments || !message.attachments.length) return message;
          var changed = false;
          var attachments = message.attachments.map(function (attachment) {
            if (attachment.id !== attachmentId) return attachment;
            changed = true;
            return Object.assign({}, attachment, { url: url });
          });
          return changed ? Object.assign({}, message, { attachments: attachments }) : message;
        });
        self.setData({ messages: messages });
      }).catch(function (err) {
        if (self._unloaded) return;
        if (err && (err.statusCode === 401 || err.statusCode === 403)) {
          self.handleError(err, {});
          return;
        }
        // renew 不可用时退回旧逻辑：拉取最近消息，60s 内只自动刷新一次。
        if (!self._imageRefreshAt || Date.now() - self._imageRefreshAt > 60000) {
          self._imageRefreshAt = Date.now();
          wx.showToast({ title: '图片已刷新，请稍后重试', icon: 'none' });
          self.fetchChat({ silent: true });
        } else {
          wx.showToast({ title: '图片加载失败，请检查网络后重试', icon: 'none' });
        }
      }).then(function () {
        delete self._renewingAttachments[attachmentId];
      });
      return;
    }
    if (this._sending) {
      wx.showToast({ title: '图片加载失败，请稍后重试', icon: 'none' });
      return;
    }
    if (!this._imageRefreshAt || Date.now() - this._imageRefreshAt > 60000) {
      this._imageRefreshAt = Date.now();
      wx.showToast({ title: '图片已刷新，请稍后重试', icon: 'none' });
      this.fetchChat({ silent: true });
      return;
    }
    wx.showToast({ title: '图片加载失败，请检查网络后重试', icon: 'none' });
  },

  // 查看 AI 处理说明（同意后仍可回看；用页内半屏弹层展示长文本）
  onOpenProductCard: function (event) {
    var dataset = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset
      : {};
    var messageId = dataset.messageId || '';
    var productId = dataset.productId || '';
    var message = (this.data.messages || []).find(function (item) {
      return item.id === messageId;
    });
    var product = message && (message.productCards || []).find(function (item) {
      return item.id === productId;
    });
    if (!product) return;
    this.hideTabBar();
    this.setData({ showProductSheet: true, detailProduct: product });
    analytics.track('product_detail_open', {
      productId: product.id,
      source: 'advisor_chat',
    }, this._reportSessionId);
  },

  onCloseProductSheet: function () {
    this.setData({ showProductSheet: false, detailProduct: null });
    this.syncConsentChrome();
  },

  onProductPurchase: function (event) {
    var dataset = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset
      : {};
    var platformKey = dataset.platformKey || '';
    var product = this.data.detailProduct;
    var link = product && (product.purchaseLinks || []).find(function (item) {
      return item.platformKey === platformKey;
    });
    if (!link) return;
    if (isMiniProgramShortLink(link.miniProgramShortLink)) {
      wx.navigateToMiniProgram({
        shortLink: link.miniProgramShortLink,
        fail: function () {
          wx.setClipboardData({
            data: link.miniProgramShortLink,
            success: function () {
              wx.showToast({
                title: '已复制' + (link.platform || '小程序') + '短链，请在微信中打开',
                icon: 'none',
              });
            },
          });
        },
      });
      return;
    }
    if (link.url && /^https?:\/\//i.test(link.url)) {
      wx.setClipboardData({
        data: link.url,
        success: function () {
          wx.showToast({ title: '购买链接已复制', icon: 'none' });
        },
      });
    }
  },

  noop: function () {},

  // 加载更早消息（服务端游标分页）
  onLoadEarlier: function () {
    var self = this;
    if (this._sending) return;
    if (!this._nextCursor || this.data.loadingEarlier || !this.data.hasMoreHistory) return;
    var beforeId = this._nextCursor;
    var requestEpoch = auth.getSessionEpoch ? auth.getSessionEpoch() : null;
    self.setData({ loadingEarlier: true });
    request({
      base: 'official',
      url: '/api/advisor/chat/messages?limit=30&before=' + encodeURIComponent(beforeId),
      method: 'GET',
      showError: false,
      timeout: 30000,
    }).then(function (res) {
      if (self._unloaded) return;
      if (auth.getSessionEpoch && auth.getSessionEpoch() !== requestEpoch) return;
      var data = (res && res.data) || {};
      var history = data.history || {};
      var older = (data.messages || []).map(self.mapMessage.bind(self));
      var existingIds = {};
      self.data.messages.forEach(function (msg) { existingIds[msg.id] = true; });
      var prepend = older.filter(function (msg) { return !existingIds[msg.id]; });
      var firstId = self.data.messages.length ? self.data.messages[0].id : '';
      self._loadedEarlier = true;
      self._nextCursor = history.nextCursor || '';
      self._reachedStart = !history.hasMore;
      self.setData({
        messages: decorateTimes(prepend.concat(self.data.messages)),
        hasMoreHistory: !!history.hasMore,
        loadingEarlier: false,
        showJumpLatest: true,
      }, function () {
        // 保持用户当前阅读位置：锚定到加载前第一条消息
        self._chatAtBottom = false;
        self.measureChatView();
        if (firstId) self.setData({ scrollIntoView: 'msg-' + firstId });
      });
    }).catch(function (err) {
      if (self._unloaded) return;
      if (auth.getSessionEpoch && auth.getSessionEpoch() !== requestEpoch) return;
      self.setData({ loadingEarlier: false });
      if (err && (err.statusCode === 401 || err.statusCode === 403)) {
        self.handleError(err, {});
        return;
      }
      wx.showToast({ title: (err && err.message) || '加载更早消息失败', icon: 'none' });
    });
  },

  onAgreeConsent: function () {
    var self = this;
    if (this.data.consentLoading) return;
    var requestEpoch = auth.getSessionEpoch ? auth.getSessionEpoch() : null;
    this.setData({ consentLoading: true });
    request({
      base: 'official',
      url: '/api/advisor/consent',
      method: 'POST',
      data: {
        version: this.data.consentVersion || undefined,
        noticeHash: this.data.consentNoticeHash || undefined,
      },
      showError: false,
      timeout: 30000,
    }).then(function () {
      if (self._unloaded) return;
      if (auth.getSessionEpoch && auth.getSessionEpoch() !== requestEpoch) return;
      self.invalidateFetches();
      // 保留 notice，同意后仍可通过“查看 AI 处理说明”回看。
      self.setData({ consentRequired: false, consentLoading: false }, function () {
        self.syncConsentChrome();
        self.scrollToBottom();
      });
      analytics.track('advisor_ai_consent', {}, self._reportSessionId);
      wx.showToast({ title: '已同意，可以开始咨询', icon: 'none' });
      self.fetchChat({ silent: true });
      self.startPolling();
    }).catch(function (err) {
      if (self._unloaded) return;
      if (auth.getSessionEpoch && auth.getSessionEpoch() !== requestEpoch) return;
      self.setData({ consentLoading: false });
      var errCode = err && err.data && err.data.error && err.data.error.code;
      if (errCode === 'ADVISOR_AI_CONSENT_VERSION_CHANGED') {
        var info = (err.data && err.data.error) || {};
        self.setData({
          consentRequired: true,
          consentNotice: info.notice || self.data.consentNotice,
          consentParagraphs: splitConsentParagraphs(info.notice || self.data.consentNotice || ''),
          consentVersion: info.version || '',
          consentNoticeHash: info.noticeHash || '',
        });
        self.syncConsentChrome();
        wx.showToast({ title: info.message || 'AI 处理说明已更新，请重新阅读', icon: 'none' });
        return;
      }
      if (err && (err.statusCode === 401 || err.statusCode === 403)) {
        self.handleError(err, {});
      } else {
        wx.showToast({ title: (err && err.message) || '操作失败，请重试', icon: 'none' });
      }
    });
  },

  onSend: function () {
    if (this._sending) return;
    var content = (this.data.input || '').trim();
    var pending = this.data.pendingImage;
    var isHandoff = handoff.isAdvisorHandoffRequest(content);
    var canDirectHandoff = isHandoff && !!this.data.humanAdvisor;
    if (this.data.consentRequired) {
      // 钻石卡转人工不经过 AI，不需要 AI 处理同意；普通会员的“转人工”文本仍由 AI 回复权益引导
      if (!canDirectHandoff) {
        wx.showToast({ title: '请先阅读并同意 AI 处理说明', icon: 'none' });
        return;
      }
    }
    // 明确要转人工时，图片上传中/失败不应阻塞文字转接；丢弃未完成图片。
    if (canDirectHandoff && pending && (pending.uploading || pending.error)) {
      this._pendingImageSeq += 1;
      pending = null;
    }
    if (pending && pending.uploading) {
      wx.showToast({ title: '图片上传中，请稍候', icon: 'none' });
      return;
    }
    if (pending && pending.error) {
      wx.showToast({ title: '图片上传失败，请重试或移除', icon: 'none' });
      return;
    }
    if (!content && !(pending && pending.attachmentId)) {
      if (this.data.input) wx.showToast({ title: '请输入消息内容', icon: 'none' });
      return;
    }

    var clientMessageId = 'c_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
    var payload = {
      content: content,
      clientMessageId: clientMessageId,
      reportSessionId: this._reportSessionId,
    };
    if (pending && pending.attachmentId) {
      payload.attachmentId = pending.attachmentId;
      payload.localImage = {
        localPath: pending.localPath,
        width: pending.width || 0,
        height: pending.height || 0,
      };
    }
    this.sendPayload(payload, true);
  },

  // 每条失败消息独立重试：按 clientMessageId 找到对应 payload
  onRetry: function (event) {
    var clientMessageId = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.clientMessageId
      : '';
    if (!clientMessageId) return;
    if (this._sending) {
      wx.showToast({ title: '请等待当前回复', icon: 'none' });
      return;
    }
    var failedMessage = null;
    for (var i = 0; i < (this.data.messages || []).length; i++) {
      if (this.data.messages[i].clientMessageId === clientMessageId) {
        failedMessage = this.data.messages[i];
        break;
      }
    }
    if (failedMessage && failedMessage.imageInvalid) {
      wx.showToast({ title: '图片不合法，请重新拍照并上传', icon: 'none' });
      return;
    }
    var payload = this._failedPayloads[clientMessageId];
    if (!payload) {
      wx.showToast({ title: '消息已失效，请重新发送', icon: 'none' });
      return;
    }
    var messages = this.data.messages.map(function (message) {
      if (message.clientMessageId === clientMessageId) {
        return Object.assign({}, message, { failed: false, aiFailed: false });
      }
      return message;
    });
    this.setData({ messages: messages });
    this.sendPayload(payload, false);
  },

  sendPayload: function (payload, appendOptimistic) {
    var self = this;
    if (this._sending) return;
    var sendSeq = ++this._sendSeq;
    this._sending = true;
    // 本次发送的状态优先于任何在途轮询响应
    this.invalidateFetches();
    this.setData({
      sending: true,
      sendingImage: Boolean(payload.attachmentId),
      input: '',
      pendingImage: null,
    }, function () {
      self.scheduleMeasureChatView();
    });

    var optimisticId = '';
    if (appendOptimistic) {
      optimisticId = 'local_' + Date.now();
      var localImage = payload.localImage && payload.localImage.localPath
        ? [{
            id: 'local_' + optimisticId,
            type: 'image',
            url: payload.localImage.localPath,
            width: payload.localImage.width || 0,
            height: payload.localImage.height || 0,
          }]
        : [];
      var nowIso = new Date().toISOString();
      var messages = decorateTimes(self.data.messages.concat([{
        id: optimisticId,
        senderType: 'USER',
        clientMessageId: payload.clientMessageId,
        senderLabel: '我',
        content: payload.content || '',
        attachments: localImage,
        productCards: [],
        isImage: localImage.length > 0,
        showText: localImage.length === 0 ||
          (!!payload.content && payload.content !== '[图片]'),
        createdAt: nowIso,
        timeLabel: formatClock(nowIso),
        isUser: true,
        isSystem: false,
        failed: false,
        aiFailed: false,
      }]));
      self.setData({ messages: messages, showWelcome: false });
      self.scrollToBottom();
    }

    var requestEpoch = auth.getSessionEpoch ? auth.getSessionEpoch() : null;
    request({
      base: 'official',
      url: '/api/advisor/chat/messages',
      method: 'POST',
      data: {
        content: payload.content,
        clientMessageId: payload.clientMessageId,
        reportSessionId: payload.reportSessionId || undefined,
        ...(payload.attachmentId ? { attachmentId: payload.attachmentId } : {}),
      },
      showError: false,
      timeout: payload.attachmentId ? 120000 : 90000,
    }).then(function (res) {
      if (sendSeq !== self._sendSeq) return;
      if (self._unloaded) {
        self._sending = false;
        return;
      }
      if (auth.getSessionEpoch && auth.getSessionEpoch() !== requestEpoch) {
        self._sending = false;
        return;
      }
      var data = (res && res.data) || {};
      self._sending = false;
      delete self._failedPayloads[payload.clientMessageId];
      var nextStatus = (data.conversation && data.conversation.status) || self.data.status;
      var responseService = (data.access && data.access.humanService) || null;
      var humanServiceOpen = responseService
        ? !!responseService.open
        : self.data.humanServiceOpen;
      var humanServiceLabel = (responseService && responseService.label) ||
        self.data.humanServiceLabel;
      var handoffPending = self._pendingHandoffAt &&
        Date.now() - self._pendingHandoffAt < 120000;
      // 仅保护“刚发起转人工”的短暂窗口，避免管理员恢复 AI 后本地旧人工状态压掉新状态。
      if (
        handoffPending &&
        (self.data.status === 'HUMAN_REQUESTED' || self.data.status === 'HUMAN_ACTIVE') &&
        nextStatus === 'AI_ACTIVE'
      ) {
        nextStatus = self.data.status;
      }
      var serverMessages = (data.messages || []).map(self.mapMessage.bind(self));
      var previousIds = {};
      self.data.messages.forEach(function (message) {
        if (message.id) previousIds[message.id] = true;
      });
      var mergedMessages = self.mergeMessages(serverMessages);
      var incomingCount = countIncomingMessages(mergedMessages, previousIds);
      self.setData({
        sending: false,
        sendingImage: false,
        messages: mergedMessages,
        showWelcome: false,
        status: nextStatus,
        statusLabel: statusLabelFor(nextStatus, humanServiceOpen),
        queuePosition:
          nextStatus === 'HUMAN_REQUESTED' &&
          data.conversation &&
          Number(data.conversation.queuePosition) > 0
            ? Number(data.conversation.queuePosition)
            : null,
        humanServiceOpen: humanServiceOpen,
        humanServiceLabel: humanServiceLabel,
        handoffButtonLabel: humanServiceOpen ? '转人工' : '留言人工',
        canHandoff: (nextStatus === 'AI_ACTIVE' || nextStatus === 'CLOSED') &&
          !!self.data.humanAdvisor,
        // 转人工后不经过 AI，不再显示 AI 处理同意卡。
        consentRequired: (nextStatus === 'AI_ACTIVE' || nextStatus === 'CLOSED')
          ? self.data.consentRequired
          : false,
        hasReportContext: !!payload.reportSessionId ||
          !!(data.conversation && data.conversation.latestReportId) ||
          self.data.hasReportContext,
        showJumpLatest: self._chatAtBottom ? false : true,
        jumpLatestCount: self._chatAtBottom
          ? 0
          : self.data.jumpLatestCount + incomingCount,
        imageQuota: (data && data.imageQuota) || self.data.imageQuota,
      });
      if (nextStatus === 'HUMAN_REQUESTED' || nextStatus === 'HUMAN_ACTIVE' || nextStatus === 'CLOSED') {
        self._pendingHandoffAt = 0;
      }
      if (data && data.aiSkipReason === 'AI_IMAGE_QUOTA') {
        wx.showToast({
          title: humanServiceOpen
            ? '今日 AI 看图额度已用完，已转接人工顾问'
            : '今日 AI 看图额度已用完，已记录人工请求',
          icon: 'none',
          duration: 3000,
        });
      }
      analytics.track('advisor_message_sent', {
        aiReplied: !!(data.reply),
        aiSkipped: !!data.aiSkipped,
        hasImage: !!payload.attachmentId,
      }, self._reportSessionId);
      if (data.aiConsentRevoked) {
        // 生成期间 AI 同意被撤回或版本升级：服务端已丢弃回复，刷新后展示同意卡
        wx.showToast({ title: 'AI 处理同意已失效，请重新确认', icon: 'none' });
        self.fetchChat({ silent: true });
      }
      // 用户等待期间可能正在翻看历史，回复到达时不要强行拉回底部。
      if (self._chatAtBottom) self.scrollToBottom();
    }).catch(function (err) {
      if (sendSeq !== self._sendSeq) return;
      self._sending = false;
      if (self._unloaded) return;
      if (auth.getSessionEpoch && auth.getSessionEpoch() !== requestEpoch) return;
      // 服务端已落库但 AI 回复失败：保留消息与重试入口，避免重复发送。
      var persisted = !!(err && err.data && err.data.data &&
        err.data.data.clientMessageId === payload.clientMessageId);
      var errorPayload = err && err.data && err.data.error;
      var errorCode = typeof errorPayload === 'object' && errorPayload
        ? errorPayload.code
        : (typeof errorPayload === 'string' ? errorPayload : '');
      var errorMessage = (typeof errorPayload === 'object' && errorPayload && errorPayload.message) ||
        (err && err.message) || '';
      self._failedPayloads[payload.clientMessageId] = Object.assign({}, payload, { persisted: persisted });
      var isInvalidImageError = errorCode === 'ADVISOR_INVALID_IMAGE' || errorCode === 'INVALID_IMAGE';
      if (isInvalidImageError) {
        delete self._failedPayloads[payload.clientMessageId];
      }
      var messages = self.data.messages.map(function (message) {
        if (message.clientMessageId === payload.clientMessageId || message.id === optimisticId) {
          return Object.assign({}, message, persisted || isInvalidImageError
            ? { failed: false, aiFailed: true, imageInvalid: isInvalidImageError }
            : { failed: true, aiFailed: false, imageInvalid: false });
        }
        return message;
      });
      self.setData({ sending: false, sendingImage: false, messages: messages });
      if (err && (err.statusCode === 401 || err.statusCode === 403) &&
          errorCode !== 'ADVISOR_AI_BUDGET' && errorCode !== 'ADVISOR_AI_TIMEOUT' &&
          errorCode !== 'ADVISOR_INVALID_IMAGE') {
        self.handleError(err, {});
      } else if (errorCode === 'ADVISOR_AI_BUSY' || errorCode === 'ADVISOR_AI_BUDGET') {
        wx.showToast({ title: '顾问正在回复，请稍候', icon: 'none', duration: 3000 });
      } else if (errorCode === 'ADVISOR_AI_TIMEOUT') {
        wx.showToast({ title: '顾问回复超时，请稍后重试', icon: 'none', duration: 3000 });
      } else if (errorCode === 'ADVISOR_INVALID_IMAGE' || errorCode === 'INVALID_IMAGE') {
        wx.showToast({ title: errorMessage || '图片不合法，请更换或重新拍摄后重试', icon: 'none', duration: 3000 });
      } else if (persisted) {
        wx.showToast({ title: errorMessage || 'AI 暂时无法回复，可稍后重试', icon: 'none', duration: 3000 });
      } else {
        wx.showToast({ title: errorMessage || '发送失败，请重试', icon: 'none', duration: 3000 });
      }
    });
  },

  onHandoff: function () {
    var self = this;
    // AI 生成中也允许转人工：服务端会在生成完成后丢弃迟到的 AI 回复。
    if (this.data.handoffLoading || !this.data.canHandoff) return;
    if (!this.data.humanAdvisor) {
      wx.showToast({ title: '人工专属护肤顾问为钻石卡权益', icon: 'none', duration: 3000 });
      return;
    }
    // 转人工不经过 AI，不要求 AI 处理同意；主站法律同意仍为前置条件。
    if (this.data.legalConsentRequired) return;
    var serviceOpen = this.data.humanServiceOpen;
    var serviceLabel = this.data.humanServiceLabel;
    wx.showModal({
      title: serviceOpen ? '转接人工顾问' : '留言人工顾问',
      content: serviceOpen
        ? '转接后 AI 顾问会暂停，人工顾问回复前需要等待。是否继续？'
        : '人工服务时间为' + serviceLabel + '，当前非服务时间；留言后人工将在下个服务时段处理，AI 顾问会暂停回复。是否继续？',
      confirmText: serviceOpen ? '转人工' : '留言人工',
      success: function (result) {
        if (!result.confirm) return;
        var requestEpoch = auth.getSessionEpoch ? auth.getSessionEpoch() : null;
        self.setData({ handoffLoading: true });
        request({
          base: 'official',
          url: '/api/advisor/chat/handoff',
          method: 'POST',
          data: { reportSessionId: self._reportSessionId || undefined },
          showError: false,
          timeout: 30000,
        }).then(function () {
          if (self._unloaded) return;
          if (auth.getSessionEpoch && auth.getSessionEpoch() !== requestEpoch) return;
          self.invalidateFetches();
          analytics.track('advisor_handoff', {}, self._reportSessionId);
          wx.showToast({
            title: serviceOpen ? '已转接人工顾问' : '已记录人工请求',
            icon: 'none',
          });
          // 立即切换本地状态，防止仍在途的 AI 发送响应把界面改回“AI 在线”。
          self._pendingHandoffAt = Date.now();
          self.setData({
            handoffLoading: false,
            status: 'HUMAN_REQUESTED',
            statusLabel: statusLabelFor('HUMAN_REQUESTED', serviceOpen),
            queuePosition: null,
            handoffButtonLabel: serviceOpen ? '转人工' : '留言人工',
            canHandoff: false,
            consentRequired: false,
          }, function () {
            self.syncConsentChrome();
            self.scrollToBottom();
          });
          self.fetchChat({ silent: true });
        }).catch(function (err) {
          if (self._unloaded) return;
          if (auth.getSessionEpoch && auth.getSessionEpoch() !== requestEpoch) return;
          self.setData({ handoffLoading: false });
          if (err && (err.statusCode === 401 || err.statusCode === 403)) {
            self.handleError(err, {});
          } else {
            wx.showToast({ title: (err && err.message) || '转接失败，请重试', icon: 'none' });
          }
        });
      },
    });
  },

  scrollToBottom: function () {
    var self = this;
    self._chatAtBottom = true;
    self.setData({ showJumpLatest: false, jumpLatestCount: 0, scrollIntoView: '' }, function () {
      self.setData({ scrollIntoView: 'chat-bottom' });
    });
  },
});
