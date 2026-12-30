var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var account = require('../../utils/account.js');
var analytics = require('../../utils/analytics.js');
var definePage = require('../../utils/page.js').definePage;

function buildQueueMessage(seconds) {
  var wait = Math.max(0, Math.round(Number(seconds) || 0));
  if (wait >= 60) return '预计分析等待约 ' + Math.ceil(wait / 60) + ' 分钟，您仍可继续，但结果可能需要稍等。';
  return '预计分析等待约 ' + wait + ' 秒，您仍可继续，但结果可能需要稍等。';
}

function isQuestionVisible(q, answers) {
  if (answers && answers.gender === 'male' && (q.fieldName === 'pregnancy' || q.fieldName === 'menstrualCycle')) {
    return false;
  }
  if (!q.dependsOn) return true;
  var dep = q.dependsOn;
  var val = answers[dep.field];
  var op = dep.operator || 'equals';
  var target = dep.value;
  if (op === 'notEquals') return val !== target;
  if (op === 'contains') {
    if (Array.isArray(val)) {
      if (Array.isArray(target)) return target.some(function (t) { return val.indexOf(t) > -1; });
      return val.indexOf(target) > -1;
    }
    return val === target;
  }
  if (Array.isArray(target)) return target.indexOf(val) > -1;
  return val === target;
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    loading: true,
    limitChecked: false,
    configChecked: false,
    checkingConfig: true,
    entryLoading: true,
    loadError: '',
    configBlocked: false,
    configNetworkError: false,
    configMessage: '',
    queueBusy: false,
    queueWaitSeconds: 0,
    queueMessage: '',
    queueDismissed: false,
    limitBlocked: false,
    limitRequireLogin: false,
    limitRetryable: false,
    limitTitle: '',
    limitMessage: '',
    phase: 'gender',
    questions: [],
    visibleQuestions: [],
    current: 0,
    question: null,
    displayOptions: [],
    answers: {},
    multiDraft: [],
    maxSelect: 0,
    isMultiple: false,
    nextLabel: '',
    nextDisabled: true,
    progressPercent: 0,
    scrollTop: 0,
    showExitConfirm: false,
    showQualityWarning: false,
    genderValue: '',
    genderSource: '',
  },

  onLoad: function () {
    if (!getApp().hasPrivacyConsentForCurrentUser || !getApp().hasPrivacyConsentForCurrentUser()) {
      wx.reLaunch({ url: '/pages/index/index' });
      return;
    }
    try { auth.ensureFlowOwnerForCurrentUser(); } catch (e) {}
    this._unloaded = false;
    this._finishing = false;
    this._loginOpening = false;
    this._deferredAdvance = null;
    this._advancing = false;
    this._advanceTimer = null;
    this._genderConfirmed = false;
    this._startedAt = 0;
    this._startStepIndex = 0;
    this._startTracked = false;
    this._restoredStep = null;
    var saved = {};
    var hasPending = false;
    try {
      hasPending = !!wx.getStorageSync(config.STORAGE_KEYS.PENDING_ANALYSIS);
      saved = wx.getStorageSync(config.STORAGE_KEYS.ANSWERS) || {};
      var savedStep = wx.getStorageSync(config.STORAGE_KEYS.ANSWERS_STEP);
      if (savedStep !== '' && savedStep !== undefined && savedStep !== null) {
        var numericStep = Number(savedStep);
        if (isFinite(numericStep) && numericStep >= 0) this._restoredStep = Math.floor(numericStep);
      }
    } catch (e) {}
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};
    if (saved.gender === 'male') {
      delete saved.pregnancy;
      delete saved.menstrualCycle;
    }
    var savedGender = saved.gender === 'female' || saved.gender === 'male' ? saved.gender : '';
    this._hasSavedProgress = !!(savedGender || Object.keys(saved).length > 0);
    this._answersReady = true;
    this.setData({
      answers: saved,
      phase: 'gender',
      genderValue: savedGender,
      genderSource: savedGender ? 'previous' : '',
    });
    var currentUser = auth.getUser() || {};
    if (currentUser.id) {
      try { wx.setStorageSync(config.STORAGE_KEYS.FLOW_OWNER, String(currentUser.id)); } catch (e) {}
    }
    var flowId = analytics.getFlowSessionId();
    var latestSession = '';
    try {
      latestSession = wx.getStorageSync(config.STORAGE_KEYS.LATEST_SESSION) || '';
    } catch (e) {}
    if (!flowId || hasPending || (latestSession && latestSession === flowId)) {
      analytics.startNewFlow();
    } else {
      analytics.beginFlow();
    }
    this.fetchQuestions();
    this.checkLimit();
    this.checkConfig();
    this.loadProfileGender();
  },

  onShow: function () {
    // 从拍照页返回问卷（退出拍照/重拍）时可再次完成问卷进入下一步
    this._finishing = false;
    this._advancing = false;
    this._deferredAdvance = null;
    if (this.data.limitBlocked && this.data.limitRequireLogin && auth.isLoggedIn()) {
      this.setData({
        limitChecked: false,
        limitBlocked: false,
        limitRequireLogin: false,
        limitRetryable: false,
        limitTitle: '',
        limitMessage: '',
      });
      this.updateEntryLoading();
      this.checkLimit();
    }
  },

  onUnload: function () {
    this._unloaded = true;
    if (this._advanceTimer) {
      clearTimeout(this._advanceTimer);
      this._advanceTimer = null;
    }
    if (this._answersReady) this.persistAnswers();
  },

  updateEntryLoading: function () {
    var queueBlocked = this.data.queueBusy && !this.data.queueDismissed;
    var show = (this.data.loading || !this.data.limitChecked || !this.data.configChecked) &&
      !this.data.limitBlocked && !this.data.loadError && !this.data.configBlocked && !queueBlocked;
    if (show !== this.data.entryLoading) this.setData({ entryLoading: show });
  },

  persistAnswers: function (answers) {
    try {
      var data = answers || this.data.answers || {};
      wx.setStorageSync(config.STORAGE_KEYS.ANSWERS, data);
      wx.setStorageSync(config.STORAGE_KEYS.ANSWERS_SAVED_AT, Date.now());
    } catch (e) {}
  },

  persistStep: function (index) {
    if (!this._genderConfirmed) return;
    try { wx.setStorageSync(config.STORAGE_KEYS.ANSWERS_STEP, index); } catch (e) {}
  },

  loadProfileGender: function () {
    var self = this;
    if (self._genderConfirmed) return;
    var savedGender = self.data.answers && self.data.answers.gender;
    if (savedGender === 'female' || savedGender === 'male') return;
    account.fetchProfile().then(function (profile) {
      if (self._unloaded || self._genderConfirmed) return;
      var gender = profile && profile.gender;
      if (gender !== 'male' && gender !== 'female') return;
      if (self.data.answers && self.data.answers.gender) return;
      self.setData({ genderValue: gender, genderSource: 'profile' });
    }).catch(function () {});
  },

  checkConfig: function () {
    var self = this;
    self.setData({
      checkingConfig: true,
      configBlocked: false,
      configNetworkError: false,
      configMessage: '',
      queueBusy: false,
      queueWaitSeconds: 0,
      queueMessage: '',
      queueDismissed: false,
    });
    self.updateEntryLoading();
    request({
      base: 'advisory',
      url: '/api/advisor/check-config',
      method: 'GET',
      skipAuth: true,
      showError: false,
      timeout: 10000,
    }).then(function (data) {
      if (self._unloaded) return;
      if (!data || !data.configured) {
        self.setData({
          checkingConfig: false,
          configChecked: true,
          configBlocked: true,
          configNetworkError: false,
          configMessage: (data && data.message) || 'AI 肌肤检测服务正在准备中，请稍后再来体验。',
        });
        self.updateEntryLoading();
        return;
      }
      var busy = !!data.isBusy;
      var wait = Number(data.estimatedWaitSeconds) || 0;
      self.setData({
        checkingConfig: false,
        configChecked: true,
        configBlocked: false,
        configNetworkError: false,
        configMessage: '',
        queueBusy: busy,
        queueWaitSeconds: wait,
        queueMessage: busy ? buildQueueMessage(wait) : '',
        queueDismissed: false,
      });
      self.updateEntryLoading();
    }).catch(function () {
      if (self._unloaded) return;
      self.setData({
        checkingConfig: false,
        configChecked: true,
        configBlocked: true,
        configNetworkError: true,
        configMessage: '网络连接异常，无法检查服务状态。请检查网络后重试。',
        queueBusy: false,
      });
      self.updateEntryLoading();
    });
  },

  onRetryConfig: function () {
    this.setData({ configChecked: false, configBlocked: false, configNetworkError: false, configMessage: '' });
    this.updateEntryLoading();
    this.checkConfig();
  },

  onQueueContinue: function () {
    this.setData({ queueDismissed: true });
    this.updateEntryLoading();
  },

  onQueueLater: function () {
    wx.reLaunch({ url: '/pages/index/index' });
  },

  fetchQuestions: function () {
    var self = this;
    self.setData({ loading: true, loadError: '' });
    self.updateEntryLoading();
    request({
      base: 'advisory',
      url: '/api/advisor/questions',
      method: 'GET',
      skipAuth: true,
      showError: false,
    }).then(function (list) {
      if (self._unloaded) return;
      if (!Array.isArray(list) || list.length === 0) {
        self.setData({ loading: false, loadError: '题目加载失败，请重试' });
        self.updateEntryLoading();
        return;
      }
      self.setData({ questions: list, loading: false });
      if (self._genderConfirmed) {
        self.refreshVisible(self.data.current || 0);
      }
      self.updateEntryLoading();
    }).catch(function (err) {
      if (self._unloaded) return;
      self.setData({ loading: false, loadError: (err && err.message) || '题目加载失败，请重试' });
      self.updateEntryLoading();
    });
  },

  checkLimit: function () {
    var self = this;
    request({
      base: 'advisory',
      url: '/api/advisor/test-limit',
      method: 'GET',
      showError: false,
      timeout: 15000,
    }).then(function (data) {
      if (self._unloaded) return;
      if (!data || data.canTest) {
        self.setData({
          limitChecked: true,
          limitBlocked: false,
          limitRequireLogin: false,
          limitRetryable: false,
          limitTitle: '',
          limitMessage: '',
        });
        self.updateEntryLoading();
        return;
      }
      if (data.accountDisabled) {
        self.setData({
          limitChecked: true,
          limitBlocked: true,
          limitRequireLogin: false,
          limitRetryable: false,
          limitTitle: '账号已被限制使用',
          limitMessage: data.error || data.message || '账号已被限制使用测肤功能，请联系客服',
        });
        self.updateEntryLoading();
        return;
      }
      var requireLogin = !!data.requireLogin;
      self.setData({
        limitChecked: true,
        limitBlocked: true,
        limitRequireLogin: requireLogin,
        limitRetryable: false,
        limitTitle: requireLogin
          ? '请先登录后使用'
          : (data.quotaPeriod === 'lifetime' ? '测肤次数已用完' : '今日测试次数已用完'),
        limitMessage: data.error || data.message || '今日测试次数已用完，请明天再试。',
      });
      self.updateEntryLoading();
    }).catch(function () {
      if (self._unloaded) return;
      self.setData({
        limitChecked: true,
        limitBlocked: true,
        limitRequireLogin: false,
        limitRetryable: true,
        limitTitle: '资格检查失败',
        limitMessage: '网络异常，暂时无法确认测肤资格，请检查网络后重试。',
      });
      self.updateEntryLoading();
    });
  },

  onRetryLimit: function () {
    if (this.data.entryLoading) return;
    this.setData({
      limitChecked: false,
      limitBlocked: false,
      limitRequireLogin: false,
      limitRetryable: false,
      limitTitle: '',
      limitMessage: '',
    });
    this.updateEntryLoading();
    this.checkLimit();
  },

  refreshVisible: function (index) {
    var answers = this.data.answers;
    var visible = this.data.questions.filter(function (q) { return isQuestionVisible(q, answers); });
    var safeIndex = Math.min(index, visible.length - 1);
    if (safeIndex < 0) safeIndex = 0;
    var question = visible[safeIndex] || null;
    var percent = visible.length ? Math.round(((safeIndex + 1) / visible.length) * 100) : 0;
    var initialDraft = [];
    if (question && question.type === 'multiple' && Array.isArray(answers[question.fieldName])) {
      initialDraft = answers[question.fieldName].slice();
    }
    var maxSelect = 0;
    if (question && typeof question.maxSelections === 'number') maxSelect = question.maxSelections;
    else if (question && typeof question.maxSelect === 'number') maxSelect = question.maxSelect;
    var self = this;
    this.setData({
      visibleQuestions: visible,
      current: safeIndex,
      question: question,
      multiDraft: initialDraft,
      maxSelect: maxSelect > 0 ? maxSelect : 0,
      progressPercent: percent,
    }, function () {
      self.setData({ scrollTop: self.data.scrollTop === 0 ? 1 : 0 });
    });
    this.persistStep(safeIndex);
    this.refreshDisplayOptions();
  },

  refreshDisplayOptions: function () {
    var q = this.data.question;
    if (!q) {
      this.setData({ displayOptions: [], isMultiple: false, nextLabel: '', nextDisabled: true });
      return;
    }
    var answers = this.data.answers;
    var multiDraft = this.data.multiDraft;
    var isMultiple = q.type === 'multiple';
    var display = (q.options || []).map(function (opt) {
      var checked = isMultiple
        ? multiDraft.indexOf(opt.value) > -1
        : answers[q.fieldName] === opt.value;
      return {
        value: opt.value,
        label: opt.label,
        description: opt.description || '',
        checked: checked,
      };
    });
    var selectedCount = isMultiple
      ? multiDraft.length
      : (answers[q.fieldName] !== undefined && answers[q.fieldName] !== null && answers[q.fieldName] !== '' ? 1 : 0);
    var nextLabel = '';
    var nextDisabled = true;
    if (isMultiple) {
      var isLast = this.data.current + 1 >= this.data.visibleQuestions.length;
      nextDisabled = selectedCount === 0;
      nextLabel = selectedCount > 0
        ? '已选 ' + selectedCount + ' 项，' + (isLast ? '开始面部检测' : '点击继续')
        : '请选择后继续';
    }
    this.setData({
      displayOptions: display,
      isMultiple: isMultiple,
      nextLabel: nextLabel,
      nextDisabled: nextDisabled,
    });
  },

  onSingleTap: function (e) {
    if (this._advancing) return;
    this._advancing = true;
    var self = this;
    var value = e.currentTarget.dataset.value;
    var q = this.data.question;
    var answers = Object.assign({}, this.data.answers);
    answers[q.fieldName] = value;
    this.setData({ answers: answers });
    this.persistAnswers(answers);
    this.refreshDisplayOptions();
    if (this._advanceTimer) clearTimeout(this._advanceTimer);
    self._advanceTimer = setTimeout(function () {
      self._advanceTimer = null;
      self._advancing = false;
      var runNext = function () { self.next(); };
      if (self.data.showExitConfirm) {
        self._deferredAdvance = runNext;
        return;
      }
      runNext();
    }, 280);
  },

  commitMultiDraft: function (draft) {
    var q = this.data.question;
    if (!q) return;
    var answers = Object.assign({}, this.data.answers);
    answers[q.fieldName] = draft.slice();
    this.setData({ answers: answers, multiDraft: draft.slice() });
    this.persistAnswers(answers);
    this.next();
  },

  onMultiTap: function (e) {
    if (this._advancing) return;
    var value = e.currentTarget.dataset.value;
    var q = this.data.question;
    if (!q) return;
    var isExclusive = value === 'none' || value === 'unknown';
    var draft = this.data.multiDraft.slice();
    if (isExclusive) {
      draft = [value];
      this.setData({ multiDraft: draft });
      this.refreshDisplayOptions();
      this._advancing = true;
      var self = this;
      if (this._advanceTimer) clearTimeout(this._advanceTimer);
      this._advanceTimer = setTimeout(function () {
        self._advanceTimer = null;
        self._advancing = false;
        var runCommit = function () { self.commitMultiDraft(draft); };
        if (self.data.showExitConfirm) {
          self._deferredAdvance = runCommit;
          return;
        }
        runCommit();
      }, 280);
      return;
    }
    draft = draft.filter(function (item) { return item !== 'none' && item !== 'unknown'; });
    var idx = draft.indexOf(value);
    if (idx > -1) {
      draft.splice(idx, 1);
    } else {
      if (this.data.maxSelect > 0 && draft.length >= this.data.maxSelect) {
        wx.showToast({ title: '最多选择 ' + this.data.maxSelect + ' 项', icon: 'none' });
        return;
      }
      draft.push(value);
    }
    this.setData({ multiDraft: draft });
    this.refreshDisplayOptions();
  },

  onMultiConfirm: function () {
    if (this._advancing || this.data.nextDisabled) return;
    if (this.data.multiDraft.length === 0) {
      wx.showToast({ title: '请至少选择一项', icon: 'none' });
      return;
    }
    this._advancing = true;
    var self = this;
    var draft = this.data.multiDraft.slice();
    if (this._advanceTimer) clearTimeout(this._advanceTimer);
    self._advanceTimer = setTimeout(function () {
      self._advanceTimer = null;
      self._advancing = false;
      var runCommit = function () { self.commitMultiDraft(draft); };
      if (self.data.showExitConfirm) {
        self._deferredAdvance = runCommit;
        return;
      }
      runCommit();
    }, 120);
  },

  next: function () {
    var nextIndex = this.data.current + 1;
    if (nextIndex >= this.data.visibleQuestions.length) {
      this.finish();
    } else {
      this.refreshVisible(nextIndex);
    }
  },

  onGenderTap: function (e) {
    var value = e.currentTarget.dataset.value;
    if (value !== 'female' && value !== 'male') return;
    /** @type {Record<string, any>} */
    var answers = Object.assign({}, this.data.answers);
    answers.gender = value;
    if (value === 'male') {
      delete answers.pregnancy;
      delete answers.menstrualCycle;
    }
    var startIndex = 0;
    if (!this._genderConfirmed && this._restoredStep !== null) {
      startIndex = this._restoredStep;
    }
    this._genderConfirmed = true;
    this.setData({ answers: answers, phase: 'quiz', genderValue: value, genderSource: '' });
    this.persistAnswers(answers);
    if (!this._startTracked) {
      this._startTracked = true;
      if (!this._hasSavedProgress) analytics.track('questionnaire_start');
    }
    this._startedAt = Date.now();
    var visible = this.data.questions.filter(function (q) { return isQuestionVisible(q, answers); });
    var safeIndex = visible.length ? Math.min(Math.max(0, startIndex), visible.length - 1) : 0;
    this._restoredStep = null;
    this._startStepIndex = safeIndex;
    this.refreshVisible(safeIndex);
  },

  onPrev: function () {
    if (this._advancing) return;
    if (this._advanceTimer) {
      clearTimeout(this._advanceTimer);
      this._advanceTimer = null;
    }
    if (this.data.current > 0) {
      var target = this.data.current - 1;
      this._startStepIndex = target;
      this._startedAt = Date.now();
      this.refreshVisible(target);
    } else {
      this._genderConfirmed = false;
      this.setData({ phase: 'gender' }, function () {
        wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      });
    }
  },

  finish: function () {
    var now = Date.now();
    var timeSpent = now - (this._startedAt || now);
    var answered = this.data.current - this._startStepIndex + 1;
    if (answered < 1) answered = 1;
    var avgTime = timeSpent / answered;
    var isTooFast = (answered >= 4 && avgTime < 1200) ||
      (answered >= 6 && timeSpent < 5000);
    if (isTooFast) {
      this.setData({ showQualityWarning: true });
      return;
    }
    this.doFinish();
  },

  doFinish: function () {
    var self = this;
    if (this._finishing || this._unloaded) return;
    this._finishing = true;
    this._deferredAdvance = null;
    this.persistAnswers();
    analytics.track('questionnaire_complete', {
      fieldCount: Object.keys(this.data.answers || {}).length,
    });
    var freeRetry = false;
    try { freeRetry = wx.getStorageSync(config.STORAGE_KEYS.FREE_RETRY) === 'true'; } catch (e) {}
    wx.showLoading({ title: '正在进入', mask: true });
    wx.navigateTo({
      url: freeRetry ? '/pages/analyzing/analyzing' : '/pages/capture/capture',
      success: function () {
        wx.hideLoading();
      },
      fail: function () {
        wx.hideLoading();
        self._finishing = false;
        if (self._unloaded) return;
        wx.showToast({ title: '暂时无法进入，请重试', icon: 'none', duration: 2500 });
      },
    });
  },

  onQualityCancel: function () {
    this.setData({ showQualityWarning: false });
  },

  onQualityConfirm: function () {
    this._startedAt = Date.now();
    this._startStepIndex = this.data.current;
    this.setData({ showQualityWarning: false });
    this.doFinish();
  },

  onGenderExit: function () {
    this._answersReady = false;
    try {
      wx.removeStorageSync(config.STORAGE_KEYS.ANSWERS);
      wx.removeStorageSync(config.STORAGE_KEYS.ANSWERS_SAVED_AT);
      wx.removeStorageSync(config.STORAGE_KEYS.ANSWERS_STEP);
    } catch (e) {}
    wx.reLaunch({ url: '/pages/index/index' });
  },

  onRequestExit: function () {
    this.setData({ showExitConfirm: true });
  },

  onExitCancel: function () {
    this.setData({ showExitConfirm: false });
    var deferred = this._deferredAdvance;
    this._deferredAdvance = null;
    if (deferred) deferred();
  },

  onExitConfirm: function () {
    if (this._advanceTimer) {
      clearTimeout(this._advanceTimer);
      this._advanceTimer = null;
    }
    this._advanceTimer = null;
    this._advancing = false;
    this._deferredAdvance = null;
    this.setData({ showExitConfirm: false });
    wx.reLaunch({
      url: '/pages/index/index',
      fail: function () {
        wx.showToast({ title: '返回首页失败，请重试', icon: 'none' });
      },
    });
  },

  onHeaderTabNav: function (e) {
    if (this._advanceTimer) {
      clearTimeout(this._advanceTimer);
      this._advanceTimer = null;
    }
    this._advancing = false;
    this._deferredAdvance = null;
    this.persistAnswers();
    var tab = (e && e.detail && e.detail.tab) || 'profile';
    wx.switchTab({
      url: tab === 'diary' ? '/pages/archive/archive' : '/pages/profile/profile',
      fail: function () {
        wx.showToast({ title: '页面跳转失败，请重试', icon: 'none' });
      },
    });
  },

  onGoLogin: function () {
    var self = this;
    if (this._loginOpening) return;
    this._loginOpening = true;
    wx.navigateTo({
      url: '/pages/login/login',
      complete: function () {
        setTimeout(function () { self._loginOpening = false; }, 300);
      },
    });
  },

  onBackHome: function () {
    if (this._advanceTimer) {
      clearTimeout(this._advanceTimer);
      this._advanceTimer = null;
    }
    this._deferredAdvance = null;
    wx.reLaunch({
      url: '/pages/index/index',
      fail: function () {
        wx.showToast({ title: '返回首页失败，请重试', icon: 'none' });
      },
    });
  },
});
