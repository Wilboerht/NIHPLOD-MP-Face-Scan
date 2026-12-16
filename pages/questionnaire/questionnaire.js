var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var analytics = require('../../utils/analytics.js');
var definePage = require('../../utils/page.js').definePage;

var DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// 前置条件判断（同 H5 Question.dependsOn：equals / notEquals / contains）
// 另含 H5 questions/page.tsx 的硬编码规则：男性不显示孕期/经期题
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
    loading: true,
    loadError: '',
    // 测肤次数预检拦截（H5 questions/page.tsx 同口径：requireLogin / lifetime / day）
    limitBlocked: false,
    limitRequireLogin: false,
    limitTitle: '',
    limitMessage: '',
    phase: 'gender',      // gender（第 0 步：性别选择）→ quiz（答题）
    questions: [],        // 接口原始题目
    visibleQuestions: [], // 按 dependsOn 过滤后
    current: 0,
    question: null,
    displayOptions: [],   // 带 checked 标记的选项（WXML 不支持 indexOf，勾选态预算好）
    /** @type {Record<string, any>} */
    answers: {},
    multiDraft: [],       // 多选题当前勾选
    maxSelect: 0,         // 多选上限（0 为不限）
    progressPercent: 0,
  },

  onLoad: function () {
    if (!getApp().hasPrivacyConsentForCurrentUser || !getApp().hasPrivacyConsentForCurrentUser()) {
      wx.reLaunch({ url: '/pages/index/index' });
      return;
    }
    // 账号切换防御：保留的在途流程若属于其他账号，先清掉再读取草稿
    try { auth.ensureFlowOwnerForCurrentUser(); } catch (e) {}
    this._advancing = false;
    this._advanceTimer = null;
    // 恢复未完成的问卷草稿；flow 轮换规则见下方（避免旧失败/已完成会话被复用）
    var saved = {};
    var hasPending = false;
    try {
      hasPending = !!wx.getStorageSync(config.STORAGE_KEYS.PENDING_ANALYSIS);
      var savedAt = Number(wx.getStorageSync(config.STORAGE_KEYS.ANSWERS_SAVED_AT)) || 0;
      if (savedAt && Date.now() - savedAt <= DRAFT_TTL_MS) {
        saved = wx.getStorageSync(config.STORAGE_KEYS.ANSWERS) || {};
      } else if (hasPending) {
        // 旧版本 pending 可能没有草稿时间戳：仍保留答案供失败会话重试
        saved = wx.getStorageSync(config.STORAGE_KEYS.ANSWERS) || {};
      } else {
        wx.removeStorageSync(config.STORAGE_KEYS.ANSWERS);
        wx.removeStorageSync(config.STORAGE_KEYS.ANSWERS_SAVED_AT);
      }
    } catch (e) {}
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) saved = {};
    if (saved.gender === 'male') {
      delete saved.pregnancy;
      delete saved.menstrualCycle;
    }
    this._answersReady = true;
    this.setData({
      answers: saved,
      phase: saved.gender ? 'quiz' : 'gender',
    });
    var currentUser = auth.getUser() || {};
    if (currentUser.id) {
      try { wx.setStorageSync(config.STORAGE_KEYS.FLOW_OWNER, String(currentUser.id)); } catch (e) {}
    }
    // 首页已开启的 flow 可直接复用，保证 session_start → 问卷 → 分析可 join；
    // 只有「上一次已完成报告」「存在失败待恢复会话」或没有 flow 时才轮换。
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
    analytics.track('questionnaire_start');
    this.fetchQuestions();
    this.checkLimit();
  },

  onShow: function () {
    if (this.data.limitBlocked && this.data.limitRequireLogin && auth.isLoggedIn()) {
      this.checkLimit();
    }
  },

  onUnload: function () {
    if (this._advanceTimer) {
      clearTimeout(this._advanceTimer);
      this._advanceTimer = null;
    }
    if (this._answersReady) this.persistAnswers();
  },

  persistAnswers: function (answers) {
    try {
      var data = answers || this.data.answers || {};
      wx.setStorageSync(config.STORAGE_KEYS.ANSWERS, data);
      wx.setStorageSync(config.STORAGE_KEYS.ANSWERS_SAVED_AT, Date.now());
    } catch (e) {}
  },

  fetchQuestions: function () {
    var self = this;
    self.setData({ loading: true, loadError: '' });
    // GET /api/advisor/questions 返回题目数组本体（非 {success,data} 包装，见 H5 questions/route.ts）
    request({
      base: 'advisory',
      url: '/api/advisor/questions',
      method: 'GET',
      skipAuth: true,
      showError: false,
    }).then(function (list) {
      if (!Array.isArray(list) || list.length === 0) {
        self.setData({ loading: false, loadError: '题目加载失败，请重试' });
        return;
      }
      self.setData({ questions: list, loading: false });
      self.refreshVisible(0);
    }).catch(function (err) {
      self.setData({ loading: false, loadError: err.message || '题目加载失败，请重试' });
    });
  },

  // 测肤次数预检：进页即查，避免用户走完拍摄流程才在 analyze 阶段被拒
  // 服务端按会员等级返回 canTest / requireLogin / quotaPeriod / error（usage-limit.ts）
  checkLimit: function () {
    var self = this;
    request({
      base: 'advisory',
      url: '/api/advisor/test-limit',
      method: 'GET',
      showError: false,
    }).then(function (data) {
      if (!data || data.canTest) {
        self.setData({
          limitBlocked: false,
          limitRequireLogin: false,
          limitTitle: '',
          limitMessage: '',
        });
        return;
      }
      if (data.accountDisabled) {
        self.setData({
          limitBlocked: true,
          limitRequireLogin: false,
          limitTitle: '测肤功能已被限制',
          limitMessage: data.error || data.message || '账号已被限制使用测肤功能，请联系客服',
        });
        return;
      }
      var requireLogin = !!data.requireLogin;
      self.setData({
        limitBlocked: true,
        limitRequireLogin: requireLogin,
        limitTitle: requireLogin
          ? '测肤需登录后使用'
          : (data.quotaPeriod === 'lifetime' ? '测肤次数已用完' : '今日次数已用完'),
        limitMessage: data.error || data.message || '今日测试次数已用完，请明天再试。',
      });
    }).catch(function () {
      // 预检失败不阻塞主流程，同时清除上一次登录/限额拦截的残留状态
      self.setData({
        limitBlocked: false,
        limitRequireLogin: false,
        limitTitle: '',
        limitMessage: '',
      });
    });
  },

  // 根据当前 answers 重新计算可见题目，并定位到指定下标
  refreshVisible: function (index) {
    var answers = this.data.answers;
    var visible = this.data.questions.filter(function (q) { return isQuestionVisible(q, answers); });
    var safeIndex = Math.min(index, visible.length - 1);
    var question = visible[safeIndex] || null;
    var percent = visible.length ? Math.round(((safeIndex + 1) / visible.length) * 100) : 0;
    var initialDraft = [];
    if (question && question.type === 'multiple' && Array.isArray(answers[question.fieldName])) {
      initialDraft = answers[question.fieldName].slice();
    }
    this.setData({
      visibleQuestions: visible,
      current: safeIndex,
      question: question,
      multiDraft: initialDraft,
      maxSelect: question && typeof question.maxSelections === 'number'
        ? question.maxSelections
        : question && typeof question.maxSelect === 'number'
          ? question.maxSelect
          : (question && question.id === 'primaryConcern' ? 3 : 0),
      progressPercent: percent,
    }, function () {
      wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    });
    this.refreshDisplayOptions();
  },

  // 计算当前题每个选项的 checked 状态
  refreshDisplayOptions: function () {
    var q = this.data.question;
    if (!q) {
      this.setData({ displayOptions: [] });
      return;
    }
    var answers = this.data.answers;
    var multiDraft = this.data.multiDraft;
    var display = (q.options || []).map(function (opt) {
      var checked = q.type === 'multiple'
        ? multiDraft.indexOf(opt.value) > -1
        : answers[q.fieldName] === opt.value;
      return {
        value: opt.value,
        label: opt.label,
        description: opt.description || '',
        checked: checked,
      };
    });
    this.setData({ displayOptions: display });
  },

  // 单选：选中即进入下一题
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
    // 让选中态和勾选反馈可见，再进入下一题
    self._advanceTimer = setTimeout(function () {
      self._advanceTimer = null;
      self._advancing = false;
      self.next();
    }, 140);
  },

  // 多选：切换勾选，点"下一题"确认；过敏题的“没有/不清楚”与具体过敏项互斥
  onMultiTap: function (e) {
    var value = e.currentTarget.dataset.value;
    var q = this.data.question;
    var isAllergies = q && q.fieldName === 'allergies';
    var isExclusive = value === 'none' || value === 'unknown';
    var draft = this.data.multiDraft.slice();
    var idx = draft.indexOf(value);
    if (isAllergies && isExclusive) {
      draft = idx > -1 ? [] : [value];
    } else {
      if (isAllergies) {
        draft = draft.filter(function (item) { return item !== 'none' && item !== 'unknown'; });
        idx = draft.indexOf(value);
      }
      if (idx > -1) {
        draft.splice(idx, 1);
      } else {
        if (this.data.maxSelect > 0 && draft.length >= this.data.maxSelect) {
          wx.showToast({ title: '最多选择 ' + this.data.maxSelect + ' 项', icon: 'none' });
          return;
        }
        draft.push(value);
      }
    }
    this.setData({ multiDraft: draft });
    this.refreshDisplayOptions();
  },

  onMultiConfirm: function () {
    if (this._advancing) return;
    var q = this.data.question;
    if (this.data.multiDraft.length === 0) {
      wx.showToast({ title: '请至少选择一项', icon: 'none' });
      return;
    }
    this._advancing = true;
    var self = this;
    var answers = Object.assign({}, this.data.answers);
    answers[q.fieldName] = this.data.multiDraft.slice();
    this.setData({ answers: answers });
    this.persistAnswers(answers);
    self._advanceTimer = setTimeout(function () {
      self._advanceTimer = null;
      self._advancing = false;
      self.next();
    }, 80);
  },

  next: function () {
    var nextIndex = this.data.current + 1;
    if (nextIndex >= this.data.visibleQuestions.length) {
      this.finish();
    } else {
      this.refreshVisible(nextIndex);
    }
  },

  // 第 0 步：性别选择（选中即进入答题；写入 answers.gender，H5 analyze schema 的 answers.gender 字段）
  onGenderTap: function (e) {
    var value = e.currentTarget.dataset.value;
    var answers = Object.assign({}, this.data.answers);
    answers.gender = value;
    // 与 H5 一致：选男时清除孕期/经期答案（题目不再展示）
    if (value === 'male') {
      delete answers.pregnancy;
      delete answers.menstrualCycle;
    }
    this.setData({ answers: answers, phase: 'quiz' });
    this.persistAnswers(answers);
    // 性别影响题目可见性（男隐藏孕期/经期题），重算可见题目
    this.refreshVisible(this.data.current);
  },

  onPrev: function () {
    if (this._advancing) return;
    if (this.data.current > 0) {
      this.refreshVisible(this.data.current - 1);
    } else {
      // 第一题再点"上一题"回到性别选择
      this.setData({ phase: 'gender' }, function () {
        wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      });
    }
  },

  finish: function () {
    // answers 做最后兜底（H5 AnalyzeRequestSchema refine 校验）
    this.persistAnswers();
    analytics.track('questionnaire_complete', {
      fieldCount: Object.keys(this.data.answers || {}).length,
    });
    wx.navigateTo({ url: '/pages/capture/capture' });
  },

  // 拦截卡按钮：去登录（requireLogin 兜底）/ 返回首页
  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  onBackHome: function () {
    wx.reLaunch({ url: '/pages/index/index' });
  },
});
