// 订阅消息授权（一次性订阅：每次授权 = 一次推送额度，用完需用户再次授权）
// 必须在用户点击的调用栈内调用；未配置模板 / 用户拒绝 / 接口失败均静默降级，不阻断流程
var config = require('../config.js');

var MAX_TEMPLATES_PER_REQUEST = 3;
var SUBSCRIBE_TIMEOUT_MS = 10000;
var TOPIC_TEMPLATE_KEYS = {
  report_ready: 'REPORT_READY',
  retest: 'RETEST_REMINDER',
  advisor_reply: 'ADVISOR_REPLY',
  lifecycle_day1: 'LIFECYCLE_DAY1',
  lifecycle_day3: 'LIFECYCLE_DAY3',
  lifecycle_day7: 'LIFECYCLE_DAY7',
  season_change: 'SEASON_CHANGE',
};

function templateIdForTopic(topic) {
  var key = TOPIC_TEMPLATE_KEYS[topic];
  if (!key) return '';
  var templates = config.SUBSCRIBE_TEMPLATES || {};
  var id = templates[key];
  return typeof id === 'string' ? id.trim() : '';
}

function resolveTemplateIds(topics) {
  var seen = {};
  var ids = [];
  (Array.isArray(topics) ? topics : []).forEach(function (topic) {
    if (ids.length >= MAX_TEMPLATES_PER_REQUEST) return;
    var id = templateIdForTopic(topic);
    if (!id || seen[id]) return;
    seen[id] = true;
    ids.push(id);
  });
  return ids;
}

/**
 * 请求指定通知主题的微信订阅授权；最多请求 3 个模板。
 * cb(result)：result 为微信订阅结果（含各模板 accept/reject）；
 * 未配置模板或接口不可用时传 { skipped: true }；接口失败时传 null。
 */
function requestSubscriptionForTopics(topics, cb) {
  var done = function (result) {
    if (cb) cb(result);
  };
  if (!wx.requestSubscribeMessage) {
    done({ skipped: true });
    return;
  }
  var ids = resolveTemplateIds(topics);
  if (ids.length === 0) {
    done({ skipped: true }); // 模板未配置（功能未启用）
    return;
  }
  var settled = false;
  var timer = null;
  function once(result) {
    if (settled) return;
    settled = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    done(result);
  }
  timer = setTimeout(function () { once(null); }, SUBSCRIBE_TIMEOUT_MS);
  try {
    wx.requestSubscribeMessage({
      tmplIds: ids,
      success: function (res) { once(res); },
      fail: function () { once(null); },
      complete: function () {},
    });
  } catch (e) {
    once(null);
  }
}

/**
 * 汇总订阅授权结果，便于页面提示哪些主题已授权/被拒绝。
 */
function summarizeSubscriptionResult(result, topics) {
  var requestedIds = resolveTemplateIds(topics);
  var requested = [];
  var accepted = [];
  var rejected = [];
  var unrequested = [];
  (Array.isArray(topics) ? topics : []).forEach(function (topic) {
    var id = templateIdForTopic(topic);
    if (!id) return;
    if (requestedIds.indexOf(id) === -1) {
      if (unrequested.indexOf(topic) === -1) unrequested.push(topic);
      return;
    }
    requested.push(topic);
    if (!result || result.skipped) return;
    if (result[id] === 'accept') accepted.push(topic);
    else if (result[id] === 'reject') rejected.push(topic);
  });
  return {
    requested: requested,
    accepted: accepted,
    rejected: rejected,
    unrequested: unrequested,
    skipped: !result || result.skipped === true,
    failed: result === null,
  };
}

/**
 * 兼容旧调用：请求「报告完成通知」+「复测提醒」订阅授权
 * cb(result)：result 为微信订阅结果（含各模板 accept/reject）；未配置模板或接口不可用时传 { skipped: true }；
 * 接口失败时传 null。无论结果如何都回调，不阻断主流程。
 */
function requestSubscription(cb) {
  requestSubscriptionForTopics(['report_ready', 'retest'], cb);
}

module.exports = {
  requestSubscription: requestSubscription,
  requestSubscriptionForTopics: requestSubscriptionForTopics,
  summarizeSubscriptionResult: summarizeSubscriptionResult,
  templateIdForTopic: templateIdForTopic,
};
