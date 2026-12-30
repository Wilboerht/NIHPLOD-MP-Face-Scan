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
    trackingFailed: false,
    trackingRoutes: [],
    detailId: '',
  },

  onLoad: function () {
    this._unloaded = false;
    this._listSeq = 0;
    this._detailSeq = 0;
    this._trackingSeq = 0;
  },

  onUnload: function () {
    this._unloaded = true;
    this._listSeq += 1;
    this._detailSeq += 1;
    this._trackingSeq += 1;
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this.setData({ loading: false, notLoggedIn: true, rows: [] });
      return;
    }
    this.setData({ notLoggedIn: false });
    this.refresh({ silent: this.data.rows.length > 0 });
  },

  onPullDownRefresh: function () {
    this.refresh({ silent: true }).then(function () {
      if (wx.stopPullDownRefresh) wx.stopPullDownRefresh();
    }).catch(function () {
      if (wx.stopPullDownRefresh) wx.stopPullDownRefresh();
    });
  },

  onReachBottom: function () {
    this.loadMore();
  },

  refresh: function (options) {
    var self = this;
    var silent = !!(options && options.silent) && this.data.rows.length > 0;
    var seq = ++this._listSeq;
    if (!silent) self.setData({ loading: true, error: '', loadMoreError: '', loadingMore: false });
    else self.setData({ loadMoreError: '' });
    return request({
      base: 'official',
      url: '/api/oauth/points/redemptions?offset=0',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (self._unloaded || seq !== self._listSeq) return;
      var data = pointsUi.unwrap(res);
      self.setData({
        loading: false,
        error: '',
        rows: (Array.isArray(data.redemptions) ? data.redemptions : []).map(pointsUi.mapRedemptionRow),
        hasMore: !!data.hasMore,
        total: Number(data.total) || 0,
      });
    }).catch(function (err) {
      if (self._unloaded || seq !== self._listSeq) return;
      if (silent) {
        self.setData({ loading: false });
        wx.showToast({ title: '刷新失败，请稍后重试', icon: 'none' });
        return;
      }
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
    var seq = ++this._listSeq;
    self.setData({ loadingMore: true, loadMoreError: '' });
    request({
      base: 'official',
      url: '/api/oauth/points/redemptions?offset=' + self.data.rows.length,
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (self._unloaded || seq !== self._listSeq) return;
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
      if (self._unloaded || seq !== self._listSeq) return;
      self.setData({
        loadingMore: false,
        loadMoreError: (err && err.message) || '加载更多失败，请重试',
      });
    });
  },

  onOpenDetail: function (e) {
    var id = e.currentTarget.dataset.id;
    if (!id) return;
    this._detailSeq += 1;
    this._trackingSeq += 1;
    this.setData({
      showDetail: true,
      detailId: id,
      detailLoading: true,
      detailError: '',
      detail: null,
      trackingLoading: false,
      trackingMessage: '',
      trackingFailed: false,
      trackingRoutes: [],
    });
    this.loadDetail(id);
  },

  onCloseDetail: function () {
    this._detailSeq += 1;
    this._trackingSeq += 1;
    this.setData({
      showDetail: false,
      detailId: '',
      detail: null,
      detailLoading: false,
      detailError: '',
      trackingLoading: false,
      trackingFailed: false,
      trackingRoutes: [],
    });
  },

  onRetryDetail: function () {
    var id = this.data.detailId;
    if (!id || this.data.detailLoading) return;
    this.setData({
      detailLoading: true,
      detailError: '',
      detail: null,
      trackingLoading: false,
      trackingFailed: false,
      trackingMessage: '',
      trackingRoutes: [],
    });
    this.loadDetail(id);
  },

  onRetryTracking: function () {
    var id = this.data.detailId;
    if (!id || this.data.trackingLoading) return;
    this.loadTracking(id);
  },

  loadDetail: function (id) {
    var self = this;
    var seq = ++this._detailSeq;
    request({
      base: 'official',
      url: '/api/oauth/points/redemptions/' + encodeURIComponent(id),
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (self._unloaded || seq !== self._detailSeq || self.data.detailId !== id) return;
      var item = pointsUi.unwrap(res);
      if (!item || typeof item !== 'object') throw new Error('兑换详情加载失败');
      var detail = {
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
      };
      self.setData({
        detailLoading: false,
        detailError: '',
        detail: detail,
      });
      if (detail.waybillNo) self.loadTracking(id);
    }).catch(function (err) {
      if (self._unloaded || seq !== self._detailSeq || self.data.detailId !== id) return;
      self.setData({
        detailLoading: false,
        detailError: (err && err.message) || '兑换详情加载失败，请稍后重试',
      });
    });
  },

  loadTracking: function (id) {
    var self = this;
    var seq = ++this._trackingSeq;
    self.setData({ trackingLoading: true, trackingMessage: '', trackingFailed: false, trackingRoutes: [] });
    request({
      base: 'official',
      url: '/api/oauth/points/redemptions/' + encodeURIComponent(id) + '/tracking',
      method: 'GET',
      timeout: 15000,
      showError: false,
    }).then(function (res) {
      if (self._unloaded || seq !== self._trackingSeq || self.data.detailId !== id) return;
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
        trackingFailed: false,
        trackingRoutes: routes,
      });
    }).catch(function (err) {
      if (self._unloaded || seq !== self._trackingSeq || self.data.detailId !== id) return;
      self.setData({
        trackingLoading: false,
        trackingMessage: (err && err.message) || '物流轨迹加载失败，请稍后重试',
        trackingFailed: true,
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
      fail: function () {
        wx.showToast({ title: '复制失败，请重试', icon: 'none' });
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
