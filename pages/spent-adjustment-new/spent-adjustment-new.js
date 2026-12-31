var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var util = require('../../utils/util.js');
var uploadMod = require('../../utils/upload.js');
var secureImage = require('../../utils/secure-image.js');
var uuid = require('../../utils/uuid.js').uuid;
var keyboardUtil = require('../../utils/keyboard.js');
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
    checkError: false,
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
    keyboardLift: 0,
  },

  onLoad: function () {
    this._unloaded = false;
    this._checkedOnce = false;
    this._checkSeq = 0;
    this._redirectTimer = null;
    keyboardUtil.initPageKeyboard(this);
    this.setData({ today: util.clientDateStr(new Date()) });
  },

  onHide: function () {
    keyboardUtil.resetPageKeyboard(this);
  },

  onUnload: function () {
    this._unloaded = true;
    this._checkSeq += 1;
    if (this._redirectTimer) {
      clearTimeout(this._redirectTimer);
      this._redirectTimer = null;
    }
    keyboardUtil.resetPageKeyboard(this);
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this.setData({ loading: false, sessionError: '请先登录后提交补录申请', checkError: false });
      return;
    }
    this.setData({ sessionError: '' });
    this.checkPending({ silent: this._checkedOnce });
  },

  onRetryCheck: function () {
    if (this.data.loading) return;
    this.checkPending();
  },

  checkPending: function (options) {
    var self = this;
    var silent = !!(options && options.silent) && this._checkedOnce;
    var seq = ++this._checkSeq;
    if (!silent) this.setData({ loading: true, checkError: false });
    request({
      base: 'official',
      url: '/api/oauth/spent-adjustments',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (self._unloaded || seq !== self._checkSeq) return;
      var data = (res && res.data) || {};
      var blocked = typeof data.canSubmit === 'boolean' ? !data.canSubmit : false;
      self._checkedOnce = true;
      if (self.data.saving) {
        if (!silent) self.setData({ loading: false, checkError: false });
        return;
      }
      self.setData({ loading: false, checkError: false, pendingBlocked: blocked });
    }).catch(function () {
      if (self._unloaded || seq !== self._checkSeq) return;
      if (silent) {
        if (!self.data.saving) wx.showToast({ title: '资格状态刷新失败，请稍后重试', icon: 'none' });
        return;
      }
      self.setData({ loading: false, checkError: true });
    });
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  onGoHistory: function () {
    if (this.data.saving || this.data.uploading) return;
    wx.redirectTo({
      url: '/pages/spent-adjustments/spent-adjustments',
      fail: function () {
        wx.showToast({ title: '页面跳转失败，请重试', icon: 'none' });
      },
    });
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

  onFieldFocus: function (event) {
    keyboardUtil.handleFieldFocus(this, event);
  },

  // 手动避让键盘：关闭微信自动上推，页面留在键盘下方继续绘制（避免半透明键盘透出黑色底层）
  onKeyboardHeightChange: function (event) {
    keyboardUtil.handleKeyboardHeightChange(this, event);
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
      fail: function (err) {
        var msg = (err && err.errMsg) || '';
        if (msg.indexOf('cancel') !== -1) return;
        wx.showToast({ title: '选择图片失败，请重试', icon: 'none' });
      },
    });
  },

  uploadFiles: function (paths) {
    var self = this;
    if (!paths.length || self.data.uploading) return;
    self.setData({ uploading: true, error: '' });
    var images = self.data.images.slice();
    var index = 0;
    function next() {
      if (self._unloaded) return;
      if (index >= paths.length) {
        self.setData({ uploading: false });
        return;
      }
      var path = paths[index++];
      uploadMod.uploadSpentProof(path).then(function (data) {
        if (self._unloaded) return;
        var raw = data && typeof data.url === 'string' ? data.url : '';
        if (!raw) throw new Error('凭证上传失败，请重试');
        return secureImage.resolveSpentProofImage(raw).then(function (display) {
          if (self._unloaded) return;
          images.push({ raw: raw, display: display || '', failed: !display });
          self.setData({ images: images.slice() });
          next();
        });
      }).catch(function (err) {
        if (self._unloaded) return;
        self.setData({
          uploading: false,
          error: (err && err.message) || '凭证上传失败，请重试',
        });
      });
    }
    next();
  },

  onRemoveImage: function (e) {
    if (this.data.uploading || this.data.saving) return;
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
    if (self.data.saving || self.data.uploading || self.data.loading || self.data.checkError) return;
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
      if (self._unloaded) return;
      if (res && res.success === false) {
        self.setData({
          saving: false,
          error: (res.error && res.error.message) || '提交失败，请稍后重试',
        });
        return;
      }
      clearRequestId(fingerprint);
      wx.showToast({ title: '申请已提交，等待审核', icon: 'success' });
      if (self._redirectTimer) clearTimeout(self._redirectTimer);
      self._redirectTimer = setTimeout(function () {
        self._redirectTimer = null;
        if (self._unloaded) return;
        wx.redirectTo({
          url: '/pages/spent-adjustments/spent-adjustments',
          fail: function () {
            if (self._unloaded) return;
            self.setData({ saving: false, error: '页面跳转失败，请重试' });
          },
        });
      }, 700);
    }).catch(function (err) {
      if (self._unloaded) return;
      var ambiguous = !!(err && (err.isNetworkError || err.statusCode === 0 ||
        err.statusCode === undefined || err.statusCode >= 500));
      self.setData({
        saving: false,
        error: (err && err.message) || '提交失败，请稍后重试',
      });
      if (ambiguous) {
        wx.showModal({
          title: '提交结果未知',
          content: '网络异常，暂时无法确认是否提交成功。请先到录入历史确认结果，避免重复提交。',
          confirmText: '查看记录',
          cancelText: '知道了',
          success: function (result) {
            if (result.confirm) {
              wx.redirectTo({
                url: '/pages/spent-adjustments/spent-adjustments',
                fail: function () {},
              });
            }
          },
        });
      }
    });
  },
});
