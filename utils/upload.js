// 通用文件上传（小程序 wx.uploadFile）
// - 主站 OAuth Bearer 鉴权；401 静默刷新一次并重试
// - 头像：/api/oauth/userinfo/avatar
// - 顾问会话图片：/api/advisor/chat/upload
var config = require('../config.js');
var requestMod = require('./request.js');
var auth = require('./auth.js');

/**
 * @param {{
 *   path: string,
 *   filePath: string,
 *   name?: string,
 *   formData?: Record<string, string>,
 *   timeout?: number,
 *   onProgress?: (progress: number) => void
 * }} options
 * @returns {Promise<any>} 服务端 body.data
 */
function uploadFile(options) {
  var path = options && options.path;
  var filePath = options && options.filePath;
  if (!path) return Promise.reject(new Error('上传地址无效'));
  if (!filePath) return Promise.reject(new Error('未选择图片'));

  var requestEpoch = auth.getSessionEpoch ? auth.getSessionEpoch() : null;

  function isStale() {
    return requestEpoch !== null && auth.getSessionEpoch &&
      auth.getSessionEpoch() !== requestEpoch;
  }

  function staleError() {
    var err = new Error('登录状态已更新，请重试');
    err.statusCode = 401;
    err.isSessionStale = true;
    return err;
  }

  function send() {
    if (isStale()) return Promise.reject(staleError());
    var token = wx.getStorageSync(config.STORAGE_KEYS.ACCESS_TOKEN) || '';
    return new Promise(function (resolve, reject) {
      var task = wx.uploadFile({
        url: config.OFFICIAL_BASE_URL + path,
        filePath: filePath,
        name: options.name || 'file',
        formData: options.formData || {},
        header: token ? { Authorization: 'Bearer ' + token } : {},
        timeout: options.timeout || 60000,
        success: function (res) {
          var body = {};
          try { body = JSON.parse(res.data || '{}'); } catch (e) {}
          if (res.statusCode >= 200 && res.statusCode < 300 && body.success && body.data) {
            resolve(body.data);
            return;
          }
          if (res.statusCode === 403 && requestMod.isAccountDisabledData(body)) {
            if (isStale()) {
              reject(staleError());
              return;
            }
            reject(requestMod.handleAccountDisabled(body));
            return;
          }
          var err = new Error(
            requestMod.extractErrorMessage(body, '图片上传失败（' + res.statusCode + '）')
          );
          err.statusCode = res.statusCode;
          err.data = body;
          err.needRefresh = res.statusCode === 401;
          reject(err);
        },
        fail: function (err) {
          var msg = err && err.errMsg && err.errMsg.indexOf('timeout') > -1
            ? '上传超时，请检查网络后重试'
            : '网络连接异常，图片上传失败，请重试';
          reject(new Error(msg));
        },
      });
      if (task && task.onProgressUpdate && options.onProgress) {
        task.onProgressUpdate(function (event) {
          options.onProgress(event.progress || 0);
        });
      }
    });
  }

  return send().catch(function (err) {
    if (!err || !err.needRefresh) throw err;
    return requestMod.refreshSession().then(function () {
      if (isStale()) throw staleError();
      return send();
    }).catch(function (retryErr) {
      if (retryErr && retryErr.isSessionStale) throw retryErr;
      if (isStale()) throw staleError();
      if (retryErr && (retryErr.isRefreshRejected || retryErr.statusCode === 401)) {
        if (!auth.isRecentLogout()) {
          auth.clearSession({ preserveFlow: true, preservePendingRoute: true });
          requestMod.redirectToLogin('登录已过期，请重新登录');
        }
      }
      throw retryErr || err;
    });
  });
}

function uploadAvatar(filePath) {
  return uploadFile({
    path: '/api/oauth/userinfo/avatar',
    filePath: filePath,
  }).then(function (data) {
    if (!data || !data.url) throw new Error('头像上传失败');
    return data.url;
  });
}

function uploadAdvisorChatImage(filePath, onProgress) {
  return uploadFile({
    path: '/api/advisor/chat/upload',
    filePath: filePath,
    name: 'file',
    timeout: 60000,
    onProgress: onProgress,
  });
}

module.exports = {
  uploadFile: uploadFile,
  uploadAvatar: uploadAvatar,
  uploadAdvisorChatImage: uploadAdvisorChatImage,
};
