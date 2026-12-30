var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var config = require('../../config.js');
var secureImage = require('../../utils/secure-image.js');
var definePage = require('../../utils/page.js').definePage;

var CHANNEL_LABELS = {
  TMALL: '天猫国际',
  DOUYIN: '抖音商城',
  XIAOHONGSHU: '小红书',
  WECHAT_SHOP: '微信小店',
  OFFLINE: '线下专柜',
  DEALER: '经销渠道',
  OTHER: '其它',
  JD: '京东',
  MINIPROGRAM: '微信小程序',
};

var STATUS_LABELS = {
  PENDING: '待审核',
  APPROVED: '已通过',
  REJECTED: '已驳回',
};

function pad2(n) {
  return n < 10 ? '0' + n : '' + n;
}

function formatDate(value) {
  if (!value) return '';
  var d = new Date(value);
  if (isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function formatCalendarDate(value) {
  if (!value) return '';
  var d = new Date(value);
  if (isNaN(d.getTime())) return '';
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
}

function formatNumber(value) {
  if (typeof value !== 'number' || !isFinite(value)) return '';
  var parts = String(value).split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return parts.join('.');
}

function proofDisplayUrl(raw) {
  if (typeof raw !== 'string' || !raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.indexOf('/uploads/spent-adjustments/') === 0) return '';
  if (raw.indexOf('/') === 0) return config.OFFICIAL_BASE_URL.replace(/\/+$/, '') + raw;
  return '';
}

function mapApplication(item) {
  var images = Array.isArray(item.images) ? item.images : [];
  var amountText = typeof item.amountClaimed === 'number' ? '¥' + formatNumber(item.amountClaimed) : '';
  var reviewAmount = typeof item.reviewAmount === 'number' && isFinite(item.reviewAmount) ? item.reviewAmount : null;
  var reviewText = '';
  var reviewAmountText = '';
  var rejectNote = '';
  if (item.status === 'APPROVED' && reviewAmount !== null) {
    reviewAmountText = '已入账 ¥' + formatNumber(reviewAmount);
    reviewText = '已核定 ¥' + formatNumber(reviewAmount);
  } else if (item.status === 'REJECTED' && item.reviewNote) {
    rejectNote = '驳回原因：' + item.reviewNote;
    reviewText = rejectNote;
  }
  return {
    id: item.id,
    channel: item.channel,
    channelLabel: CHANNEL_LABELS[item.channel] || item.channel || '未知渠道',
    status: item.status,
    statusLabel: STATUS_LABELS[item.status] || item.status || '',
    orderNo: item.orderNo || '',
    dealerName: item.dealerName || '',
    amountText: amountText,
    purchasedAtText: formatCalendarDate(item.purchasedAt),
    dateText: formatDate(item.createdAt),
    note: item.note || '',
    reviewAmount: reviewAmount,
    reviewAmountText: reviewAmountText,
    rejectNote: rejectNote,
    reviewText: reviewText,
    undoText: item.undoReason ? '已撤销：' + item.undoReason : '',
    images: images.map(function (img, index) {
      var display = proofDisplayUrl(img);
      var needsPrivateLoad = !display && !!img;
      return {
        key: String(index),
        raw: img,
        display: display,
        loading: needsPrivateLoad,
        failed: false,
      };
    }),
  };
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    loading: true,
    notLoggedIn: false,
    error: '',
    rows: [],
    pendingCount: 0,
    maxPending: 2,
    canSubmit: true,
    submitText: '申请补录',
    approvedTotalText: '0',
    historyPendingCount: 0,
    historyTotalCount: 0,
    expandedImages: '',
  },

  onLoad: function () {
    this._unloaded = false;
    this._loadSeq = 0;
    this._navigating = false;
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this.setData({ loading: false, notLoggedIn: true, rows: [] });
      return;
    }
    var wasNotLoggedIn = this.data.notLoggedIn;
    this.setData({ notLoggedIn: false });
    this.load({ silent: !wasNotLoggedIn && this.data.rows.length > 0 });
  },

  onPullDownRefresh: function () {
    this.load({ silent: this.data.rows.length > 0 }).then(function () {
      if (wx.stopPullDownRefresh) wx.stopPullDownRefresh();
    }).catch(function () {
      if (wx.stopPullDownRefresh) wx.stopPullDownRefresh();
    });
  },

  load: function (options) {
    var self = this;
    var silent = !!(options && options.silent) && this.data.rows.length > 0;
    var seq = ++this._loadSeq;
    if (!silent) self.setData({ loading: true, error: '' });
    else self.setData({ error: '' });
    return request({
      base: 'official',
      url: '/api/oauth/spent-adjustments',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (self._unloaded || seq !== self._loadSeq) return;
      var data = (res && res.data) || {};
      var rows = (Array.isArray(data.applications) ? data.applications : []).map(mapApplication);
      var pendingCount = typeof data.pendingCount === 'number' ? data.pendingCount : 0;
      var maxPending = typeof data.maxPending === 'number' ? data.maxPending : 2;
      var canSubmit = typeof data.canSubmit === 'boolean' ? data.canSubmit : pendingCount < maxPending;
      var approvedTotal = rows.reduce(function (sum, row) {
        return sum + (row.status === 'APPROVED' && typeof row.reviewAmount === 'number' ? row.reviewAmount : 0);
      }, 0);
      var historyPendingCount = rows.filter(function (row) { return row.status === 'PENDING'; }).length;
      self.setData({
        loading: false,
        error: '',
        rows: rows,
        pendingCount: pendingCount,
        maxPending: maxPending,
        approvedTotalText: formatNumber(approvedTotal) || '0',
        historyPendingCount: historyPendingCount,
        historyTotalCount: rows.length,
        canSubmit: canSubmit,
        submitText: canSubmit
          ? (pendingCount > 0 ? '申请补录 · ' + pendingCount + ' 条待审' : '申请补录')
          : '待审核 ' + pendingCount + ' 条，暂不可申请',
      });
      self.resolvePrivateImages();
    }).catch(function (err) {
      if (self._unloaded || seq !== self._loadSeq) return;
      if (silent) {
        wx.showToast({ title: '刷新失败，请稍后重试', icon: 'none' });
        return;
      }
      self.setData({
        loading: false,
        error: (err && err.message) || '补录记录加载失败，请稍后重试',
      });
    });
  },

  findRowIndexById: function (rowId) {
    var rows = this.data.rows || [];
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i].id === rowId) return i;
    }
    return -1;
  },

  resolvePrivateImages: function () {
    var self = this;
    var rows = this.data.rows || [];
    rows.forEach(function (row) {
      (row.images || []).forEach(function (img, imgIndex) {
        if (!img || !img.loading || !img.raw) return;
        self.loadProofImage(row.id, imgIndex, img.raw);
      });
    });
  },

  loadProofImage: function (rowId, imgIndex, raw) {
    var self = this;
    secureImage.resolveSpentProofImage(raw).then(function (filePath) {
      if (self._unloaded) return;
      var rowIndex = self.findRowIndexById(rowId);
      if (rowIndex < 0) return;
      var row = self.data.rows[rowIndex];
      var img = row && row.images && row.images[imgIndex];
      if (!img || img.raw !== raw) return;
      var patch = {};
      patch['rows.' + rowIndex + '.images.' + imgIndex + '.display'] = filePath || '';
      patch['rows.' + rowIndex + '.images.' + imgIndex + '.failed'] = !filePath;
      patch['rows.' + rowIndex + '.images.' + imgIndex + '.loading'] = false;
      self.setData(patch);
    }).catch(function () {
      if (self._unloaded) return;
      var rowIndex = self.findRowIndexById(rowId);
      if (rowIndex < 0) return;
      var row = self.data.rows[rowIndex];
      var img = row && row.images && row.images[imgIndex];
      if (!img || img.raw !== raw) return;
      var patch = {};
      patch['rows.' + rowIndex + '.images.' + imgIndex + '.failed'] = true;
      patch['rows.' + rowIndex + '.images.' + imgIndex + '.loading'] = false;
      self.setData(patch);
    });
  },

  retryProofImage: function (rowId, imgIndex) {
    if (this._unloaded) return;
    var rowIndex = this.findRowIndexById(rowId);
    if (rowIndex < 0) return;
    var row = this.data.rows[rowIndex];
    var img = row && row.images && row.images[imgIndex];
    if (!img || !img.raw || img.loading) return;
    var patch = {};
    patch['rows.' + rowIndex + '.images.' + imgIndex + '.loading'] = true;
    patch['rows.' + rowIndex + '.images.' + imgIndex + '.failed'] = false;
    patch['rows.' + rowIndex + '.images.' + imgIndex + '.display'] = '';
    this.setData(patch);
    this.loadProofImage(rowId, imgIndex, img.raw);
  },

  onProofImageTap: function (e) {
    var dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    if (dataset.url) {
      this.onPreviewImage(e);
      return;
    }
    if (dataset.loading === true || dataset.loading === 'true') return;
    var rowId = dataset.rowId;
    var imgIndex = Number(dataset.imgIndex);
    if (!rowId || !isFinite(imgIndex)) return;
    var rowIndex = this.findRowIndexById(rowId);
    if (rowIndex < 0) return;
    var row = this.data.rows[rowIndex];
    var img = row && row.images && row.images[imgIndex];
    if (!img || img.loading) return;
    this.retryProofImage(rowId, imgIndex);
  },

  onUnload: function () {
    this._unloaded = true;
    this._loadSeq += 1;
  },

  onToggleImages: function (e) {
    var id = e.currentTarget.dataset.id;
    this.setData({ expandedImages: this.data.expandedImages === id ? '' : id });
  },

  onCreateNew: function () {
    var self = this;
    if (!this.data.canSubmit) {
      wx.showToast({ title: '最多同时 ' + this.data.maxPending + ' 条待审核', icon: 'none' });
      return;
    }
    if (this._navigating) return;
    this._navigating = true;
    wx.navigateTo({
      url: '/pages/spent-adjustment-new/spent-adjustment-new',
      fail: function () {
        wx.showToast({ title: '暂时无法进入，请重试', icon: 'none' });
      },
      complete: function () {
        setTimeout(function () { self._navigating = false; }, 300);
      },
    });
  },

  onPreviewImage: function (e) {
    var url = e.currentTarget.dataset.url;
    if (!url) return;
    wx.previewImage({
      current: url,
      urls: [url],
      fail: function () {
        wx.showToast({ title: '预览失败，请稍后重试', icon: 'none' });
      },
    });
  },

  onCopyOrder: function (e) {
    var orderNo = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.order) || '';
    if (!orderNo) return;
    wx.setClipboardData({
      data: orderNo,
      success: function () {
        wx.showToast({ title: '订单号已复制', icon: 'none' });
      },
      fail: function () {
        wx.showToast({ title: '复制失败，请重试', icon: 'none' });
      },
    });
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },
});
