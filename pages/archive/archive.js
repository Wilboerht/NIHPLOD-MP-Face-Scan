// 测肤档案（对齐 H5 用户中心「护肤档案」面板）：
// 统计（连续/累计/最长打卡 + 测肤次数）+ 肌肤变化趋势 + 近30天打卡色带 + 护肤历程时间线 + 打卡表单
// 数据直连子站（Bearer）：/api/user/diary（聚合/分页/增删）、/api/user/skin-trends、/api/advisor/history
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var util = require('../../utils/util.js');
var account = require('../../utils/account.js');
var trend = require('../../utils/trend.js');
var definePage = require('../../utils/page.js').definePage;

var ENTRIES_PAGE_SIZE = 30;
var TESTS_PAGE_SIZE = 50;
var MAX_TAGS = 5;
var BACKFILL_DAYS = 90; // 可补打卡窗口（与服务端写入窗口一致）

var STATE_KEYS = ['great', 'good', 'normal', 'bad', 'terrible'];
var STATE_META = {
  great: { label: '很好', color: '#3f8f5f' },
  good: { label: '不错', color: '#6f9a75' },
  normal: { label: '一般', color: '#b8a992' },
  bad: { label: '较差', color: '#d08a5a' },
  terrible: { label: '很差', color: '#c25450' },
};

// 预置标签（与 H5 CheckInModal 一致）：肌肤表现 + 其他因素
var SKIN_TAGS = ['出油', '干燥', '暗沉', '泛红', '痘痘', '闭口', '局部受损'];
var SITUATION_TAGS = ['熬夜', '换季', '姨妈期', '压力', '医美', '醉酒', '暴晒'];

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

definePage({
  data: {
    notLoggedIn: false,
    loading: true,
    loadError: false,
    todayStr: '',
    minDate: '',
    summary: null,

    // 趋势
    trendsLoaded: false,
    trendsError: false,
    trendUnlocked: false,
    trendRange: 30,
    rangeOptions: [7, 30, 90],
    trendMetric: 'overall',
    trendMetrics: [],
    rangeEmpty: false,
    trendSummary: null,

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
    band: [],
    manualToday: null,
    loadingMore: false,
    confirmingDeleteId: '',

    // 打卡表单
    formOpen: false,
    formDate: '',
    formDateLabel: '',
    formState: 'good',
    formTags: [],
    formNote: '',
    formIsEdit: false,
    saving: false,
    stateOptions: [],
    skinTagOptions: [],
    situationTagOptions: [],
  },

  onLoad: function () {
    this._trendDays = [];
    this._trendMetrics = [];
    this._loaded = false;
    this._submitting = false;
    this._deleting = false;
    this._seq = { entries: 0, tests: 0, trends: 0, form: 0 };
    var stateOptions = STATE_KEYS.map(function (key) {
      return { key: key, value: key, label: STATE_META[key].label, color: STATE_META[key].color };
    });
    var toChipOptions = function (list) {
      return list.map(function (label) {
        return { value: label, label: label };
      });
    };
    this.setData({
      stateOptions: stateOptions,
      skinTagOptions: toChipOptions(SKIN_TAGS),
      situationTagOptions: toChipOptions(SITUATION_TAGS),
    });
  },

  onShow: function () {
    // "今天"快照：每次进入刷新；跨午夜后同步刷新依赖日历日的视图与统计
    if (this._sheetOpen) this.hideTabBar();
    else this.showTabBar();
    var todayStr = util.clientDateStr(new Date());
    var dateChanged = !!this._todayStr && this._todayStr !== todayStr;
    this._todayStr = todayStr;
    this.setData({
      todayStr: todayStr,
      minDate: addDays(todayStr, -BACKFILL_DAYS),
    });
    if (!auth.isLoggedIn()) {
      this.setData({ notLoggedIn: true, loading: false });
      return;
    }
    this.setData({ notLoggedIn: false });
    if (!this._loaded) {
      this._loaded = true;
      this.loadEntries();
      this.loadTrends();
      this.loadTests();
    } else if (dateChanged || this._needsRefresh) {
      this._needsRefresh = false;
      this.loadEntries({ silent: true });
      this.loadTrends({ silent: true });
      this.loadTests({ silent: true });
    }
  },

  onHide: function () {
    if (this._loaded) this._needsRefresh = true;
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
    this.showTabBar();
  },

  hideTabBar: function () {
    this._sheetOpen = true;
    if (wx.hideTabBar) wx.hideTabBar({ animation: false, fail: function () {} });
  },

  showTabBar: function () {
    this._sheetOpen = false;
    if (wx.showTabBar) wx.showTabBar({ animation: false, fail: function () {} });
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
      self.loadTests({ silent: true }),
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
        self.setData({ trendsLoaded: true, trendsError: false, trendUnlocked: false, rangeEmpty: false, trendSummary: null });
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
        self.setData({ trendsLoaded: true, trendsError: false, trendUnlocked: false });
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
    if (this.data.testsHasMore || this.data.entriesHasMore) this.onLoadMore();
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
    return !!(entry && entry.note && entry.note.indexOf(AUTO_NOTE_PREFIX) === 0);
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

    // ---- 时间线：两类事件按日合并 ----
    var byDay = {};
    (this.data.entries || []).forEach(function (e) {
      var day = e.date.slice(0, 10);
      var auto = self.isAutoEntry(e);
      var meta = STATE_META[e.skinState] || STATE_META.normal;
      (byDay[day] = byDay[day] || []).push({
        key: 'd' + e.id,
        kind: 'diary',
        id: e.id,
        dateStr: day,
        auto: auto,
        skinState: e.skinState,
        stateLabel: meta.label,
        stateColor: meta.color,
        tags: Array.isArray(e.tags) ? e.tags : [],
        note: e.note || '',
        // 主站写入窗口 [today-90, today]：窗口外的历史记录只可删除、不可编辑
        canEdit: withinDays(day, todayStr, BACKFILL_DAYS),
      });
    });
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
      (byDay[day] = byDay[day] || []).push({
        key: 't' + t.sessionId,
        kind: 'test',
        sessionId: t.sessionId,
        dateStr: day,
        score: score,
        typeLabel: typeLabel,
        topFinding: util.plainText(v.topFinding && v.topFinding.title ? v.topFinding.title : ''),
      });
    });

    var groups = Object.keys(byDay).sort().reverse().map(function (day) {
      var events = byDay[day];
      var hasTest = events.some(function (ev) { return ev.kind === 'test'; });
      // 同日已有测肤事件时隐藏自动日记（避免同一件事重复展示，与 H5 时间线口径一致）
      if (hasTest) {
        events = events.filter(function (ev) { return !(ev.kind === 'diary' && ev.auto); });
      }
      var hasManual = events.some(function (ev) { return ev.kind === 'diary' && !ev.auto; });
      return {
        dateStr: day,
        label: day === todayStr ? '今天' : fmtDateLabel(day),
        isToday: day === todayStr,
        hasManual: hasManual,
        canBackfill: !hasManual && withinDays(day, todayStr, BACKFILL_DAYS),
        events: events,
      };
    }).filter(function (g) { return g.events.length > 0; });

    // ---- 近 30 天打卡色带（含测肤自动记录的肌肤状态）----
    var entryByDate = {};
    (this.data.entries || []).forEach(function (e) {
      entryByDate[e.date.slice(0, 10)] = e;
    });
    var band = [];
    for (var i = 29; i >= 0; i--) {
      var date = addDays(todayStr, -i);
      var entry = entryByDate[date];
      var meta = entry ? (STATE_META[entry.skinState] || STATE_META.normal) : null;
      band.push({
        date: date,
        color: meta ? meta.color : '#efeae4',
        has: !!meta,
        isToday: i === 0,
      });
    }

    // ---- 今日手动打卡状态（自动记录不算打卡）----
    var manualToday = this.findManualEntry(todayStr);

    this.setData({
      timeline: groups,
      band: band,
      manualToday: manualToday
        ? { dateStr: todayStr, stateLabel: (STATE_META[manualToday.skinState] || STATE_META.normal).label }
        : null,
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

  onTrendMetric: function (e) {
    var key = e.currentTarget.dataset.key;
    if (!key || key === this.data.trendMetric) return;
    this.setData({ trendMetric: key });
    this.applyTrendRange();
  },

  applyTrendRange: function () {
    var self = this;
    var days = this._trendDays || [];
    if (days.length < 2) return;
    var todayStr = this.data.todayStr;
    var range = this.data.trendRange;
    var cutoff = addDays(todayStr, -(range - 1));
    var win = days.filter(function (d) { return d.dateStr >= cutoff; });
    var key = self.data.trendMetric || 'overall';
    var metric = (self._trendMetrics || []).filter(function (item) { return item.key === key; })[0];
    var label = metric ? metric.label : '综合评分';
    var points = win.map(function (day) {
      var value = key === 'overall' ? day.score : day.metricValues[key];
      return typeof value === 'number' ? { iso: day.iso, value: value } : null;
    }).filter(Boolean);
    if (points.length < 2) {
      self.setData({ rangeEmpty: true, trendSummary: null });
      return;
    }
    var latestPoint = points[points.length - 1];
    var previousPoint = points[points.length - 2];
    var latest = Math.round(latestPoint.value);
    var delta = Math.round((latestPoint.value - previousPoint.value) * 10) / 10;
    // 与 H5 一致：最近一次对比上一次，而不是对比窗口首日
    self.setData({
      rangeEmpty: false,
      trendSummary: {
        label: label,
        latest: latest,
        deltaText: delta > 0 ? '较上次 +' + delta : delta < 0 ? '较上次 ' + delta : '较上次基本持平',
        deltaUp: delta > 0,
        deltaDown: delta < 0,
      },
    }, function () {
      self.drawTrendCanvas(points);
    });
  },

  drawTrendCanvas: function (points) {
    wx.createSelectorQuery().in(this)
      .select('#trendCanvas')
      .fields({ node: true, size: true })
      .exec(function (res) {
        var node = res && res[0] && res[0].node;
        if (!node) return;
        var info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        trend.drawTrend(
          node,
          res[0].width,
          res[0].height,
          info.pixelRatio || 2,
          points.map(function (point) { return point.iso; }),
          points.map(function (point) { return point.value; })
        );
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

  refreshToday: function () {
    var todayStr = util.clientDateStr(new Date());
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
    var today = this.refreshToday();
    var dateStr = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.date) || today;
    dateStr = dateStr.slice(0, 10);
    if (!withinDays(dateStr, today, BACKFILL_DAYS)) dateStr = today;
    var seq = ++self._seq.form;
    this.fetchEntryByDate(dateStr).then(function (serverEntry) {
      if (seq !== self._seq.form) return;
      var existing = serverEntry || self.findManualEntry(dateStr);
      self.applyFormForDate(dateStr, existing);
      self.hideTabBar();
      self.setData({ formOpen: true });
    }).catch(function () {
      if (seq !== self._seq.form) return;
      // 网络失败时不打开空白表单，避免把已有记录覆盖成默认值
      account.toast('读取当天打卡记录失败，请稍后重试');
    });
  },

  applyFormForDate: function (dateStr, existing) {
    var tags = existing && Array.isArray(existing.tags) ? existing.tags.slice(0, MAX_TAGS) : [];
    this.setData({
      formDate: dateStr,
      formDateLabel: dateStr === this.data.todayStr ? '今天' : fmtDateLabel(dateStr),
      formState: existing && STATE_META[existing.skinState] ? existing.skinState : 'good',
      formTags: tags,
      formNote: existing ? (existing.note || '') : '',
      formIsEdit: !!existing,
    });
  },

  onFormClose: function () {
    if (this.data.saving) return;
    var self = this;
    this._seq.form += 1;
    this.showTabBar();
    this.setData({ formOpen: false }, function () {
      self.redrawTrend();
    });
  },

  redrawTrend: function () {
    if (this.data.trendUnlocked && !this.data.rangeEmpty) this.applyTrendRange();
  },

  noop: function () {},

  onFormDateChange: function (e) {
    var self = this;
    var dateStr = e.detail.value;
    var seq = ++self._seq.form;
    this.fetchEntryByDate(dateStr).then(function (serverEntry) {
      if (seq !== self._seq.form) return;
      var existing = serverEntry || self.findManualEntry(dateStr);
      self.applyFormForDate(dateStr, existing);
    }).catch(function () {
      if (seq !== self._seq.form) return;
      account.toast('读取当天打卡记录失败，请稍后重试');
    });
  },

  onFormStateChange: function (event) {
    var value = event && event.detail ? event.detail.value : '';
    if (STATE_META[value]) this.setData({ formState: value });
  },

  onFormNote: function (e) {
    this.setData({ formNote: e.detail.value || '' });
  },

  onFormSave: function () {
    var self = this;
    if (this._submitting) return;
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
    this.setData({ saving: true });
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
      self._submitting = false;
      self.showTabBar();
      self.setData({ saving: false, formOpen: false }, function () {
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
      wx.showToast({
        title: granted ? '打卡成功 +' + granted + ' 积分' : (self.data.formIsEdit ? '已保存' : '打卡成功'),
        icon: 'none',
      });
      self.reloadEntries();
    }).catch(function (err) {
      self._submitting = false;
      self.setData({ saving: false });
      account.toast((err && err.message) || '保存失败，请稍后再试');
    });
  },

  onFormDelete: function () {
    var self = this;
    this._seq.form += 1;
    wx.showModal({
      title: '删除打卡记录',
      content: '删除这天的打卡记录？',
      confirmText: '删除',
      confirmColor: '#c25450',
      success: function (res) {
        if (!res.confirm || self._submitting) return;
        self._submitting = true;
        self.setData({ saving: true });
        request({
          base: 'advisory',
          url: '/api/user/diary?date=' + self.data.formDate,
          method: 'DELETE',
          showError: false,
        }).then(function () {
          self._submitting = false;
          self.showTabBar();
          self.setData({ saving: false, formOpen: false }, function () {
            self.redrawTrend();
          });
          self.removeEntryDate(self.data.formDate);
          wx.showToast({ title: '记录已删除', icon: 'none' });
          self.reloadEntries();
        }).catch(function () {
          self._submitting = false;
          self.setData({ saving: false });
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
    wx.navigateTo({ url: '/pages/result/result?sessionId=' + sessionId });
  },

  onGoHistory: function () {
    wx.navigateTo({ url: '/pages/history/history' });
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
