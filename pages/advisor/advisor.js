// 专属护肤顾问：主站会话 API + 小程序轮询；AI 生成由主站调用 Skin 完成
var auth = require('../../utils/auth.js');
var request = require('../../utils/request.js').request;
var util = require('../../utils/util.js');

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
};

var POLL_MS = 6000;

Page({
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
    handoffLoading: false,
    canHandoff: true,
    scrollIntoView: '',
    hasReportContext: false,
    legalConsentRequired: false,
    legalConsentLoading: false,
    consentRequired: false,
    consentNotice: '',
    consentLoading: false,
  },

  onLoad: function (options) {
    this._reportSessionId = (options && options.reportSessionId) || '';
    this._pollTimer = null;
    this._sending = false;
    this._lastFailed = null;
    this.setData({ hasReportContext: !!this._reportSessionId });
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this.setData({ notLoggedIn: true, loading: false });
      return;
    }
    this.fetchChat();
    this.startPolling();
  },

  onHide: function () {
    this.stopPolling();
  },

  onUnload: function () {
    this.stopPolling();
  },

  onPullDownRefresh: function () {
    var self = this;
    self.fetchChat({ silent: true, done: function () { wx.stopPullDownRefresh(); } });
  },

  startPolling: function () {
    var self = this;
    self.stopPolling();
    self._pollTimer = setInterval(function () {
      if (!self._sending) self.fetchChat({ silent: true });
    }, POLL_MS);
  },

  stopPolling: function () {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
  },

  fetchChat: function (options) {
    options = options || {};
    var self = this;
    if (!options.silent) self.setData({ loading: true, error: '' });
    return request({
      base: 'official',
      url: '/api/advisor/chat',
      method: 'GET',
      showError: false,
      timeout: 30000,
    }).then(function (res) {
      var data = (res && res.data) || {};
      var previousLastId = self.data.messages.length
        ? self.data.messages[self.data.messages.length - 1].id
        : '';
      self.applyChat(data);
      self.setData({ notLoggedIn: false, membershipDenied: false, error: '', loading: false });
      var nextMessages = (data.messages || []);
      var nextLastId = nextMessages.length ? nextMessages[nextMessages.length - 1].id : '';
      if (!previousLastId || (nextLastId && nextLastId !== previousLastId)) {
        self.scrollToBottom();
      }
    }).catch(function (err) {
      self.handleError(err, options);
    }).then(function () {
      if (options.done) options.done();
    });
  },

  applyChat: function (data) {
    var status = (data.conversation && data.conversation.status) || 'AI_ACTIVE';
    var consent = data.consent || {};
    var profile = data.profile || {};
    var entries = Object.keys(profile).sort(function (a, b) {
      return a.localeCompare(b, 'zh-CN');
    }).map(function (key) {
      return { key: key, value: profile[key] };
    });
    var level = (data.access && data.access.membershipLevel) || '';
    this.setData({
      status: status,
      statusLabel: STATUS_LABELS[status] || status,
      canHandoff: status === 'AI_ACTIVE' || status === 'CLOSED',
      messages: (data.messages || []).map(this.mapMessage.bind(this)),
      profileEntries: entries,
      membershipLevel: level,
      membershipLabel: MEMBERSHIP_LABELS[level] || level,
      legalConsentRequired: false,
      consentRequired: !!consent.required,
      consentNotice: consent.notice || '',
    });
  },

  mapMessage: function (message) {
    return {
      id: message.id,
      senderType: message.senderType,
      senderLabel: SENDER_LABELS[message.senderType] || message.senderType,
      content: message.content,
      timeLabel: util.formatTime(message.createdAt),
      isUser: message.senderType === 'USER',
      isSystem: message.senderType === 'SYSTEM',
      failed: false,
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
      this.setData({
        consentRequired: true,
        consentNotice: consentError.notice || '',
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
    this.fetchChat();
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
        self.setData({ legalConsentRequired: false, legalConsentLoading: false });
        wx.showToast({ title: '已同意，可以开始咨询', icon: 'none' });
        self.fetchChat({ silent: true });
        self.startPolling();
      }).catch(function (err) {
        self.setData({ legalConsentLoading: false });
        if (err && err.statusCode === 403) {
          self.handleError(err, {});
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

  onAgreeConsent: function () {
    var self = this;
    if (this.data.consentLoading) return;
    this.setData({ consentLoading: true });
    request({
      base: 'official',
      url: '/api/advisor/consent',
      method: 'POST',
      showError: false,
      timeout: 30000,
    }).then(function () {
      self.setData({ consentRequired: false, consentLoading: false, consentNotice: '' });
      wx.showToast({ title: '已同意，可以开始咨询', icon: 'none' });
      self.fetchChat({ silent: true });
    }).catch(function (err) {
      self.setData({ consentLoading: false });
      if (err && err.statusCode === 403) {
        self.handleError(err, {});
      } else {
        wx.showToast({ title: (err && err.message) || '操作失败，请重试', icon: 'none' });
      }
    });
  },

  onSend: function () {
    var content = (this.data.input || '').trim();
    if (!content || this._sending) return;
    if (this.data.consentRequired) {
      wx.showToast({ title: '请先阅读并同意 AI 处理说明', icon: 'none' });
      return;
    }
    var clientMessageId = 'c_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
    this._lastFailed = { content: content, clientMessageId: clientMessageId, reportSessionId: this._reportSessionId };
    this.sendPayload(this._lastFailed, true);
  },

  onRetry: function () {
    if (!this._lastFailed || this._sending) return;
    this.sendPayload(this._lastFailed, false);
  },

  sendPayload: function (payload, appendOptimistic) {
    var self = this;
    if (this._sending) return;
    this._sending = true;
    this.setData({ sending: true, input: '' });

    var optimisticId = '';
    if (appendOptimistic) {
      optimisticId = 'local_' + Date.now();
      var messages = self.data.messages.concat([{
        id: optimisticId,
        senderType: 'USER',
        senderLabel: '我',
        content: payload.content,
        timeLabel: util.formatTime(new Date().toISOString()),
        isUser: true,
        isSystem: false,
        failed: false,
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
      },
      showError: false,
      timeout: 90000,
    }).then(function (res) {
      var data = (res && res.data) || {};
      self._sending = false;
      self._lastFailed = null;
      self.setData({
        sending: false,
        messages: (data.messages || []).map(self.mapMessage.bind(self)),
        status: (data.conversation && data.conversation.status) || self.data.status,
        statusLabel: STATUS_LABELS[(data.conversation && data.conversation.status) || self.data.status] ||
          self.data.statusLabel,
        canHandoff: ((data.conversation && data.conversation.status) || self.data.status) === 'AI_ACTIVE' ||
          ((data.conversation && data.conversation.status) || self.data.status) === 'CLOSED',
      });
      self.scrollToBottom();
    }).catch(function (err) {
      self._sending = false;
      var messages = self.data.messages.map(function (message) {
        if (message.id === optimisticId) return Object.assign({}, message, { failed: true });
        return message;
      });
      self.setData({ sending: false, messages: messages });
      if (err && err.statusCode === 403) {
        self.handleError(err, {});
      } else {
        wx.showToast({ title: (err && err.message) || '发送失败，请重试', icon: 'none', duration: 3000 });
      }
    });
  },

  onHandoff: function () {
    var self = this;
    if (this.data.handoffLoading || !this.data.canHandoff) return;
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
          showError: false,
          timeout: 30000,
        }).then(function () {
          wx.showToast({ title: '已转接人工顾问', icon: 'none' });
          self.setData({ handoffLoading: false });
          self.fetchChat({ silent: true });
        }).catch(function (err) {
          self.setData({ handoffLoading: false });
          wx.showToast({ title: (err && err.message) || '转接失败，请重试', icon: 'none' });
        });
      },
    });
  },

  scrollToBottom: function () {
    var self = this;
    self.setData({ scrollIntoView: '' }, function () {
      self.setData({ scrollIntoView: 'chat-bottom' });
    });
  },
});
