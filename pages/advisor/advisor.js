// 专属护肤顾问：主站会话 API + 小程序轮询；AI 生成由主站调用 Skin 完成
var auth = require('../../utils/auth.js');
var request = require('../../utils/request.js').request;
var util = require('../../utils/util.js');
var analytics = require('../../utils/analytics.js');
var upload = require('../../utils/upload.js');
var config = require('../../config.js');
var definePage = require('../../utils/page.js').definePage;

var MESSAGE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

var STATUS_LABELS = {
  AI_ACTIVE: 'AI 顾问在线',
  HUMAN_REQUESTED: '已转接，等待人工',
  HUMAN_ACTIVE: '人工顾问接待中',
  CLOSED: '会话已结束',
};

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

var POLL_MS = 6000;

definePage({
  data: {
    loading: true,
    error: '',
    notLoggedIn: false,
    membershipDenied: false,
    membershipLevel: '',
    membershipLabel: '',
    status: 'AI_ACTIVE',
    statusLabel: 'AI 顾问在线',
    messages: [],
    profileEntries: [],
    showProfile: false,
    input: '',
    sending: false,
    sendingImage: false,
    pendingImage: null,
    imageQuota: null,
    handoffLoading: false,
    canHandoff: true,
    scrollIntoView: '',
    hasReportContext: false,
    legalConsentRequired: false,
    legalConsentLoading: false,
    consentRequired: false,
    consentNotice: '',
    consentVersion: '',
    consentNoticeHash: '',
    consentLoading: false,
    hasMoreHistory: false,
    loadingEarlier: false,
    showAiNoticeSheet: false,
    showJumpLatest: false,
  },

  onLoad: function (options) {
    var self = this;
    this._reportSessionId = (options && options.reportSessionId) || '';
    this._pollTimer = null;
    this._polling = false;
    this._pollDelay = POLL_MS;
    this._fetchSeq = 0;
    this._fetching = false;
    this._sending = false;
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
    this._onWindowResize = function () {
      self.measureChatView();
    };
    if (wx.onWindowResize) wx.onWindowResize(this._onWindowResize);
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
    this.setData({ showJumpLatest: !atBottom });
  },

  onChatScrollToLower: function () {
    if (this._chatAtBottom) return;
    this._chatAtBottom = true;
    this.setData({ showJumpLatest: false });
  },

  onJumpToLatest: function () {
    this.scrollToBottom();
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this.setData({ notLoggedIn: true, loading: false });
      return;
    }
    if (!this._openedTracked) {
      this._openedTracked = true;
      analytics.track('advisor_open', { withReport: !!this._reportSessionId }, this._reportSessionId);
    }
    // AI 生成中的页面返回：避免并发 GET 覆盖乐观消息，等发送结束后由轮询接管
    if (!this._sending) this.fetchChat();
    this.startPolling();
  },

  onHide: function () {
    this.stopPolling();
  },

  onUnload: function () {
    this._unloaded = true;
    this._fetching = false;
    if (this._imageScrollTimer) {
      clearTimeout(this._imageScrollTimer);
      this._imageScrollTimer = null;
    }
    if (wx.offWindowResize && this._onWindowResize) {
      wx.offWindowResize(this._onWindowResize);
    }
    this.stopPolling();
  },

  onPullDownRefresh: function () {
    var self = this;
    self.fetchChat({ silent: true, done: function () { wx.stopPullDownRefresh(); } });
  },

  // 轮询改为“上一次结束后再排下一次”：避免慢请求叠加；429/5xx 自动退避
  startPolling: function () {
    this._polling = true;
    this._pollDelay = POLL_MS;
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
      return 15000;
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
      if (self._sending || self._fetching) {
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
      var data = (res && res.data) || {};
      var previousLastId = self.data.messages.length
        ? self.data.messages[self.data.messages.length - 1].id
        : '';
      self._pollDelay = POLL_MS;
      self.applyChat(data);
      self.setData({ notLoggedIn: false, membershipDenied: false, error: '', loading: false });
      var nextMessages = (data.messages || []);
      var nextLastId = nextMessages.length ? nextMessages[nextMessages.length - 1].id : '';
      if (self._chatAtBottom && (!previousLastId || (nextLastId && nextLastId !== previousLastId))) {
        self.scrollToBottom();
      }
    }).catch(function (err) {
      if (seq !== self._fetchSeq) return;
      if (self._unloaded) return;
      if (err && err.statusCode === 429) {
        self._pollDelay = Math.min(60000, (self._pollDelay || POLL_MS) * 2);
      } else if (options.silent && !(err && err.statusCode)) {
        // 静默轮询的临时网络错误：温和退避，避免弱网下持续叠加请求
        self._pollDelay = Math.min(30000, (self._pollDelay || POLL_MS) + POLL_MS);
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
    var profile = data.profile || {};
    var history = data.history || {};
    var isAiMode = status === 'AI_ACTIVE' || status === 'CLOSED';
    var entries = Object.keys(profile).sort(function (a, b) {
      return a.localeCompare(b, 'zh-CN');
    }).map(function (key) {
      return { key: key, value: profile[key] };
    });
    var level = (data.access && data.access.membershipLevel) || '';

    if (!this._loadedEarlier) {
      this._nextCursor = history.nextCursor || '';
      this._reachedStart = !history.hasMore;
    }
    var serverMessages = (data.messages || []).map(this.mapMessage.bind(this));
    var self = this;

    this.setData({
      status: status,
      statusLabel: STATUS_LABELS[status] || status,
      canHandoff: isAiMode,
      messages: this.mergeMessages(serverMessages),
      profileEntries: entries,
      membershipLevel: level,
      membershipLabel: MEMBERSHIP_LABELS[level] || level,
      imageQuota: data.imageQuota || this.data.imageQuota,
      // 仅当从报告页带入（URL 参数）时展示“已带入本次报告”；服务端历史报告上下文不冒充“本次”
      hasReportContext: !!this._reportSessionId,
      hasMoreHistory: this._reachedStart
        ? false
        : (this._loadedEarlier ? this.data.hasMoreHistory : !!history.hasMore),
      legalConsentRequired: false,
      // 人工接待不经过 AI，不要求 AI 处理同意，也不禁用输入框
      consentRequired: !!consent.required && isAiMode,
      consentNotice: consent.notice || '',
      consentVersion: consent.version || this.data.consentVersion || '',
      consentNoticeHash: consent.noticeHash || this.data.consentNoticeHash || '',
    }, function () {
      // 首次渲染聊天区域后补测高度（onReady 时可能仍在加载态）
      if (!self._chatViewHeight) self.measureChatView();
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
    // 发送中的乐观消息（local_ 前缀）可能尚未落库：不能被在途轮询响应吞掉
    var localPending = existing.filter(function (msg) {
      return msg.id.indexOf('local_') === 0 && !msg.failed && !msg.aiFailed &&
        !serverMessageIds[msg.id] &&
        !(msg.clientMessageId && serverClientIds[msg.clientMessageId]);
    });
    var pendingFailed = existing.filter(function (msg) {
      return (msg.failed || msg.aiFailed) && msg.clientMessageId &&
        !serverClientIds[msg.clientMessageId] && !serverMessageIds[msg.id];
    });
    return older.concat(serverMessages, localPending, pendingFailed).sort(function (a, b) {
      var at = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      var bt = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      if (Number.isNaN(at)) at = 0;
      if (Number.isNaN(bt)) bt = 0;
      return at - bt;
    });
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
    return {
      id: message.id,
      senderType: message.senderType,
      clientMessageId: message.clientMessageId || '',
      senderLabel: SENDER_LABELS[message.senderType] || message.senderType,
      content: content,
      attachments: attachments,
      isImage: isImage,
      showText: !isImage || (!!content && content !== '[图片]'),
      createdAt: message.createdAt || '',
      timeLabel: util.formatTime(message.createdAt),
      isUser: message.senderType === 'USER',
      isSystem: message.senderType === 'SYSTEM',
      failed: false,
      aiFailed: false,
    };
  },

  handleError: function (err, options) {
    options = options || {};
    var code = err && err.data && err.data.error && err.data.error.code;
    if (err && err.statusCode === 401) {
      this.stopPolling();
      this.setData({ notLoggedIn: true, loading: false, error: '' });
      return;
    }
    if (err && err.statusCode === 403 && code === 'ADVISOR_MEMBERSHIP_REQUIRED') {
      this.stopPolling();
      var level = (err.data && err.data.data && err.data.data.membershipLevel) || '';
      this.setData({
        membershipDenied: true,
        loading: false,
        error: '',
        membershipLevel: level,
        membershipLabel: MEMBERSHIP_LABELS[level] || level,
      });
      return;
    }
    if (err && err.statusCode === 403 && code === 'CONSENT_REQUIRED') {
      this.stopPolling();
      this.setData({ legalConsentRequired: true, loading: false, error: '' });
      return;
    }
    if (err && err.statusCode === 403 && code === 'ADVISOR_AI_CONSENT_REQUIRED') {
      var consentError = (err.data && err.data.error) || {};
      var currentStatus = this.data.status;
      this.setData({
        consentRequired: currentStatus === 'AI_ACTIVE' || currentStatus === 'CLOSED',
        consentNotice: consentError.notice || '',
        consentVersion: consentError.version || this.data.consentVersion || '',
        consentNoticeHash: consentError.noticeHash || this.data.consentNoticeHash || '',
        loading: false,
        error: '',
      });
      return;
    }
    if (!options.silent) {
      this.setData({ loading: false, error: (err && err.message) || '加载失败，请稍后重试' });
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
    wx.navigateTo({ url: '/pages/profile/profile' });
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

  onAgreeLegalConsent: function () {
    var self = this;
    if (this.data.legalConsentLoading) return;
    function submit() {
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
        self.invalidateFetches();
        self.setData({ legalConsentRequired: false, legalConsentLoading: false });
        analytics.track('advisor_legal_consent', {}, self._reportSessionId);
        wx.showToast({ title: '已同意，可以开始咨询', icon: 'none' });
        self.fetchChat({ silent: true });
        self.startPolling();
      }).catch(function (err) {
        if (self._unloaded) return;
        self.setData({ legalConsentLoading: false });
        if (err && err.statusCode === 403) {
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

  onToggleProfile: function () {
    this.setData({ showProfile: !this.data.showProfile });
  },

  onInput: function (event) {
    this.setData({ input: event.detail.value });
  },

  onChooseImage: function () {
    var self = this;
    if (this.data.sending || this.data.consentRequired || this.data.legalConsentRequired) return;
    if (this.data.pendingImage && this.data.pendingImage.uploading) return;

    function choose() {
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
        fail: function (err) {
          if (err && err.errMsg && err.errMsg.indexOf('cancel') !== -1) return;
          wx.showToast({ title: '选择图片失败，请重试', icon: 'none' });
        },
      });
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
    });

    upload.uploadAdvisorChatImage(localPath, function (progress) {
      if (seq !== self._pendingImageSeq) return;
      var current = self.data.pendingImage;
      if (!current) return;
      self.setData({ pendingImage: Object.assign({}, current, { progress: progress }) });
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
        });
      }
      if (err && err.statusCode === 401) return;
      wx.showToast({ title: (err && err.message) || '图片上传失败，请重试', icon: 'none' });
    });
  },

  onRemovePendingImage: function () {
    this._pendingImageSeq += 1;
    this.setData({ pendingImage: null });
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

  onImageLoad: function () {
    if (!this._chatAtBottom) return;
    if (this._imageScrollTimer) return;
    var self = this;
    this._imageScrollTimer = setTimeout(function () {
      self._imageScrollTimer = null;
      if (self._chatAtBottom) self.scrollToBottom();
    }, 80);
  },

  onImageError: function () {
    wx.showToast({ title: '图片加载失败，请稍后重试', icon: 'none' });
  },

  // 查看 AI 处理说明（同意后仍可回看；用页内半屏弹层展示长文本）
  onShowAiNotice: function () {
    if (!this.data.consentNotice) return;
    this.setData({ showAiNoticeSheet: true });
  },

  onCloseAiNoticeSheet: function () {
    this.setData({ showAiNoticeSheet: false });
  },

  noop: function () {},

  // 加载更早消息（服务端游标分页）
  onLoadEarlier: function () {
    var self = this;
    if (this._sending) return;
    if (!this._nextCursor || this.data.loadingEarlier || !this.data.hasMoreHistory) return;
    var beforeId = this._nextCursor;
    self.setData({ loadingEarlier: true });
    request({
      base: 'official',
      url: '/api/advisor/chat/messages?limit=30&before=' + encodeURIComponent(beforeId),
      method: 'GET',
      showError: false,
      timeout: 30000,
    }).then(function (res) {
      if (self._unloaded) return;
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
        messages: prepend.concat(self.data.messages),
        hasMoreHistory: !!history.hasMore,
        loadingEarlier: false,
      }, function () {
        // 保持用户当前阅读位置：锚定到加载前第一条消息
        self._chatAtBottom = false;
        if (firstId) self.setData({ scrollIntoView: 'msg-' + firstId });
      });
    }).catch(function (err) {
      if (self._unloaded) return;
      self.setData({ loadingEarlier: false });
      if (err && err.statusCode === 401) return;
      wx.showToast({ title: (err && err.message) || '加载更早消息失败', icon: 'none' });
    });
  },

  onAgreeConsent: function () {
    var self = this;
    if (this.data.consentLoading) return;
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
      self.invalidateFetches();
      self.setData({ consentRequired: false, consentLoading: false, consentNotice: '' });
      analytics.track('advisor_ai_consent', {}, self._reportSessionId);
      wx.showToast({ title: '已同意，可以开始咨询', icon: 'none' });
      self.fetchChat({ silent: true });
      self.startPolling();
    }).catch(function (err) {
      if (self._unloaded) return;
      self.setData({ consentLoading: false });
      var errCode = err && err.data && err.data.error && err.data.error.code;
      if (errCode === 'ADVISOR_AI_CONSENT_VERSION_CHANGED') {
        var info = (err.data && err.data.error) || {};
        self.setData({
          consentRequired: true,
          consentNotice: info.notice || self.data.consentNotice,
          consentVersion: info.version || '',
          consentNoticeHash: info.noticeHash || '',
        });
        wx.showToast({ title: info.message || 'AI 处理说明已更新，请重新阅读', icon: 'none' });
        return;
      }
      if (err && err.statusCode === 403) {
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
    if (this.data.consentRequired) {
      wx.showToast({ title: '请先阅读并同意 AI 处理说明', icon: 'none' });
      return;
    }
    if (pending && pending.uploading) {
      wx.showToast({ title: '图片上传中，请稍候', icon: 'none' });
      return;
    }
    if (pending && pending.error) {
      wx.showToast({ title: '图片上传失败，请重试或移除', icon: 'none' });
      return;
    }
    if (!content && !(pending && pending.attachmentId)) return;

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
    if (!clientMessageId || this._sending) return;
    var payload = this._failedPayloads[clientMessageId];
    if (!payload) return;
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
    this._sending = true;
    // 本次发送的状态优先于任何在途轮询响应
    this.invalidateFetches();
    this.setData({
      sending: true,
      sendingImage: Boolean(payload.attachmentId),
      input: '',
      pendingImage: null,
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
      var messages = self.data.messages.concat([{
        id: optimisticId,
        senderType: 'USER',
        clientMessageId: payload.clientMessageId,
        senderLabel: '我',
        content: payload.content || '',
        attachments: localImage,
        isImage: localImage.length > 0,
        showText: localImage.length === 0 ||
          (!!payload.content && payload.content !== '[图片]'),
        createdAt: nowIso,
        timeLabel: util.formatTime(nowIso),
        isUser: true,
        isSystem: false,
        failed: false,
        aiFailed: false,
      }]);
      self.setData({ messages: messages });
      self.scrollToBottom();
    }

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
      if (self._unloaded) {
        self._sending = false;
        return;
      }
      var data = (res && res.data) || {};
      self._sending = false;
      delete self._failedPayloads[payload.clientMessageId];
      var nextStatus = (data.conversation && data.conversation.status) || self.data.status;
      var serverMessages = (data.messages || []).map(self.mapMessage.bind(self));
      self.setData({
        sending: false,
        sendingImage: false,
        messages: self.mergeMessages(serverMessages),
        status: nextStatus,
        statusLabel: STATUS_LABELS[nextStatus] || self.data.statusLabel,
        canHandoff: nextStatus === 'AI_ACTIVE' || nextStatus === 'CLOSED',
        imageQuota: (data && data.imageQuota) || self.data.imageQuota,
      });
      if (data && data.aiSkipReason === 'AI_IMAGE_QUOTA') {
        wx.showToast({
          title: '今日 AI 看图额度已用完，已转接人工顾问',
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
      self.scrollToBottom();
    }).catch(function (err) {
      self._sending = false;
      if (self._unloaded) return;
      // 服务端已落库但 AI 回复失败：保留消息与重试入口，避免重复发送
      var persisted = !!(err && err.data && err.data.data &&
        err.data.data.clientMessageId === payload.clientMessageId);
      self._failedPayloads[payload.clientMessageId] = Object.assign({}, payload, { persisted: persisted });
      var messages = self.data.messages.map(function (message) {
        if (message.clientMessageId === payload.clientMessageId || message.id === optimisticId) {
          return Object.assign({}, message, persisted
            ? { failed: false, aiFailed: true }
            : { failed: true, aiFailed: false });
        }
        return message;
      });
      self.setData({ sending: false, sendingImage: false, messages: messages });
      if (err && err.statusCode === 403) {
        self.handleError(err, {});
      } else if (err && err.data && err.data.error && err.data.error.code === 'ADVISOR_AI_BUSY') {
        wx.showToast({ title: '顾问正在回复，请稍候', icon: 'none', duration: 3000 });
      } else if (persisted) {
        wx.showToast({ title: 'AI 暂时无法回复，可稍后重试', icon: 'none', duration: 3000 });
      } else {
        wx.showToast({ title: (err && err.message) || '发送失败，请重试', icon: 'none', duration: 3000 });
      }
    });
  },

  onHandoff: function () {
    var self = this;
    if (this.data.handoffLoading || this._sending || !this.data.canHandoff) return;
    // 转人工不经过 AI，不要求 AI 处理同意；主站法律同意仍为前置条件
    if (this.data.legalConsentRequired) return;
    wx.showModal({
      title: '转接人工顾问',
      content: '转接后 AI 顾问会暂停，人工顾问回复前需要等待。是否继续？',
      confirmText: '转人工',
      success: function (result) {
        if (!result.confirm) return;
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
          self.invalidateFetches();
          analytics.track('advisor_handoff', {}, self._reportSessionId);
          wx.showToast({ title: '已转接人工顾问', icon: 'none' });
          self.setData({ handoffLoading: false });
          self.fetchChat({ silent: true });
        }).catch(function (err) {
          if (self._unloaded) return;
          self.setData({ handoffLoading: false });
          if (err && err.statusCode === 403) {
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
    self.setData({ showJumpLatest: false, scrollIntoView: '' }, function () {
      self.setData({ scrollIntoView: 'chat-bottom' });
    });
  },
});
