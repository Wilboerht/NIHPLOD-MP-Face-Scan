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
    showDetail: false,
    detailLoading: false,
    detailError: '',
    detail: null,
    trackingLoading: false,
    trackingMessage: '',
    trackingRoutes: [],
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
      url: '/api/oauth/points/redemptions?offset=0',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      var data = pointsUi.unwrap(res);
      self.setData({
        loading: false,
        rows: (Array.isArray(data.redemptions) ? data.redemptions : []).map(pointsUi.mapRedemptionRow),
        hasMore: !!data.hasMore,
        total: Number(data.total) || 0,
      });
    }).catch(function (err) {
      self.setData({
        loading: false,
        error: (err && err.message) || '兑换记录加载失败，请稍后重试',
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
      url: '/api/oauth/points/redemptions?offset=' + self.data.rows.length,
      method: 'GET',
      showError: false,
    }).then(function (res) {
      var data = pointsUi.unwrap(res);
      var existing = {};
      self.data.rows.forEach(function (row) { existing[row.id] = true; });
      var additions = (Array.isArray(data.redemptions) ? data.redemptions : [])
        .map(pointsUi.mapRedemptionRow)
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

  onOpenDetail: function (e) {
    var id = e.currentTarget.dataset.id;
    if (!id) return;
    this.setData({
      showDetail: true,
      detailLoading: true,
      detailError: '',
      detail: null,
      trackingLoading: false,
      trackingMessage: '',
      trackingRoutes: [],
    });
    this.loadDetail(id);
    this.loadTracking(id);
  },

  onCloseDetail: function () {
    this.setData({ showDetail: false, detail: null, trackingRoutes: [] });
  },

  loadDetail: function (id) {
    var self = this;
    request({
      base: 'official',
      url: '/api/oauth/points/redemptions/' + encodeURIComponent(id),
      method: 'GET',
      showError: false,
    }).then(function (res) {
      var item = pointsUi.unwrap(res);
      if (!item || typeof item !== 'object') throw new Error('兑换详情加载失败');
      self.setData({
        detailLoading: false,
        detailError: '',
        detail: {
          id: item.id,
          productName: item.productName || '礼品',
          imageUrl: pointsUi.resolveImageUrl(item.image || ''),
          statusText: pointsUi.REDEMPTION_STATUS_LABELS[item.status] || item.status || '',
          statusTone: item.status === 'PENDING' ? 'pending' : item.status === 'FULFILLED' ? 'fulfilled' : item.status === 'CANCELLED' ? 'cancelled' : 'other',
          pointsText: pointsUi.formatPoints(item.points || 0) + ' 积分',
          pointsNumber: pointsUi.formatPoints(item.points || 0),
          priceText: typeof item.priceYuan === 'number' ? '参考价 ¥' + pointsUi.formatPoints(item.priceYuan) : '',
          createdText: pointsUi.formatDateTime(item.createdAt),
          recipient: item.recipient || '',
          phoneMasked: pointsUi.maskPhone(item.phone || ''),
          address: item.address || '',
          carrier: item.carrier || '',
          waybillNo: item.waybillNo || '',
          fulfilledText: item.fulfilledAt ? pointsUi.formatDateTime(item.fulfilledAt) : '',
          cancelNote: item.cancelNote || '',
          afterSalesReason: item.afterSalesReason || '',
          afterSalesReviewNote: item.afterSalesReviewNote || '',
          refundedText: typeof item.refundedPoints === 'number' && item.refundedPoints > 0
            ? '已退款 ' + pointsUi.formatPoints(item.refundedPoints) + ' 积分'
            : '',
        },
      });
    }).catch(function (err) {
      self.setData({
        detailLoading: false,
        detailError: (err && err.message) || '兑换详情加载失败，请稍后重试',
      });
    });
  },

  loadTracking: function (id) {
    var self = this;
    self.setData({ trackingLoading: true, trackingMessage: '', trackingRoutes: [] });
    request({
      base: 'official',
      url: '/api/oauth/points/redemptions/' + encodeURIComponent(id) + '/tracking',
      method: 'GET',
      timeout: 15000,
      showError: false,
    }).then(function (res) {
      var data = pointsUi.unwrap(res);
      var routes = (Array.isArray(data.routes) ? data.routes : []).slice().reverse().map(function (route, index) {
        return {
          key: String(index),
          time: pointsUi.formatDateTime(route.time) || route.time || '',
          description: route.description || '',
          location: route.location || '',
        };
      });
      var message = '';
      if (!data.supported) message = '物流查询暂不可用，可凭运单号到顺丰官网查询';
      else if (data.error) message = data.error;
      self.setData({
        trackingLoading: false,
        trackingMessage: message,
        trackingRoutes: routes,
      });
    }).catch(function (err) {
      self.setData({
        trackingLoading: false,
        trackingMessage: (err && err.message) || '物流轨迹加载失败，请稍后重试',
        trackingRoutes: [],
      });
    });
  },

  onCopyWaybill: function () {
    var waybillNo = this.data.detail && this.data.detail.waybillNo;
    if (!waybillNo) return;
    wx.setClipboardData({
      data: waybillNo,
      success: function () {
        wx.showToast({ title: '运单号已复制', icon: 'none' });
      },
    });
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  onGoMall: function () {
    wx.navigateBack({
      delta: 1,
      fail: function () {
        wx.redirectTo({ url: '/pages/points/points' });
      },
    });
  },
});
