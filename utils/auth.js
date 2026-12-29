// 登录态管理：微信小程序一键登录 / token 刷新 / 登出
// 对接官网已实现接口：
//   登录 POST {OFFICIAL}/api/auth/wechat/miniprogram-login  body {code}
//   刷新 POST {OFFICIAL}/api/oauth/token  body {grant_type, refresh_token, client_id}
var config = require('../config.js');
var rawRequest = require('./request.js').rawRequest;

var KEYS = config.STORAGE_KEYS;
var sessionEpoch = 0;
var loggedOutAt = 0;

// 鉴权接口超时：线上后端偶发慢响应（数秒到数十秒），30s 容易误判超时
var AUTH_TIMEOUT_MS = 40000;
// 登录瞬时故障（网络错误/超时/5xx）自动重试一次；每次重试重新 wx.login 取新 code
var LOGIN_MAX_ATTEMPTS = 2;
var LOGIN_RETRY_DELAY_MS = 600;

function rawErrorMessage(body) {
  if (!body) return '';
  var msg = (body.error && body.error.message) || body.error || body.message || '';
  return typeof msg === 'string' ? msg : '';
}

// 统一构造鉴权错误：5xx 统一转为可读的暂时不可用提示，4xx 保留服务端业务文案
function createAuthError(res, fallback, transientFallback) {
  var statusCode = res && typeof res.statusCode === 'number' ? res.statusCode : 0;
  var body = (res && res.data) || {};
  var rawMessage = rawErrorMessage(body);
  var message = statusCode >= 500
    ? (transientFallback || '服务暂时不可用，请稍后重试')
    : (rawMessage || fallback);
  var error = /** @type {any} */ (new Error(message));
  error.statusCode = statusCode;
  error.data = body;
  if (rawMessage) error.rawMessage = rawMessage;
  if (body.error && typeof body.error.code === 'string') error.code = body.error.code;
  return error;
}

function isTransientAuthError(error) {
  if (!error) return false;
  if (error.isNetworkError) return true;
  return typeof error.statusCode === 'number' && error.statusCode >= 500;
}

// 一次性 bindToken 失效类错误：服务端返回对应业务码；清掉本地缓存后可重新走微信静默授权
var BIND_TOKEN_ERROR_CODES = {
  BIND_AUTH_REQUIRED: true,
  BIND_TOKEN_USED: true,
  BIND_TOKEN_EXPIRED: true,
  INVALID_BIND_TOKEN: true,
};

function isBindTokenError(error) {
  if (!error) return false;
  if (error.code && BIND_TOKEN_ERROR_CODES[error.code]) return true;
  var msg = String(error.message || '');
  return msg.indexOf('微信授权') !== -1 && msg.indexOf('重新') !== -1;
}

function clearBindToken() {
  wx.removeStorageSync('mp_bind_token');
  wx.removeStorageSync('mp_bind_token_at');
}

function delay(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function wxLogin() {
  return new Promise(function (resolve, reject) {
    wx.login({
      success: function (res) {
        if (res.code) resolve(res.code);
        else reject(new Error('微信登录失败，请重试'));
      },
      fail: function () { reject(new Error('微信登录失败，请重试')); },
    });
  });
}

// 保存登录会话（响应 data 字段：accessToken / refreshToken / expiresIn / user / needBinding / bindToken）
function saveSession(data, options) {
  if (!options || options.bumpEpoch !== false) {
    sessionEpoch += 1;
  }
  loggedOutAt = 0;
  wx.setStorageSync(KEYS.ACCESS_TOKEN, data.accessToken || '');
  if (data.refreshToken) wx.setStorageSync(KEYS.REFRESH_TOKEN, data.refreshToken);
  var expiresIn = Number(data.expiresIn) || 7200;
  // 提前 5 分钟视为过期，给刷新留出余量
  wx.setStorageSync(KEYS.TOKEN_EXPIRES_AT, Date.now() + (expiresIn - 300) * 1000);
  if (data.user) {
    // 官网返回 nickname/avatar，小程序端统一为 name/avatarUrl（各页面均按此读取）
    var u = data.user;
    var rawAvatar = u.avatarUrl || u.avatar || '';
    // 服务端可能返回相对路径（/uploads/...），补全为绝对地址（官网域名，头像存在官网）
    if (rawAvatar.charAt(0) === '/') rawAvatar = config.OFFICIAL_BASE_URL + rawAvatar;
    wx.setStorageSync(KEYS.USER_INFO, {
      id: u.id,
      name: u.name || u.nickname || '',
      avatarUrl: rawAvatar,
      membershipLevel: u.membershipLevel || u.membership_level || '',
      phoneBound: u.phoneBound,
    });
  }
  wx.setStorageSync(KEYS.NEED_BINDING, !!data.needBinding);
  if (data.bindToken) {
    wx.setStorageSync('mp_bind_token', data.bindToken);
    wx.setStorageSync('mp_bind_token_at', Date.now());
  }
  // 绑定完成/已绑定账号登录后清理一次性 bindToken，避免长期滞留
  if (!data.needBinding) {
    wx.removeStorageSync('mp_bind_token');
    wx.removeStorageSync('mp_bind_token_at');
  }
}

function loginOnce(options) {
  var preserveEpoch = !!(options && options.preserveEpoch);
  var bumpEpoch = !preserveEpoch;
  return wxLogin().then(function (code) {
    return rawRequest({
      base: 'official',
      url: '/api/auth/wechat/miniprogram-login',
      method: 'POST',
      data: { code: code, clientId: config.MP_CLIENT_ID },
      timeout: AUTH_TIMEOUT_MS,
    });
  }).then(function (res) {
    var body = res.data || {};
    if (res.statusCode !== 200 || !body.success || !body.data) {
      throw createAuthError(res, '登录失败，请重试', '登录服务暂时不可用，请稍后重试');
    }
    // needBinding=true 时无 accessToken：新用户需先一键绑手机号（bindToken 已存）
    if (body.data.needBinding) {
      clearSession({ preservePendingRoute: true, preserveFlow: true, bumpEpoch: bumpEpoch });
      saveSession(body.data, { bumpEpoch: bumpEpoch });
      return body.data;
    }
    if (!body.data.accessToken) {
      throw new Error('登录失败，请重试');
    }
    clearSession({ preservePendingRoute: true, preserveFlow: true, bumpEpoch: bumpEpoch });
    saveSession(body.data, { bumpEpoch: bumpEpoch });
    return body.data;
  });
}

/**
 * 一键登录：wx.login → miniprogram-login → 存 token + user
 * resolve 登录响应 data（含 needBinding；本期只记录状态，不强制绑定手机号）
 * 瞬时故障（网络错误/超时/5xx）自动重试一次；4xx/业务错误不重试
 */
function login(options) {
  var attempt = 0;
  function run() {
    attempt += 1;
    return loginOnce(options).catch(function (err) {
      if (attempt < LOGIN_MAX_ATTEMPTS && isTransientAuthError(err)) {
        return delay(LOGIN_RETRY_DELAY_MS).then(run);
      }
      throw err;
    });
  }
  return run();
}

/**
 * 新用户一键绑定手机号并完成登录（免短信：微信 getPhoneNumber 授权码直验）
 * 调用时机：login() 返回 needBinding=true 后，用户点击 getPhoneNumber 按钮
 */
function bindPhoneAndLogin(phoneCode) {
  return wxLogin().then(function (code) {
    return rawRequest({
      base: 'official',
      url: '/api/auth/wechat/miniprogram-login',
      method: 'POST',
      data: { code: code, phoneCode: phoneCode, clientId: config.MP_CLIENT_ID },
      timeout: AUTH_TIMEOUT_MS,
    });
  }).then(function (res) {
    var body = res.data || {};
    if (res.statusCode !== 200 || !body.success || !body.data || !body.data.accessToken) {
      throw createAuthError(res, '绑定失败，请重试', '登录服务暂时不可用，请稍后重试');
    }
    clearSession({ preservePendingRoute: true, preserveFlow: true });
    saveSession(body.data);
    return body.data;
  });
}

/**
 * 静默刷新 token（public client，无 secret）
 * 注意：token 端点的响应字段命名（accessToken vs access_token）以官网实际为准，此处两种均兼容
 */
function refresh() {
  var refreshToken = wx.getStorageSync(KEYS.REFRESH_TOKEN) || '';
  if (!refreshToken) {
    var emptyErr = new Error('无刷新令牌');
    emptyErr.isRefreshRejected = true; // 无凭证可恢复：按登录失效处理
    return Promise.reject(emptyErr);
  }
  var epoch = sessionEpoch;
  return rawRequest({
    base: 'official',
    url: '/api/oauth/token',
    method: 'POST',
    data: {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: config.MP_CLIENT_ID,
    },
    timeout: AUTH_TIMEOUT_MS,
  }).then(function (res) {
    // 旧会话的刷新响应不能影响新登录：必须在解析业务状态前判断代际
    if (epoch !== sessionEpoch) {
      var staleErr = new Error('登录状态已更新，请重试');
      staleErr.isSessionStale = true;
      throw staleErr;
    }
    var body = res.data || {};
    var payload = body.data || body;
    var accessToken = payload.accessToken || payload.access_token;
    if (res.statusCode === 400 && (payload.consent_uri || body.consent_uri)) {
      // 主站法律同意缺失/被撤回：重新 wx.login 换新 access token，并在本地仍有
      // 有效同意记录时补写主站同意（即使 pendingSync 已被 SKIN 同步置为 false，
      // 只要主站同步标记缺失/失败也应重试，避免刷新循环卡死在 consent_uri）。
      return login({ preserveEpoch: true }).then(function (data) {
        try {
          var mainConsent = require('./main-consent.js');
          var record = wx.getStorageSync(KEYS.PRIVACY_AGREED) || null;
          var user = wx.getStorageSync(KEYS.USER_INFO) || {};
          if (mainConsent && mainConsent.syncMainLegalConsent &&
              record && config.isConsentVersionCompatible(record.version) &&
              String(record.userId || '') === String(user.id || '') &&
              record.mainConsentVersion !== config.PRIVACY_VERSION) {
            return mainConsent.syncMainLegalConsent({ force: true }).then(
              function () { return data; },
              function () { return data; }
            );
          }
        } catch (e) {}
        return data;
      });
    }
    if (res.statusCode !== 200 || !accessToken) {
      var refreshMessage = res.statusCode >= 500
        ? '服务暂时不可用，请稍后重试'
        : '登录已过期，请重新登录';
      var err = new Error(refreshMessage);
      err.statusCode = res.statusCode;
      // 4xx（除 429）：服务端明确拒绝刷新（invalid_grant 等）→ 登录失效；
      // 429/5xx：服务端暂时不可用，保留登录态交由调用方处理
      err.isRefreshRejected =
        res.statusCode >= 400 && res.statusCode < 500 && res.statusCode !== 429;
      throw err;
    }
    saveSession({
      accessToken: accessToken,
      refreshToken: payload.refreshToken || payload.refresh_token || refreshToken,
      expiresIn: payload.expiresIn || payload.expires_in,
      user: payload.user,
      needBinding: !!wx.getStorageSync(KEYS.NEED_BINDING),
    }, { bumpEpoch: false });
    return payload;
  });
}

// 失败会话续跑窗口对齐 H5：已出面部结果的会话可复用 24 小时；
// 本地照片/未完成流程保留 6 小时（与拍摄页文案「异常中断时本地最多保留 6 小时」一致）。
var PENDING_FLOW_TTL_MS = 24 * 60 * 60 * 1000;
var PHOTO_FLOW_TTL_MS = 6 * 60 * 60 * 1000;

function unlinkFaceFiles() {
  try {
    var faceFiles = [];
    var frontPath = wx.getStorageSync(KEYS.FACE_IMAGE_PATH);
    if (frontPath) faceFiles.push(frontPath);
    var sidePaths = wx.getStorageSync(KEYS.FACE_IMAGE_SIDE_PATHS);
    if (Array.isArray(sidePaths)) faceFiles = faceFiles.concat(sidePaths);
    var fs = wx.getFileSystemManager && wx.getFileSystemManager();
    if (!fs) return;
    faceFiles.forEach(function (filePath) {
      if (!filePath) return;
      try { fs.unlink({ filePath: filePath, fail: function () {} }); } catch (e) {}
    });
  } catch (e) {}
}

// 清除在途测肤流程（问卷答案 / 人脸照片 / 失败会话 / 埋点 flow / 最近会话）
function clearFlowState() {
  unlinkFaceFiles();
  wx.removeStorageSync(KEYS.FACE_IMAGE_PATH);
  wx.removeStorageSync(KEYS.FACE_IMAGE_SIDE_PATHS);
  wx.removeStorageSync(KEYS.ANSWERS);
  wx.removeStorageSync(KEYS.ANSWERS_SAVED_AT);
  wx.removeStorageSync(KEYS.ANSWERS_STEP);
  wx.removeStorageSync(KEYS.SKIN_STATE);
  wx.removeStorageSync(KEYS.LAST_GENDER);
  wx.removeStorageSync(KEYS.FACE_ERROR);
  wx.removeStorageSync(KEYS.FREE_RETRY);
  wx.removeStorageSync(KEYS.FREE_RETRY_SESSION_ID);
  wx.removeStorageSync(KEYS.GENDER_MISMATCH_ACK);
  wx.removeStorageSync(KEYS.LATEST_SESSION);
  wx.removeStorageSync(KEYS.LATEST_SESSION_OWNER);
  wx.removeStorageSync(KEYS.PENDING_ANALYSIS);
  wx.removeStorageSync('mp_flow_session_id');
  wx.removeStorageSync('mp_analytics_session_id');
  wx.removeStorageSync(KEYS.FLOW_OWNER);
}

// 从首页发起「开始测肤」时清空上一次问卷草稿/拍照/重试状态，保证全新开始（对齐 H5 startNewTest）；
// 保留最近已完成报告（LATEST_SESSION）与登录态。
function clearTestDraft() {
  unlinkFaceFiles();
  wx.removeStorageSync(KEYS.FACE_IMAGE_PATH);
  wx.removeStorageSync(KEYS.FACE_IMAGE_SIDE_PATHS);
  wx.removeStorageSync(KEYS.ANSWERS);
  wx.removeStorageSync(KEYS.ANSWERS_SAVED_AT);
  wx.removeStorageSync(KEYS.ANSWERS_STEP);
  wx.removeStorageSync(KEYS.SKIN_STATE);
  wx.removeStorageSync(KEYS.LAST_GENDER);
  wx.removeStorageSync(KEYS.FACE_ERROR);
  wx.removeStorageSync(KEYS.FREE_RETRY);
  wx.removeStorageSync(KEYS.FREE_RETRY_SESSION_ID);
  wx.removeStorageSync(KEYS.GENDER_MISMATCH_ACK);
  wx.removeStorageSync(KEYS.PENDING_ANALYSIS);
  wx.removeStorageSync(KEYS.FLOW_OWNER);
  wx.removeStorageSync('mp_flow_session_id');
}

// App 启动清理：
// - 已出面部结果的失败会话（faceReady）保留 24 小时用于幂等重试（不依赖本地照片）；
// - 未完成流程/本地照片保留 6 小时，过期清掉残留照片和流状态；
// - 问卷草稿（ANSWERS）不再设 TTL，与 H5 一致，仅在登出/清流程时清理。
function cleanupStaleFlowState() {
  var pending = null;
  try { pending = wx.getStorageSync(KEYS.PENDING_ANALYSIS); } catch (e) {}
  var now = Date.now();
  var pendingAge = pending && pending.createdAt ? now - pending.createdAt : Infinity;
  var sessionValid = pending && pending.sessionId && pendingAge <= PENDING_FLOW_TTL_MS;
  var photoValid = sessionValid && pendingAge <= PHOTO_FLOW_TTL_MS;
  if (sessionValid) {
    // 旧版本 pending 里可能残留完整面部结果：只保留就绪标记，清掉健康数据
    if (pending.faceAnalysis) {
      pending.faceReady = pending.faceAnalysis.status !== 'analyzing';
      delete pending.faceAnalysis;
      try { wx.setStorageSync(KEYS.PENDING_ANALYSIS, pending); } catch (e) {}
    }
    // 24 小时内但已超过 6 小时：保留会话元数据，清理本地照片，避免隐私滞留
    if (!photoValid && pending.faceReady) {
      unlinkFaceFiles();
      wx.removeStorageSync(KEYS.FACE_IMAGE_PATH);
      wx.removeStorageSync(KEYS.FACE_IMAGE_SIDE_PATHS);
      wx.removeStorageSync(KEYS.SKIN_STATE);
      wx.removeStorageSync('mp_flow_session_id');
      return false;
    }
    if (photoValid) return false;
  }
  var hasDraft = false;
  try {
    var answers = wx.getStorageSync(KEYS.ANSWERS) || {};
    hasDraft = typeof answers === 'object' && !Array.isArray(answers) && Object.keys(answers).length > 0;
  } catch (e) {}
  if (!hasDraft) {
    wx.removeStorageSync(KEYS.ANSWERS);
    wx.removeStorageSync(KEYS.ANSWERS_SAVED_AT);
    wx.removeStorageSync(KEYS.ANSWERS_STEP);
  }
  wx.removeStorageSync(KEYS.PENDING_ANALYSIS);
  unlinkFaceFiles();
  wx.removeStorageSync(KEYS.FACE_IMAGE_PATH);
  wx.removeStorageSync(KEYS.FACE_IMAGE_SIDE_PATHS);
  wx.removeStorageSync(KEYS.SKIN_STATE);
  wx.removeStorageSync('mp_flow_session_id');
  if (!hasDraft) wx.removeStorageSync(KEYS.FLOW_OWNER);
  return true;
}

// 自动续期失败后保留的在途流程，只有登录后确认仍是同一账号才继续使用；
// 返回 true 表示已因账号切换而清理（调用方应丢弃原 PENDING_ROUTE）。
function ensureFlowOwnerForCurrentUser() {
  var owner = wx.getStorageSync(KEYS.FLOW_OWNER) || '';
  var user = getUser();
  var currentId = user && user.id ? String(user.id) : '';
  wx.removeStorageSync(KEYS.FLOW_OWNER);
  if (!owner) return false;
  if (!currentId || String(owner) !== currentId) {
    clearFlowState();
    return true;
  }
  return false;
}

// 清除本地登录态与个人敏感缓存（人脸照片路径 / 问卷答案 / 报告缓存 / 最近会话）
// 保留 PRIVACY_AGREED：隐私同意是设备级状态，与账号无关
// preserveFlow：自动续期失败时保留在途流程，登录后由 ensureFlowOwnerForCurrentUser 判定归属
// preservePendingRoute：登录成功后仍能返回原受保护页面
function clearSession(options) {
  var opts = options || {};
  var previousUserId = '';
  try {
    var currentUser = wx.getStorageSync(KEYS.USER_INFO) || {};
    previousUserId = currentUser && currentUser.id ? String(currentUser.id) : '';
  } catch (e) {}

  if (opts.bumpEpoch !== false) sessionEpoch += 1;
  wx.removeStorageSync(KEYS.ACCESS_TOKEN);
  wx.removeStorageSync(KEYS.REFRESH_TOKEN);
  wx.removeStorageSync(KEYS.TOKEN_EXPIRES_AT);
  wx.removeStorageSync(KEYS.USER_INFO);
  wx.removeStorageSync(KEYS.NEED_BINDING);
  wx.removeStorageSync('mp_bind_token');
  wx.removeStorageSync('mp_bind_token_at');
  wx.removeStorageSync(KEYS.ADVISOR_REPORT_CONTEXT);
  // 清理私有凭证缩略图临时缓存与文件，避免退出/切换账号后残留上一账号凭证图
  try {
    var secureImage = require('./secure-image.js');
    if (secureImage && secureImage.clearSecureImageCache) secureImage.clearSecureImageCache();
  } catch (e) {}

  if (opts.preserveFlow) {
    if (previousUserId) {
      try { wx.setStorageSync(KEYS.FLOW_OWNER, previousUserId); } catch (e) {}
    }
  } else {
    clearFlowState();
  }

  if (!opts.preservePendingRoute) {
    wx.removeStorageSync(KEYS.PENDING_ROUTE);
  }
  try {
    var keys = wx.getStorageInfoSync().keys || [];
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf(KEYS.RESULT_PREFIX) === 0 ||
          keys[i].indexOf(KEYS.REPORT_FEEDBACK_PREFIX) === 0 ||
          keys[i].indexOf('mp_report_view_') === 0) {
        wx.removeStorageSync(keys[i]);
      }
    }
  } catch (e) {}
}

var revokeFlushPromise = null;

function readPendingRevocations() {
  try {
    var value = wx.getStorageSync(KEYS.PENDING_REVOCATION);
    var records = Array.isArray(value) ? value : [];
    var oldestAllowed = Date.now() - 30 * 24 * 60 * 60 * 1000;
    return records.filter(function (item) {
      return item && typeof item.token === 'string' && item.token && item.queuedAt >= oldestAllowed;
    });
  } catch (e) {
    return [];
  }
}

function writePendingRevocations(records) {
  if (records.length) wx.setStorageSync(KEYS.PENDING_REVOCATION, records);
  else wx.removeStorageSync(KEYS.PENDING_REVOCATION);
}

function queueRevocation(refreshToken) {
  var records = readPendingRevocations().filter(function (item) { return item.token !== refreshToken; });
  records.push({ token: refreshToken, queuedAt: Date.now(), attempts: 0 });
  writePendingRevocations(records.slice(-10));
}

function attemptRevocation(refreshToken) {
  return rawRequest({
    base: 'official',
    url: '/api/oauth/revoke',
    method: 'POST',
    data: {
      token: refreshToken,
      token_type_hint: 'refresh_token',
      client_id: config.MP_CLIENT_ID,
    },
    timeout: 5000,
  }).then(function (res) {
    return res.statusCode >= 200 && res.statusCode < 300;
  }).catch(function () { return false; });
}

function flushPendingRevocations() {
  if (revokeFlushPromise) return revokeFlushPromise;
  revokeFlushPromise = (async function () {
    var records = readPendingRevocations();
    // 回写过滤后的列表：清除超过 30 天的过期记录，避免明文 token 长期滞留
    writePendingRevocations(records);
    for (var i = 0; i < records.length; i++) {
      var record = records[i];
      var revoked = await attemptRevocation(record.token);
      if (!revoked) {
        var failed = readPendingRevocations().map(function (item) {
          return item.token === record.token
            ? Object.assign({}, item, { attempts: (item.attempts || 0) + 1 })
            : item;
        });
        writePendingRevocations(failed);
        return false;
      }
      writePendingRevocations(readPendingRevocations().filter(function (item) {
        return item.token !== record.token;
      }));
    }
    return true;
  })().then(function (result) {
    revokeFlushPromise = null;
    return result;
  }, function () {
    revokeFlushPromise = null;
    return false;
  });
  return revokeFlushPromise;
}

// 本地立即退出；撤销失败持久化到本机，启动时和下次登出时继续重试。
function logout() {
  var refreshToken = wx.getStorageSync(KEYS.REFRESH_TOKEN) || '';
  loggedOutAt = Date.now();
  if (refreshToken) queueRevocation(refreshToken);
  clearSession();
  return flushPendingRevocations();
}

// 是否已登录（有 refreshToken 即视为可恢复登录态，过期由请求层自动刷新）
function isLoggedIn() {
  return !!(wx.getStorageSync(KEYS.ACCESS_TOKEN) || wx.getStorageSync(KEYS.REFRESH_TOKEN));
}

function isRecentLogout() {
  return loggedOutAt > 0 && Date.now() - loggedOutAt < 3000;
}

function getUser() {
  return wx.getStorageSync(KEYS.USER_INFO) || null;
}

// 一次性 bindToken 客户端 TTL：超时后视为过期并清理（服务端另有时效校验）
var BIND_TOKEN_TTL_MS = 55 * 60 * 1000;

function getBindToken() {
  var token = wx.getStorageSync('mp_bind_token') || '';
  if (!token) return '';
  var savedAt = Number(wx.getStorageSync('mp_bind_token_at')) || 0;
  if (savedAt && Date.now() - savedAt > BIND_TOKEN_TTL_MS) {
    clearBindToken();
    return '';
  }
  return token;
}

/** 短信兜底：向绑定手机号发送验证码（使用微信绑定专用通道）。 */
function sendBindSmsCode(phone, bindToken) {
  if (!bindToken) return Promise.reject(new Error('绑定会话已失效，请重试'));
  return rawRequest({
    base: 'official',
    url: '/api/auth/send-code',
    method: 'POST',
    data: { phone: phone, type: 'bind', bindToken: bindToken },
    timeout: AUTH_TIMEOUT_MS,
  }).then(function (res) {
    var body = res.data || {};
    if (res.statusCode !== 200 || body.success === false) {
      throw createAuthError(res, '验证码发送失败，请重试', '验证码发送失败，请稍后重试');
    }
    return body.data || {};
  });
}

/** 短信兜底绑定：bindToken + 手机号 + 验证码，成功后保存会话。 */
function bindWithSms(phone, code, bindToken) {
  if (!bindToken) return Promise.reject(new Error('绑定会话已失效，请重试'));
  return rawRequest({
    base: 'official',
    url: '/api/auth/wechat/bind',
    method: 'POST',
    data: {
      bindToken: bindToken,
      phone: phone,
      code: code,
      allowAutoPassword: true,
    },
    timeout: AUTH_TIMEOUT_MS,
  }).then(function (res) {
    var body = res.data || {};
    if (res.statusCode !== 200 || !body.success || !body.data || !body.data.accessToken) {
      throw createAuthError(res, '绑定失败，请重试', '登录服务暂时不可用，请稍后重试');
    }
    var bindData = body.data;
    clearSession({ preservePendingRoute: true, preserveFlow: true });
    // 绑定接口（bindToken 通道）已直接签发 OAuth 双 Token，直接保存会话，
    // 避免绑定成功后再次请求登录（多一次网络往返与失败点）。
    if (bindData.refreshToken) {
      saveSession({
        accessToken: bindData.accessToken,
        refreshToken: bindData.refreshToken,
        expiresIn: bindData.expiresIn,
        user: bindData.user,
        needBinding: false,
      });
      return bindData;
    }
    // 兼容未在绑定响应中返回 refreshToken 的旧服务端：回退静默登录换取完整双 Token
    return login().then(function (loginData) {
      if (!loginData || loginData.needBinding || !loginData.accessToken) {
        throw new Error('绑定已完成，请重新登录');
      }
      return bindData;
    });
  });
}

// 账户登录（手机号 + 验证码）：复用微信静默 code 换取 bindToken，
// 当前微信已绑定账号时直接登录；未绑定时通过短信验证码绑定/合并账号后登录。
function prepareAccountLogin() {
  var existing = getBindToken();
  if (existing) return Promise.resolve({ alreadyLoggedIn: false, bindToken: existing });
  return login().then(function (data) {
    if (data && !data.needBinding && data.accessToken) {
      return { alreadyLoggedIn: true, bindToken: '' };
    }
    var token = getBindToken();
    if (!token) throw new Error('登录会话已失效，请重试');
    return { alreadyLoggedIn: false, bindToken: token };
  });
}

// bindToken 失效时清除本地缓存并重走一次微信静默授权（获取新 bindToken / 直接登录）
function sendAccountLoginCode(phone) {
  function attempt(isRetry) {
    return prepareAccountLogin().then(function (prepared) {
      if (prepared.alreadyLoggedIn) return { alreadyLoggedIn: true };
      return sendBindSmsCode(phone, prepared.bindToken).then(function () {
        return { alreadyLoggedIn: false };
      }, function (err) {
        if (!isRetry && isBindTokenError(err)) {
          clearBindToken();
          return attempt(true);
        }
        throw err;
      });
    });
  }
  return attempt(false);
}

function accountLogin(phone, code) {
  function attempt(isRetry) {
    return prepareAccountLogin().then(function (prepared) {
      if (prepared.alreadyLoggedIn) return { alreadyLoggedIn: true };
      return bindWithSms(phone, code, prepared.bindToken).then(function () {
        return { alreadyLoggedIn: false };
      }, function (err) {
        if (!isRetry && isBindTokenError(err)) {
          clearBindToken();
          return attempt(true);
        }
        throw err;
      });
    });
  }
  return attempt(false);
}

module.exports = {
  login: login,
  bindPhoneAndLogin: bindPhoneAndLogin,
  sendBindSmsCode: sendBindSmsCode,
  bindWithSms: bindWithSms,
  sendAccountLoginCode: sendAccountLoginCode,
  accountLogin: accountLogin,
  refresh: refresh,
  logout: logout,
  flushPendingRevocations: flushPendingRevocations,
  clearSession: clearSession,
  clearFlowState: clearFlowState,
  clearTestDraft: clearTestDraft,
  cleanupStaleFlowState: cleanupStaleFlowState,
  ensureFlowOwnerForCurrentUser: ensureFlowOwnerForCurrentUser,
  isLoggedIn: isLoggedIn,
  isRecentLogout: isRecentLogout,
  getUser: getUser,
  getBindToken: getBindToken,
  getSessionEpoch: function () { return sessionEpoch; },
};
