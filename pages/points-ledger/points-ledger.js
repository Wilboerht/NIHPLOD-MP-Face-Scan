var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var definePage = require('../../utils/page.js').definePage;
var pointsUi = require('../../utils/points-ui.js');

definePage({
  data: {
    assetBase: require('../../config.js').ADVISORY_BASE_URL,
    loading: true,
    loadingMore: false,
    notLoggedIn: false,
    error: '',
    loadMoreError: '',
    rows: [],
    hasMore: false,
    total: 0,
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this.setData({ loading: false, notLoggedIn: true, rows: [] });
      return;
    }
    this.setData({ notLoggedIn: false });
    this.refresh();
  },

  onPullDownRefresh: function () {
    this.refresh().then(function () {
      if (wx.stopPullDownRefresh) wx.stopPullDownRefresh();
    }).catch(function () {
      if (wx.stopPullDownRefresh) wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    this.loadMore();
  },

  refresh: function () {
    var self = this;
    self.setData({ loading: true, error: '', loadMoreError: '', loadingMore: false });
    return request({
      base: 'official',
      url: '/api/oauth/points/ledger?offset=0',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      var data = pointsUi.unwrap(res);
      self.setData({
        loading: false,
        rows: (Array.isArray(data.items) ? data.items : []).map(pointsUi.mapLedgerRow),
        hasMore: !!data.hasMore,
        total: Number(data.total) || 0,
      });
    }).catch(function (err) {
      self.setData({
        loading: false,
        error: (err && err.message) || '积分明细加载失败，请稍后重试',
      });
    });
  },

  loadMore: function () {
    var self = this;
    if (self.data.loading || self.data.loadingMore || !self.data.hasMore) return;
    if (!auth.isLoggedIn()) return;
    self.setData({ loadingMore: true, loadMoreError: '' });
    request({
      base: 'official',
      url: '/api/oauth/points/ledger?offset=' + self.data.rows.length,
      method: 'GET',
      showError: false,
    }).then(function (res) {
      var data = pointsUi.unwrap(res);
      var existing = {};
      self.data.rows.forEach(function (row) { existing[row.id] = true; });
      var additions = (Array.isArray(data.items) ? data.items : [])
        .map(pointsUi.mapLedgerRow)
        .filter(function (row) { return !existing[row.id]; });
      self.setData({
        rows: self.data.rows.concat(additions),
        hasMore: !!data.hasMore,
        total: Number(data.total) || self.data.total,
        loadingMore: false,
      });
    }).catch(function (err) {
      self.setData({
        loadingMore: false,
        loadMoreError: (err && err.message) || '加载更多失败，请重试',
      });
    });
  },

  onCopyReference: function (e) {
    var reference = e.currentTarget.dataset.reference;
    if (!reference) return;
    wx.setClipboardData({
      data: reference,
      success: function () {
        wx.showToast({ title: '流水号已复制', icon: 'none' });
      },
    });
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },
});
