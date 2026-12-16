var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var uuid = require('../../utils/uuid.js').uuid;
var util = require('../../utils/util.js');
var auth = require('../../utils/auth.js');
var analytics = require('../../utils/analytics.js');
var definePage = require('../../utils/page.js').definePage;

var KEYS = config.STORAGE_KEYS;
var POLL_INTERVAL_MS = 3000;   // 与 H5 useAsyncAnalysis 一致：3s × 60 = 180s 总轮询
var POLL_MAX_ATTEMPTS = 60;
// 失败会话保留窗口：同一份答案 + 同一张照片在窗口内重试复用 sessionId，
// 服务端按 sessionId 复用 TestRecord 预占，不重复扣测肤次数/AI 调用
var PENDING_TTL_MS = 30 * 60 * 1000;

function pollDelay(err) {
  if (!err || err.statusCode !== 429) return POLL_INTERVAL_MS;
  var headers = err.headers || {};
  var reset = Number(headers['X-RateLimit-Reset'] || headers['x-ratelimit-reset']);
  if (reset > 0) {
    // 后端返回 epoch milliseconds；兼容历史秒级值
    var wait = (reset > 1e12 ? reset : reset * 1000) - Date.now();
    if (wait > 0) return Math.min(30000, Math.max(POLL_INTERVAL_MS, wait));
  }
  return 10000;
}

// 稳定序列化：答案对象 key 顺序不影响指纹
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

// 答案 + 肤质指纹：照片已被本地清理时，用它判断是否还能复用已完成的人脸结果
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
    stageText: '正在准备…',
    progress: 2,
    error: '',
    errorAction: 'retry',
    running: false,
  },

  onLoad: function () {
    this._pollTimer = null;
    this._progressTimer = null;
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
    if (!auth.isLoggedIn()) {
      wx.reLaunch({ url: '/pages/index/index' });
      return;
    }
    // 账号切换防御：属于其他账号的待恢复会话/照片先清理，避免跨账号复用
    try { auth.ensureFlowOwnerForCurrentUser(); } catch (e) {}
    this.run();
  },

  onUnload: function () {
    this._finished = true; // 页面已卸载：防止在途请求回调继续调度轮询
    this._running = false;
    this.stopTimers();
    if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
  },

  stopTimers: function () {
    if (this._pollTimer) { clearTimeout(this._pollTimer); this._pollTimer = null; }
    if (this._progressTimer) { clearInterval(this._progressTimer); this._progressTimer = null; }
  },

  ensureConsent: function () {
    var app = getApp();
    if (!app || !app.syncPrivacyConsent) return Promise.resolve(true);
    if (!app.hasPrivacyConsentForCurrentUser || !app.hasPrivacyConsentForCurrentUser()) {
      // 调用一次同步以重置 lastConsentError，避免复用上一次请求的旧错误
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

  // 模拟进度条：阶段跳变 + 缓慢填充（避免卡在 99%）
  startProgress: function () {
    var self = this;
    if (this._progressTimer) return;
    this._progressTimer = setInterval(function () {
      var p = self.data.progress;
      var target = self.data.progress < 55 ? 55 : 85;
      if (p < target) {
        self.setData({ progress: Math.min(target, p + (target - p > 20 ? 0.4 : 0.1)) });
      }
    }, 300);
  },

  // --------------------------------------------------------------------------
  // 失败会话暂存：退出页面/重试时复用同一个 sessionId 与服务端预占
  // --------------------------------------------------------------------------
  loadPending: function (fingerprint, baseFingerprint, hasPhoto) {
    this._needsNewSession = false;
    try {
      var pending = wx.getStorageSync(KEYS.PENDING_ANALYSIS);
      if (!pending || !pending.sessionId) return false;
      var flowId = analytics.getFlowSessionId();
      var exactMatch = pending.fingerprint === fingerprint;
      // 面部阶段完成后本地照片会被立即清理：照片缺失时允许仅按答案 + 肤质复用，
      // 避免 analyze 失败后的重试被“照片数据缺失”阻断，也避免重复调用人脸 AI。
      var faceOnlyMatch = !hasPhoto &&
        pending.faceReady === true &&
        !!baseFingerprint &&
        pending.baseFingerprint === baseFingerprint;
      if (!exactMatch && !faceOnlyMatch) {
        // 旧会话与当前答题/照片不一致；若 flow 也指向旧会话，必须换新的分析 session
        if (flowId && pending.sessionId === flowId) this._needsNewSession = true;
        return false;
      }
      if (Date.now() - (pending.createdAt || 0) > PENDING_TTL_MS) {
        wx.removeStorageSync(KEYS.PENDING_ANALYSIS);
        if (flowId && pending.sessionId === flowId) this._needsNewSession = true;
        return false;
      }
      var faceReady = pending.faceReady === true ||
        !!(pending.faceAnalysis && pending.faceAnalysis.status !== 'analyzing');
      if (!hasPhoto && !faceReady) {
        // 没有照片且面部阶段未完成，无法继续；交给 run() 统一提示重拍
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
      // 只持久化“面部阶段已完成”标记，不落完整面部分析健康数据；重试由服务端复用结果。
      // baseFingerprint 用于照片清理后（面部分析已完成）继续复用同一 session。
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
    if (err && (err.isConsent || errorCode === 'CONSENT_REQUIRED')) return 'reconsent';
    if (err && err.isFacePending) return 'retake';
    if (errorCode === 'FACE_REQUIRED' || errorCode === 'VALIDATION_FAILED') return 'retake';
    if (err && err.isAdvisoryDisabled) return 'home';
    if (err && (err.statusCode === 401 || err.statusCode === 403 || err.statusCode === 404 || err.statusCode === 429)) return 'home';
    if (errorCode === 'USER_DAILY_LIMIT' || errorCode === 'AI_BUDGET_EXCEEDED') return 'home';
    if (err && /照片|图片|扫脸|重拍/.test(err.message || '')) return 'retake';
    return 'retry';
  },

  run: function () {
    var self = this;
    if (self._running) return;
    self._running = true;
    self._finished = false;
    self._textAttempts = 0;
    self.stopTimers();
    self.setData({ error: '', errorAction: 'retry', stageText: '正在准备…', progress: 2, running: true });
    if (wx.enableAlertBeforeUnload) {
      wx.enableAlertBeforeUnload({
        message: '分析尚未完成，离开后可能需要重新分析，确定离开吗？',
      });
    }
    self.startProgress();

    var answers = wx.getStorageSync(KEYS.ANSWERS) || null;
    if (!answers || Object.keys(answers).length === 0) {
      self.fail('答题数据缺失，请重新填写问卷', 'home');
      return;
    }

    var skinState = wx.getStorageSync(KEYS.SKIN_STATE) || undefined;
    var faceImagePath = wx.getStorageSync(KEYS.FACE_IMAGE_PATH) || '';
    var fingerprint = buildFingerprint(answers, skinState, faceImagePath);
    var baseFingerprint = buildBaseFingerprint(answers, skinState);

    // 同一份答案 + 同一张照片 + 未过期：复用失败会话（服务端幂等，不重复扣次）。
    // 面部阶段已完成但本地照片已清理时，按答案 + 肤质复用（loadPending 内判断）。
    // 指纹不一致（改答案/重拍）必须走新会话，否则服务端会复用旧的面部结果/旧报告。
    var reused = self.loadPending(fingerprint, baseFingerprint, !!faceImagePath);
    if (!reused) {
      if (!faceImagePath) {
        // 没有照片且没有可复用的已完成面部结果：只能重拍
        self.fail('照片数据缺失，请返回重拍', 'retake');
        return;
      }
      if (self._needsNewSession) {
        // pending 已过期/已被旧流占用：生成全新分析 session，避免命中旧报告或旧面部结果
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
        // 面部阶段已完成：跳过视觉调用，服务端 analyze 会复用已持久化的面部结果
        self.setData({ stageText: '继续生成专属护肤报告…', progress: 65 });
        return self._faceAnalysis;
      }
      return self.readImageAsBase64(faceImagePath).then(function (imageData) {
        if (!imageData) return null;
        self.setData({ stageText: 'AI 正在分析面部照片…', progress: 25 });
        // POST /api/advisor/face-analyze
        // body 同 H5 useAsyncAnalysis：{ sessionId(uuid), images: [{data, angle}], skinState }
        // 响应为面部分析结果本体（skinType/dimensions/overallScore/...，非包装结构）
        // 服务端最长 90s（maxDuration=100），客户端超时给到 100s
        return request({
          base: 'advisory',
          url: '/api/advisor/face-analyze',
          method: 'POST',
          timeout: 100000,
          showError: false,
          data: {
            sessionId: sessionId,
            // 四角度仅用于拍摄引导；进入 AI 的只有正脸单图
            images: [{ data: imageData, angle: 'front' }],
            imageUsage: 'front_only',
            skinState: skinState,
          },
        }).then(function (faceAnalysis) {
          self.cleanupFaceImage();
          if (self._finished) return null;
          if (faceAnalysis && faceAnalysis.status === 'analyzing') {
            // 兼容服务端异步视觉任务：等 phase 进入 face_completed 后再补发 analyze
            self._faceAnalysis = null;
            self._faceReady = false;
            self.savePending();
            return self.pollStatus(sessionId, ['face_completed', 'completed']).then(function (status) {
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
        self.setData({ stageText: '正在生成专属护肤报告…', progress: 65 });
        var user = auth.getUser() || {};
        var nickname = String(user.name || '').trim();
        if (nickname.length > 20) nickname = nickname.slice(0, 20);
        return self.submitAnalyze(sessionId, answers, skinState, nickname);
      })
      .then(function (result) {
        if (self._finished) return;
        if (!result) throw new Error('未获取到分析结果，请重试一次');
        // 服务端缓存/异步结果可能缺 faceAnalysis，用本次视觉结果补齐（与 H5 一致）
        if (self._faceAnalysis && !result.faceAnalysis) result.faceAnalysis = self._faceAnalysis;
        result.sessionId = sessionId;
        // 只记录最近会话；完整报告不再写入本地，减少敏感数据留存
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
        // 分析完成：显式删除本地人脸临时文件并清理分析载荷
        self.deleteLocalFile(faceImagePath);
        try { wx.removeStorageSync(KEYS.FACE_IMAGE_PATH); } catch (e) {}
        try { wx.removeStorageSync(KEYS.FACE_IMAGE_SIDE_PATHS); } catch (e) {}
        try { wx.removeStorageSync(KEYS.ANSWERS); } catch (e) {}
        try { wx.removeStorageSync(KEYS.ANSWERS_SAVED_AT); } catch (e) {}
        try { wx.removeStorageSync(KEYS.SKIN_STATE); } catch (e) {}
        try { wx.removeStorageSync(KEYS.FLOW_OWNER); } catch (e) {}
        analytics.endFlow();
        self._faceAnalysis = null;
        self._faceReady = false;
        self._running = false;
        self._finished = true;
        self.stopTimers();
        self.setData({ progress: 100, stageText: '分析完成', running: false });
        if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
        analytics.track('analysis_complete', { source: 'ai' }, sessionId);
        // reLaunch 避免系统返回落回拍摄页
        wx.reLaunch({ url: '/pages/result/result?sessionId=' + sessionId });
      })
      .catch(function (err) {
        if (self._finished) return;
        var errorPayload = err && err.data && err.data.error ? err.data.error : null;
        var errorCode = errorPayload && errorPayload.code;
        if ((errorCode === 'FACE_REQUIRED' || (err && err.isFacePending)) && !self._faceRequiredRetried) {
          // 服务端面部结果缺失/进度被重置：清缓存，重新走一次视觉分析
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
          if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
          self.clearPending();
          self.deleteLocalFile(wx.getStorageSync(KEYS.FACE_IMAGE_PATH) || '');
          try { wx.removeStorageSync(KEYS.FACE_IMAGE_PATH); } catch (e) {}
          try { wx.removeStorageSync(KEYS.FACE_IMAGE_SIDE_PATHS); } catch (e) {}
          try { wx.removeStorageSync(KEYS.ANSWERS); } catch (e) {}
          try { wx.removeStorageSync(KEYS.ANSWERS_SAVED_AT); } catch (e) {}
          try { wx.removeStorageSync(KEYS.SKIN_STATE); } catch (e) {}
          try { wx.removeStorageSync(KEYS.FLOW_OWNER); } catch (e) {}
          analytics.endFlow();
          wx.reLaunch({ url: '/pages/result/result?sessionId=' + self._sessionId });
          return;
        }
        self.fail((err && err.message) || '分析失败，请重试', self.errorActionFor(err, errorCode));
      });
  },

  // 读本地照片为 base64 data URL；缺失、读取失败或二次压缩后仍超限时阻断并要求重拍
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

    return readBase64(filePath).then(function (base64) {
      if (!base64) throw new Error('照片读取失败，请返回重拍');
      // 服务端单张上限约 1.1MB base64（MAX_IMAGE_BASE64_CHARS=1500000）
      if (base64.length <= 1400000) return 'data:image/jpeg;base64,' + base64;

      return compressForRetry(filePath)
        .then(function (compressedPath) {
          if (!compressedPath) return '';
          return readBase64(compressedPath).then(function (value) {
            try { wx.getFileSystemManager().unlink({ filePath: compressedPath }); } catch (e) {}
            return value;
          });
        })
        .then(function (retryBase64) {
          if (!retryBase64 || retryBase64.length > 1400000) {
            throw new Error('照片过大，请返回重拍');
          }
          return 'data:image/jpeg;base64,' + retryBase64;
        });
    });
  },

  // 轮询 session/status，直到 completed 或进入指定 phase
  pollStatus: function (sessionId, untilPhases) {
    var self = this;
    var attempt = 0;
    var deadline = Date.now() + 180000;
    var targets = Array.isArray(untilPhases) ? untilPhases : [];

    return new Promise(function (resolve, reject) {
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
          timeout: 15000,
          showError: false,
        }).then(function (res) {
          if (res && res.status === 'completed') {
            resolve(res);
            return;
          }
          if (res && res.phase && targets.indexOf(res.phase) !== -1) {
            resolve(res);
            return;
          }
          if (res && (res.status === 'not_found' || res.status === 'forbidden')) {
            reject(new Error('会话不存在或无权访问'));
            return;
          }
          if (res && (res.status === 'pending' || res.phase === 'pending') &&
              targets.indexOf('face_completed') !== -1) {
            // 视觉 claim 被服务端释放/重置：继续等只会空转到 180s，交给外面重新跑 face-analyze
            var pendingErr = new Error('面部分析进度已重置，请重试');
            pendingErr.isFacePending = true;
            reject(pendingErr);
            return;
          }
          if (Date.now() > deadline || attempt >= POLL_MAX_ATTEMPTS) {
            reject(new Error('分析结果准备时间有点长，请重试一次'));
            return;
          }
          if (self._finished) {
            reject(new Error('分析已取消'));
            return;
          }
          self.setData({ progress: Math.min(90, 65 + attempt) });
          self._pollTimer = setTimeout(tick, POLL_INTERVAL_MS);
        }).catch(function (err) {
          if (self._finished) {
            reject(new Error('分析已取消'));
            return;
          }
          if (err && (err.statusCode === 404 || err.statusCode === 403)) {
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

  // 提交文本报告；按服务端 phase 决定轮询/补发 analyze
  submitAnalyze: function (sessionId, answers, skinState, nickname) {
    var self = this;
    if (self._finished) return Promise.reject(new Error('分析已取消'));
    self._textAttempts = (self._textAttempts || 0) + 1;

    return request({
      base: 'advisory',
      url: '/api/advisor/analyze',
      method: 'POST',
      timeout: 100000,
      showError: false,
      data: {
        answers: answers,
        sessionId: sessionId,
        nickname: nickname || undefined,
        privacyConsent: getApp().getPrivacyConsentPayload() || undefined,
        clientDate: util.clientDateStr(new Date()),
        skinState: skinState,
      },
    }).then(function (res) {
      if (!res || res.status !== 'analyzing') return res;
      var phase = res.phase;
      if (phase === 'face_analyzing') {
        return self.pollStatus(sessionId, ['face_completed', 'completed']).then(function (status) {
          if (status.status === 'completed') return status.rawResult;
          if (self._textAttempts >= 2) return self.pollResult(sessionId);
          return self.submitAnalyze(sessionId, answers, skinState, nickname);
        });
      }
      if (phase === 'face_completed') {
        if (self._textAttempts >= 2) return self.pollResult(sessionId);
        return self.submitAnalyze(sessionId, answers, skinState, nickname);
      }
      return self.pollResult(sessionId);
    });
  },

  fail: function (message, action) {
    this._running = false;
    this.stopTimers();
    if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
    this.setData({
      running: false,
      error: message,
      errorAction: action || 'retry',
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
});
