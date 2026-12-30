var request = require('../../utils/request.js').request;
var subscribe = require('../../utils/subscribe.js');
var definePage = require('../../utils/page.js').definePage;

var DESCRIPTIONS = {
  report_ready: '测肤报告生成后，通过微信通知你及时查看。',
  retest: '建议复测周期到达时，提醒你关注肌肤变化。',
};

var TOPIC_GROUPS = [
  { key: 'service', title: '服务类通知', hint: '默认开启', topics: ['report_ready', 'retest'] },
];

function toGroupItem(found) {
  var unavailable = found.available === false;
  return {
    topic: found.topic,
    label: found.label,
    description: found.description || '',
    enabled: unavailable ? false : !!found.enabled,
    available: !unavailable,
    tag: unavailable ? (found.tag || '暂未开通') : '',
  };
}

function buildGroups(preferences) {
  var list = Array.isArray(preferences) ? preferences : [];
  var groups = [];
  var grouped = {};
  TOPIC_GROUPS.forEach(function (group) {
    var items = [];
    group.topics.forEach(function (topic) {
      var found = list.filter(function (item) { return item.topic === topic; })[0];
      if (found) {
        grouped[topic] = true;
        items.push(toGroupItem(found));
      }
    });
    if (items.length) groups.push({ key: group.key, title: group.title, hint: group.hint, items: items });
  });
  var others = list.filter(function (item) { return !grouped[item.topic]; }).map(toGroupItem);
  if (others.length) groups.push({ key: 'other', title: '其他通知', hint: '', items: others });
  return { groups: groups, unavailableText: '' };
}

function mapPreferences(list) {
  return (Array.isArray(list) ? list : []).map(function (item) {
    var reason = item.unavailableReason || '该通知渠道暂未开通';
    return {
      topic: item.topic,
      label: item.label || item.topic,
      enabled: item.available === false ? false : !!item.enabled,
      customized: !!item.customized,
      available: item.available !== false,
      description: item.available === false
        ? reason
        : (DESCRIPTIONS[item.topic] || ''),
      tag: item.available === false
        ? (reason === '该通知渠道暂未开通' ? '暂未开通' : '暂不可用')
        : '',
    };
  });
}

function enabledAvailableTopics(preferences) {
  return (Array.isArray(preferences) ? preferences : [])
    .filter(function (item) { return item.available !== false && item.enabled; })
    .map(function (item) { return item.topic; });
}

/**
 * @returns {{ title: string, icon: 'none' | 'success' }}
 */
function describeSubscription(subscribeResult, topics) {
  var summary = subscribe.summarizeSubscriptionResult(subscribeResult, topics);
  if (summary.unrequested.length > 0) {
    return { title: '已保存，部分通知请再次点击下方按钮授权', icon: 'none' };
  }
  if (summary.failed) {
    return { title: '已保存，微信订阅授权失败，请稍后重新授权', icon: 'none' };
  }
  if (summary.rejected.length > 0) {
    return {
      title: summary.accepted.length > 0
        ? '已保存，部分通知已授权微信订阅'
        : '已保存，但未授权微信订阅，可能收不到提醒',
      icon: 'none',
    };
  }
  if (summary.skipped) {
    return { title: '通知偏好已保存', icon: 'success' };
  }
  if (summary.accepted.length > 0) {
    return { title: '通知偏好已保存，已授权微信通知', icon: 'success' };
  }
  return { title: '通知偏好已保存，未获取到微信订阅授权', icon: 'none' };
}

definePage({
  data: {
    assetBase: require('../../config.js').ADVISORY_BASE_URL,
    loading: true,
    error: '',
    saveError: '',
    preferences: [],
    groups: [],
    unavailableText: '',
    dirty: false,
    saving: false,
    subscribing: false,
  },

  onLoad: function () {
    this._unloaded = false;
    this._loadSeq = 0;
    this._subscribeAttempted = false;
    this._lastSubscribeResult = null;
    this.load();
  },

  onUnload: function () {
    this._unloaded = true;
  },

  load: function () {
    var self = this;
    var seq = ++this._loadSeq;
    self.setData({ loading: true, error: '', saveError: '' });
    request({
      base: 'advisory',
      url: '/api/account/notifications',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (self._unloaded || seq !== self._loadSeq) return;
      if (!res || res.success === false || !Array.isArray(res.preferences)) {
        throw new Error('通知偏好加载失败，请稍后重试');
      }
      var preferences = mapPreferences(res.preferences);
      var grouped = buildGroups(preferences);
      self._subscribePendingTopics = [];
      self._subscribeAttempted = false;
      self._lastSubscribeResult = null;
      self.setData({
        loading: false,
        error: '',
        preferences: preferences,
        groups: grouped.groups,
        unavailableText: grouped.unavailableText,
        dirty: false,
      });
    }).catch(function (err) {
      if (self._unloaded || seq !== self._loadSeq) return;
      self.setData({
        loading: false,
        error: (err && err.message) || '通知偏好加载失败，请稍后重试',
      });
    });
  },

  onTogglePreference: function (e) {
    var topic = e.currentTarget.dataset.topic;
    var enabled = !!(e && e.detail && e.detail.value);
    this.applyPreference(topic, enabled);
  },

  onToggle: function (e) {
    var topic = e.currentTarget.dataset.topic;
    var target = this.data.preferences.filter(function (item) { return item.topic === topic; })[0];
    if (!target) return;
    this.applyPreference(topic, !target.enabled);
  },

  applyPreference: function (topic, enabled) {
    if (!topic || this.data.saving) return;
    var target = this.data.preferences.filter(function (item) { return item.topic === topic; })[0];
    if (target && target.available === false) {
      wx.showToast({ title: target.description || '该通知渠道暂未开通', icon: 'none' });
      return;
    }
    this._subscribePendingTopics = [];
    this._subscribeAttempted = false;
    this._lastSubscribeResult = null;
    var preferences = this.data.preferences.map(function (item) {
      return item.topic === topic ? Object.assign({}, item, { enabled: enabled }) : item;
    });
    this.setData({
      preferences: preferences,
      groups: buildGroups(preferences).groups,
      dirty: true,
      saveError: '',
    });
  },

  onSave: function () {
    var self = this;
    if (self.data.saving || self.data.subscribing || !self.data.dirty) return;
    self.setData({ saving: true, saveError: '' });
    var topics = enabledAvailableTopics(self.data.preferences);
    if (self._subscribeAttempted) {
      self.persistPreferences(self._lastSubscribeResult, topics);
      return;
    }
    self._subscribeAttempted = true;
    // 必须在本次点击调用栈内触发订阅授权，再保存偏好
    subscribe.requestSubscriptionForTopics(topics, function (result) {
      if (self._unloaded) return;
      self._lastSubscribeResult = result;
      self.persistPreferences(result, topics);
    });
  },

  persistPreferences: function (subscribeResult, topics) {
    var self = this;
    var payload = self.data.preferences.map(function (item) {
      return { topic: item.topic, enabled: !!item.enabled };
    });
    request({
      base: 'advisory',
      url: '/api/account/notifications',
      method: 'PUT',
      showError: false,
      data: { preferences: payload },
    }).then(function (res) {
      if (self._unloaded) return;
      if (!res || res.success === false || !Array.isArray(res.preferences)) {
        throw new Error('通知偏好保存失败，请稍后重试');
      }
      var preferences = mapPreferences(res.preferences);
      var grouped = buildGroups(preferences);
      self._subscribeAttempted = false;
      self._lastSubscribeResult = null;
      self.setData({
        preferences: preferences,
        groups: grouped.groups,
        unavailableText: grouped.unavailableText,
        dirty: false,
        saving: false,
      });
      var summary = subscribe.summarizeSubscriptionResult(subscribeResult, topics);
      // 记住尚未请求的模板批次（单次最多 3 个），供“重新授权”按钮下一轮使用
      self._subscribePendingTopics = summary.failed ? topics.slice() : summary.unrequested.slice();
      var feedback = describeSubscription(subscribeResult, topics);
      wx.showToast({ title: feedback.title, icon: feedback.icon, duration: 2500 });
    }).catch(function (err) {
      if (self._unloaded) return;
      self.setData({
        saving: false,
        saveError: (err && err.message) || '通知偏好保存失败，请稍后重试',
      });
    });
  },

  onResubscribe: function () {
    var self = this;
    if (this.data.saving || this.data.subscribing) return;
    var enabled = enabledAvailableTopics(self.data.preferences);
    if (enabled.length === 0) {
      wx.showToast({ title: '请先开启需要微信授权的通知', icon: 'none' });
      return;
    }
    var pending = (self._subscribePendingTopics || []).filter(function (topic) {
      return enabled.indexOf(topic) !== -1;
    });
    if (pending.length === 0) pending = enabled.slice();
    this.setData({ subscribing: true });
    subscribe.requestSubscriptionForTopics(pending, function (result) {
      if (self._unloaded) return;
      self.setData({ subscribing: false });
      var summary = subscribe.summarizeSubscriptionResult(result, pending);
      self._subscribePendingTopics = summary.failed ? pending.slice() : summary.unrequested.slice();
      if (summary.requested.length === 0) {
        wx.showToast({ title: '当前通知渠道暂未开通', icon: 'none' });
      } else if (summary.failed) {
        wx.showToast({ title: '订阅授权失败，请稍后重试', icon: 'none' });
      } else if (summary.unrequested.length > 0) {
        var prefix = summary.rejected.length > 0 ? '部分未授权，' : (summary.accepted.length > 0 ? '已授权本批，' : '');
        wx.showToast({ title: prefix + '还有' + summary.unrequested.length + '项请再次点击授权', icon: 'none', duration: 2500 });
      } else if (summary.rejected.length > 0) {
        wx.showToast({ title: '部分通知未授权，可再次点击授权', icon: 'none', duration: 2500 });
      } else if (summary.accepted.length > 0) {
        wx.showToast({ title: '已授权微信通知', icon: 'success' });
      } else {
        wx.showToast({ title: '未获取到微信订阅授权', icon: 'none' });
      }
    });
  },
});
