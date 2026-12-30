var config = require('../../config.js');
var auth = require('../../utils/auth.js');
var analytics = require('../../utils/analytics.js');
var definePage = require('../../utils/page.js').definePage;

function loadCalibration() {
  var calibration = { MIRROR_X: false, SWAP_XY: false, QUALITY_GATES: true };
  try {
    var saved = wx.getStorageSync('vk_calibration');
    if (saved && typeof saved === 'object') {
      if (typeof saved.MIRROR_X === 'boolean') calibration.MIRROR_X = saved.MIRROR_X;
      if (typeof saved.SWAP_XY === 'boolean') calibration.SWAP_XY = saved.SWAP_XY;
      if (typeof saved.QUALITY_GATES === 'boolean') calibration.QUALITY_GATES = saved.QUALITY_GATES;
    }
  } catch (e) {}
  return calibration;
}

var CALIBRATION = loadCalibration();

var POSE = {
  FRONT_MAX: 0.30,
  TURN_MIN: 0.10,
  CHIN_NOSE_MAX: 0.32,
  CHIN_PITCH_DELTA: 0.10,
  CHIN_FALLBACK: 0.22,
  STABLE_FRAMES_FRONT: 3,
  STABLE_FRAMES_SIDE: 2,
  FRAME_INTERVAL_MS: 150,
  MANUAL_BTN_DELAY_MS: 2500,
  NO_FACE_MANUAL_DELAY_MS: 1500,
  ELLIPSE_WIDTH_RATIO: 0.65,
  ELLIPSE_HEIGHT_RATIO: 0.70,
  FACE_MIN_ELLIPSE_RATIO: 0.20,
  FACE_MIN_ELLIPSE_RATIO_CHIN: 0.18,
  FACE_MAX_ELLIPSE_RATIO: 1.35,
  CENTER_TOLERANCE: 1.10,
  CORNER_TOLERANCE: 1.30,
  LARGE_FACE_RATIO: 0.85,
  MIN_LIGHT_LEVEL: 0.08,
  LIGHT_TOO_BRIGHT: 0.88,
  MIN_LIGHT_STD: 0.012,
  MIN_SHARPNESS_VARIANCE: 30,
  EYE_CLOSED_EAR: 0.04,
  EYE_CLOSED_STREAK: 3,
};

var VK_POINTS = {
  noseTip: 46,
  chin: 16,
  leftEyeIdx: [52, 53, 54, 55, 56, 57, 72, 73, 74],
  rightEyeIdx: [58, 59, 60, 61, 62, 63, 75, 76, 105],
};

var STEP_ORDER = ['front', 'right', 'left', 'chin'];
var STEP_CONFIG = {
  front: { label: '正面', instruction: '请正对镜头', success: '正脸拍摄完成' },
  right: { label: '右转', instruction: '请向右转头', success: '右转拍摄完成' },
  left: { label: '左转', instruction: '请向左转头', success: '左转拍摄完成' },
  chin: { label: '抬头', instruction: '请微微抬头', success: '抬头拍摄完成' },
};

var SKIN_STATE_TABS = [
  { value: 'bare', label: '素颜', icon: 'smile' },
  { value: 'sunscreen', label: '防晒', icon: 'sun' },
  { value: 'washed', label: '刚洗脸', icon: 'droplets' },
  { value: 'light_makeup', label: '淡妆', icon: 'brush' },
  { value: 'heavy_makeup', label: '浓妆', icon: 'palette' },
];

var SUCCESS_HOLD_MS = 450;
var SUCCESS_HOLD_FRONT_MS = 650;
var SUCCESS_HOLD_LAST_MS = 450;

function stableFramesFor(step) {
  return step === 'front' ? POSE.STABLE_FRAMES_FRONT : POSE.STABLE_FRAMES_SIDE;
}

function compareVersion(v1, v2) {
  var a = String(v1 || '0').split('.');
  var b = String(v2 || '0').split('.');
  for (var i = 0; i < 3; i++) {
    var x = parseInt(a[i] || '0', 10);
    var y = parseInt(b[i] || '0', 10);
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function getSDKVersion() {
  if (wx.getAppBaseInfo && wx.getAppBaseInfo().SDKVersion) return wx.getAppBaseInfo().SDKVersion;
  return wx.getSystemInfoSync().SDKVersion;
}

function clusterMean(points, idxList) {
  var sx = 0;
  var sy = 0;
  var n = 0;
  for (var k = 0; k < idxList.length; k++) {
    var p = points[idxList[k]];
    if (!p) continue;
    sx += p.x;
    sy += p.y;
    n += 1;
  }
  return n ? { x: sx / n, y: sy / n } : null;
}

function buildSkinTabs(skinState) {
  return SKIN_STATE_TABS.map(function (tab) {
    return {
      value: tab.value,
      label: tab.label,
      icon: tab.icon,
      selected: tab.value === skinState,
    };
  });
}

function isMakeupState(value) {
  return value === 'light_makeup' || value === 'heavy_makeup';
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    phase: 'intro',
    skinState: 'bare',
    skinStateTabs: buildSkinTabs('bare'),
    isMakeup: false,
    steps: [],
    stepIndex: 0,
    instruction: '',
    statusHint: '',
    mode: 'auto',
    showManualBtn: false,
    capturing: false,
    cameraReady: false,
    cameraMounted: true,
    cameraError: '',
    faceStatus: 'searching',
    stabilityProgress: 0,
    successLabel: '',
    showExitConfirm: false,
    exitTarget: 'home',
    exitConfirmLabel: '退出并返回首页',
    cameraPosition: 'front',
    previousFaceError: '',
  },

  onLoad: function () {
    this._vk = null;
    this._frameListener = null;
    this._cameraCtx = null;
    this._vkErrorCount = 0;
    this._lastFrameAt = 0;
    this._busyFrame = false;
    this._stableCount = 0;
    this._lastTilt = null;
    this._baselineTilt = null;
    this._photos = {};
    this._manualTimer = null;
    this._noFaceTimer = null;
    this._uiStatus = '';
    this._uiHint = '';
    this._capturing = false;
    this._captureLocked = false;
    this._multiFace = false;
    this._inited = false;
    this._unloaded = false;
    this._completed = false;
    this._stepTimer = null;
    this._lastFaceStatus = '';
    this._lastProgress = -1;
    this._faceSeen = false;
    this._stepStartedAt = 0;
    this._frameWidth = 0;
    this._frameHeight = 0;
    this._lightLevel = 'unknown';
    this._lightBrightness = 0;
    this._lightStd = 0;
    this._sharpness = 0;
    this._sharpnessReady = false;
    this._lastLightAt = 0;
    this._lastBlurAt = 0;
    this._lastMetrics = null;
    this._eyeClosedFrames = 0;

    analytics.track('face_scan_start');

    if (!auth.isLoggedIn()) {
      wx.showToast({ title: '请先登录', icon: 'none' });
      setTimeout(function () {
        wx.reLaunch({ url: '/pages/index/index' });
      }, 800);
      return;
    }
    if (!getApp().hasPrivacyConsentForCurrentUser || !getApp().hasPrivacyConsentForCurrentUser()) {
      wx.reLaunch({ url: '/pages/index/index' });
      return;
    }

    var savedSkinState = '';
    try { savedSkinState = wx.getStorageSync(config.STORAGE_KEYS.SKIN_STATE) || ''; } catch (e) {}
    var validSkin = SKIN_STATE_TABS.some(function (tab) { return tab.value === savedSkinState; });
    var skinState = validSkin ? savedSkinState : 'bare';
    var previousFaceError = '';
    try { previousFaceError = wx.getStorageSync(config.STORAGE_KEYS.FACE_ERROR) || ''; } catch (e) {}
    this.setData({
      skinState: skinState,
      skinStateTabs: buildSkinTabs(skinState),
      isMakeup: isMakeupState(skinState),
      previousFaceError: typeof previousFaceError === 'string' ? previousFaceError : '',
    });
  },

  onReady: function () {},

  onShow: function () {
    if (this._completed) {
      this.resetFlow();
      var faceError = '';
      try { faceError = wx.getStorageSync(config.STORAGE_KEYS.FACE_ERROR) || ''; } catch (e) {}
      this.setData({ previousFaceError: typeof faceError === 'string' ? faceError : '' });
    }
    if (this.data.phase === 'camera') {
      wx.setKeepScreenOn({ keepScreenOn: true, fail: function () {} });
    }
    if (this.data.phase === 'camera' && this._inited && this._vk && this.data.mode === 'auto' && this.data.cameraReady) {
      this.startFrameLoop();
    }
  },

  onHide: function () {
    this.stopFrameLoop();
    wx.setKeepScreenOn({ keepScreenOn: false, fail: function () {} });
  },

  onUnload: function () {
    this._unloaded = true;
    this.stopFrameLoop();
    wx.setKeepScreenOn({ keepScreenOn: false, fail: function () {} });
    if (this._noFaceTimer) {
      clearTimeout(this._noFaceTimer);
      this._noFaceTimer = null;
    }
    if (this._vk) {
      try {
        if (this._onAnchors) this._vk.off('updateAnchors', this._onAnchors);
        if (this._onRemoveAnchors) this._vk.off('removeAnchors', this._onRemoveAnchors);
      } catch (e) {}
      try { this._vk.stop(); } catch (e) {}
      try { this._vk.destroy && this._vk.destroy(); } catch (e) {}
      this._vk = null;
    }
    if (this._manualTimer) {
      clearTimeout(this._manualTimer);
      this._manualTimer = null;
    }
    if (this._stepTimer) {
      clearTimeout(this._stepTimer);
      this._stepTimer = null;
    }
    this.deleteTempPhotos();
  },

  resetFlow: function () {
    this._completed = false;
    this._capturing = false;
    this._captureLocked = false;
    this._stableCount = 0;
    this._multiFace = false;
    this._lastTilt = null;
    this._baselineTilt = null;
    this._lastFaceStatus = '';
    this._lastProgress = -1;
    if (this._manualTimer) {
      clearTimeout(this._manualTimer);
      this._manualTimer = null;
    }
    if (this._noFaceTimer) {
      clearTimeout(this._noFaceTimer);
      this._noFaceTimer = null;
    }
    if (this._stepTimer) {
      clearTimeout(this._stepTimer);
      this._stepTimer = null;
    }
    this.stopFrameLoop();
    this.deleteTempPhotos();
    this._photos = {};
    this._faceSeen = false;
    this._lightLevel = 'unknown';
    this._lightBrightness = 0;
    this._sharpness = 0;
    this._sharpnessReady = false;
    this._lastMetrics = null;
    this._eyeClosedFrames = 0;
    try { wx.removeStorageSync(config.STORAGE_KEYS.FACE_IMAGE_PATH); } catch (e) {}
    try { wx.removeStorageSync(config.STORAGE_KEYS.FACE_IMAGE_SIDE_PATHS); } catch (e) {}
    try { wx.removeStorageSync(config.STORAGE_KEYS.PENDING_ANALYSIS); } catch (e) {}
    analytics.startNewFlow();
    this.setData({
      phase: 'intro',
      capturing: false,
      cameraReady: false,
      cameraMounted: true,
      cameraError: '',
      steps: [],
      stepIndex: 0,
      instruction: '',
      statusHint: '',
      showManualBtn: false,
      faceStatus: 'searching',
      stabilityProgress: 0,
      successLabel: '',
    });
  },

  deleteTempPhotos: function (keys) {
    var photos = this._photos || {};
    var list = keys || Object.keys(photos);
    var fs = wx.getFileSystemManager && wx.getFileSystemManager();
    if (!fs) return;
    for (var i = 0; i < list.length; i++) {
      var path = photos[list[i]];
      if (!path) continue;
      try {
        fs.unlink({ filePath: path, fail: function () {} });
      } catch (e) {}
    }
    if (!keys) this._photos = {};
  },

  // --------------------------------------------------------------------------
  // 引导页（FaceScanIntro）
  // --------------------------------------------------------------------------

  onSkinStateTap: function (e) {
    var value = e.currentTarget.dataset.value;
    if (!value) return;
    try { wx.setStorageSync(config.STORAGE_KEYS.SKIN_STATE, value); } catch (err) {}
    this.setData({
      skinState: value,
      skinStateTabs: buildSkinTabs(value),
      isMakeup: isMakeupState(value),
    });
  },

  onIntroConfirm: function () {
    var self = this;
    if (self._enteringCamera) return;
    self._enteringCamera = true;
    self._lastFaceStatus = '';
    self._lastProgress = -1;
    self._uiStatus = '';
    self._uiHint = '';
    try { wx.removeStorageSync(config.STORAGE_KEYS.FACE_ERROR); } catch (err) {}
    wx.setKeepScreenOn({ keepScreenOn: true, fail: function () {} });
    self.setData({
      phase: 'camera',
      cameraReady: false,
      cameraMounted: true,
      cameraError: '',
      capturing: false,
      faceStatus: 'searching',
      stabilityProgress: 0,
      successLabel: '',
      previousFaceError: '',
      steps: STEP_ORDER.map(function (key, i) {
        return { key: key, label: STEP_CONFIG[key].label, done: i < 0, active: i === 0 };
      }),
      stepIndex: 0,
      instruction: STEP_CONFIG[STEP_ORDER[0]].instruction,
      statusHint: '',
      showManualBtn: false,
    }, function () {
      self._enteringCamera = false;
      self.startManualTimer();
    });
  },

  // --------------------------------------------------------------------------
  // 退出确认
  // --------------------------------------------------------------------------

  openExitConfirm: function (target) {
    var labelMap = {
      questions: '离开并返回问卷',
      home: '退出并返回首页',
      diary: '离开并前往护肤档案',
      profile: '离开并前往会员中心',
    };
    this.setData({
      exitTarget: target || 'home',
      exitConfirmLabel: labelMap[target] || labelMap.home,
      showExitConfirm: true,
    });
  },

  onBackTap: function () {
    if (this.data.phase === 'intro') {
      wx.navigateBack({
        fail: function () {
          wx.reLaunch({ url: '/pages/index/index' });
        },
      });
      return;
    }
    if (this._capturing || this._captureLocked || this._exitNavigating) return;
    this.openExitConfirm('questions');
  },

  onExitHome: function () {
    if (this._capturing || this._captureLocked || this._exitNavigating) return;
    this.openExitConfirm('home');
  },

  onHeaderTabNav: function (e) {
    if (this._capturing || this._captureLocked || this._exitNavigating) return;
    var tab = (e && e.detail && e.detail.tab) || 'profile';
    this.openExitConfirm(tab === 'diary' ? 'diary' : 'profile');
  },

  onExitCancel: function () {
    this.setData({ showExitConfirm: false });
  },

  onExitConfirm: function () {
    if (this._exitNavigating) return;
    this._exitNavigating = true;
    var self = this;
    this.stopFrameLoop();
    this.deleteTempPhotos();
    try { wx.removeStorageSync(config.STORAGE_KEYS.FACE_IMAGE_PATH); } catch (e) {}
    try { wx.removeStorageSync(config.STORAGE_KEYS.FACE_IMAGE_SIDE_PATHS); } catch (e) {}
    this.setData({ showExitConfirm: false });
    var target = this.data.exitTarget;
    var resetExit = function () {
      self._exitNavigating = false;
      wx.showToast({ title: '页面跳转失败，请重试', icon: 'none' });
    };
    if (target === 'questions') {
      wx.navigateBack({
        fail: function () {
          wx.reLaunch({ url: '/pages/questionnaire/questionnaire', fail: resetExit });
        },
      });
    } else if (target === 'diary') {
      wx.switchTab({ url: '/pages/archive/archive', fail: resetExit });
    } else if (target === 'profile') {
      wx.switchTab({ url: '/pages/profile/profile', fail: resetExit });
    } else {
      wx.reLaunch({ url: '/pages/index/index', fail: resetExit });
    }
  },

  // --------------------------------------------------------------------------
  // VisionKit 初始化与降级
  // --------------------------------------------------------------------------

  initVK: function () {
    var self = this;
    if (!wx.createVKSession || compareVersion(getSDKVersion(), '2.25.0') < 0) {
      self.downgrade('基础库版本过低，不支持人脸检测');
      return;
    }
    if (self._vk) {
      self._inited = true;
      self.startFrameLoop();
      return;
    }
    var session;
    try {
      session = wx.createVKSession(/** @type {any} */ ({ track: { face: { mode: 2 } } }));
    } catch (e) {
      self.downgrade('VisionKit 初始化失败');
      return;
    }
    if (!session) {
      self.downgrade('VisionKit 初始化失败');
      return;
    }
    try {
      session.start(function (err) {
        if (err) {
          try { session.stop(); } catch (e) {}
          try { session.destroy && session.destroy(); } catch (e) {}
          self.downgrade('人脸检测启动失败');
          return;
        }
        if (self._unloaded) {
          try { session.stop(); } catch (e) {}
          try { session.destroy && session.destroy(); } catch (e) {}
          return;
        }
        self._vk = session;
        self._inited = true;
        self._onAnchors = self.onVkAnchors.bind(self);
        self._onRemoveAnchors = self.onVkRemoveAnchors.bind(self);
        session.on('updateAnchors', self._onAnchors);
        session.on('removeAnchors', self._onRemoveAnchors);
        self.startFrameLoop();
      });
    } catch (e) {
      self.downgrade('人脸检测启动失败');
    }
  },

  downgrade: function (reason) {
    console.warn('[capture] 降级为手动模式', reason);
    this._multiFace = false;
    this.clearStepTimers();
    this.stopFrameLoop();
    if (this._vk) {
      try { this._vk.stop(); } catch (e) {}
      this._vk = null;
      this._inited = false;
    }
    this.setData({ mode: 'manual', showManualBtn: true, statusHint: '', faceStatus: 'searching', stabilityProgress: 0 });
  },

  // --------------------------------------------------------------------------
  // 帧循环
  // --------------------------------------------------------------------------

  startFrameLoop: function () {
    var self = this;
    if (self._unloaded || self._frameListener || !self._cameraCtx) return;
    self._frameListener = self._cameraCtx.onCameraFrame(function (frame) {
      if (self._unloaded) return;
      var now = Date.now();
      if (now - self._lastFrameAt < POSE.FRAME_INTERVAL_MS) return;
      self._lastFrameAt = now;
      self.processFrame(frame);
    });
    if (!self._frameListener) {
      self.downgrade('相机帧监听不可用');
      return;
    }
    self._frameListener.start({
      fail: function () {
        self._frameListener = null;
        self.downgrade('相机帧监听启动失败');
      },
    });
  },

  stopFrameLoop: function () {
    if (this._frameListener) {
      try { this._frameListener.stop(); } catch (e) {}
      this._frameListener = null;
    }
  },

  processFrame: function (frame) {
    if (this._busyFrame || this._capturing || this._captureLocked || !this._vk) return;
    if (!frame || !frame.data || !frame.width || !frame.height) return;
    this.runFrameQuality(frame);
    this._busyFrame = true;
    try {
      this._vk.detectFace({
        frameBuffer: frame.data,
        width: frame.width,
        height: frame.height,
        scoreThreshold: 0.5,
        sourceType: 0,
      });
      this._vkErrorCount = 0;
    } catch (e) {
      this._vkErrorCount += 1;
      console.warn('[capture] detectFace error:', e);
      if (this._vkErrorCount >= 3) this.downgrade('人脸检测异常');
    }
    this._busyFrame = false;
  },

  runFrameQuality: function (frame) {
    if (!frame || !frame.data || !frame.width || !frame.height) return;
    this._frameWidth = frame.width;
    this._frameHeight = frame.height;
    var now = Date.now();
    if (now - this._lastLightAt >= 300) {
      this._lastLightAt = now;
      this.sampleBrightness(frame);
    }
    if (now - this._lastBlurAt >= 500) {
      this._lastBlurAt = now;
      this.sampleSharpness(frame);
    }
  },

  getFrameLumaReader: function (frame) {
    var bytes;
    try {
      bytes = frame.data instanceof Uint8Array ? frame.data : new Uint8Array(frame.data);
    } catch (e) {
      return null;
    }
    var w = frame.width;
    var h = frame.height;
    var pixels = w * h;
    var mode = '';
    if (bytes.length >= pixels * 4) mode = 'rgba';
    else if (bytes.length >= pixels * 3) mode = 'rgb';
    else if (bytes.length >= pixels) mode = 'y';
    if (!mode) return null;
    return function (x, y) {
      if (x < 0) x = 0; else if (x >= w) x = w - 1;
      if (y < 0) y = 0; else if (y >= h) y = h - 1;
      var idx;
      if (mode === 'rgba') {
        idx = (y * w + x) * 4;
        return (bytes[idx] * 0.299 + bytes[idx + 1] * 0.587 + bytes[idx + 2] * 0.114) / 255;
      }
      if (mode === 'rgb') {
        idx = (y * w + x) * 3;
        return (bytes[idx] * 0.299 + bytes[idx + 1] * 0.587 + bytes[idx + 2] * 0.114) / 255;
      }
      return bytes[y * w + x] / 255;
    };
  },

  sampleBrightness: function (frame) {
    var luma = this.getFrameLumaReader(frame);
    if (!luma) return;
    var w = frame.width;
    var h = frame.height;
    var sx = Math.max(1, Math.floor(w / 50));
    var sy = Math.max(1, Math.floor(h / 38));
    var startX = Math.floor(w * 0.2);
    var startY = Math.floor(h * 0.15);
    var endX = Math.floor(w * 0.8);
    var endY = Math.floor(h * 0.85);
    var sum = 0;
    var sumSq = 0;
    var count = 0;
    for (var y = startY; y < endY; y += sy) {
      for (var x = startX; x < endX; x += sx) {
        var value = luma(x, y);
        sum += value;
        sumSq += value * value;
        count += 1;
      }
    }
    if (!count) return;
    var mean = sum / count;
    var variance = Math.max(0, sumSq / count - mean * mean);
    var std = Math.sqrt(variance);
    this._lightBrightness = mean;
    this._lightStd = std;
    if (mean < POSE.MIN_LIGHT_LEVEL) this._lightLevel = 'too_dark';
    else if (mean > POSE.LIGHT_TOO_BRIGHT) this._lightLevel = 'too_bright';
    else if (std < POSE.MIN_LIGHT_STD) this._lightLevel = 'uneven';
    else if (mean < 0.14) this._lightLevel = 'low';
    else this._lightLevel = 'good';
  },

  sampleSharpness: function (frame) {
    var luma = this.getFrameLumaReader(frame);
    if (!luma) return;
    var w = frame.width;
    var h = frame.height;
    var size = 64;
    var x0 = Math.floor(w * 0.2);
    var y0 = Math.floor(h * 0.15);
    var cw = Math.max(1, Math.floor(w * 0.6));
    var ch = Math.max(1, Math.floor(h * 0.7));
    var gray = new Float32Array(size * size);
    for (var j = 0; j < size; j++) {
      var y = y0 + Math.floor((j * ch) / size);
      for (var i = 0; i < size; i++) {
        var x = x0 + Math.floor((i * cw) / size);
        gray[j * size + i] = luma(x, y);
      }
    }
    var sum = 0;
    var sumSq = 0;
    var count = 0;
    for (var jj = 1; jj < size - 1; jj++) {
      for (var ii = 1; ii < size - 1; ii++) {
        var idx = jj * size + ii;
        var lap = 4 * gray[idx] - gray[idx - 1] - gray[idx + 1] - gray[idx - size] - gray[idx + size];
        sum += lap;
        sumSq += lap * lap;
        count += 1;
      }
    }
    if (!count) return;
    var mean = sum / count;
    var variance = Math.max(0, sumSq / count - mean * mean);
    this._sharpness = variance * 255 * 255;
    this._sharpnessReady = true;
  },

  onVkAnchors: function (anchors) {
    if (this._capturing || this._captureLocked || !this._inited) return;
    var list = Array.isArray(anchors) ? anchors : [anchors];
    var faces = [];
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      var pts = a && (a.points || a.landmarks);
      if (pts && pts.length >= 106) faces.push({ points: pts });
    }
    if (!faces.length) return;
    this.handleFaces(faces);
  },

  onVkRemoveAnchors: function () {
    if (this._captureLocked) return;
    this._faceSeen = false;
    this._stableCount = Math.max(0, this._stableCount - 1);
    this._multiFace = false;
    this.updateStatusHint('searching');
    this.syncFaceState('searching', 0);
  },

  syncFaceState: function (status, progress) {
    var rounded = Math.max(0, Math.min(100, Math.round(progress || 0)));
    if (status === this._lastFaceStatus && rounded === this._lastProgress) return;
    this._lastFaceStatus = status;
    this._lastProgress = rounded;
    this.setData({ faceStatus: status, stabilityProgress: rounded });
  },

  handleFaces: function (faces) {
    var step = STEP_ORDER[this.data.stepIndex];
    if (!faces.length) {
      this._faceSeen = false;
      this._stableCount = Math.max(0, this._stableCount - 1);
      this._multiFace = false;
      this._eyeClosedFrames = 0;
      this.updateStatusHint('searching');
      this.syncFaceState('searching', 0);
      return;
    }
    this._faceSeen = true;
    this._multiFace = false;

    var metrics = this.computeMetrics(faces[0]);
    if (!metrics) {
      this._stableCount = Math.max(0, this._stableCount - 1);
      this._eyeClosedFrames = 0;
      this.updateStatusHint('searching');
      this.syncFaceState('searching', 0);
      return;
    }
    this._lastTilt = metrics.tilt;
    this._lastMetrics = metrics;

    var qualityEnabled = CALIBRATION.QUALITY_GATES !== false;
    var frontGate = qualityEnabled && this.data.mode === 'auto' && step === 'front';
    if (frontGate && metrics.eyeOpen < POSE.EYE_CLOSED_EAR) {
      this._eyeClosedFrames += 1;
    } else {
      this._eyeClosedFrames = 0;
    }
    var eyeClosed = frontGate && this._eyeClosedFrames >= POSE.EYE_CLOSED_STREAK;
    var hintOverride = '';
    if (frontGate) {
      if (this._lightLevel === 'too_dark') hintOverride = '光线太暗，请移至明亮处';
      else if (this._lightLevel === 'too_bright') hintOverride = '光线过亮，请避开直射光';
      else if (this._lightLevel === 'uneven') hintOverride = '光线不均，请正对光源';
      if (!hintOverride && this._sharpnessReady && this._sharpness < POSE.MIN_SHARPNESS_VARIANCE) {
        hintOverride = '画面模糊，请保持手机稳定';
      }
      if (!hintOverride && eyeClosed) {
        hintOverride = '请睁开眼睛';
      }
    }
    var framing = qualityEnabled ? this.framingCheck(step, metrics) : { ok: true, reason: '' };
    if (!hintOverride && qualityEnabled && !framing.ok) {
      if (framing.reason === 'too_far') hintOverride = '距离太远，请靠近一些';
      else if (framing.reason === 'too_close') hintOverride = '距离太近，请离远一点';
      else hintOverride = '请将面部移入椭圆框内';
    }

    var lightBlocked = frontGate && (
      (this._lightLevel === 'too_dark') ||
      (this._lightLevel === 'too_bright') ||
      (this._lightLevel === 'uneven') ||
      (this._lightBrightness > 0 && this._lightBrightness < POSE.MIN_LIGHT_LEVEL)
    );
    var blurBlocked = frontGate &&
      this._sharpnessReady && this._sharpness < POSE.MIN_SHARPNESS_VARIANCE;
    var eyeBlocked = eyeClosed;
    var framingBlocked = qualityEnabled && this.data.mode === 'auto' && !framing.ok;
    var pose = this.poseOk(step, metrics);

    if (pose && !lightBlocked && !blurBlocked && !eyeBlocked && !framingBlocked) {
      this._stableCount += 1;
      var required = stableFramesFor(step);
      this.updateStatusHint('holding', hintOverride);
      this.syncFaceState('holding', (this._stableCount / required) * 100);
      if (this._stableCount >= required) {
        this.doCapture();
      }
    } else {
      this._stableCount = Math.max(0, this._stableCount - 1);
      this.updateStatusHint('adjusting', hintOverride);
      this.syncFaceState('adjusting', 0);
    }
  },

  clusterSpanY: function (points, idxList) {
    var minY = Infinity;
    var maxY = -Infinity;
    for (var k = 0; k < idxList.length; k++) {
      var p = points[idxList[k]];
      if (!p) continue;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (minY === Infinity) return 0;
    return maxY - minY;
  },

  computeMetrics: function (face) {
    var raw = face && face.points;
    if (!raw || raw.length < 106) return null;

    var points = raw;
    if (CALIBRATION.SWAP_XY) {
      points = raw.map(function (p) { return { x: p.y, y: p.x }; });
    }

    var nose = points[VK_POINTS.noseTip];
    var chin = points[VK_POINTS.chin];
    var eyeL = clusterMean(points, VK_POINTS.leftEyeIdx);
    var eyeR = clusterMean(points, VK_POINTS.rightEyeIdx);
    if (!nose || !chin || !eyeL || !eyeR) return null;

    var eyesCenterX = (eyeL.x + eyeR.x) / 2;
    var eyesCenterY = (eyeL.y + eyeR.y) / 2;
    var eyeDistance = Math.abs(eyeR.x - eyeL.x);
    if (eyeDistance <= 0) return null;

    var minX = Infinity;
    var maxX = -Infinity;
    var minY = Infinity;
    var maxY = -Infinity;
    for (var i = 0; i < points.length; i++) {
      var p = points[i];
      if (!p) continue;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (minX === Infinity) return null;
    var faceWidth = maxX - minX;
    var faceHeight = maxY - minY;
    if (faceWidth <= 0 || faceHeight <= 0) return null;

    var offset = (nose.x - eyesCenterX) / faceWidth;
    if (CALIBRATION.MIRROR_X) offset = -offset;

    var eyesToChinY = chin.y - eyesCenterY;
    var tilt = eyesToChinY !== 0 ? (nose.y - eyesCenterY) / eyesToChinY : 0.5;

    var eyeSpan = Math.max(
      this.clusterSpanY(points, VK_POINTS.leftEyeIdx),
      this.clusterSpanY(points, VK_POINTS.rightEyeIdx)
    );
    var eyeOpen = eyeSpan / eyeDistance;

    return {
      offset: offset,
      tilt: tilt,
      eyeOpen: eyeOpen,
      minX: minX,
      maxX: maxX,
      minY: minY,
      maxY: maxY,
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      faceWidth: faceWidth,
      faceHeight: faceHeight,
    };
  },

  poseOk: function (step, m) {
    var a = Math.abs(m.offset);
    if (step === 'front') return a < POSE.FRONT_MAX;
    if (step === 'right') return m.offset > POSE.TURN_MIN;
    if (step === 'left') return m.offset < -POSE.TURN_MIN;
    if (step === 'chin') {
      var threshold = this._baselineTilt !== null
        ? this._baselineTilt - POSE.CHIN_PITCH_DELTA
        : POSE.CHIN_FALLBACK;
      return m.tilt < threshold && a < POSE.CHIN_NOSE_MAX;
    }
    return false;
  },

  framingCheck: function (step, m) {
    var fw = this._frameWidth;
    var fh = this._frameHeight;
    if (!fw || !fh) return { ok: true, reason: '' };
    var normalized = m.maxX <= 1.5 && m.maxY <= 1.5;
    var unitW = normalized ? 1 : fw;
    var unitH = normalized ? 1 : fh;
    var faceRatio = m.faceHeight / (unitH * POSE.ELLIPSE_HEIGHT_RATIO);
    var minRatio = step === 'chin' ? POSE.FACE_MIN_ELLIPSE_RATIO_CHIN : POSE.FACE_MIN_ELLIPSE_RATIO;
    if (faceRatio < minRatio) return { ok: false, reason: 'too_far' };
    if (faceRatio > POSE.FACE_MAX_ELLIPSE_RATIO) return { ok: false, reason: 'too_close' };
    var rx = POSE.ELLIPSE_WIDTH_RATIO / 2;
    var ry = POSE.ELLIPSE_HEIGHT_RATIO / 2;
    var cxRatio = m.cx / unitW;
    var cyRatio = m.cy / unitH;
    var nx = (cxRatio - 0.5) / rx;
    var ny = (cyRatio - 0.5) / ry;
    var centerValue = Math.sqrt(nx * nx + ny * ny);
    var corners = [
      [m.minX / unitW, m.minY / unitH],
      [m.maxX / unitW, m.minY / unitH],
      [m.minX / unitW, m.maxY / unitH],
      [m.maxX / unitW, m.maxY / unitH],
    ];
    var inside = 0;
    for (var i = 0; i < corners.length; i++) {
      var cx = (corners[i][0] - 0.5) / rx;
      var cy = (corners[i][1] - 0.5) / ry;
      if (Math.sqrt(cx * cx + cy * cy) <= POSE.CORNER_TOLERANCE) inside += 1;
    }
    var ok = centerValue <= POSE.CENTER_TOLERANCE &&
      (inside >= 1 || faceRatio >= POSE.LARGE_FACE_RATIO);
    return { ok: ok, reason: ok ? '' : 'move_in' };
  },

  updateStatusHint: function (status, overrideHint) {
    var hint = '';
    if (overrideHint) hint = overrideHint;
    else if (status === 'searching') hint = '未检测到人脸，请将面部放入椭圆框内';
    else if (status === 'multiple') hint = '画面中只能有一个人，请让其他人离开';
    else if (status === 'holding') hint = '保持当前姿势…';
    if (status === this._uiStatus && hint === this._uiHint) return;
    this._uiStatus = status;
    this._uiHint = hint;
    this.setData({ statusHint: hint });
  },

  // --------------------------------------------------------------------------
  // 状态机：步骤流转
  // --------------------------------------------------------------------------

  applyStep: function (index) {
    var order = STEP_ORDER;
    var steps = order.map(function (key, i) {
      return { key: key, label: STEP_CONFIG[key].label, done: i < index, active: i === index };
    });
    this._stableCount = 0;
    this._multiFace = false;
    this._eyeClosedFrames = 0;
    this._uiStatus = '';
    this._uiHint = '';
    this._lastFaceStatus = '';
    this._lastProgress = -1;
    this._lightLevel = 'unknown';
    this._lightBrightness = 0;
    this._sharpnessReady = false;
    this._sharpness = 0;
    this.setData({
      steps: steps,
      stepIndex: index,
      instruction: STEP_CONFIG[order[index]].instruction,
      statusHint: '',
      showManualBtn: this.data.mode === 'manual',
      faceStatus: 'searching',
      stabilityProgress: 0,
      successLabel: '',
    });
    this.startManualTimer();
  },

  clearStepTimers: function () {
    if (this._manualTimer) {
      clearTimeout(this._manualTimer);
      this._manualTimer = null;
    }
    if (this._noFaceTimer) {
      clearTimeout(this._noFaceTimer);
      this._noFaceTimer = null;
    }
  },

  startManualTimer: function () {
    var self = this;
    if (self._manualTimer) clearTimeout(self._manualTimer);
    if (self._noFaceTimer) clearTimeout(self._noFaceTimer);
    self._faceSeen = false;
    self._stepStartedAt = Date.now();
    self._manualTimer = setTimeout(function () {
      self._manualTimer = null;
      self.setData({ showManualBtn: true });
    }, POSE.MANUAL_BTN_DELAY_MS);
    self._noFaceTimer = setTimeout(function () {
      self._noFaceTimer = null;
      if (!self._faceSeen && self.data.mode === 'auto' &&
          !self.data.showManualBtn && !self.data.successLabel) {
        self.setData({ showManualBtn: true });
      }
    }, POSE.NO_FACE_MANUAL_DELAY_MS);
  },

  // --------------------------------------------------------------------------
  // 拍摄（自动/手动共用）
  // --------------------------------------------------------------------------

  onShutter: function () {
    this.doCapture();
  },

  doCapture: function () {
    var self = this;
    if (!self.data.cameraReady || self.data.cameraError) {
      wx.showToast({ title: '相机不可用，请检查摄像头权限', icon: 'none' });
      return;
    }
    if (self._capturing || self._captureLocked || !self._cameraCtx) return;
    var step = STEP_ORDER[self.data.stepIndex];
    self._capturing = true;
    self.setData({ capturing: true });

    self._cameraCtx.takePhoto({
      quality: step === 'front' ? 'high' : 'normal',
      success: function (res) {
        if (self._unloaded) {
          try {
            wx.getFileSystemManager().unlink({ filePath: res.tempImagePath, fail: function () {} });
          } catch (e) {}
          return;
        }
        if (step !== 'front') {
          self.onStepPhoto(res.tempImagePath);
          return;
        }
        self.compressPhoto(res.tempImagePath, function (path) {
          if (path && path !== res.tempImagePath) {
            try {
              wx.getFileSystemManager().unlink({ filePath: res.tempImagePath, fail: function () {} });
            } catch (e) {}
          }
          if (self._unloaded) {
            try {
              wx.getFileSystemManager().unlink({ filePath: path, fail: function () {} });
            } catch (e) {}
            return;
          }
          self.onStepPhoto(path);
        });
      },
      fail: function () {
        if (self._unloaded) return;
        self._capturing = false;
        self.setData({ capturing: false });
        wx.showToast({ title: '拍摄失败，请重试', icon: 'none' });
      },
    });
  },

  compressPhoto: function (tempImagePath, cb) {
    wx.compressImage({
      src: tempImagePath,
      quality: 60,
      compressedWidth: 1080,
      success: function (res) { cb(res.tempFilePath); },
      fail: function () { cb(tempImagePath); },
    });
  },

  onStepPhoto: function (path) {
    if (this._unloaded) {
      try {
        wx.getFileSystemManager().unlink({ filePath: path, fail: function () {} });
      } catch (e) {}
      return;
    }
    var self = this;
    var stepIndex = this.data.stepIndex;
    var step = STEP_ORDER[stepIndex];
    this._photos[step] = path;
    this._capturing = false;
    this._captureLocked = true;
    this._stableCount = 0;
    if (step === 'front' && this._lastTilt !== null) {
      this._baselineTilt = this._lastTilt;
    }
    this.clearStepTimers();

    wx.vibrateShort({ type: 'light', fail: function () {} });
    analytics.track('face_scan_step', { step: step, mode: this.data.mode });

    var steps = this.data.steps.map(function (item, i) {
      return { key: item.key, label: item.label, done: i <= stepIndex, active: false };
    });
    this.setData({
      capturing: false,
      steps: steps,
      faceStatus: 'success',
      stabilityProgress: 100,
      successLabel: STEP_CONFIG[step].success,
      statusHint: '',
    });

    var next = stepIndex + 1;
    var isLast = next >= STEP_ORDER.length;
    this._stepTimer = setTimeout(function () {
      self._stepTimer = null;
      self._captureLocked = false;
      if (self._unloaded) return;
      if (!isLast) {
        self.applyStep(next);
      } else {
        self.finish();
      }
    }, isLast ? SUCCESS_HOLD_LAST_MS : (step === 'front' ? SUCCESS_HOLD_FRONT_MS : SUCCESS_HOLD_MS));
  },

  finish: function () {
    var photos = this._photos;
    for (var i = 0; i < STEP_ORDER.length; i++) {
      if (!photos[STEP_ORDER[i]]) {
        this._captureLocked = false;
        this.setData({ capturing: false });
        wx.showToast({ title: '拍摄数据不完整，请重新拍摄', icon: 'none' });
        this.applyStep(i);
        return;
      }
    }
    this._completed = true;
    this.stopFrameLoop();
    this.clearStepTimers();
    this.deleteTempPhotos(['right', 'left', 'chin']);
    try {
      wx.setStorageSync(config.STORAGE_KEYS.FACE_IMAGE_PATH, photos.front);
      wx.setStorageSync(config.STORAGE_KEYS.SKIN_STATE, this.data.skinState);
    } catch (e) {
      this._completed = false;
      this._captureLocked = false;
      this.setData({ capturing: false, successLabel: '' });
      this.applyStep(this.data.stepIndex);
      this.startFrameLoop();
      wx.showToast({ title: '照片保存失败，请重试', icon: 'none' });
      return;
    }
    var self = this;
    analytics.track('face_scan_complete');
    wx.navigateTo({
      url: '/pages/analyzing/analyzing',
      fail: function () {
        self._completed = false;
        self._captureLocked = false;
        self.setData({ capturing: false, successLabel: '' });
        self.applyStep(self.data.stepIndex);
        self.startFrameLoop();
        wx.showToast({ title: '打开分析页失败，请重试', icon: 'none' });
      },
    });
  },

  // --------------------------------------------------------------------------
  // 相机与 UI 事件
  // --------------------------------------------------------------------------

  onInitDone: function () {
    if (this._unloaded) return;
    var self = this;
    self.setData({ cameraReady: true, cameraError: '' });
    self._cameraCtx = wx.createCameraContext();
    if (!self._inited || !self._vk) {
      self.initVK();
    } else if (self.data.mode === 'auto') {
      self.startFrameLoop();
    }
  },

  onFlipCamera: function () {
    var self = this;
    if (this._capturing || this._captureLocked) return;
    this.stopFrameLoop();
    var next = this.data.cameraPosition === 'front' ? 'back' : 'front';
    this.setData({ cameraMounted: false, cameraReady: false, cameraError: '', cameraPosition: next }, function () {
      setTimeout(function () {
        if (self._unloaded) return;
        self.setData({ cameraMounted: true });
      }, 120);
    });
  },

  onRetryCamera: function () {
    var self = this;
    this.stopFrameLoop();
    this.setData({ cameraMounted: false, cameraReady: false, cameraError: '' }, function () {
      setTimeout(function () {
        if (self._unloaded) return;
        self.setData({ cameraMounted: true });
      }, 120);
    });
  },

  onCameraError: function (e) {
    if (this._unloaded) return;
    var self = this;
    var detail = (e && e.detail) || {};
    var errMsg = detail.errMsg || '';
    self.setData({ cameraReady: false });
    if (errMsg.indexOf('auth') > -1 || errMsg.indexOf('authorize') > -1) {
      self.setData({ cameraError: '未获得摄像头权限' });
      wx.showModal({
        title: '需要摄像头权限',
        content: '请开启摄像头权限后拍摄面部照片进行肤质分析',
        confirmText: '去开启',
        success: function (res) {
          if (!res.confirm) return;
          wx.openSetting({
            success: function (settings) {
              if (!settings.authSetting || !settings.authSetting['scope.camera']) return;
              self.setData({ cameraError: '' });
              self.onRetryCamera();
            },
          });
        },
      });
    } else {
      self.setData({ cameraError: '相机启动失败，请重试' });
    }
  },
});
