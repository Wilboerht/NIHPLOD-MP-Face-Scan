// 主站私有凭证图片鉴权下载（<image> 无法带 Authorization，需 downloadFile 换临时文件）
var config = require('../config.js');
var requestMod = require('./request.js');

var cache = {};

function isHttpUrl(value) {
  return /^https?:\/\//i.test(String(value || ''));
}

function isLegacyPublicPath(value) {
  return typeof value === 'string' && value.indexOf('/uploads/spent-adjustments/') === 0;
}

function downloadOnce(url, token) {
  return new Promise(function (resolve, reject) {
    try {
      wx.downloadFile({
        url: url,
        header: token ? { Authorization: 'Bearer ' + token } : {},
        timeout: 20000,
        success: function (res) {
          if (res.statusCode >= 200 && res.statusCode < 300 && res.tempFilePath) {
            resolve(res.tempFilePath);
          } else {
            var err = new Error('凭证图片加载失败');
            err.statusCode = res.statusCode;
            reject(err);
          }
        },
        fail: function (err) {
          reject(new Error((err && err.errMsg) || '凭证图片加载失败'));
        },
      });
    } catch (e) {
      reject(new Error('凭证图片加载失败'));
    }
  });
}

/**
 * 将凭证图片原始值解析为可展示地址：
 * - http(s)：直接返回
 * - 旧 /uploads/spent-adjustments/ 路径（主站已 410）：返回空串，由页面显示占位
 * - private-local:/private-oss: 或对象 key：带 Bearer 走主站 OAuth 图片端点下载临时文件
 */
function resolveSpentProofImage(raw) {
  if (!raw || typeof raw !== 'string') return Promise.resolve('');
  if (isHttpUrl(raw)) return Promise.resolve(raw);
  if (isLegacyPublicPath(raw)) return Promise.resolve('');
  if (raw.charAt(0) === '/') {
    return Promise.resolve(config.OFFICIAL_BASE_URL.replace(/\/+$/, '') + raw);
  }
  if (cache[raw]) return Promise.resolve(cache[raw]);
  var url = config.OFFICIAL_BASE_URL.replace(/\/+$/, '') +
    '/api/oauth/spent-adjustments/image?key=' + encodeURIComponent(raw);

  function attempt(sentToken) {
    return downloadOnce(url, sentToken).catch(function (err) {
      if (err && err.statusCode === 401) {
        var latest = wx.getStorageSync(config.STORAGE_KEYS.ACCESS_TOKEN) || '';
        if (latest && latest !== sentToken) {
          return downloadOnce(url, latest);
        }
        return requestMod.refreshSession().then(function () {
          var next = wx.getStorageSync(config.STORAGE_KEYS.ACCESS_TOKEN) || '';
          if (!next) throw new Error('登录已过期，请重新登录');
          return downloadOnce(url, next);
        });
      }
      throw err;
    });
  }

  var token = wx.getStorageSync(config.STORAGE_KEYS.ACCESS_TOKEN) || '';
  return attempt(token).then(function (filePath) {
    cache[raw] = filePath;
    return filePath;
  }).catch(function () {
    return '';
  });
}

function clearSecureImageCache() {
  var keys = Object.keys(cache);
  for (var i = 0; i < keys.length; i++) {
    var filePath = cache[keys[i]];
    if (typeof filePath === 'string' && filePath && !isHttpUrl(filePath)) {
      try {
        if (wx.getFileSystemManager && wx.getFileSystemManager().unlink) {
          wx.getFileSystemManager().unlink({ filePath: filePath, fail: function () {} });
        }
      } catch (e) {}
    }
  }
  cache = {};
}

module.exports = {
  resolveSpentProofImage: resolveSpentProofImage,
  clearSecureImageCache: clearSecureImageCache,
};
