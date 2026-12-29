var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var util = require('../../utils/util.js');
var uploadMod = require('../../utils/upload.js');
var secureImage = require('../../utils/secure-image.js');
var uuid = require('../../utils/uuid.js').uuid;
var definePage = require('../../utils/page.js').definePage;

var MAX_IMAGES = 3;
var CHANNEL_OPTIONS = [
  { value: 'TMALL', label: '天猫国际' },
  { value: 'DOUYIN', label: '抖音商城' },
  { value: 'XIAOHONGSHU', label: '小红书' },
  { value: 'WECHAT_SHOP', label: '微信小店' },
  { value: 'OFFLINE', label: '线下专柜' },
  { value: 'DEALER', label: '经销渠道' },
  { value: 'OTHER', label: '其它' },
];

function hashDraft(value) {
  var hash = 5381;
  var text = String(value || '');
  for (var i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

function requestIdStorageKey(fingerprint) {
  var user = auth.getUser() || {};
  return 'mp_spent_request_id_' + String(user.id || 'guest') + '_' + hashDraft(fingerprint);
}

// 幂等键绑定表单内容：同内容重试复用（网络失败重提不重复建单），修改任意字段自动换新键
function getOrCreateRequestId(fingerprint) {
  var key = requestIdStorageKey(fingerprint);
  try {
    var saved = wx.getStorageSync(key);
    if (typeof saved === 'string' && saved) return saved;
  } catch (e) {}
  var created = 'sp_' + Date.now().toString(36) + '_' + uuid();
  try { wx.setStorageSync(key, created); } catch (e) {}
  return created;
}

function clearRequestId(fingerprint) {
  try { wx.removeStorageSync(requestIdStorageKey(fingerprint)); } catch (e) {}
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    loading: true,
    sessionError: '',
    pendingBlocked: false,
    channelOptions: CHANNEL_OPTIONS.map(function (o) { return o.label; }),
    channelIndex: 0,
    isDealer: false,
    isOther: false,
    dealerName: '',
    orderNo: '',
    amount: '',
    note: '',
    purchasedAt: '',
    today: '',
    images: [],
    maxImages: MAX_IMAGES,
    uploading: false,
    saving: false,
    errorField: '',
    error: '',
  },

  onLoad: function () {
    this.setData({ today: util.clientDateStr(new Date()) });
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this.setData({ loading: false, sessionError: '请先登录后提交补录申请' });
      return;
    }
    this.setData({ loading: false, sessionError: '' });
    this.checkPending();
  },

  checkPending: function () {
    var self = this;
    request({
      base: 'official',
      url: '/api/oauth/spent-adjustments',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      var data = (res && res.data) || {};
      var blocked = typeof data.canSubmit === 'boolean' ? !data.canSubmit : false;
      self.setData({ pendingBlocked: blocked });
    }).catch(function () {});
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  onGoHistory: function () {
    wx.redirectTo({ url: '/pages/spent-adjustments/spent-adjustments' });
  },

  onChannelChange: function (e) {
    var index = Number(e.detail.value) || 0;
    var option = CHANNEL_OPTIONS[index] || CHANNEL_OPTIONS[0];
    this.setData({
      channelIndex: index,
      isDealer: option.value === 'DEALER',
      isOther: option.value === 'OTHER',
      error: '',
      errorField: '',
    });
  },

  onDealerInput: function (e) {
    this.setData({ dealerName: (e.detail.value || '').slice(0, 50), error: '', errorField: '' });
  },

  onOrderInput: function (e) {
    this.setData({ orderNo: (e.detail.value || '').slice(0, 64), error: '', errorField: '' });
  },

  onAmountInput: function (e) {
    // 消费金额仅接受整数元（与主站 schema 对齐，避免小数被后端拒绝）
    var raw = String(e.detail.value || '').replace(/[^\d]/g, '');
    this.setData({ amount: raw.slice(0, 7), error: '', errorField: '' });
  },

  onDateChange: function (e) {
    this.setData({ purchasedAt: String(e.detail.value || ''), error: '', errorField: '' });
  },

  onClearDate: function () {
    this.setData({ purchasedAt: '' });
  },

  onNoteInput: function (e) {
    this.setData({ note: (e.detail.value || '').slice(0, 500) });
  },

  onChooseImages: function () {
    var self = this;
    if (self.data.uploading) return;
    var remaining = MAX_IMAGES - self.data.images.length;
    if (remaining <= 0) return;
    wx.chooseMedia({
      count: remaining,
      mediaType: ['image'],
      sizeType: ['compressed'],
      success: function (res) {
        var files = (res && res.tempFiles) || [];
        if (!files.length) return;
        self.uploadFiles(files.map(function (f) { return f.tempFilePath; }).filter(Boolean));
      },
      fail: function () {},
    });
  },

  uploadFiles: function (paths) {
    var self = this;
    if (!paths.length) return;
    self.setData({ uploading: true, error: '' });
    var images = self.data.images.slice();
    var index = 0;
    function next() {
      if (index >= paths.length) {
        self.setData({ uploading: false, images: images });
        return;
      }
      var path = paths[index++];
      uploadMod.uploadSpentProof(path).then(function (data) {
        var raw = data && typeof data.url === 'string' ? data.url : '';
        if (!raw) throw new Error('凭证上传失败，请重试');
        return secureImage.resolveSpentProofImage(raw).then(function (display) {
          images.push({ raw: raw, display: display || '', failed: !display });
          self.setData({ images: images.slice() });
          next();
        });
      }).catch(function (err) {
        self.setData({
          uploading: false,
          error: (err && err.message) || '凭证上传失败，请重试',
        });
      });
    }
    next();
  },

  onRemoveImage: function (e) {
    var index = Number(e.currentTarget.dataset.index);
    var images = this.data.images.slice();
    if (index >= 0 && index < images.length) {
      images.splice(index, 1);
      this.setData({ images: images });
    }
  },

  onPreviewImage: function (e) {
    var url = e.currentTarget.dataset.url;
    if (!url) return;
    wx.previewImage({ current: url, urls: [url] });
  },

  onSubmit: function () {
    var self = this;
    if (self.data.saving || self.data.uploading) return;
    if (!auth.isLoggedIn()) {
      self.setData({ sessionError: '请先登录后提交补录申请' });
      return;
    }
    if (self.data.pendingBlocked) {
      wx.showToast({ title: '已有待审核申请，暂不可提交', icon: 'none' });
      return;
    }
    var option = CHANNEL_OPTIONS[self.data.channelIndex] || CHANNEL_OPTIONS[0];
    var dealerName = (self.data.dealerName || '').trim();
    var orderNo = (self.data.orderNo || '').trim();
    if (option.value === 'DEALER' && !dealerName) {
      self.setData({ error: '请填写经销商名称', errorField: 'dealerName' });
      return;
    }
    if (!orderNo) {
      self.setData({ error: '请填写订单号或小票号', errorField: 'orderNo' });
      return;
    }
    var amountClaimed;
    if (self.data.amount) {
      amountClaimed = Number(self.data.amount);
      if (!isFinite(amountClaimed) || Math.floor(amountClaimed) !== amountClaimed ||
          amountClaimed < 1 || amountClaimed > 1000000) {
        self.setData({ error: '申报金额需为 1-1,000,000 的整数（元）', errorField: 'amount' });
        return;
      }
    }
    var basePayload = {
      channel: option.value,
      orderNo: orderNo,
    };
    if (dealerName) basePayload.dealerName = dealerName;
    if (amountClaimed !== undefined) basePayload.amountClaimed = amountClaimed;
    if (self.data.purchasedAt) basePayload.purchasedAt = self.data.purchasedAt;
    if (self.data.note.trim()) basePayload.note = self.data.note.trim();
    if (self.data.images.length) basePayload.images = self.data.images.map(function (img) { return img.raw; });
    var fingerprint = JSON.stringify(basePayload);
    var payload = Object.assign({ requestId: getOrCreateRequestId(fingerprint) }, basePayload);

    self.setData({ saving: true, error: '', errorField: '' });
    request({
      base: 'official',
      url: '/api/oauth/spent-adjustments',
      method: 'POST',
      showError: false,
      data: payload,
    }).then(function (res) {
      self.setData({ saving: false });
      if (res && res.success === false) {
        throw new Error((res.error && res.error.message) || '提交失败，请稍后重试');
      }
      clearRequestId(fingerprint);
      wx.showToast({ title: '申请已提交，等待审核', icon: 'success' });
      setTimeout(function () {
        wx.redirectTo({ url: '/pages/spent-adjustments/spent-adjustments' });
      }, 700);
    }).catch(function (err) {
      self.setData({
        saving: false,
        error: (err && err.message) || '提交失败，请稍后重试',
      });
    });
  },
});
