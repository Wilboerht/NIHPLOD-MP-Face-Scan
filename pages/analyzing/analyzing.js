var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var uuid = require('../../utils/uuid.js').uuid;
var util = require('../../utils/util.js');
var auth = require('../../utils/auth.js');
var analytics = require('../../utils/analytics.js');
var reportView = require('../../utils/report-view.js');
var factionContent = require('../../utils/faction-content.js');
var definePage = require('../../utils/page.js').definePage;

var KEYS = config.STORAGE_KEYS;
var POLL_INTERVAL_MS = 3000;
var POLL_MAX_ATTEMPTS = 60;
var PENDING_TTL_MS = 24 * 60 * 60 * 1000;
var PHOTO_PENDING_TTL_MS = 6 * 60 * 60 * 1000;
// 单次运行总上限：需覆盖 face 分析 + 文本分析 + 轮询发现中断后的自动重提
var TOTAL_TIMEOUT_MS = 300000;
var STATUS_TIMEOUT_MS = 10000;
// 客户端超时须大于服务端自超时（face 82s / analyze 80s）并留清理余量，同时低于 Cloudflare 100s 上限
var FACE_ANALYZE_TIMEOUT_MS = 97000;
var ANALYZE_TIMEOUT_MS = 99000;
var MAX_TEXT_SUBMIT_ATTEMPTS = 3;
var ANALYZE_IDLE_GRACE_MS = 12000;
var MAX_IMAGE_BASE64_CHARS = 1500000;
var PERSONA_ROTATE_MS = 6000;
var ELAPSED_REVEAL_MS = 8000;

var PERSONAS = {
  desert: {
    key: 'desert',
    name: '沙漠派',
    desc: ['锁水能力偏弱，肌肤易紧绷', '干燥起皮，水分流失较快。'],
    icon: 'sun',
  },
  oily: {
    key: 'oily',
    name: '油条派',
    desc: ['皮脂腺较为活跃，肌肤易出油', '毛孔容易堵塞，肤质偏粗糙。'],
    icon: 'flame',
  },
  guardian: {
    key: 'guardian',
    name: '守护派',
    desc: ['肌肤底子整体稳定，状态平稳', '很少出现明显波动。'],
    icon: 'shield',
  },
  sensitive: {
    key: 'sensitive',
    name: '敏敏派',
    desc: ['肌肤处于敏感期，易泛红刺痛', '发痒，换季时更明显。'],
    icon: 'feather',
  },
  minimalist: {
    key: 'minimalist',
    name: '极简派',
    desc: ['偏爱精简护肤，流程更简单', '功效不妥协，步骤不堆叠。'],
    icon: 'circle',
  },
  luxury: {
    key: 'luxury',
    name: '奢华派',
    desc: ['追求高标准护肤体验，也享受', '细致呵护带来的仪式感。'],
    icon: 'gem',
  },
  ageless: {
    key: 'ageless',
    name: '冻龄派',
    desc: ['注重长期抗初老护理，维持', '肌肤紧致有光泽。'],
    icon: 'snowflake',
  },
  combination: {
    key: 'combination',
    name: '混合派',
    desc: ['T 区偏油、两颊偏干，需分区', '细致护理，让水油更平衡。'],
    icon: 'blend',
  },
};

var ANALYSIS_PAIRS = [
  ['desert', 'oily'],
  ['guardian', 'sensitive'],
  ['minimalist', 'luxury'],
  ['ageless', 'combination'],
];

var FACTION_ACCENTS = {
  sensitive: '#E4A6B5',
  minimalist: '#A9A29A',
  luxury: '#C9A86C',
  ageless: '#A8C6DF',
  desert: '#D9B98C',
  oily: '#E0A75E',
  combination: '#C98B98',
  guardian: '#A8C4A1',
};

var CHARACTER_BODY_METRICS = {
  ageless_female: { aspect: 0.75, cx: 0.55, cy: 0.5125, bw: 0.6521, bh: 0.8688 },
  ageless_male: { aspect: 0.75, cx: 0.5889, cy: 0.5354, bw: 0.575, bh: 0.8375 },
  combination_female: { aspect: 0.75, cx: 0.5625, cy: 0.5266, bw: 0.7615, bh: 0.8406 },
  combination_male: { aspect: 0.7488, cx: 0.5917, cy: 0.4961, bw: 0.5906, bh: 0.8612 },
  desert_female: { aspect: 0.75, cx: 0.5146, cy: 0.5188, bw: 0.6854, bh: 0.8562 },
  desert_male: { aspect: 0.75, cx: 0.525, cy: 0.5141, bw: 0.65, bh: 0.8656 },
  guardian_female: { aspect: 0.75, cx: 0.4729, cy: 0.5016, bw: 0.5448, bh: 0.8906 },
  guardian_male: { aspect: 0.75, cx: 0.5521, cy: 0.5141, bw: 0.5813, bh: 0.8719 },
  luxury_female: { aspect: 0.75, cx: 0.5, cy: 0.5516, bw: 0.6833, bh: 0.8031 },
  luxury_male: { aspect: 0.75, cx: 0.4312, cy: 0.5312, bw: 0.6062, bh: 0.85 },
  minimalist_female: { aspect: 0.75, cx: 0.4489, cy: 0.5392, bw: 0.5511, bh: 0.8283 },
  minimalist_male: { aspect: 1.0, cx: 0.4483, cy: 0.52, bw: 0.4567, bh: 0.87 },
  oily_female: { aspect: 0.75, cx: 0.5354, cy: 0.5219, bw: 0.5771, bh: 0.85 },
  oily_male: { aspect: 0.75, cx: 0.4625, cy: 0.5391, bw: 0.5312, bh: 0.8594 },
  sensitive_female: { aspect: 0.75, cx: 0.4833, cy: 0.5234, bw: 0.549, bh: 0.8469 },
  sensitive_male: { aspect: 0.75, cx: 0.5396, cy: 0.5141, bw: 0.5188, bh: 0.8719 },
};

function hexToRgba(hex, alpha) {
  var value = String(hex || '').replace('#', '');
  if (value.length !== 6) return 'rgba(201, 168, 108, ' + alpha + ')';
  var r = parseInt(value.slice(0, 2), 16);
  var g = parseInt(value.slice(2, 4), 16);
  var b = parseInt(value.slice(4, 6), 16);
  return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
}

function mixHexColor(hex, baseHex, weight) {
  function parse(v) {
    var raw = String(v || '').replace('#', '');
    if (raw.length !== 6) return [0, 0, 0];
    return [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16)];
  }
  var a = parse(hex);
  var b = parse(baseHex);
  var w = Math.max(0, Math.min(1, weight));
  var out = [0, 1, 2].map(function (i) {
    var val = Math.round(a[i] * w + b[i] * (1 - w));
    return (val < 16 ? '0' : '') + val.toString(16);
  });
  return '#' + out.join('');
}

// 主等待页人物图视觉高度（与 H5 PersonaFigure h-[135px] 对齐）
var ANALYSIS_FIGURE_HEIGHT = 135;

function buildPersona(key, gender, assetBase) {
  var persona = PERSONAS[key];
  var metric = CHARACTER_BODY_METRICS[key + '_' + gender] || {
    aspect: 0.75, cx: 0.5, cy: 0.52, bw: 0.6, bh: 0.85,
  };
  // 与 H5 getCharacterFrame 一致：画框即人物主体包围盒，按实测主体边界裁剪透明留白
  var figHeight = ANALYSIS_FIGURE_HEIGHT;
  var bodyAspect = (metric.bw * metric.aspect) / metric.bh;
  var figWidth = figHeight * bodyAspect;
  var imgHeight = figHeight / metric.bh;
  var imgWidth = imgHeight * metric.aspect;
  var left = -(metric.cx / metric.bw - 0.5) * figWidth;
  var top = -(metric.cy / metric.bh - 0.5) * figHeight;
  var glowSize = figWidth * 1.4;
  var accent = FACTION_ACCENTS[key] || '#C9A86C';
  return {
    key: key,
    name: persona.name,
    desc1: persona.desc[0],
    desc2: persona.desc[1],
    iconUrl: assetBase + '/mp-assets/icons/' + persona.icon + '.png',
    imageUrl: assetBase + '/images/character/' + key + '/' + key + '_' + gender + '.webp',
    figureStyle: 'width:' + figWidth.toFixed(2) + 'px;height:' + figHeight + 'px;',
    imageStyle: 'width:' + imgWidth.toFixed(2) + 'px;height:' + imgHeight.toFixed(2) + 'px;left:' + left.toFixed(2) + 'px;top:' + top.toFixed(2) + 'px;',
    glowStyle: 'width:' + glowSize.toFixed(2) + 'px;height:' + glowSize.toFixed(2) + 'px;background:radial-gradient(circle, ' + hexToRgba(accent, 0.22) + ' 0%, transparent 68%);',
  };
}

// 派系列表/详情人物定位（与 H5 faction-icons.ts getFactionPortraitFrame 一致）
var FACTION_PORTRAIT_SPOTS = {
  sensitive: { x: 48.3, y: 61.3, d: 72 },
  minimalist: { x: 52.6, y: 63.2, d: 70 },
  luxury: { x: 50.1, y: 64.2, d: 68 },
  ageless: { x: 54.9, y: 60.5, d: 74 },
  desert: { x: 52.2, y: 61.4, d: 72 },
  oily: { x: 52.3, y: 58.6, d: 78 },
  combination: { x: 56.0, y: 62.0, d: 71 },
  guardian: { x: 47.3, y: 59.7, d: 76 },
};
var FACTION_PORTRAIT_CANONICAL = { x: 50, y: 62, d: 74 };

function buildPortraitFrame(ipKey, boxWidth, boxHeight) {
  var spot = FACTION_PORTRAIT_SPOTS[ipKey] || { x: 50, y: 61.5, d: 72 };
  var scale = FACTION_PORTRAIT_CANONICAL.d / spot.d;
  var imgWidth = boxWidth * scale;
  var left = (FACTION_PORTRAIT_CANONICAL.x - spot.x * scale) / 100 * boxWidth;
  var top = (FACTION_PORTRAIT_CANONICAL.y - spot.y * scale) / 100 * boxHeight;
  var haloSize = (FACTION_PORTRAIT_CANONICAL.d * 4 / 3) / 100 * boxWidth;
  var haloLeft = FACTION_PORTRAIT_CANONICAL.x / 100 * boxWidth;
  var haloTop = FACTION_PORTRAIT_CANONICAL.y / 100 * boxHeight;
  return {
    imageStyle: 'width:' + imgWidth.toFixed(2) + 'px;left:' + left.toFixed(2) + 'px;top:' + top.toFixed(2) + 'px;',
    haloStyle: 'width:' + haloSize.toFixed(2) + 'px;height:' + haloSize.toFixed(2) + 'px;left:' + haloLeft.toFixed(2) + 'px;top:' + haloTop.toFixed(2) + 'px;',
  };
}

function buildFactionList(assetBase) {
  return factionContent.list.map(function (item) {
    var accent = FACTION_ACCENTS[item.ipKey] || '#C9A86C';
    var persona = PERSONAS[item.ipKey] || { icon: 'sparkles' };
    var frame = buildPortraitFrame(item.ipKey, 64, 64 * 4 / 3);
    var formulaTags = String(item.formulaCore || '').split(/\s*[·・]\s*/).filter(Boolean);
    var badgeStyle = 'border-color:' + hexToRgba(accent, 0.42) +
      ';background-color:' + mixHexColor(accent, '#FBF8F1', 0.14) +
      ';color:' + mixHexColor(accent, '#173E55', 0.26) + ';';
    var mapRows = function (rows) {
      return (Array.isArray(rows) ? rows : []).map(function (row, index) {
        return {
          key: String(index),
          indexText: index + 1 < 10 ? '0' + (index + 1) : String(index + 1),
          title: row.title || '',
          content: row.content || '',
          badgeStyle: badgeStyle,
        };
      });
    };
    return {
      ipKey: item.ipKey,
      route: item.route,
      typeName: item.typeName,
      persona: item.persona || '',
      intro: item.intro || item.persona || '',
      accent: accent,
      iconUrl: assetBase + '/mp-assets/icons/' + persona.icon + '.png',
      avatarUrl: assetBase + '/images/character/' + item.ipKey + '/' + item.ipKey + '_female.webp',
      avatarStyle: frame.imageStyle,
      haloStyle: frame.haloStyle,
      dailyTitle: item.dailyTitle || '',
      morning: item.morning || '',
      night: item.night || '',
      dailyNote: item.dailyNote || '',
      advantagesTitle: item.advantagesTitle || '',
      advantages: mapRows(item.advantages),
      formulaTitle: item.formulaTitle || '',
      formulaTags: formulaTags,
      suggestions: mapRows(item.suggestions),
      onlyOneSet: item.onlyOneSet || '',
    };
  });
}

function getStatusText(progress, phase) {
  if (phase === 'preparing' || phase === 'idle') return '正在准备分析...';
  if (phase === 'analyzing_face') return '正在识别人脸特征与肤质状态...';
  if (phase === 'completed') return '报告已就绪，即将呈现...';
  if (phase === 'analyzing_skin') {
    if (progress < 75) return '正在为您匹配最合适的护理方案...';
    if (progress < 90) return '正在梳理专属于您的护肤建议...';
    if (progress < 100) return '正在生成您的专属护肤报告...';
    return '报告已就绪，即将呈现...';
  }
  if (progress < 45) return '正在阅读您的肌肤故事...';
  if (progress < 60) return '正在为您匹配最合适的护理方案...';
  if (progress < 75) return '正在梳理专属于您的护肤建议...';
  if (progress < 90) return 'AI 顾问正在深入分析您的肌肤数据...';
  if (progress < 100) return '正在生成您的专属护肤报告...';
  return '报告已就绪，即将呈现...';
}

function pollDelay(err) {
  if (!err || err.statusCode !== 429) return POLL_INTERVAL_MS;
  var headers = err.headers || {};
  var reset = Number(headers['X-RateLimit-Reset'] || headers['x-ratelimit-reset']);
  if (reset > 0) {
    var wait = (reset > 1e12 ? reset : reset * 1000) - Date.now();
    if (wait > 0) return Math.min(30000, Math.max(POLL_INTERVAL_MS, wait));
  }
  return 10000;
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(value).sort().map(function (key) {
    return JSON.stringify(key) + ':' + stableStringify(value[key]);
  }).join(',') + '}';
}

function hashString(value) {
  var hash = 2166136261;
  for (var i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function buildBaseFingerprint(answers, skinState) {
  var raw = stableStringify(answers || {}) + '|' + (skinState || '');
  return 'fp:' + hashString(raw) + ':' + raw.length;
}

function buildFingerprint(answers, skinState, faceImagePath) {
  var raw = stableStringify(answers || {}) + '|' + (skinState || '') + '|' + (faceImagePath || '');
  return 'fp:' + hashString(raw) + ':' + raw.length;
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    stageText: '正在准备…',
    statusText: getStatusText(2, 'preparing'),
    percentText: '2%',
    progress: 2,
    error: '',
    errorTitle: '分析遇到了一些问题',
    errorAction: 'retry',
    errorIcon: 'circle-alert-bronze',
    retrySecondaryLabel: '重新拍摄',
    running: false,
    first: null,
    second: null,
    pairAnimClass: '',
    elapsedSeconds: 0,
    showElapsed: false,
    showLeaveConfirm: false,
    leaving: false,
    showFactionsSheet: false,
    factionDetail: null,
    factions: [],
    sheetDragY: 0,
    sheetDragging: false,
    queuePosition: 0,
    queueWaitSeconds: 0,
    queueText: '',
  },

  onLoad: function () {
    this._pollTimer = null;
    this._progressTimer = null;
    this._personaTimer = null;
    this._elapsedTimer = null;
    this._stepTimer = null;
    this._deadlineTimer = null;
    this._finished = false;
    this._running = false;
    this._sessionId = '';
    this._faceAnalysis = null;
    this._faceReady = false;
    this._needsNewSession = false;
    this._pendingFingerprint = '';
    this._pendingBaseFingerprint = '';
    this._textAttempts = 0;
    this._faceRequiredRetried = false;
    this._phase = 'preparing';
    this._pendingTab = '';
    this._pairIndex = 0;
    this._pairAnimToggle = false;
    this._pageHidden = false;
    this._sheetDrag = null;
    this._exitResetTimer = null;
    this._gender = 'female';
    this._startedAt = Date.now();
    this._isFreeRetry = false;
    this._activeTasks = [];
    this._deadlineTimer = null;

    if (!auth.isLoggedIn()) {
      wx.reLaunch({ url: '/pages/index/index' });
      return;
    }
    try { auth.ensureFlowOwnerForCurrentUser(); } catch (e) {}

    try {
      var answers = wx.getStorageSync(KEYS.ANSWERS) || {};
      if (answers && answers.gender === 'male') this._gender = 'male';
    } catch (e) {}

    var assetBase = config.ADVISORY_BASE_URL;
    this.setData({ factions: buildFactionList(assetBase) });
    this.renderPair(0, false);
    this.startPersonaRotation();
    this.startElapsedTimer();

    this.run();
  },

  onShow: function () {
    this._pageHidden = false;
  },

  onHide: function () {
    this._pageHidden = true;
  },

  onUnload: function () {
    this._finished = true;
    this._running = false;
    this.abortActiveRequests();
    this.clearDeadlineTimer();
    this.stopTimers();
    this.stopMoodTimers();
    if (this._exitResetTimer) {
      clearTimeout(this._exitResetTimer);
      this._exitResetTimer = null;
    }
    if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
  },

  trackTask: function (task) {
    if (!task || !this._activeTasks) return;
    this._activeTasks.push(task);
    if (this._activeTasks.length > 6) this._activeTasks.shift();
  },

  abortActiveRequests: function () {
    var tasks = this._activeTasks || [];
    for (var i = 0; i < tasks.length; i++) {
      try { if (tasks[i] && tasks[i].abort) tasks[i].abort(); } catch (e) {}
    }
    this._activeTasks = [];
  },

  clearDeadlineTimer: function () {
    if (this._deadlineTimer) {
      clearTimeout(this._deadlineTimer);
      this._deadlineTimer = null;
    }
  },

  handleQueueHeaders: function (headers) {
    var h = headers || {};
    var position = Number(h['X-Queue-Position'] || h['x-queue-position']) || 0;
    var wait = Number(h['X-Queue-Wait-Seconds'] || h['x-queue-wait-seconds']) || 0;
    if (!position && !wait) return;
    var text = position > 0
      ? '当前使用人数较多' + (wait > 0 ? '，预计还需约 ' + wait + ' 秒' : '')
      : '';
    this.setData({ queuePosition: position, queueWaitSeconds: wait, queueText: text });
  },

  startPersonaRotation: function () {
    var self = this;
    if (self._personaTimer) clearInterval(self._personaTimer);
    self._personaTimer = setInterval(function () {
      if (self._finished || self._pageHidden) return;
      self._pairIndex = (self._pairIndex + 1) % ANALYSIS_PAIRS.length;
      self.renderPair(self._pairIndex, true);
    }, PERSONA_ROTATE_MS);
  },

  startElapsedTimer: function () {
    var self = this;
    if (self._elapsedTimer) clearInterval(self._elapsedTimer);
    self._elapsedTimer = setInterval(function () {
      if (self._finished) return;
      var seconds = Math.floor((Date.now() - self._startedAt) / 1000);
      if (seconds >= ELAPSED_REVEAL_MS / 1000) {
        self.setData({ elapsedSeconds: seconds, showElapsed: true });
      }
    }, 1000);
  },

  stopMoodTimers: function () {
    if (this._personaTimer) { clearInterval(this._personaTimer); this._personaTimer = null; }
    if (this._elapsedTimer) { clearInterval(this._elapsedTimer); this._elapsedTimer = null; }
    if (this._stepTimer) { clearTimeout(this._stepTimer); this._stepTimer = null; }
  },

  renderPair: function (index, animate) {
    var pair = ANALYSIS_PAIRS[index % ANALYSIS_PAIRS.length];
    var assetBase = config.ADVISORY_BASE_URL;
    var animClass = '';
    if (animate) {
      this._pairAnimToggle = !this._pairAnimToggle;
      animClass = this._pairAnimToggle ? 'an-pair-enter-a' : 'an-pair-enter-b';
    }
    this.setData({
      first: buildPersona(pair[0], this._gender, assetBase),
      second: buildPersona(pair[1], this._gender, assetBase),
      pairAnimClass: animClass,
    });
    this.preloadNextPair();
  },

  preloadNextPair: function () {
    if (!wx.getImageInfo) return;
    var nextPair = ANALYSIS_PAIRS[(this._pairIndex + 1) % ANALYSIS_PAIRS.length];
    var assetBase = config.ADVISORY_BASE_URL;
    for (var i = 0; i < nextPair.length; i++) {
      var key = nextPair[i];
      var url = assetBase + '/images/character/' + key + '/' + key + '_' + this._gender + '.webp';
      try {
        wx.getImageInfo({ src: url, fail: function () {} });
      } catch (e) {}
    }
  },

  applyStatus: function (progress, phase, forcedText, force) {
    var value = Math.max(0, Math.min(100, Number(progress) || 0));
    if (!force && value < (Number(this.data.progress) || 0)) {
      value = Number(this.data.progress) || 0;
    }
    if (phase) this._phase = phase;
    var text = forcedText || getStatusText(value, this._phase);
    var patch = {
      progress: value,
      statusText: text,
      percentText: Math.round(value) + '%',
    };
    if (this._phase !== 'analyzing_face' && (this.data.queueText || this.data.queuePosition)) {
      patch.queuePosition = 0;
      patch.queueWaitSeconds = 0;
      patch.queueText = '';
    }
    this.setData(patch);
  },

  stopTimers: function () {
    if (this._pollTimer) { clearTimeout(this._pollTimer); this._pollTimer = null; }
    if (this._progressTimer) { clearInterval(this._progressTimer); this._progressTimer = null; }
  },

  ensureConsent: function () {
    var app = getApp();
    if (!app || !app.syncPrivacyConsent) return Promise.resolve(true);
    if (!app.hasPrivacyConsentForCurrentUser || !app.hasPrivacyConsentForCurrentUser()) {
      return app.syncPrivacyConsent().then(function () { return false; });
    }
    function attempt() {
      return app.syncPrivacyConsent();
    }
    return attempt().then(function (ok) {
      if (ok) return true;
      var err = app.getPrivacyConsentError && app.getPrivacyConsentError();
      if (err && err.statusCode === 409) return false;
      return new Promise(function (resolve) {
        setTimeout(resolve, 500);
      }).then(attempt);
    });
  },

  startProgress: function () {
    var self = this;
    if (this._progressTimer) return;
    this._progressTimer = setInterval(function () {
      var p = Number(self.data.progress) || 0;
      var target = 20;
      var increment = 0.25;
      if (self._phase === 'analyzing_face') {
        target = 60;
        increment = 0.12;
      } else if (self._phase === 'analyzing_skin') {
        target = 85;
        var remain = target - p;
        if (remain > 20) increment = 0.18;
        else if (remain > 10) increment = 0.10;
        else if (remain > 3) increment = 0.04;
        else increment = 0.045;
      }
      if (p < target) {
        self.applyStatus(Math.min(target, p + increment));
      }
    }, 300);
  },

  loadPending: function (fingerprint, baseFingerprint, hasPhoto) {
    this._needsNewSession = false;
    try {
      var pending = wx.getStorageSync(KEYS.PENDING_ANALYSIS);
      if (!pending || !pending.sessionId) return false;
      var flowId = analytics.getFlowSessionId();
      var exactMatch = pending.fingerprint === fingerprint;
      var faceOnlyMatch = !hasPhoto &&
        pending.faceReady === true &&
        !!baseFingerprint &&
        pending.baseFingerprint === baseFingerprint;
      if (!exactMatch && !faceOnlyMatch) {
        if (flowId && pending.sessionId === flowId) this._needsNewSession = true;
        return false;
      }
      var age = Date.now() - (pending.createdAt || 0);
      var faceReady = pending.faceReady === true ||
        !!(pending.faceAnalysis && pending.faceAnalysis.status !== 'analyzing');
      if (age > PENDING_TTL_MS) {
        wx.removeStorageSync(KEYS.PENDING_ANALYSIS);
        if (flowId && pending.sessionId === flowId) this._needsNewSession = true;
        return false;
      }
      if (!faceReady && (age > PHOTO_PENDING_TTL_MS || !hasPhoto)) {
        if (flowId && pending.sessionId === flowId) this._needsNewSession = true;
        return false;
      }
      this._sessionId = pending.sessionId;
      this._faceReady = faceReady;
      return true;
    } catch (e) {
      return false;
    }
  },

  savePending: function () {
    if (!this._sessionId || !this._pendingFingerprint) return;
    try {
      var previous = wx.getStorageSync(KEYS.PENDING_ANALYSIS) || null;
      var sameFlow = previous && (
        previous.fingerprint === this._pendingFingerprint ||
        (!!this._pendingBaseFingerprint && previous.baseFingerprint === this._pendingBaseFingerprint)
      );
      var createdAt = sameFlow ? (previous.createdAt || Date.now()) : Date.now();
      wx.setStorageSync(KEYS.PENDING_ANALYSIS, {
        sessionId: this._sessionId,
        fingerprint: this._pendingFingerprint,
        baseFingerprint: this._pendingBaseFingerprint || '',
        faceReady: !!(this._faceReady || this._faceAnalysis),
        createdAt: createdAt,
      });
    } catch (e) {}
  },

  clearPending: function () {
    try { wx.removeStorageSync(KEYS.PENDING_ANALYSIS); } catch (e) {}
  },

  deleteLocalFile: function (filePath) {
    if (!filePath) return;
    try {
      var fs = wx.getFileSystemManager && wx.getFileSystemManager();
      if (fs) fs.unlink({ filePath: filePath, fail: function () {} });
    } catch (e) {}
  },

  cleanupFaceImage: function () {
    var path = wx.getStorageSync(KEYS.FACE_IMAGE_PATH) || '';
    this.deleteLocalFile(path);
    try { wx.removeStorageSync(KEYS.FACE_IMAGE_PATH); } catch (e) {}
    try { wx.removeStorageSync(KEYS.FACE_IMAGE_SIDE_PATHS); } catch (e) {}
  },

  errorActionFor: function (err, errorCode) {
    if (err && err.isConsentTransient) return 'retry';
    if (errorCode === 'UNAUTHORIZED') return 'login';
    if (err && (err.isConsent || errorCode === 'CONSENT_REQUIRED')) return 'reconsent';
    // 面部分析进度被服务端重置属于临时状态问题，重试即可，不应让用户回去重拍
    if (err && err.isFacePending) return 'retry';
    if (errorCode === 'ANALYSIS_COMPLETED') return 'diary';
    if (errorCode === 'FREE_RETRY_INVALID' || errorCode === 'ANSWERS_MISSING') return 'questions';
    if (errorCode === 'FACE_REQUIRED' || errorCode === 'IMAGE_VALIDATION' || errorCode === 'VALIDATION_FAILED') return 'retake';
    if (errorCode === 'FREE_RETRY_USED' || errorCode === 'ACCOUNT_DISABLED') return 'home';
    if (err && err.isAdvisoryDisabled) return 'home';
    if (err && (err.statusCode === 401 || err.statusCode === 403 || err.statusCode === 404)) return 'home';
    if (errorCode === 'QUOTA' || errorCode === 'USER_DAILY_LIMIT' || errorCode === 'AI_BUDGET_EXCEEDED') return 'home';
    if (err && /照片|图片|扫脸|重拍/.test(err.message || '')) return 'retake';
    return 'retry';
  },

  run: function () {
    var self = this;
    if (self._running) return;
    self._running = true;
    self._finished = false;
    self._textAttempts = 0;
    self._isFreeRetry = false;
    self.abortActiveRequests();
    self.clearDeadlineTimer();
    self.stopTimers();
    self.setData({
      error: '',
      errorTitle: '分析遇到了一些问题',
      errorAction: 'retry',
      errorIcon: 'circle-alert-bronze',
      running: true,
      queuePosition: 0,
      queueWaitSeconds: 0,
      queueText: '',
    });
    self.applyStatus(2, 'preparing', null, true);
    if (wx.enableAlertBeforeUnload) {
      wx.enableAlertBeforeUnload({
        message: '分析尚未完成，离开后可能需要重新分析，确定离开吗？',
      });
    }
    self.startProgress();
    self._deadlineTimer = setTimeout(function () {
      self._deadlineTimer = null;
      if (self._finished) return;
      self._finished = true;
      self._running = false;
      self.abortActiveRequests();
      self.fail('分析时间较长，请稍后重试。', 'retry');
    }, TOTAL_TIMEOUT_MS);

    var answers = wx.getStorageSync(KEYS.ANSWERS) || null;
    if (!answers || Object.keys(answers).length === 0) {
      self.fail('答题数据缺失，请重新填写问卷', 'questions', 'ANSWERS_MISSING');
      return;
    }

    var skinState = wx.getStorageSync(KEYS.SKIN_STATE) || undefined;
    var faceImagePath = wx.getStorageSync(KEYS.FACE_IMAGE_PATH) || '';
    var fingerprint = buildFingerprint(answers, skinState, faceImagePath);
    var baseFingerprint = buildBaseFingerprint(answers, skinState);

    var freeRetry = false;
    var freeRetrySessionId = '';
    try {
      freeRetry = wx.getStorageSync(KEYS.FREE_RETRY) === 'true';
      freeRetrySessionId = wx.getStorageSync(KEYS.FREE_RETRY_SESSION_ID) || '';
    } catch (e) {}
    var reused = false;
    if (freeRetry && freeRetrySessionId) {
      self._sessionId = freeRetrySessionId;
      self._faceAnalysis = null;
      self._faceReady = true;
      self._isFreeRetry = true;
      reused = true;
    } else {
      reused = self.loadPending(fingerprint, baseFingerprint, !!faceImagePath);
    }
    if (!reused) {
      if (!faceImagePath) {
        self.fail('照片数据缺失，请返回重拍', 'retake', 'FACE_REQUIRED');
        return;
      }
      if (self._needsNewSession) {
        self._sessionId = uuid();
        analytics.setSessionId(self._sessionId);
      } else {
        self._sessionId = analytics.getFlowSessionId() || uuid();
      }
      self._faceAnalysis = null;
      self._faceReady = false;
      self.clearPending();
    }

    var sessionId = self._sessionId;
    self._pendingFingerprint = fingerprint;
    self._pendingBaseFingerprint = baseFingerprint;
    self.savePending();
    if (!self._analyticsStarted) {
      self._analyticsStarted = true;
      analytics.setSessionId(sessionId);
      analytics.track('analysis_start', {}, sessionId);
    }

    var facePromise = self.ensureConsent().then(function (consentOk) {
      if (!consentOk) {
        var consentError = getApp().getPrivacyConsentError && getApp().getPrivacyConsentError();
        var transient = !!(consentError && (
          consentError.isNetworkError ||
          consentError.statusCode === 429 ||
          consentError.statusCode >= 500
        ));
        var consentFailed = new Error(
          consentError && consentError.statusCode === 409
            ? '隐私政策已更新，请更新小程序后重试'
            : (transient
              ? '隐私授权同步失败，请检查网络后重试'
              : '隐私授权已失效，请返回首页重新同意隐私政策')
        );
        consentFailed.isConsent = !transient;
        consentFailed.isConsentTransient = transient;
        throw consentFailed;
      }
      if (self._faceAnalysis || self._faceReady) {
        self.applyStatus(65, 'analyzing_skin');
        return self._faceAnalysis;
      }
      return self.readImageAsBase64(faceImagePath).then(function (imageData) {
        if (!imageData) return null;
        self.applyStatus(25, 'analyzing_face');
        return request({
          base: 'advisory',
          url: '/api/advisor/face-analyze',
          method: 'POST',
          timeout: FACE_ANALYZE_TIMEOUT_MS,
          showError: false,
          // 分析/扫脸页自行处理 CONSENT_REQUIRED 与同意同步，避免请求层全局 reLaunch 打断流程
          redirectOnConsentRequired: false,
          onHeaders: function (headers) { self.handleQueueHeaders(headers); },
          onTask: function (task) { self.trackTask(task); },
          data: {
            sessionId: sessionId,
            images: [{ data: imageData, angle: 'front' }],
            imageUsage: 'front_only',
            skinState: skinState,
          },
        }).then(function (faceAnalysis) {
          self.cleanupFaceImage();
          if (self._finished) return null;
          if (faceAnalysis && faceAnalysis.status === 'analyzing') {
            self._faceAnalysis = null;
            self._faceReady = false;
            self.savePending();
            return self.pollStatus(sessionId, ['face_completed', 'completed'], 'analyzing_face').then(function (status) {
              if (status.status === 'completed') {
                return { __completedResult: status.rawResult };
              }
              self._faceReady = true;
              self.savePending();
              return null;
            });
          }
          self._faceAnalysis = faceAnalysis || null;
          self._faceReady = !!faceAnalysis;
          self.savePending();
          return faceAnalysis;
        });
      });
    });

    facePromise
      .then(function (faceAnalysis) {
        if (self._finished) throw new Error('分析已取消');
        if (faceAnalysis && faceAnalysis.__completedResult) return faceAnalysis.__completedResult;
        self.applyStatus(65, 'analyzing_skin');
        var user = auth.getUser() || {};
        var nickname = String(user.name || '').trim();
        if (nickname.length > 20) nickname = nickname.slice(0, 20);
        return self.submitAnalyze(sessionId, answers, skinState, nickname);
      })
      .then(function (result) {
        if (self._finished) return;
        if (!result) throw new Error('未获取到分析结果，请重试一次');
        if (self._faceAnalysis && !result.faceAnalysis) result.faceAnalysis = self._faceAnalysis;
        result.sessionId = sessionId;
        try {
          wx.setStorageSync(KEYS.LATEST_SESSION, sessionId);
          var latestUser = auth.getUser() || {};
          if (latestUser.id) wx.setStorageSync(KEYS.LATEST_SESSION_OWNER, String(latestUser.id));
        } catch (e) {}
        try {
          var cacheKeys = wx.getStorageInfoSync().keys || [];
          for (var ci = 0; ci < cacheKeys.length; ci++) {
            if (cacheKeys[ci].indexOf(KEYS.RESULT_PREFIX) === 0 &&
                cacheKeys[ci] !== KEYS.RESULT_PREFIX + sessionId) {
              wx.removeStorageSync(cacheKeys[ci]);
            }
          }
        } catch (e) {}
        self.clearPending();
        self.clearDeadlineTimer();
        self.deleteLocalFile(faceImagePath);
        try { wx.removeStorageSync(KEYS.FACE_IMAGE_PATH); } catch (e) {}
        try { wx.removeStorageSync(KEYS.FACE_IMAGE_SIDE_PATHS); } catch (e) {}
        try {
          if (answers && (answers.gender === 'male' || answers.gender === 'female')) {
            wx.setStorageSync(KEYS.LAST_GENDER, answers.gender);
          }
        } catch (e) {}
        try { wx.removeStorageSync(KEYS.ANSWERS); } catch (e) {}
        try { wx.removeStorageSync(KEYS.ANSWERS_SAVED_AT); } catch (e) {}
        try { wx.removeStorageSync(KEYS.ANSWERS_STEP); } catch (e) {}
        try { wx.removeStorageSync(KEYS.SKIN_STATE); } catch (e) {}
        try { wx.removeStorageSync(KEYS.FLOW_OWNER); } catch (e) {}
        try { wx.removeStorageSync(KEYS.FACE_ERROR); } catch (e) {}
        try { wx.removeStorageSync(KEYS.FREE_RETRY); } catch (e) {}
        try { wx.removeStorageSync(KEYS.FREE_RETRY_SESSION_ID); } catch (e) {}
        // 同一 sessionId 可能被免费重试重新生成报告：清掉旧 ReportView 缓存与旧反馈，
        // 避免结果页 5 分钟内命中缓存仍展示上一份旧报告
        try { reportView.clearCachedView(sessionId); } catch (e) {}
        try { wx.removeStorageSync(KEYS.REPORT_FEEDBACK_PREFIX + sessionId); } catch (e) {}
        analytics.endFlow();
        self._faceAnalysis = null;
        self._faceReady = false;
        self._running = false;
        self._finished = true;
        self.stopTimers();
        self.stopMoodTimers();
        self.setData({ running: false });
        self.applyStatus(100, 'completed');
        if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
        analytics.track('analysis_complete', { source: 'ai' }, sessionId);
        wx.reLaunch({ url: '/pages/result/result?sessionId=' + encodeURIComponent(sessionId) });
      })
      .catch(function (err) {
        if (self._finished) return;
        var errorPayload = err && err.data && err.data.error ? err.data.error : null;
        var errorCode = errorPayload && errorPayload.code;
        if ((errorCode === 'FACE_REQUIRED' || (err && err.isFacePending)) && !self._faceRequiredRetried) {
          self._faceRequiredRetried = true;
          self._faceAnalysis = null;
          self._faceReady = false;
          self.savePending();
          self._running = false;
          self.run();
          return;
        }
        if (err && err.statusCode === 409 && errorCode === 'ANALYSIS_COMPLETED' && self._sessionId) {
          self._finished = true;
          self._running = false;
          self.stopTimers();
          self.stopMoodTimers();
          if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
          self.clearPending();
          self.clearDeadlineTimer();
          self.abortActiveRequests();
          self.deleteLocalFile(wx.getStorageSync(KEYS.FACE_IMAGE_PATH) || '');
          try { wx.removeStorageSync(KEYS.FACE_IMAGE_PATH); } catch (e) {}
          try { wx.removeStorageSync(KEYS.FACE_IMAGE_SIDE_PATHS); } catch (e) {}
          try {
            if (answers && (answers.gender === 'male' || answers.gender === 'female')) {
              wx.setStorageSync(KEYS.LAST_GENDER, answers.gender);
            }
          } catch (e) {}
          try { wx.removeStorageSync(KEYS.ANSWERS); } catch (e) {}
          try { wx.removeStorageSync(KEYS.ANSWERS_SAVED_AT); } catch (e) {}
          try { wx.removeStorageSync(KEYS.ANSWERS_STEP); } catch (e) {}
          try { wx.removeStorageSync(KEYS.SKIN_STATE); } catch (e) {}
          try { wx.removeStorageSync(KEYS.FLOW_OWNER); } catch (e) {}
          try { wx.removeStorageSync(KEYS.FREE_RETRY); } catch (e) {}
          try { wx.removeStorageSync(KEYS.FREE_RETRY_SESSION_ID); } catch (e) {}
          try { reportView.clearCachedView(self._sessionId); } catch (e) {}
          try { wx.removeStorageSync(KEYS.REPORT_FEEDBACK_PREFIX + self._sessionId); } catch (e) {}
          analytics.endFlow();
          wx.reLaunch({ url: '/pages/result/result?sessionId=' + encodeURIComponent(self._sessionId) });
          return;
        }
        self.fail((err && err.message) || '分析失败，请重试', self.errorActionFor(err, errorCode), errorCode);
      });
  },

  readImageAsBase64: function (filePath) {
    if (!filePath) return Promise.reject(new Error('照片数据缺失，请返回重拍'));

    function readBase64(path) {
      return new Promise(function (resolve) {
        wx.getFileSystemManager().readFile({
          filePath: path,
          encoding: 'base64',
          success: function (res) { resolve(res.data || ''); },
          fail: function () { resolve(''); },
        });
      });
    }

    function compressForRetry(path) {
      return new Promise(function (resolve) {
        wx.compressImage({
          src: path,
          quality: 50,
          compressedWidth: 720,
          success: function (res) { resolve(res.tempFilePath || ''); },
          fail: function () { resolve(''); },
        });
      });
    }

    var DATA_URL_PREFIX = 'data:image/jpeg;base64,';

    return readBase64(filePath).then(function (base64) {
      if (!base64) throw new Error('照片读取失败，请返回重拍');
      // 服务端 zod 上限校验的是完整 data URL 长度（含前缀），避免边界值被 400 拒绝
      if (DATA_URL_PREFIX.length + base64.length <= MAX_IMAGE_BASE64_CHARS) {
        return DATA_URL_PREFIX + base64;
      }

      return compressForRetry(filePath)
        .then(function (compressedPath) {
          if (!compressedPath) return '';
          return readBase64(compressedPath).then(function (value) {
            try { wx.getFileSystemManager().unlink({ filePath: compressedPath }); } catch (e) {}
            return value;
          });
        })
        .then(function (retryBase64) {
          if (!retryBase64 || DATA_URL_PREFIX.length + retryBase64.length > MAX_IMAGE_BASE64_CHARS) {
            throw new Error('照片过大，请返回重拍');
          }
          return DATA_URL_PREFIX + retryBase64;
        });
    });
  },

  pollStatus: function (sessionId, untilPhases, waitPhase, options) {
    var self = this;
    var attempt = 0;
    var deadline = Date.now() + 180000;
    var targets = Array.isArray(untilPhases) ? untilPhases : [];
    var phaseForProgress = waitPhase || 'analyzing_skin';
    var pollOptions = options || {};
    var waitingFace = targets.indexOf('face_completed') !== -1;

    return new Promise(function (resolve, reject) {
      var idleSince = 0;
      // 服务端异步分析（202）刚返回时，后台任务可能尚未写入会话占位行；
      // 首次轮询 status 会短暂 404，允许在宽限次数内继续轮询而不是立即失败。
      var notFoundAttempts = 0;
      var MAX_NOT_FOUND_ATTEMPTS = 5;
      function handleNotFound() {
        notFoundAttempts += 1;
        if (notFoundAttempts >= MAX_NOT_FOUND_ATTEMPTS) return false;
        if (self._finished || Date.now() > deadline || attempt >= POLL_MAX_ATTEMPTS) return false;
        self._pollTimer = setTimeout(tick, 2000);
        return true;
      }

      function tick() {
        if (self._finished) {
          reject(new Error('分析已取消'));
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error('分析结果准备时间有点长，请重试一次'));
          return;
        }
        attempt += 1;
        request({
          base: 'advisory',
          url: '/api/advisor/session/status?sessionId=' + encodeURIComponent(sessionId),
          method: 'GET',
          timeout: STATUS_TIMEOUT_MS,
          showError: false,
          onHeaders: function (headers) { self.handleQueueHeaders(headers); },
          onTask: function (task) { self.trackTask(task); },
        }).then(function (res) {
          if (res && res.status === 'completed') {
            resolve(res);
            return;
          }
          if (res && res.phase && targets.indexOf(res.phase) !== -1) {
            resolve(res);
            return;
          }
          if (res && res.status === 'not_found') {
            if (handleNotFound()) return;
            reject(new Error('会话不存在或无权访问'));
            return;
          }
          if (res && res.status === 'forbidden') {
            reject(new Error('会话不存在或无权访问'));
            return;
          }
          if (res && (res.status === 'pending' || res.phase === 'pending') && waitingFace) {
            var pendingErr = new Error('面部分析进度已重置，请重试');
            pendingErr.isFacePending = true;
            reject(pendingErr);
            return;
          }
          if (!waitingFace) {
            // 文本阶段长时间停在 pending/face_completed：说明上一次 analyze 请求已中断或未真正开始，
            // 不应继续空等 180s，超过宽限后交回上层重新提交 analyze。
            var waitingAnalyzeStart = res && (
              res.status === 'pending' ||
              res.phase === 'pending' ||
              res.phase === 'face_completed'
            );
            if (waitingAnalyzeStart) {
              if (!idleSince) idleSince = Date.now();
              if (Date.now() - idleSince >= (pollOptions.idleGraceMs || ANALYZE_IDLE_GRACE_MS)) {
                if (pollOptions.onIdle) {
                  resolve({ __idle: true, phase: res.phase || res.status || 'pending' });
                } else {
                  reject(new Error('分析结果准备时间有点长，请重试一次'));
                }
                return;
              }
            } else {
              idleSince = 0;
            }
          }
          if (Date.now() > deadline || attempt >= POLL_MAX_ATTEMPTS) {
            reject(new Error('分析结果准备时间有点长，请重试一次'));
            return;
          }
          if (self._finished) {
            reject(new Error('分析已取消'));
            return;
          }
          if (phaseForProgress === 'analyzing_face') {
            self.applyStatus(Math.min(60, 25 + attempt), 'analyzing_face');
          } else {
            self.applyStatus(Math.min(90, 65 + attempt), 'analyzing_skin');
          }
          self._pollTimer = setTimeout(tick, POLL_INTERVAL_MS);
        }).catch(function (err) {
          if (self._finished) {
            reject(new Error('分析已取消'));
            return;
          }
          if (err && err.statusCode === 404) {
            if (handleNotFound()) return;
            reject(new Error('会话不存在或无权访问'));
            return;
          }
          if (err && err.statusCode === 403) {
            reject(new Error('会话不存在或无权访问'));
            return;
          }
          if (err && err.statusCode === 401) {
            reject(new Error('登录已过期，请重新登录'));
            return;
          }
          if (Date.now() > deadline || attempt >= POLL_MAX_ATTEMPTS) {
            reject(err);
            return;
          }
          self._pollTimer = setTimeout(tick, pollDelay(err));
        });
      }
      tick();
    });
  },

  pollResult: function (sessionId) {
    return this.pollStatus(sessionId, []).then(function (res) {
      if (res && res.rawResult) return res.rawResult;
      throw new Error('分析结果异常，请重试');
    });
  },

  // 文本阶段轮询：若会话长时间停留在 pending/face_completed（上次请求已中断或未真正开始），
  // 自动重新提交 analyze（最多 MAX_TEXT_SUBMIT_ATTEMPTS 次），避免空等 180s 后必然失败。
  pollTextResult: function (sessionId, answers, skinState, nickname) {
    var self = this;
    return self.pollStatus(sessionId, [], 'analyzing_skin', {
      onIdle: true,
      idleGraceMs: ANALYZE_IDLE_GRACE_MS,
    }).then(function (res) {
      if (res && res.__idle) {
        if (self._textAttempts >= MAX_TEXT_SUBMIT_ATTEMPTS) {
          throw new Error('分析结果准备时间有点长，请重试一次');
        }
        return self.submitAnalyze(sessionId, answers, skinState, nickname);
      }
      if (res && res.rawResult) return res.rawResult;
      throw new Error('分析结果异常，请重试');
    });
  },

  submitAnalyze: function (sessionId, answers, skinState, nickname) {
    var self = this;
    if (self._finished) return Promise.reject(new Error('分析已取消'));
    if ((self._textAttempts || 0) >= MAX_TEXT_SUBMIT_ATTEMPTS) {
      return Promise.reject(new Error('分析结果准备时间有点长，请重试一次'));
    }
    self._textAttempts = (self._textAttempts || 0) + 1;

    return request({
      base: 'advisory',
      url: '/api/advisor/analyze',
      method: 'POST',
      timeout: ANALYZE_TIMEOUT_MS,
      showError: false,
      // 分析页自带 consent 同步与错误动作，不经全局同意跳转
      redirectOnConsentRequired: false,
      onHeaders: function (headers) { self.handleQueueHeaders(headers); },
      onTask: function (task) { self.trackTask(task); },
      data: {
        answers: answers,
        sessionId: sessionId,
        nickname: nickname || undefined,
        privacyConsent: getApp().getPrivacyConsentPayload() || undefined,
        clientDate: util.clientDateStr(new Date()),
        skinState: skinState,
        freeRetry: self._isFreeRetry ? true : undefined,
      },
    }).then(function (res) {
      if (self._finished) throw new Error('分析已取消');
      if (!res || res.status !== 'analyzing') return res;
      var phase = res.phase;
      if (phase === 'face_analyzing') {
        return self.pollStatus(sessionId, ['face_completed', 'completed'], 'analyzing_face').then(function (status) {
          if (status.status === 'completed') return status.rawResult;
          if (self._textAttempts >= MAX_TEXT_SUBMIT_ATTEMPTS) return self.pollResult(sessionId);
          return self.submitAnalyze(sessionId, answers, skinState, nickname);
        });
      }
      if (phase === 'face_completed') {
        if (self._textAttempts >= MAX_TEXT_SUBMIT_ATTEMPTS) return self.pollResult(sessionId);
        return self.submitAnalyze(sessionId, answers, skinState, nickname);
      }
      return self.pollTextResult(sessionId, answers, skinState, nickname);
    });
  },

  fail: function (message, action, errorCode) {
    this._running = false;
    this.clearDeadlineTimer();
    this.abortActiveRequests();
    this.stopTimers();
    if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
    var text = message || '分析失败，请重试';
    var act = action || 'retry';
    var title = '分析遇到了一些问题';
    if (errorCode === 'UNAUTHORIZED') title = '测肤需登录后使用';
    else if (errorCode === 'CONSENT_REQUIRED') title = '需要重新授权';
    else if (errorCode === 'IMAGE_VALIDATION') title = '照片未通过校验';
    else if (errorCode === 'FACE_REQUIRED') title = '请先完成扫脸拍摄';
    else if (errorCode === 'FREE_RETRY_USED') title = '免费重试机会已用完';
    else if (errorCode === 'FREE_RETRY_INVALID') title = '免费重试已失效';
    else if (errorCode === 'ACCOUNT_DISABLED') title = '账号暂时无法测肤';
    else if (errorCode === 'ANALYSIS_COMPLETED') title = '该结果已完成分析';
    else if (errorCode === 'NOT_FOUND' || errorCode === 'FORBIDDEN') title = '报告不存在或无权查看';
    else if (errorCode === 'QUOTA') title = /今日|明天/.test(text) ? '今日测试次数已用完' : '测肤次数已用完';
    else if (errorCode === 'RATE_LIMITED') title = '当前访问人数较多';
    else if (errorCode === 'AI_UNAVAILABLE') title = 'AI 服务暂时繁忙';
    else if (errorCode === 'ANSWERS_MISSING') title = '答题数据缺失';
    else if (/今日.*次数|明天/.test(text)) title = '今日测试次数已用完';
    else if (/次数已用完|额度|升级/.test(text)) title = '测肤次数已用完';
    else if (/照片|图片|面部|人脸|校验/.test(text) && act === 'retake') title = '照片未通过校验';
    else if (/授权|同意/.test(text)) title = '需要重新授权';
    else if (/登录/.test(text)) title = '测肤需登录后使用';
    else if (/不存在|无权/.test(text)) title = '报告不存在或无权查看';
    else if (/繁忙|人数较多/.test(text)) title = '当前访问人数较多';
    else if (/答题/.test(text)) title = '答题数据缺失';

    var errorIcon = 'circle-alert-bronze';
    if (/登录|授权/.test(title)) {
      errorIcon = 'shield-check-bronze';
    } else if (/繁忙|人数较多/.test(title) || errorCode === 'AI_UNAVAILABLE' || errorCode === 'RATE_LIMITED' ||
        (!errorCode && !/照片|图片|面部|人脸|校验/.test(title))) {
      errorIcon = 'wifi-off';
    }

    var hasPhoto = false;
    try { hasPhoto = !!wx.getStorageSync(KEYS.FACE_IMAGE_PATH); } catch (e) {}
    var retrySecondaryLabel = hasPhoto ? '重新拍摄' : '重新填写问卷';

    if (act === 'retake' && text) {
      try { wx.setStorageSync(KEYS.FACE_ERROR, text); } catch (e) {}
    }
    this.setData({
      running: false,
      error: text,
      errorTitle: title,
      errorAction: act,
      errorIcon: errorIcon,
      retrySecondaryLabel: retrySecondaryLabel,
      stageText: '分析未完成',
    });
    this.savePending();
  },

  onRetry: function () {
    if (this._running) return;
    this._faceRequiredRetried = false;
    this.run();
  },

  onBack: function () {
    wx.navigateBack({
      fail: function () {
        wx.reLaunch({ url: '/pages/index/index' });
      },
    });
  },

  onBackHome: function () {
    wx.reLaunch({ url: '/pages/index/index' });
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  onRetryQuestions: function () {
    wx.redirectTo({
      url: '/pages/questionnaire/questionnaire',
      fail: function () {
        wx.reLaunch({ url: '/pages/questionnaire/questionnaire' });
      },
    });
  },

  onGoDiaryArchive: function () {
    wx.switchTab({ url: '/pages/archive/archive' });
  },

  onRetrySecondary: function () {
    if (this.data.retrySecondaryLabel === '重新填写问卷') {
      this.onRetryQuestions();
      return;
    }
    this.onRetryCapture();
  },

  onRetryCapture: function () {
    var message = this.data.error || '';
    if (message) {
      try { wx.setStorageSync(KEYS.FACE_ERROR, message); } catch (e) {}
    }
    var hasPhoto = '';
    try { hasPhoto = wx.getStorageSync(KEYS.FACE_IMAGE_PATH) || ''; } catch (e) {}
    if (!hasPhoto) {
      this.onRetryQuestions();
      return;
    }
    wx.navigateBack({
      fail: function () {
        wx.reLaunch({ url: '/pages/capture/capture' });
      },
    });
  },

  onExitRequest: function () {
    if (this._leaving) return;
    this._pendingTab = '';
    this.setData({ showLeaveConfirm: true });
  },

  onHeaderTabNav: function (e) {
    if (this._leaving) return;
    var tab = (e && e.detail && e.detail.tab) || 'profile';
    if (this.data.error) {
      if (tab === 'diary') wx.switchTab({ url: '/pages/archive/archive' });
      else if (tab === 'home') wx.reLaunch({ url: '/pages/index/index' });
      else wx.switchTab({ url: '/pages/profile/profile' });
      return;
    }
    this._pendingTab = tab === 'diary' ? 'diary' : 'profile';
    this.setData({ showLeaveConfirm: true });
  },

  onExitCancel: function () {
    this._pendingTab = '';
    this.setData({ showLeaveConfirm: false });
  },

  onExitConfirm: function () {
    if (this._leaving) return;
    this._leaving = true;
    var self = this;
    var tab = this._pendingTab;
    this._pendingTab = '';
    this.setData({ showLeaveConfirm: false, leaving: true });
    this._finished = true;
    this.abortActiveRequests();
    this.clearDeadlineTimer();
    this.stopTimers();
    this.stopMoodTimers();
    if (this._exitResetTimer) clearTimeout(this._exitResetTimer);
    this._exitResetTimer = setTimeout(function () {
      self._exitResetTimer = null;
      self._leaving = false;
      self.setData({ leaving: false });
    }, 8000);
    var fail = function () {
      self._leaving = false;
      if (self._exitResetTimer) {
        clearTimeout(self._exitResetTimer);
        self._exitResetTimer = null;
      }
      self.setData({ leaving: false });
      wx.showToast({ title: '页面跳转失败，请重试', icon: 'none' });
    };
    if (tab === 'diary') {
      wx.switchTab({ url: '/pages/archive/archive', fail: fail });
    } else if (tab === 'profile') {
      wx.switchTab({ url: '/pages/profile/profile', fail: fail });
    } else {
      wx.reLaunch({ url: '/pages/index/index', fail: fail });
    }
  },

  onShowFactions: function () {
    this._sheetDrag = null;
    this.setData({ showFactionsSheet: true, sheetDragY: 0, sheetDragging: false });
  },

  onCloseFactions: function () {
    this._sheetDrag = null;
    this.setData({
      showFactionsSheet: false,
      factionDetail: null,
      sheetDragY: 0,
      sheetDragging: false,
    });
  },

  onOpenFaction: function (e) {
    var key = e.currentTarget.dataset.key;
    var list = this.data.factions || [];
    var found = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].ipKey === key) { found = list[i]; break; }
    }
    if (!found) return;
    var frame = buildPortraitFrame(found.ipKey, 120, 160);
    var detail = Object.assign({}, found, {
      key: found.ipKey,
      portraitImageStyle: frame.imageStyle,
      portraitHaloStyle: frame.haloStyle,
    });
    this._sheetDrag = null;
    this.setData({ factionDetail: detail, sheetDragY: 0, sheetDragging: false });
  },

  onCloseFactionDetail: function () {
    this._sheetDrag = null;
    this.setData({ factionDetail: null, sheetDragY: 0, sheetDragging: false });
  },

  // 底部弹层下滑关闭（对齐 H5 ResponsiveDialog 手势）
  onSheetTouchStart: function (e) {
    var sheet = e.currentTarget.dataset.sheet;
    if (!sheet) return;
    var touch = e.touches && e.touches[0];
    if (!touch) return;
    var now = Date.now();
    this._sheetDrag = {
      sheet: sheet,
      startY: touch.clientY,
      lastY: touch.clientY,
      lastT: now,
      velocity: 0,
      dy: 0,
      active: false,
    };
    this._sheetDragMoveAt = 0;
  },

  onSheetTouchMove: function (e) {
    var drag = this._sheetDrag;
    if (!drag) return;
    var touch = e.touches && e.touches[0];
    if (!touch) return;
    var now = Date.now();
    var dt = Math.max(1, now - drag.lastT);
    var instant = (touch.clientY - drag.lastY) / dt;
    drag.velocity = drag.velocity * 0.55 + instant * 0.45;
    drag.lastY = touch.clientY;
    drag.lastT = now;
    var dy = touch.clientY - drag.startY;
    if (dy < 0) dy = 0;
    if (!drag.active && dy > 4) drag.active = true;
    drag.dy = dy;
    if (!drag.active) return;
    if (now - (this._sheetDragMoveAt || 0) < 16) return;
    this._sheetDragMoveAt = now;
    this.setData({ sheetDragY: Math.round(dy), sheetDragging: true });
  },

  onSheetTouchEnd: function () {
    var drag = this._sheetDrag;
    this._sheetDrag = null;
    if (!drag) return;
    var now = Date.now();
    this.setData({ sheetDragY: 0, sheetDragging: false });
    if (!drag.active) return;
    var velocity = drag.velocity * 1000;
    var recentMove = now - drag.lastT < 120;
    var shouldClose = drag.dy >= 100 || (recentMove && velocity > 600 && drag.dy > 4);
    if (!shouldClose) return;
    if (drag.sheet === 'factions') this.onCloseFactions();
    else if (drag.sheet === 'factionDetail') this.onCloseFactionDetail();
  },

  onSheetTouchCancel: function () {
    this._sheetDrag = null;
    if (!this.data.sheetDragging && !this.data.sheetDragY) return;
    this.setData({ sheetDragY: 0, sheetDragging: false });
  },

  noop: function () {},
});
