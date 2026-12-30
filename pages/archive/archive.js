// 测肤档案（对齐 H5 用户中心「护肤档案」面板）：
// 统计（连续/累计/最长打卡 + 测肤次数）+ 肌肤变化趋势 + 近30天打卡色带 + 护肤历程时间线 + 打卡表单
// 数据直连子站（Bearer）：/api/user/diary（聚合/分页/增删）、/api/user/skin-trends、/api/advisor/history
var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var util = require('../../utils/util.js');
var businessDate = require('../../utils/business-date.js');
var account = require('../../utils/account.js');
var trend = require('../../utils/trend.js');
var personaUtil = require('../../utils/persona.js');
var subscribe = require('../../utils/subscribe.js');
var navMetrics = require('../../utils/nav-metrics.js');
var keyboardUtil = require('../../utils/keyboard.js');
var definePage = require('../../utils/page.js').definePage;

var ENTRIES_PAGE_SIZE = 30;
var TESTS_PAGE_SIZE = 50;
var MAX_TAGS = 5;
var BACKFILL_DAYS = 90; // 可补打卡窗口（与服务端写入窗口一致）

var STATE_KEYS = ['great', 'good', 'normal', 'bad', 'terrible'];
var STATE_META = {
  great: { label: '很好', color: '#3D7A4D', icon: 'state-great' },
  good: { label: '不错', color: '#5A7A43', icon: 'state-good' },
  normal: { label: '一般', color: '#6F5A41', icon: 'state-normal' },
  bad: { label: '较差', color: '#8A532F', icon: 'state-bad' },
  terrible: { label: '很差', color: '#A33A36', icon: 'state-terrible' },
};

var FACTION_KEYS = ['sensitive', 'minimalist', 'luxury', 'ageless', 'desert', 'oily', 'combination', 'guardian'];

function resolveAccent(persona, rawType) {
  if (persona && FACTION_KEYS.indexOf(persona) >= 0) {
    return personaUtil.getFaction(persona).accent;
  }
  var raw = String(rawType || '').toLowerCase();
  if (!raw) return '';
  if (/sensitive|敏感/.test(raw)) return personaUtil.getFaction('sensitive').accent;
  if (/combination|mixed|combo|混合/.test(raw)) return personaUtil.getFaction('combination').accent;
  if (/dry|干/.test(raw)) return personaUtil.getFaction('desert').accent;
  if (/oily|油/.test(raw)) return personaUtil.getFaction('oily').accent;
  if (/normal|中性|正常/.test(raw)) return personaUtil.getFaction('guardian').accent;
  return '';
}

// 预置标签（与 H5 CheckInModal 一致）：肌肤表现 + 其他因素
var SKIN_TAGS = ['出油', '干燥', '暗沉', '泛红', '痘痘', '闭口', '局部受损'];
var SITUATION_TAGS = ['熬夜', '换季', '姨妈期', '压力', '医美', '醉酒', '暴晒'];

function buildTagOptions(list, selected) {
  var picked = Array.isArray(selected) ? selected : [];
  return list.map(function (label) {
    return { value: label, label: label, selected: picked.indexOf(label) !== -1 };
  });
}

var AUTO_NOTE_PREFIX = '在线测肤';

// UTC 日历日加减（dateStr 为 YYYY-MM-DD）
function addDays(dateStr, delta) {
  var d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  var m = d.getUTCMonth() + 1;
  var day = d.getUTCDate();
  return d.getUTCFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
}

// dateStr 是否在 [today-maxAgo, today] 内（含今天）
function withinDays(dateStr, todayStr, maxAgo) {
  if (!dateStr || dateStr > todayStr) return false;
  var d = Date.parse(dateStr + 'T00:00:00Z');
  var t = Date.parse(todayStr + 'T00:00:00Z');
  return (t - d) / 86400000 <= maxAgo;
}

// YYYY-MM-DD → "M月D日"
function fmtDateLabel(dateStr) {
  return parseInt(dateStr.slice(5, 7), 10) + '月' + parseInt(dateStr.slice(8, 10), 10) + '日';
}

function weekdayLabel(dateStr) {
  var d = new Date(dateStr + 'T00:00:00Z');
  if (isNaN(d.getTime())) return '';
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getUTCDay()];
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

function formatClock(iso) {
  if (!iso) return '';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function hexToRgb(hex) {
  var value = String(hex || '').replace('#', '');
  if (value.length === 3) {
    value = value.charAt(0) + value.charAt(0) + value.charAt(1) + value.charAt(1) + value.charAt(2) + value.charAt(2);
  }
  var num = parseInt(value, 16);
  if (isNaN(num)) return null;
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

// 与 H5 color-mix(in srgb, colorA weightA, colorB) 等价的近似混色
function mixHex(colorA, colorB, weightA) {
  var a = hexToRgb(colorA);
  var b = hexToRgb(colorB);
  if (!a || !b) return colorB;
  function part(n) {
    var s = Math.max(0, Math.min(255, Math.round(n))).toString(16);
    return s.length < 2 ? '0' + s : s;
  }
  return '#' + part(a.r * weightA + b.r * (1 - weightA)) +
    part(a.g * weightA + b.g * (1 - weightA)) +
    part(a.b * weightA + b.b * (1 - weightA));
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    headerHeight: 64,
    archiveView: 'hub',
    archiveTitle: '护肤档案',
    notLoggedIn: false,
    loading: true,
    loadError: false,
    todayStr: '',
    minDate: '',
    summary: null,
    isEmpty: false,
    showCheckInSection: false,
    recentCheckinCount: 0,
    nextCheckinPoints: 1,
    testAccentBg: 'rgba(91, 124, 174, 0.14)',

    // 趋势
    trendsLoaded: false,
    trendsError: false,
    trendUnlocked: false,
    trendRange: 30,
    rangeOptions: [7, 30, 90],
    trendMetric: 'overall',
    trendMetrics: [],
    trendMetricLabels: [],
    trendMetricIndex: 0,
    trendMetricLabel: '综合评分',
    hasTrendMetricSelect: false,
    activeTrendPoint: null,
    rangeEmpty: false,
    trendSummary: null,
    trendCards: [],
    trendHasCharts: false,

    // 测肤记录
    tests: [],
    testsLoaded: false,
    testsError: false,
    testsTotal: 0,
    testsHasMore: false,

    // 日记/时间线
    entries: [],
    entriesHasMore: false,
    timeline: [],
    timelineExpanded: false,
    timelineHiddenCount: 0,
    band: [],
    checkinCount: 0,
    activeBand: null,
    manualToday: null,
    pendingFeedbackCount: null,
    pendingFeedbackLoading: true,
    loadingMore: false,
    confirmingDeleteId: '',

    // 打卡表单
    formOpen: false,
    formLoading: false,
    dateLoading: false,
    savingAction: '',
    formTitle: '',
    formDate: '',
    formDateLabel: '',
    formState: 'good',
    formTags: [],
    formNote: '',
    formIsEdit: false,
    formReward: 0,
    formIsBackfill: false,
    extrasExpanded: false,
    keyboardOffset: 0,
    saving: false,
    stateOptions: [],
    skinTagOptions: [],
    situationTagOptions: [],
  },

  onLoad: function () {
    var metrics = navMetrics.getNavMetrics();
    this.setData({ headerHeight: metrics.headerHeight });
    this._unloaded = false;
    this._pageVisible = true;
    this._trendDays = [];
    this._trendMetrics = [];
    this._trendViews = {};
    this._loaded = false;
    this._submitting = false;
    this._deleting = false;
    this._seq = { entries: 0, tests: 0, trends: 0, form: 0 };
    var assetBase = config.ADVISORY_BASE_URL;
    var stateOptions = STATE_KEYS.map(function (key) {
      return {
        key: key,
        value: key,
        label: STATE_META[key].label,
        color: STATE_META[key].color,
        iconUrl: assetBase + '/mp-assets/icons/' + STATE_META[key].icon + '.png',
      };
    });
    this.setData({
      stateOptions: stateOptions,
      skinTagOptions: buildTagOptions(SKIN_TAGS, []),
      situationTagOptions: buildTagOptions(SITUATION_TAGS, []),
    });
  },

  onShow: function () {
    this._pageVisible = true;
    // "今天"快照：每次进入刷新；跨午夜后同步刷新依赖日历日的视图与统计
    var todayStr = businessDate.todayStr();
    var dateChanged = !!this._todayStr && this._todayStr !== todayStr;
    this._todayStr = todayStr;
    this.setData({
      todayStr: todayStr,
      minDate: addDays(todayStr, -BACKFILL_DAYS),
    });
    if (!auth.isLoggedIn()) {
      this._loaded = false;
      this._sheetOpen = false;
      this.setData({
        notLoggedIn: true,
        loading: false,
        archiveView: 'hub',
        archiveTitle: '护肤档案',
      });
      this.syncTabBar();
      return;
    }
    this.setData({ notLoggedIn: false });
    this.syncTabBar();
    this.loadFeedbackPending();
    if (!this._loaded) {
      this._loaded = true;
      this.loadEntries();
      this.loadTrends();
    } else if (dateChanged || this._needsRefresh) {
      this._needsRefresh = false;
      this.loadEntries({ silent: true });
      this.loadTrends({ silent: true });
    }
    if (this.data.archiveView === 'trend') this.redrawTrend();
  },

  onHide: function () {
    this._pageVisible = false;
    if (this._loaded) this._needsRefresh = true;
    if (this.data.formLoading || this.data.keyboardOffset) {
      this.setData({ formLoading: false, keyboardOffset: 0 });
    }
    this.showTabBar();
  },

  loadFeedbackPending: function () {
    var self = this;
    this.setData({ pendingFeedbackLoading: true });
    request({
      base: 'advisory',
      url: '/api/user/product-feedback/pending',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (self._unloaded) return;
      var items = (res && res.items) || [];
      self.setData({
        pendingFeedbackCount: Array.isArray(items) ? items.length : 0,
        pendingFeedbackLoading: false,
      });
    }).catch(function () {
      if (self._unloaded) return;
      self.setData({ pendingFeedbackLoading: false });
    });
  },

  onUnload: function () {
    this._unloaded = true;
    this._pageVisible = false;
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

  syncTabBar: function () {
    var shouldHide = !!this._sheetOpen || this.data.archiveView !== 'hub';
    if (shouldHide) {
      if (wx.hideTabBar) wx.hideTabBar({ animation: false, fail: function () {} });
    } else if (wx.showTabBar) {
      wx.showTabBar({ animation: false, fail: function () {} });
    }
  },

  hideTabBar: function () {
    this._sheetOpen = true;
    this.syncTabBar();
  },

  showTabBar: function () {
    this._sheetOpen = false;
    this.syncTabBar();
  },

  onHubOpenView: function (e) {
    var view = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.view : '';
    if (view !== 'checkin' && view !== 'trend') return;
    var self = this;
    var titles = { checkin: '打卡日历', trend: '肌肤变化' };
    this.setData({
      archiveView: view,
      archiveTitle: titles[view],
    }, function () {
      if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      self.syncTabBar();
      if (view === 'trend') self.redrawTrend();
    });
  },

  onArchiveBack: function () {
    if (this.data.archiveView === 'hub') return;
    var self = this;
    this.setData({
      archiveView: 'hub',
      archiveTitle: '护肤档案',
    }, function () {
      if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      self.syncTabBar();
    });
  },

  onPullDownRefresh: function () {
    if (!auth.isLoggedIn()) {
      wx.stopPullDownRefresh();
      return;
    }
    var self = this;
    self._loaded = true;
    Promise.all([
      self.loadEntries({ silent: true }),
      self.loadTrends({ silent: true }),
    ]).then(
      function () { wx.stopPullDownRefresh(); },
      function () { wx.stopPullDownRefresh(); }
    );
  },

  // --------------------------------------------------------------------------
  // 数据加载
  // --------------------------------------------------------------------------

  loadEntries: function (options) {
    var self = this;
    var silent = !!(options && options.silent) && this.data.entries.length > 0;
    var seq = ++self._seq.entries;
    if (!silent) self.setData({ loading: true, loadError: false, loadingMore: false });
    else self.setData({ loadingMore: false });
    return request({
      base: 'advisory',
      url: '/api/user/diary?bootstrap=1&limit=' + ENTRIES_PAGE_SIZE,
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (seq !== self._seq.entries) return;
      var fresh = (res && res.data) || [];
      var pagination = (res && res.pagination) || {};
      var total = typeof pagination.total === 'number' ? pagination.total : null;
      var merged = fresh;
      if (silent && !(fresh.length === 0 && total === 0)) {
        // 静默刷新保留已加载的更早分页，避免从结果页返回后档案第一页被重置
        var oldestFresh = fresh.length ? fresh[fresh.length - 1].date : '';
        var older = (self.data.entries || []).filter(function (entry) {
          return !oldestFresh || entry.date < oldestFresh;
        });
        merged = fresh.concat(older);
      }
      merged.sort(function (a, b) {
        return String(b.date || '').localeCompare(String(a.date || ''));
      });
      self.setData({
        loading: false,
        loadError: false,
        entries: merged,
        summary: (res && res.summary) || self.data.summary,
        entriesHasMore: total !== null
          ? merged.length < total
          : !!pagination.hasMore,
      });
      self.buildViews();
    }).catch(function () {
      if (seq !== self._seq.entries) return;
      self.setData({ loading: false, loadError: !silent });
    });
  },

  // 打卡/删除后的轻量刷新：只刷新首屏，保留已加载的更早记录
  reloadEntries: function () {
    var self = this;
    var seq = ++self._seq.entries;
    this.setData({ loadingMore: false });
    var limit = Math.min(50, Math.max(ENTRIES_PAGE_SIZE, this.data.entries.length || 0));
    return request({
      base: 'advisory',
      url: '/api/user/diary?bootstrap=1&limit=' + limit,
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (seq !== self._seq.entries) return;
      var fresh = (res && res.data) || [];
      var pagination = (res && res.pagination) || {};
      var total = typeof pagination.total === 'number' ? pagination.total : null;
      var oldestFresh = fresh.length ? fresh[fresh.length - 1].date : '';
      var older = oldestFresh
        ? (self.data.entries || []).filter(function (entry) { return entry.date < oldestFresh; })
        : [];
      var merged = fresh.concat(older);
      merged.sort(function (a, b) {
        return String(b.date || '').localeCompare(String(a.date || ''));
      });
      self.setData({
        entries: merged,
        summary: (res && res.summary) || self.data.summary,
        entriesHasMore: total !== null
          ? merged.length < total
          : !!pagination.hasMore,
        timelineExpanded: false,
      });
      self.buildViews();
    }).catch(function () {
      if (seq !== self._seq.entries) return;
      account.toast('列表刷新失败，请稍后再试');
    });
  },

  removeEntryDate: function (dateStr) {
    this._seq.entries += 1;
    var target = String(dateStr || '').slice(0, 10);
    var entries = (this.data.entries || []).filter(function (entry) {
      return entry.date.slice(0, 10) !== target;
    });
    this.setData({ entries: entries });
    this.buildViews();
  },

  loadTrends: function (options) {
    var self = this;
    var silent = !!(options && options.silent) && this.data.trendsLoaded;
    var seq = ++self._seq.trends;
    if (!silent) self.setData({ trendsLoaded: false, trendsError: false });
    return request({
      base: 'advisory',
      url: '/api/user/skin-trends',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (seq !== self._seq.trends) return;
      var data = res && res.data;
      if (!data || !Array.isArray(data.dates) || !Array.isArray(data.scores) || data.dates.length < 2) {
        self._trendDays = [];
        self._trendMetrics = [];
        self._trendViews = {};
        self.setData({
          trendsLoaded: true,
          trendsError: false,
          trendUnlocked: false,
          rangeEmpty: false,
          trendSummary: null,
          trendCards: [],
          trendHasCharts: false,
          activeTrendPoint: null,
        });
        return;
      }
      // 按本地日历日聚合（同日多次取最后一次），保留最近 90 天
      var metrics = Array.isArray(data.metrics) && data.metrics.length
        ? data.metrics
        : [{ key: 'overall', label: '综合评分', values: data.scores }];
      var byDay = {};
      for (var i = 0; i < data.dates.length; i++) {
        var iso = data.dates[i];
        var day = util.clientDateStr(new Date(iso));
        if (!byDay[day]) {
          byDay[day] = { dateStr: day, iso: iso, score: data.scores[i], metricValues: {} };
        }
        byDay[day].score = data.scores[i];
        byDay[day].iso = iso;
        metrics.forEach(function (metric) {
          byDay[day].metricValues[metric.key] = Array.isArray(metric.values) ? metric.values[i] : null;
        });
      }
      var days = Object.keys(byDay).sort().map(function (key) {
        return byDay[key];
      }).slice(-90);
      self._trendDays = days;
      self._trendMetrics = metrics.map(function (metric) {
        return { key: metric.key, label: metric.label || metric.key };
      });
      if (days.length < 2) {
        self._trendMetrics = [];
        self._trendViews = {};
        self.setData({
          trendsLoaded: true,
          trendsError: false,
          trendUnlocked: false,
          trendCards: [],
          trendHasCharts: false,
        });
        return;
      }
      var selected = self.data.trendMetric;
      if (!self._trendMetrics.some(function (metric) { return metric.key === selected; })) {
        selected = self._trendMetrics[0] ? self._trendMetrics[0].key : 'overall';
      }
      self.setData({
        trendsLoaded: true,
        trendsError: false,
        trendUnlocked: true,
        trendMetrics: self._trendMetrics,
        trendMetric: selected,
      });
      self.applyTrendRange();
    }).catch(function () {
      if (seq !== self._seq.trends) return;
      if (silent) {
        self.setData({ trendsLoaded: true });
      } else {
        self.setData({ trendsLoaded: true, trendsError: true });
      }
    });
  },

  loadTests: function (options) {
    var self = this;
    var silent = !!(options && options.silent) && this.data.tests.length > 0;
    var seq = ++self._seq.tests;
    if (!silent) self.setData({ testsLoaded: false, testsError: false, loadingMore: false });
    else self.setData({ loadingMore: false });
    return request({
      base: 'advisory',
      url: '/api/advisor/history?page=1&limit=' + TESTS_PAGE_SIZE + '&lite=1&view=1',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (seq !== self._seq.tests) return;
      var fresh = (res && res.history) || [];
      var rawTotal = res && res.pagination && res.pagination.total;
      var total = typeof rawTotal === 'number' ? rawTotal : null;
      var merged = fresh;
      if (silent && !(fresh.length === 0 && total === 0)) {
        // 静默刷新保留已加载的更早记录，游标仍指向已合并列表的最后一条
        var freshIds = {};
        fresh.forEach(function (item) { freshIds[item.sessionId] = true; });
        var older = (self.data.tests || []).filter(function (item) {
          return !freshIds[item.sessionId];
        });
        merged = fresh.concat(older);
        merged.sort(function (a, b) {
          return String(b.completedAt || '').localeCompare(String(a.completedAt || ''));
        });
      }
      self.setData({
        testsLoaded: true,
        testsError: false,
        tests: merged,
        testsTotal: total !== null ? total : self.data.testsTotal,
        testsHasMore: total !== null ? merged.length < total : fresh.length >= TESTS_PAGE_SIZE,
      });
      self.buildViews();
    }).catch(function () {
      if (seq !== self._seq.tests) return;
      self.setData({ testsLoaded: true, testsError: !silent });
      self.buildViews();
    });
  },

  onRetryEntries: function () {
    this.loadEntries();
  },

  onRetryTrends: function () {
    this.loadTrends();
  },

  onRetryTests: function () {
    this.loadTests();
  },

  onReachBottom: function () {
    return;
  },

  onLoadMore: function () {
    var self = this;
    if (this.data.loadingMore) return;
    if (this.data.testsHasMore) {
      var tests = this.data.tests;
      var cursor = tests.length ? tests[tests.length - 1].completedAt : '';
      if (!cursor) {
        this.setData({ testsHasMore: false });
        return;
      }
      var testsSeq = ++this._seq.tests;
      this.setData({ loadingMore: true });
      request({
        base: 'advisory',
        url: '/api/advisor/history?limit=' + TESTS_PAGE_SIZE + '&lite=1&view=1&before=' + encodeURIComponent(cursor),
        method: 'GET',
        showError: false,
      }).then(function (res) {
        if (testsSeq !== self._seq.tests) return;
        var more = (res && res.history) || [];
        // sessionId 去重兜底（游标为排他语义，正常不重叠；防未来口径变化产生重复 key）
        var seen = {};
        self.data.tests.forEach(function (t) { seen[t.sessionId] = true; });
        var unique = more.filter(function (t) { return !seen[t.sessionId]; });
        var merged = self.data.tests.concat(unique);
        var total = (res && res.pagination && res.pagination.total) || self.data.testsTotal;
        self.setData({
          loadingMore: false,
          tests: merged,
          testsTotal: total,
          testsHasMore: unique.length > 0 && merged.length < total,
        });
        self.buildViews();
      }).catch(function () {
        if (testsSeq !== self._seq.tests) return;
        self.setData({ loadingMore: false });
        account.toast('加载失败，请稍后再试');
      });
      return;
    }
    if (this.data.entriesHasMore) {
      var entries = this.data.entries;
      var entryCursor = entries.length ? entries[entries.length - 1].date.slice(0, 10) : '';
      if (!entryCursor) {
        this.setData({ entriesHasMore: false });
        return;
      }
      var entriesSeq = ++this._seq.entries;
      this.setData({ loadingMore: true });
      request({
        base: 'advisory',
        url: '/api/user/diary?limit=' + ENTRIES_PAGE_SIZE + '&before=' + entryCursor,
        method: 'GET',
        showError: false,
      }).then(function (res) {
        if (entriesSeq !== self._seq.entries) return;
        var more = (res && res.data) || [];
        var seen = {};
        self.data.entries.forEach(function (e) { seen[e.id] = true; });
        var merged = self.data.entries.concat(more.filter(function (e) { return !seen[e.id]; }));
        self.setData({
          loadingMore: false,
          entries: merged,
          entriesHasMore: !!(res && res.pagination && res.pagination.hasMore),
        });
        self.buildViews();
      }).catch(function () {
        if (entriesSeq !== self._seq.entries) return;
        self.setData({ loadingMore: false });
        account.toast('加载失败，请稍后再试');
      });
    }
  },

  // --------------------------------------------------------------------------
  // 视图构建：时间线（打卡 + 测肤合并）+ 近30天色带
  // --------------------------------------------------------------------------

  isAutoEntry: function (entry) {
    if (!entry) return false;
    if (entry.source === 'auto') return true;
    if (entry.source === 'manual') return false;
    return !!(entry.note && entry.note.indexOf(AUTO_NOTE_PREFIX) === 0);
  },

  findManualEntry: function (dateStr) {
    var list = this.data.entries || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].date.slice(0, 10) === dateStr && !this.isAutoEntry(list[i])) return list[i];
    }
    return null;
  },

  buildViews: function () {
    var self = this;
    var todayStr = this.data.todayStr;
    var assetBase = this.data.assetBase;

    // ---- 测肤记录时间线（手机端仅展示测肤记录，与 H5 DiaryTimeline testsOnly 一致）----
    var byDay = {};
    (this.data.tests || []).forEach(function (t) {
      var completedAt = t.completedAt || '';
      var date = new Date(completedAt);
      if (isNaN(date.getTime())) return;
      var day = util.clientDateStr(date);
      var ar = t.analysisResult || {};
      var v = t.view || {};
      var legacyScore = ar.faceAnalysis && typeof ar.faceAnalysis.overallScore === 'number'
        ? Math.round(ar.faceAnalysis.overallScore) : null;
      var score = typeof v.overallScore === 'number' ? Math.round(v.overallScore) : legacyScore;
      var typeLabel = util.plainText(v.skinTypeLabel
        || (ar.skinProfile && ar.skinProfile.typeLabel)
        || (ar.skinAnalysis && ar.skinAnalysis.typeLabel)
        || (ar.skinType && ar.skinType.typeLabel)
        || '');
      var persona = v.persona || ar.persona || (ar.skinProfile && ar.skinProfile.persona) || '';
      var accent = resolveAccent(persona, typeLabel);
      var hasScore = score !== null && score > 0;
      var toneClass = !hasScore
        ? 'ar-tl-test-icon-none'
        : score >= 80
          ? 'ar-tl-test-icon-great'
          : score >= 60
            ? 'ar-tl-test-icon-mid'
            : 'ar-tl-test-icon-low';
      (byDay[day] = byDay[day] || []).push({
        key: 't' + t.sessionId,
        kind: 'test',
        sessionId: t.sessionId,
        dateStr: day,
        completedAt: completedAt,
        timeText: formatClock(completedAt),
        score: hasScore ? score : null,
        hasScore: hasScore,
        typeLabel: typeLabel,
        accent: accent || '',
        iconBg: accent ? mixHex(accent, '#FBF8F1', 0.18) : '',
        toneClass: toneClass,
      });
    });

    var lastMonthKey = '';
    var groups = Object.keys(byDay).sort().reverse().map(function (day) {
      var events = byDay[day].slice().sort(function (a, b) {
        return String(b.completedAt || '').localeCompare(String(a.completedAt || ''));
      });
      var monthKey = day.slice(0, 7);
      var showMonth = monthKey !== lastMonthKey;
      lastMonthKey = monthKey;
      return {
        dateStr: day,
        label: day === todayStr ? '今日' : parseInt(day.slice(8, 10), 10) + '日',
        monthLabel: parseInt(day.slice(0, 4), 10) + ' 年 ' + parseInt(day.slice(5, 7), 10) + ' 月',
        showMonth: showMonth,
        isToday: day === todayStr,
        events: events,
      };
    });

    // ---- 近 7 天手动打卡色格（测肤自动记录不计入打卡，与 H5 CheckInTrend 一致）----
    var manualByDate = {};
    (this.data.entries || []).forEach(function (e) {
      if (self.isAutoEntry(e)) return;
      if (!STATE_META[e.skinState]) return;
      var day = e.date.slice(0, 10);
      if (!manualByDate[day]) manualByDate[day] = e;
    });
    var band = [];
    var checkinCount = 0;
    for (var i = 6; i >= 0; i--) {
      var date = addDays(todayStr, -i);
      var entry = manualByDate[date];
      var meta = entry ? STATE_META[entry.skinState] : null;
      if (meta) checkinCount += 1;
      band.push({
        date: date,
        dateLabel: fmtDateLabel(date),
        shortLabel: parseInt(date.slice(5, 7), 10) + '/' + parseInt(date.slice(8, 10), 10),
        weekLabel: weekdayLabel(date),
        dayNum: parseInt(date.slice(8, 10), 10),
        color: meta ? meta.color : '',
        has: !!meta,
        isToday: i === 0,
        stateKey: entry ? entry.skinState : '',
        stateLabel: meta ? meta.label : '未记',
        iconUrl: meta ? assetBase + '/mp-assets/icons/' + meta.icon + '.png' : '',
      });
    }

    // 近 30 天手动打卡数量：决定展示 7 天色格还是空态提示（H5 recentCheckInCount 口径）
    var cutoff30 = addDays(todayStr, -29);
    var recentCheckinCount = 0;
    Object.keys(manualByDate).forEach(function (day) {
      if (STATE_META[manualByDate[day].skinState] && day >= cutoff30 && day <= todayStr) {
        recentCheckinCount += 1;
      }
    });

    var manualToday = this.findManualEntry(todayStr);
    var summary = this.data.summary;
    var summaryTestCount = summary && typeof summary.testCount === 'number'
      ? summary.testCount
      : (this.data.tests.length || this.data.testsTotal || 0);
    var showCheckInSection = !!(summary && ((summary.totalCheckins || 0) > 0 || summaryTestCount > 0));
    var nextCheckinPoints = summary
      ? Math.min(Math.max((summary.currentStreak || 0) + 1, 0), 3)
      : 1;

    // 测肤记录分节图标底色取最近一次测肤派系主色
    var latestAccent = '';
    (this.data.tests || []).some(function (t) {
      var ar = t.analysisResult || {};
      var v = t.view || {};
      var typeLabel = util.plainText(v.skinTypeLabel
        || (ar.skinProfile && ar.skinProfile.typeLabel)
        || (ar.skinAnalysis && ar.skinAnalysis.typeLabel)
        || (ar.skinType && ar.skinType.typeLabel)
        || '');
      var persona = v.persona || ar.persona || (ar.skinProfile && ar.skinProfile.persona) || '';
      var accent = resolveAccent(persona, typeLabel);
      if (accent) {
        latestAccent = accent;
        return true;
      }
      return false;
    });
    var testAccentBg = mixHex(latestAccent || '#5B7CAE', '#FBF8F1', 0.18);

    var isEmpty = !this.data.loading && !this.data.loadError && !!this.data.testsLoaded &&
      !this.data.testsError && (this.data.entries || []).length === 0 && (this.data.tests || []).length === 0;

    this.setData({
      timeline: groups,
      timelineHiddenCount: Math.max(0, groups.length - 3),
      band: band,
      checkinCount: checkinCount,
      recentCheckinCount: recentCheckinCount,
      activeBand: null,
      manualToday: manualToday
        ? { dateStr: todayStr, stateLabel: (STATE_META[manualToday.skinState] || STATE_META.normal).label }
        : null,
      showCheckInSection: showCheckInSection,
      nextCheckinPoints: nextCheckinPoints,
      testAccentBg: testAccentBg,
      isEmpty: isEmpty,
    });
  },

  // --------------------------------------------------------------------------
  // 趋势图
  // --------------------------------------------------------------------------

  onTrendRange: function (e) {
    var range = Number(e.currentTarget.dataset.range);
    if (range !== 7 && range !== 30 && range !== 90) return;
    this.setData({ trendRange: range });
    this.applyTrendRange();
  },

  applyTrendRange: function () {
    var self = this;
    var days = this._trendDays || [];
    if (days.length < 2) return;
    var range = self.data.trendRange;
    // 与 H5 DiaryPanel 一致：按滚动时间窗口（当前时间往前 N×24h）过滤
    var cutoffMs = Date.now() - range * 86400000;
    var win = days.filter(function (d) {
      var time = new Date(d.iso).getTime();
      return isFinite(time) && time >= cutoffMs;
    });
    var metrics = self._trendMetrics || [];
    var views = {};
    var cards = [];
    var hasAnyChart = false;
    metrics.forEach(function (metric) {
      var key = metric.key || 'overall';
      var label = metric.label || key;
      var points = win.map(function (day) {
        var value = key === 'overall' ? day.score : (day.metricValues ? day.metricValues[key] : null);
        return typeof value === 'number'
          ? { iso: day.iso, dateStr: day.dateStr || util.clientDateStr(new Date(day.iso)), value: value }
          : null;
      }).filter(Boolean);
      var card = {
        key: key,
        label: label,
        canvasId: 'trendCanvas-' + key,
        hasChart: points.length >= 2,
        activePoint: null,
      };
      if (points.length < 2) {
        card.emptyText = '近 ' + range + ' 天内数据不足 2 次';
        cards.push(card);
        return;
      }
      var latestPoint = points[points.length - 1];
      var previousPoint = points[points.length - 2];
      var latest = Math.round(latestPoint.value);
      var delta = Math.round((latestPoint.value - previousPoint.value) * 10) / 10;
      card.latest = latest;
      card.deltaText = delta > 0 ? '较上次 +' + delta : (delta < 0 ? '较上次 ' + delta : '');
      card.deltaShow = delta !== 0;
      card.deltaUp = delta > 2;
      card.deltaDown = delta < -2;
      card.deltaPositive = delta > 0;
      card.deltaNegative = delta < 0;
      views[key] = {
        key: key,
        points: points.map(function (point, index) {
          return {
            index: index,
            iso: point.iso,
            dateStr: point.dateStr,
            rawValue: point.value,
            value: Math.round(point.value),
          };
        }),
        dates: points.map(function (point) { return point.iso; }),
        activeIndex: null,
        width: 0,
        height: 0,
        canvasId: card.canvasId,
      };
      hasAnyChart = true;
      cards.push(card);
    });
    self._trendViews = views;
    self.setData({
      trendCards: cards,
      trendHasCharts: hasAnyChart,
      rangeEmpty: !hasAnyChart,
      activeTrendPoint: null,
      trendSummary: null,
      trendMetricLabels: metrics.map(function (metric) { return metric.label || metric.key; }),
      hasTrendMetricSelect: metrics.length > 1,
    }, function () {
      if (self.data.archiveView !== 'trend') return;
      self.drawAllTrendCanvases();
    });
  },

  onTrendTouch: function (e) {
    var dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    var key = dataset.key || '';
    var touch = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
    var views = this._trendViews || {};
    var view = views[key];
    if (!touch || !view || !view.dates || view.dates.length < 2) return;
    var clientX = typeof touch.clientX === 'number'
      ? touch.clientX
      : (typeof touch.pageX === 'number' ? touch.pageX : null);
    if (clientX === null) return;
    var self = this;
    this.createSelectorQuery().in(this).select('#' + view.canvasId).boundingClientRect(function (rect) {
      var currentView = (self._trendViews || {})[key];
      if (!rect || !currentView) return;
      var index = trend.pickNearestIndex(clientX - rect.left, rect.width, currentView.dates);
      if (index < 0) return;
      var next = currentView.activeIndex === index ? null : index;
      currentView.activeIndex = next;
      var activePoint = null;
      if (next !== null && currentView.points[next]) {
        var point = currentView.points[next];
        activePoint = {
          index: next,
          dateLabel: trend.fmtMonthDay(point.iso),
          score: Math.round(point.rawValue),
        };
      }
      var cards = (self.data.trendCards || []).map(function (card) {
        if (card.key !== key) return card;
        return Object.assign({}, card, { activePoint: activePoint });
      });
      self.setData({ trendCards: cards }, function () {
        self.drawTrendCanvasByKey(key);
      });
    }).exec();
  },

  drawTrendCanvasByKey: function (key) {
    var view = (this._trendViews || {})[key];
    if (!view) return;
    wx.createSelectorQuery().in(this)
      .select('#' + view.canvasId)
      .fields({ node: true, size: true })
      .exec(function (res) {
        var node = res && res[0] && res[0].node;
        if (!node) return;
        var width = res[0].width || 0;
        var height = res[0].height || 0;
        if (!width || !height) return;
        view.width = width;
        view.height = height;
        var info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        trend.drawTrend(
          node,
          width,
          height,
          info.pixelRatio || 2,
          view.dates,
          view.points.map(function (point) { return point.rawValue; }),
          { activeIndex: view.activeIndex }
        );
      });
  },

  drawAllTrendCanvases: function () {
    var self = this;
    var views = this._trendViews || {};
    Object.keys(views).forEach(function (key) {
      self.drawTrendCanvasByKey(key);
    });
  },

  // --------------------------------------------------------------------------
  // 打卡表单（新建 / 编辑 / 补打卡）
  // --------------------------------------------------------------------------

  onFormTagsChange: function (event) {
    var value = event && event.detail ? event.detail.value : [];
    this.setData({ formTags: Array.isArray(value) ? value : [] });
  },

  onFormTagsOverflow: function (event) {
    var max = event && event.detail ? event.detail.max : MAX_TAGS;
    account.toast('最多选择 ' + max + ' 个标签');
  },

  onClearFormTags: function () {
    this.setData({
      formTags: [],
      skinTagOptions: buildTagOptions(SKIN_TAGS, []),
      situationTagOptions: buildTagOptions(SITUATION_TAGS, []),
    });
  },

  refreshToday: function () {
    var todayStr = businessDate.todayStr();
    if (todayStr !== this.data.todayStr) {
      this._todayStr = todayStr;
      this.setData({ todayStr: todayStr, minDate: addDays(todayStr, -BACKFILL_DAYS) });
    }
    return todayStr;
  },

  // 本地 entries 可能只加载了第一页；按日期改表单前以服务端月份数据为准，避免覆盖旧记录
  fetchEntryByDate: function (dateStr) {
    var self = this;
    var month = dateStr.slice(0, 7);
    return request({
      base: 'advisory',
      url: '/api/user/diary?month=' + encodeURIComponent(month) + '&limit=100',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      var list = (res && res.data) || [];
      for (var i = 0; i < list.length; i++) {
        if (String(list[i].date || '').slice(0, 10) === dateStr && !self.isAutoEntry(list[i])) {
          return list[i];
        }
      }
      return null;
    });
  },

  openCheckIn: function (e) {
    var self = this;
    if (this.data.formLoading) return;
    var today = this.refreshToday();
    var dateStr = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.date) || today;
    dateStr = dateStr.slice(0, 10);
    if (!withinDays(dateStr, today, BACKFILL_DAYS)) dateStr = today;
    var seq = ++self._seq.form;
    this.setData({ formLoading: true });
    this.fetchEntryByDate(dateStr).then(function (serverEntry) {
      if (self._unloaded) return;
      if (seq !== self._seq.form) {
        if (self.data.formLoading) self.setData({ formLoading: false });
        return;
      }
      if (!self._pageVisible) {
        self.setData({ formLoading: false });
        return;
      }
      var existing = serverEntry || self.findManualEntry(dateStr);
      self.applyFormForDate(dateStr, existing);
      self.hideTabBar();
      self.setData({ formLoading: false, formOpen: true, keyboardOffset: 0 });
    }).catch(function () {
      if (self._unloaded) return;
      if (seq !== self._seq.form) return;
      self.setData({ formLoading: false });
      // 网络失败时不打开空白表单，避免把已有记录覆盖成默认值
      account.toast('读取当天打卡记录失败，请稍后重试');
    });
  },

  applyFormForDate: function (dateStr, existing) {
    var tags = existing && Array.isArray(existing.tags) ? existing.tags.slice(0, MAX_TAGS) : [];
    var today = this.data.todayStr || businessDate.todayStr();
    var currentStreak = this.data.summary && typeof this.data.summary.currentStreak === 'number'
      ? this.data.summary.currentStreak
      : 0;
    var reward = 0;
    if (!existing && dateStr === today) {
      reward = Math.min(Math.max(currentStreak + 1, 0), 3);
    }
    var isTodayTarget = dateStr === today;
    var targetLabel = fmtDateLabel(dateStr);
    var formTitle = existing
      ? (isTodayTarget ? '编辑今日记录' : '编辑记录 · ' + targetLabel)
      : (isTodayTarget ? '今日打卡' : '补打卡 · ' + targetLabel);
    this.setData({
      formTitle: formTitle,
      formDate: dateStr,
      formDateLabel: isTodayTarget ? '今天' : targetLabel,
      formState: existing && STATE_META[existing.skinState] ? existing.skinState : 'good',
      formTags: tags,
      skinTagOptions: buildTagOptions(SKIN_TAGS, tags),
      situationTagOptions: buildTagOptions(SITUATION_TAGS, tags),
      formNote: existing ? (existing.note || '') : '',
      formIsEdit: !!existing,
      formReward: reward,
      formIsBackfill: dateStr < today,
      extrasExpanded: !!(existing && (tags.length > 0 || (existing.note || '').trim())),
    });
  },

  onFormClose: function () {
    if (this.data.saving || this.data.dateLoading) return;
    var self = this;
    this._seq.form += 1;
    this.showTabBar();
    this.setData({ formOpen: false, keyboardOffset: 0 }, function () {
      self.redrawTrend();
    });
  },

  redrawTrend: function () {
    if (this.data.archiveView !== 'trend') return;
    if (!this.data.trendUnlocked) return;
    if (this.data.trendCards && this.data.trendCards.length) {
      this.drawAllTrendCanvases();
    } else {
      this.applyTrendRange();
    }
  },

  noop: function () {},

  onFormDateChange: function (e) {
    var self = this;
    if (this.data.saving || this.data.dateLoading) return;
    var dateStr = e.detail.value;
    if (!dateStr) return;
    var previousDate = this.data.formDate;
    var previousLabel = this.data.formDateLabel;
    var seq = ++self._seq.form;
    this.setData({ dateLoading: true, formDate: dateStr, formDateLabel: '读取中...' });
    this.fetchEntryByDate(dateStr).then(function (serverEntry) {
      if (self._unloaded) return;
      if (seq !== self._seq.form) return;
      var existing = serverEntry || self.findManualEntry(dateStr);
      self.applyFormForDate(dateStr, existing);
      self.setData({ dateLoading: false });
    }).catch(function () {
      if (self._unloaded) return;
      if (seq !== self._seq.form) return;
      self.setData({
        dateLoading: false,
        formDate: previousDate,
        formDateLabel: previousLabel,
      });
      account.toast('读取当天打卡记录失败，请稍后重试');
    });
  },

  onFormStateChange: function (event) {
    if (this.data.saving || this.data.dateLoading) return;
    var value = (event && event.detail && event.detail.value) ||
      (event && event.currentTarget && event.currentTarget.dataset && event.currentTarget.dataset.value) ||
      '';
    if (STATE_META[value]) this.setData({ formState: value });
  },

  onToggleCheckinExtras: function () {
    if (this.data.saving || this.data.dateLoading) return;
    this.setData({ extrasExpanded: !this.data.extrasExpanded });
  },

  onFormTagTap: function (e) {
    if (this.data.saving || this.data.dateLoading) return;
    var tag = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.tag : '';
    if (!tag) return;
    var tags = (this.data.formTags || []).slice();
    var index = tags.indexOf(tag);
    if (index >= 0) {
      tags.splice(index, 1);
    } else {
      if (tags.length >= MAX_TAGS) {
        account.toast('最多选择 ' + MAX_TAGS + ' 个标签');
        return;
      }
      tags.push(tag);
    }
    this.setData({
      formTags: tags,
      skinTagOptions: buildTagOptions(SKIN_TAGS, tags),
      situationTagOptions: buildTagOptions(SITUATION_TAGS, tags),
    });
  },

  onFormNote: function (e) {
    if (this.data.saving || this.data.dateLoading) return;
    this.setData({ formNote: e.detail.value || '' });
  },

  // 备注输入时手动让弹层避开键盘：页面保持在键盘下方继续绘制，半透明键盘不会透出黑色底层
  onNoteKeyboardHeightChange: function (event) {
    var height = event && event.detail ? Number(event.detail.height) || 0 : 0;
    var offset = keyboardUtil.getKeyboardLift(height);
    if (offset === this.data.keyboardOffset) return;
    this.setData({ keyboardOffset: offset });
  },

  // 失焦兜底：个别机型不回调 height=0 时避免弹层停留在抬升位置
  onNoteBlur: function () {
    if (this.data.keyboardOffset) this.setData({ keyboardOffset: 0 });
  },

  onFormSave: function () {
    var self = this;
    if (this._submitting || this.data.dateLoading || this.data.formLoading) return;
    this._seq.form += 1;
    if (!STATE_META[this.data.formState]) {
      account.toast('请选择肌肤状态');
      return;
    }
    var previousToday = this.data.todayStr;
    var today = this.refreshToday();
    if (this.data.formDate === previousToday && previousToday !== today) {
      this.setData({ formDate: today, formDateLabel: '今天' });
    }
    this._submitting = true;
    this.setData({ saving: true, savingAction: 'save' });
    request({
      base: 'advisory',
      url: '/api/user/diary',
      method: 'POST',
      data: {
        date: this.data.formDate,
        skinState: this.data.formState,
        tags: this.data.formTags,
        note: (this.data.formNote || '').trim(),
      },
      showError: false,
    }).then(function (res) {
      if (self._unloaded) return;
      self._submitting = false;
      self.showTabBar();
      self.setData({ saving: false, savingAction: '', formOpen: false, keyboardOffset: 0 }, function () {
        self.redrawTrend();
      });
      var entry = res && res.data;
      if (entry && entry.id) {
        self._seq.entries += 1;
        var list = self.data.entries.slice();
        var replaced = false;
        for (var i = 0; i < list.length; i++) {
          if (list[i].id === entry.id) {
            list[i] = entry;
            replaced = true;
            break;
          }
        }
        if (!replaced) list.unshift(entry);
        list.sort(function (a, b) {
          return String(b.date || '').localeCompare(String(a.date || ''));
        });
        self.setData({ entries: list });
      }
      var granted = res && res.points && res.points.granted;
      var savedDate = self.data.formDate;
      var todayNow = self.data.todayStr || businessDate.todayStr();
      var toastTitle = '打卡成功';
      if (granted) toastTitle = '打卡成功 +' + granted + ' 积分';
      else if (self.data.formIsEdit) toastTitle = '已保存';
      else if (savedDate < todayNow) toastTitle = '已补打卡 ' + fmtDateLabel(savedDate);
      wx.showToast({ title: toastTitle, icon: 'none' });
      self.reloadEntries();
    }).catch(function (err) {
      if (self._unloaded) return;
      self._submitting = false;
      self.setData({ saving: false, savingAction: '' });
      account.toast((err && err.message) || '保存失败，请稍后再试');
    });
  },

  onFormDelete: function () {
    var self = this;
    if (this._submitting || this.data.dateLoading || this.data.formLoading) return;
    this._seq.form += 1;
    wx.showModal({
      title: '删除打卡记录',
      content: '删除这天的打卡记录？',
      confirmText: '删除',
      confirmColor: '#A33A36',
      success: function (res) {
        if (!res.confirm || self._submitting) return;
        self._submitting = true;
        self.setData({ saving: true, savingAction: 'delete' });
        var deleteDate = self.data.formDate;
        request({
          base: 'advisory',
          url: '/api/user/diary?date=' + deleteDate,
          method: 'DELETE',
          showError: false,
        }).then(function () {
          if (self._unloaded) return;
          self._submitting = false;
          self.showTabBar();
          self.setData({ saving: false, savingAction: '', formOpen: false, keyboardOffset: 0 }, function () {
            self.redrawTrend();
          });
          self.removeEntryDate(deleteDate);
          wx.showToast({ title: '记录已删除', icon: 'none' });
          self.reloadEntries();
        }).catch(function () {
          if (self._unloaded) return;
          self._submitting = false;
          self.setData({ saving: false, savingAction: '' });
          account.toast('删除未成功，请稍后再试');
        });
      },
    });
  },

  // --------------------------------------------------------------------------
  // 时间线操作
  // --------------------------------------------------------------------------

  onDeleteTap: function (e) {
    this.setData({ confirmingDeleteId: e.currentTarget.dataset.id || '' });
  },

  onCancelDelete: function () {
    this.setData({ confirmingDeleteId: '' });
  },

  onDeleteEntry: function (e) {
    var self = this;
    var dateStr = e.currentTarget.dataset.date;
    if (this._deleting || !dateStr) return;
    this._deleting = true;
    request({
      base: 'advisory',
      url: '/api/user/diary?date=' + dateStr,
      method: 'DELETE',
      showError: false,
    }).then(function () {
      self._deleting = false;
      self.setData({ confirmingDeleteId: '' });
      self.removeEntryDate(dateStr);
      wx.showToast({ title: '记录已删除', icon: 'none' });
      self.reloadEntries();
    }).catch(function () {
      self._deleting = false;
      account.toast('删除未成功，请稍后再试');
    });
  },

  onOpenTest: function (e) {
    var sessionId = e.currentTarget.dataset.session;
    if (!sessionId) return;
    wx.navigateTo({ url: '/pages/result/result?sessionId=' + sessionId + '&view=report' });
  },

  onBandTap: function (e) {
    var dateStr = e.currentTarget.dataset.date;
    /** @type {any} */
    var day = null;
    (this.data.band || []).forEach(function (item) {
      if (item.date === dateStr) day = item;
    });
    if (!day) return;
    if (!day.has) {
      this.openCheckIn({ currentTarget: { dataset: { date: day.date } } });
      return;
    }
    var active = /** @type {any} */ (this.data.activeBand);
    this.setData({
      activeBand: active && active.date === day.date ? null : day,
    });
  },

  onExpandTimeline: function () {
    if (this.data.loadingMore) return;
    this.setData({ timelineExpanded: true });
    this.onLoadMore();
  },

  onGoQuestionnaire: function () {
    if (!getApp().hasPrivacyConsentForCurrentUser || !getApp().hasPrivacyConsentForCurrentUser()) {
      wx.reLaunch({ url: '/pages/index/index' });
      return;
    }
    subscribe.requestSubscription(function () {
      wx.navigateTo({ url: '/pages/questionnaire/questionnaire' });
    });
  },

  onGoHistory: function () {
    wx.navigateTo({ url: '/pages/history/history' });
  },

  onGoPoints: function () {
    wx.navigateTo({ url: '/pages/points/points' });
  },

  onGoProductFeedback: function () {
    wx.navigateTo({ url: '/pages/product-feedback/product-feedback' });
  },

  onGoAdvisor: function () {
    wx.switchTab({ url: '/pages/advisor/advisor' });
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },
});
