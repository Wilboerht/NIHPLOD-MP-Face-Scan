// 统一请求封装
// - base: 'official'（官网 nihplod.cn，登录/刷新） | 'advisory'（子站 smart.nihplod.cn，业务接口）
// - 子站请求自动注入 Authorization: Bearer <accessToken>
// - 401 → 静默刷新一次并重试原请求（Promise 锁防止并发重复刷新）；
//   仅刷新被服务端明确拒绝（4xx，除 429）或重试仍 401 时清登录态回登录页，
//   网络错误/5xx 保留登录态，错误原样抛给调用方
// - 统一解析服务端错误格式：{error: string} / {error: {code, message, details}} / {message} /
//   OAuth 端点 {error, error_description}
var config = require('../config.js');

var BASE_MAP = {
  official: config.OFFICIAL_BASE_URL,
  advisory: config.ADVISORY_BASE_URL,
};

// 并发刷新锁：同一时间只允许一个刷新请求在途，其余等待同一个 Promise
var refreshPromise = null;

function buildUrl(path, base) {
  if (/^https?:\/\//.test(path)) return path;
  var origin = BASE_MAP[base] || BASE_MAP.advisory;
  return origin + path;
}

// 解析服务端错误文案（对齐 H5 useAsyncAnalysis.ts 的 getServerErrorMessage）
function extractErrorMessage(data, fallback) {
  if (!data) return fallback;
  if (typeof data === 'string') return data;
  if (typeof data.message === 'string') return data.message;
  // OAuth 端点错误格式：{ error: 错误码, error_description: 人类可读文案 }
  if (typeof data.error_description === 'string' && data.error_description) return data.error_description;
  if (typeof data.error === 'string') return data.error;
  if (data.error && typeof data.error === 'object') {
    if (typeof data.error.message === 'string') {
      if (typeof data.error.details === 'string' && data.error.details) {
        return data.error.message + '：' + data.error.details;
      }
      return data.error.message;
    }
  }
  return fallback;
}

// 底层请求：不做鉴权/重试，resolve 原始响应（含非 2xx），网络层错误才 reject
function rawRequest(options) {
  return new Promise(function (resolve, reject) {
    var task = wx.request({
      url: buildUrl(options.url, options.base),
      method: options.method || 'GET',
      data: options.data,
      header: Object.assign({ 'Content-Type': 'application/json' }, options.header || {}),
      timeout: options.timeout || 60000,
      dataType: 'json',
      success: function (res) {
        if (typeof options.onHeaders === 'function') {
          try { options.onHeaders(res.header || {}); } catch (e) {}
        }
        resolve(res);
      },
      fail: function (err) {
        var errMsg = (err && err.errMsg) || '';
        var msg = errMsg.indexOf('timeout') > -1
          ? '请求超时，请检查网络后重试'
          : '网络连接异常，请检查网络后重试';
        /** @type {any} */
        var error = new Error(msg);
        error.statusCode = 0;
        error.isNetworkError = true;
        error.errMsg = errMsg;
        error.aborted = errMsg.indexOf('abort') > -1;
        reject(error);
      },
    });
    if (typeof options.onTask === 'function') {
      try { options.onTask(task); } catch (e) {}
    }
  });
}

// 共享刷新 Promise（lazy require 避免与 auth.js 循环依赖）
function doRefresh() {
  if (!refreshPromise) {
    var auth = require('./auth.js');
    refreshPromise = auth.refresh().then(
      function (data) { refreshPromise = null; return data; },
      function (err) { refreshPromise = null; throw err; }
    );
  }
  return refreshPromise;
}

// 登录失效回登录页：toast 提示 + 防并发重复 reLaunch（已在登录页则跳过）
var redirecting = false;
function redirectToLogin(message) {
  if (redirecting) return;
  var pages = getCurrentPages();
  var top = pages && pages.length ? pages[pages.length - 1] : null;
  if (top && top.route === 'pages/login/login') return;

  // 记录当前受保护页面，登录成功后由 login.finishLogin 跳回（如报告深链）
  if (top && top.route) {
    try {
      wx.setStorageSync(config.STORAGE_KEYS.PENDING_ROUTE, {
        route: top.route,
        options: top.options || {},
        at: Date.now(),
      });
    } catch (e) {}
  }

  redirecting = true;
  wx.showToast({ title: message || '登录已过期，请重新登录', icon: 'none' });
  wx.reLaunch({
    url: '/pages/login/login',
    complete: function () {
      setTimeout(function () { redirecting = false; }, 1000);
    },
  });
}

// 账号禁用：主站 OAuth 资源返回 {error:'account_disabled'}，
// 登录接口返回 {error:{code:'ACCOUNT_DISABLED'}}，两种格式都识别
function isAccountDisabledData(data) {
  if (!data) return false;
  if (data.error === 'account_disabled') return true;
  if (data.error && typeof data.error === 'object') {
    return data.error.code === 'ACCOUNT_DISABLED' || data.error.code === 'account_disabled';
  }
  return data.code === 'ACCOUNT_DISABLED' || data.code === 'account_disabled';
}

function handleAccountDisabled(data) {
  var auth = require('./auth.js');
  // 服务端返回的具体原因（冻结/封禁/注销）优先展示
  var message = extractErrorMessage(data, '账号已被禁用，请联系客服');
  auth.clearSession();
  redirectToLogin(message);
  var err = new Error(message);
  err.statusCode = 403;
  err.data = data;
  err.isAccountDisabled = true;
  return err;
}

// 是否在发送前主动刷新：已进入过期缓冲期（saveSession 已按提前 5 分钟标记）时先换新 token，
// 避免大体积请求（人脸 base64 等）401 后整包重发；无完整凭证时不触发（游客流程不受影响）
function shouldRefreshBeforeSend() {
  var token = wx.getStorageSync(config.STORAGE_KEYS.ACCESS_TOKEN) || '';
  var refreshToken = wx.getStorageSync(config.STORAGE_KEYS.REFRESH_TOKEN) || '';
  if (!refreshToken) return false;
  if (!token) return true;
  var expiresAt = Number(wx.getStorageSync(config.STORAGE_KEYS.TOKEN_EXPIRES_AT)) || 0;
  return expiresAt > 0 && Date.now() >= expiresAt;
}

function handleResponse(res, showError, base, context) {
  var data = res.data;
  // 2xx 也可能带成功包装的业务失败（success:false），不能直接当成功
  if (res.statusCode >= 200 && res.statusCode < 300) {
    if (data && data.success === false) {
      var businessMessage = extractErrorMessage(data, '请求未成功，请稍后再试');
      var businessError = new Error(businessMessage);
      businessError.statusCode = res.statusCode;
      businessError.data = data;
      businessError.headers = res.header || {};
      if (showError) {
        wx.showToast({ title: String(businessMessage), icon: 'none', duration: 2500 });
      }
      throw businessError;
    }
    return data;
  }
  // 账号被禁用
  if (res.statusCode === 403 && isAccountDisabledData(data)) {
    // 旧请求的 403 不能清掉之后建立的新登录态
    if (context && context.isStale && context.isStale()) {
      var staleDisabled = new Error('登录状态已更新，请重试');
      staleDisabled.statusCode = 403;
      staleDisabled.isSessionStale = true;
      throw staleDisabled;
    }
    // 子站单独禁用：只限制测肤功能，不清主站登录态（用户仍可使用积分/资料等主站能力）
    if (base === 'advisory') {
      var advisoryMessage = extractErrorMessage(data, '测肤功能已被限制，请联系客服');
      var advisoryError = new Error(advisoryMessage);
      advisoryError.statusCode = 403;
      advisoryError.data = data;
      advisoryError.headers = res.header || {};
      advisoryError.isAdvisoryDisabled = true;
      if (showError) {
        wx.showToast({ title: String(advisoryMessage), icon: 'none', duration: 2500 });
      }
      throw advisoryError;
    }
    // 主站账号被禁用：清会话 + 全局回登录页
    var disabledError = handleAccountDisabled(data);
    disabledError.headers = res.header || {};
    throw disabledError;
  }
  // 服务端明确告知同意缺失/已撤回：本地记录可能已在他端撤销，失效以便重新同意
  var consentErrorCode =
    data && typeof data === 'object' && data.error && typeof data.error === 'object'
      ? data.error.code
      : (data && typeof data === 'object' && typeof data.error === 'string'
        ? data.error
        : (data && typeof data === 'object' && data.code) || '');
  var isConsentRequired = res.statusCode === 403 &&
    String(consentErrorCode).toLowerCase() === 'consent_required';
  if (isConsentRequired) {
    try { wx.removeStorageSync(config.STORAGE_KEYS.PRIVACY_AGREED); } catch (e) {}
  }
  var message = extractErrorMessage(data, '请求失败，请稍后重试');
  var error = /** @type {any} */ (new Error(message));
  error.statusCode = res.statusCode;
  error.data = data;
  error.headers = res.header || {};
  if (isConsentRequired) error.isConsentRequired = true;
  // 游客限额等场景的登录引导标记（H5 返回 requireLogin: true）
  if (data && data.requireLogin) error.requireLogin = true;
  // 子站数据接口明确返回同意缺失：统一引导回首页重新同意（顾问聊天等主站接口不触发，保留其页面内同意卡）
  if (isConsentRequired && base === 'advisory' && !(context && context.redirectOnConsentRequired === false)) {
    try {
      var appForConsent = getApp();
      if (appForConsent && appForConsent.handleConsentRequired) {
        appForConsent.handleConsentRequired();
      }
    } catch (e) {}
  }
  if (showError) {
    wx.showToast({ title: String(message), icon: 'none', duration: 2500 });
  }
  throw error;
}

/**
 * 业务请求
 * options: {
 *   url, base: 'official'|'advisory', method, data, header, timeout,
 *   skipAuth: 不注入 Bearer（登录/刷新自身用 rawRequest，业务公开接口如 questions 可设 true），
 *   skipAuthRedirect: 401 时只抛错、不清会话不跳登录（埋点等旁路请求用），
 *   showError: 默认 true，失败统一 toast；调用方需自行处理错误文案时设 false
 * }
 */
function request(options) {
  var opts = Object.assign({}, options || {});
  var skipAuth = !!opts.skipAuth;
  var showError = opts.showError !== false;
  // 区分主站/子站错误语义：子站 ACCOUNT_DISABLED 只限制测肤，不清主站登录态
  var base = opts.base || 'advisory';
  var authModule = require('./auth.js');
  var requestEpoch = authModule.getSessionEpoch ? authModule.getSessionEpoch() : null;

  // 请求发起后账号已切换/重新登录：禁止用新会话令牌重放旧请求
  function isStale() {
    return requestEpoch !== null && authModule.getSessionEpoch &&
      authModule.getSessionEpoch() !== requestEpoch;
  }

  function staleSessionError() {
    var stale = new Error('登录状态已更新，请重试');
    stale.statusCode = 401;
    stale.isSessionStale = true;
    return stale;
  }

  function send() {
    var header = Object.assign({}, opts.header || {});
    if (!skipAuth) {
      var token = wx.getStorageSync(config.STORAGE_KEYS.ACCESS_TOKEN) || '';
      if (token) header.Authorization = 'Bearer ' + token;
    }
    return rawRequest(Object.assign({}, opts, { header: header }));
  }

  // 登录态确实失效：清会话 + 跳登录，返回统一错误
  // skipRedirect：埋点等旁路请求不希望 401 打断用户流程，只返回错误给调用方
  function sessionExpiredError(skipRedirect) {
    // 旧请求的 401 不能清掉之后建立的新登录态
    if (isStale()) {
      return staleSessionError();
    }
    if (skipRedirect) {
      var skipped = new Error('登录已过期，请重新登录');
      skipped.statusCode = 401;
      skipped.skippedRedirect = true;
      return skipped;
    }
    var wasLoggedIn = authModule.isLoggedIn();
    // 自动续期失败保留在途问卷/照片/分析会话与待恢复页面，重新登录后按账号归属决定是否清理
    authModule.clearSession({ preserveFlow: true, preservePendingRoute: true });
    if (wasLoggedIn || !authModule.isRecentLogout()) redirectToLogin();
    var err = new Error('登录已过期，请重新登录');
    err.statusCode = 401;
    return err;
  }

  // 主动刷新：进入过期缓冲期先换新 token 再发；暂时性失败（网络/5xx/429）不阻塞，
  // 带旧 token 正常发送，由 401 常规路径兜底；服务端明确拒绝则视为登录失效
  var preflight = Promise.resolve();
  if (!skipAuth && shouldRefreshBeforeSend()) {
    preflight = doRefresh().catch(function (err) {
      if (err && err.isSessionStale) throw err;
      if (err && err.isRefreshRejected) throw sessionExpiredError(opts.skipAuthRedirect);
    });
  }

  var responseContext = {
    isStale: isStale,
    redirectOnConsentRequired: opts.redirectOnConsentRequired !== false,
  };

  return preflight.then(function () {
    if (isStale()) throw staleSessionError();
    return send();
  }).then(function (res) {
    if (res.statusCode === 401 && !skipAuth && !opts._retried) {
      opts._retried = true;
      // 401 → 静默刷新一次并重试原请求
      return doRefresh().then(
        function () {
          // 刷新期间账号可能已切换：禁止跨代际重放
          if (isStale()) throw staleSessionError();
          return send().then(function (retryRes) {
            if (retryRes.statusCode === 401) {
              // 刷新后仍 401：登录态确实失效
              throw sessionExpiredError(opts.skipAuthRedirect);
            }
            return handleResponse(retryRes, showError, base, responseContext);
          });
        },
        function (err) {
          // 刷新失败：仅服务端明确拒绝时清会话回登录页；
          // 网络/5xx/429 保留登录态，错误原样抛给调用方
          if (err && err.isSessionStale) throw err;
          if (err && err.isRefreshRejected) throw sessionExpiredError(opts.skipAuthRedirect);
          throw err;
        }
      );
    }
    return handleResponse(res, showError, base, responseContext);
  });
}

module.exports = {
  request: request,
  rawRequest: rawRequest,
  refreshSession: doRefresh,
  redirectToLogin: redirectToLogin,
  extractErrorMessage: extractErrorMessage,
  isAccountDisabledData: isAccountDisabledData,
  handleAccountDisabled: handleAccountDisabled,
};
