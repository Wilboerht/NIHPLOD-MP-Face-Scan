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

var MAX_AVATAR_SOURCE_BYTES = 30 * 1024 * 1024;
var MAX_AVATAR_UPLOAD_BYTES = 5 * 1024 * 1024;
var AVATAR_COMPRESS_THRESHOLD_BYTES = 200 * 1024;
var AVATAR_ALLOWED_EXT = ['jpg', 'jpeg', 'png', 'webp'];

function getFileSize(filePath) {
  return new Promise(function (resolve) {
    var done = function (size) { resolve(Number(size) || 0); };
    try {
      var wxAny = /** @type {any} */ (wx);
      if (wxAny.getFileInfo) {
        wxAny.getFileInfo({
          filePath: filePath,
          success: function (res) { done(res && res.size); },
          fail: function () { done(0); },
        });
        return;
      }
      var fs = /** @type {any} */ (wx.getFileSystemManager && wx.getFileSystemManager());
      if (fs && fs.getFileInfo) {
        fs.getFileInfo({
          filePath: filePath,
          success: function (res) { done(res && res.size); },
          fail: function () { done(0); },
        });
        return;
      }
    } catch (e) {}
    done(0);
  });
}

function compressAvatar(filePath) {
  return new Promise(function (resolve) {
    wx.compressImage({
      src: filePath,
      quality: 85,
      compressedWidth: 512,
      success: function (res) { resolve(res.tempFilePath || filePath); },
      fail: function () { resolve(filePath); },
    });
  });
}

function validateAvatarFile(filePath) {
  var ext = '';
  var match = /\.([a-zA-Z0-9]+)(?:\?|$)/.exec(String(filePath || ''));
  if (match) ext = String(match[1]).toLowerCase();
  if (ext && AVATAR_ALLOWED_EXT.indexOf(ext) === -1) {
    return Promise.reject(new Error('仅支持 JPG / PNG / WebP 图片'));
  }
  return getFileSize(filePath).then(function (sourceSize) {
    if (sourceSize > MAX_AVATAR_SOURCE_BYTES) {
      throw new Error('图片过大，请选择 30MB 以内的图片');
    }
    if (sourceSize > AVATAR_COMPRESS_THRESHOLD_BYTES) {
      return compressAvatar(filePath).then(function (compressedPath) {
        return getFileSize(compressedPath).then(function (compressedSize) {
          if (compressedSize > MAX_AVATAR_UPLOAD_BYTES) {
            try { wx.getFileSystemManager().unlink({ filePath: compressedPath, fail: function () {} }); } catch (e) {}
            throw new Error('头像图片压缩后仍超过 5MB，请更换较小的图片');
          }
          return { path: compressedPath, temp: compressedPath !== filePath };
        });
      });
    }
    if (sourceSize > MAX_AVATAR_UPLOAD_BYTES) {
      throw new Error('头像图片不能超过 5MB，请更换较小的图片');
    }
    return { path: filePath, temp: false };
  });
}

function uploadAvatar(filePath) {
  return validateAvatarFile(filePath).then(function (prepared) {
    return uploadFile({
      path: '/api/oauth/userinfo/avatar',
      filePath: prepared.path,
    }).then(function (data) {
      if (prepared.temp) {
        try { wx.getFileSystemManager().unlink({ filePath: prepared.path, fail: function () {} }); } catch (e) {}
      }
      if (!data || !data.url) throw new Error('头像上传失败');
      return data.url;
    }).catch(function (err) {
      if (prepared.temp) {
        try { wx.getFileSystemManager().unlink({ filePath: prepared.path, fail: function () {} }); } catch (e) {}
      }
      throw err;
    });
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

function uploadSpentProof(filePath) {
  return uploadFile({
    path: '/api/oauth/spent-adjustments/upload',
    filePath: filePath,
    name: 'file',
    timeout: 60000,
  });
}

module.exports = {
  uploadFile: uploadFile,
  uploadAvatar: uploadAvatar,
  uploadAdvisorChatImage: uploadAdvisorChatImage,
  uploadSpentProof: uploadSpentProof,
};
