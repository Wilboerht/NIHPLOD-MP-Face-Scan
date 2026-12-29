// 主站法律同意同步：皮肤小程序只记录子站同意不够，主站 refresh 会强校验 privacy+terms。
// 在登录/用户主动同意后补写主站 /api/oauth/consent。
var config = require('../config.js');
var rawRequest = require('./request.js').rawRequest;

function currentUserId() {
  var user = wx.getStorageSync(config.STORAGE_KEYS.USER_INFO) || {};
  return user && user.id ? String(user.id) : '';
}

function getConsentRecord() {
  return wx.getStorageSync(config.STORAGE_KEYS.PRIVACY_AGREED) || null;
}

function hasMainConsentScopes(record) {
  var scopes = record && Array.isArray(record.scopes) ? record.scopes : [];
  return scopes.indexOf('privacy') !== -1 && scopes.indexOf('terms') !== -1;
}

function syncMainLegalConsent(options) {
  var record = getConsentRecord();
  var ownerId = currentUserId();
  if (!record || !record.consentedAt || !config.isConsentVersionCompatible(record.version)) {
    return Promise.resolve(false);
  }
  if (!ownerId || String(record.userId || '') !== ownerId) {
    return Promise.resolve(false);
  }
  if (!hasMainConsentScopes(record)) {
    return Promise.resolve(false);
  }
  var force = !!(options && options.force);
  if (!force && record.mainConsentVersion === config.PRIVACY_VERSION) {
    return Promise.resolve(true);
  }
  var token = wx.getStorageSync(config.STORAGE_KEYS.ACCESS_TOKEN) || '';
  if (!token) return Promise.resolve(false);

  return rawRequest({
    base: 'official',
    url: '/api/oauth/consent',
    method: 'POST',
    header: { Authorization: 'Bearer ' + token },
    data: { privacy: true, terms: true, marketing: false },
    timeout: 15000,
  }).then(function (res) {
    if (res.statusCode < 200 || res.statusCode >= 300) return false;
    var body = res.data || {};
    if (body.success === false) return false;
    var latest = getConsentRecord();
    if (latest && config.isConsentVersionCompatible(latest.version) &&
        String(latest.userId || '') === ownerId) {
      latest.mainConsentVersion = config.PRIVACY_VERSION;
      latest.mainConsentSyncedAt = new Date().toISOString();
      wx.setStorageSync(config.STORAGE_KEYS.PRIVACY_AGREED, latest);
    }
    return true;
  }).catch(function () {
    return false;
  });
}

module.exports = {
  syncMainLegalConsent: syncMainLegalConsent,
};
