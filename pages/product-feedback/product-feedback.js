var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var util = require('../../utils/util.js');
var analytics = require('../../utils/analytics.js');
var navMetrics = require('../../utils/nav-metrics.js');
var keyboardUtil = require('../../utils/keyboard.js');
var definePage = require('../../utils/page.js').definePage;

var SKIN_FEEL_OPTIONS = [
  { value: 'light', label: '清爽' },
  { value: 'moist', label: '滋润' },
  { value: 'sticky', label: '略黏' },
  { value: 'irritating', label: '有刺激' },
];
var EFFECT_OPTIONS = [
  { value: 'improved', label: '改善明显' },
  { value: 'slight', label: '略有改善' },
  { value: 'none', label: '没有变化' },
  { value: 'worse', label: '变差' },
];

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    statusBarHeight: 20,
    navBarHeight: 44,
    contentTop: 64,
    loading: true,
    loadError: '',
    notLoggedIn: false,
    items: [],
    formOpen: false,
    selected: null,
    rating: 0,
    ratingStars: [1, 2, 3, 4, 5],
    skinFeelOptions: SKIN_FEEL_OPTIONS,
    effectOptions: EFFECT_OPTIONS,
    skinFeel: '',
    effect: '',
    repurchase: null,
    repurchaseOptions: [
      { value: 'yes', label: '愿意' },
      { value: 'no', label: '暂不' },
    ],
    note: '',
    keyboardOffset: 0,
    submitting: false,
  },

  onLoad: function () {
    var metrics = navMetrics.getNavMetrics();
    this._unloaded = false;
    this._loadSeq = 0;
    this.setData({
      statusBarHeight: metrics.statusBarHeight,
      navBarHeight: metrics.navBarHeight,
      contentTop: metrics.headerHeight,
    });
  },

  onUnload: function () {
    this._unloaded = true;
    this._loadSeq += 1;
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this.setData({ loading: false, notLoggedIn: true, items: [], formOpen: false, selected: null });
      return;
    }
    this.setData({ notLoggedIn: false });
    this.loadPending();
  },

  onPullDownRefresh: function () {
    if (!auth.isLoggedIn()) {
      wx.stopPullDownRefresh();
      return;
    }
    this.loadPending({ silent: this.data.items.length > 0 }).then(function () {
      wx.stopPullDownRefresh();
    }, function () {
      wx.stopPullDownRefresh();
    });
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  loadPending: function (options) {
    var self = this;
    var silent = !!(options && options.silent) && self.data.items.length > 0;
    var seq = ++self._loadSeq;
    if (!silent) self.setData({ loading: true, loadError: '' });
    else self.setData({ loadError: '' });
    return request({
      base: 'advisory',
      url: '/api/user/product-feedback/pending',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (self._unloaded || seq !== self._loadSeq) return;
      var items = (res && res.items) || [];
      self.setData({
        loading: false,
        items: items.map(function (item) {
          return Object.assign({}, item, {
            key: item.sessionId + '-' + item.productId,
            imageUrl: item.image ? util.absUrl(item.image) : '',
            reasonText: util.plainText(item.reason || ''),
          });
        }),
      });
    }).catch(function (err) {
      if (self._unloaded || seq !== self._loadSeq) return;
      if (silent) {
        self.setData({ loading: false });
        wx.showToast({ title: '刷新失败，请稍后重试', icon: 'none' });
        return;
      }
      self.setData({ loading: false, loadError: (err && err.message) || '加载失败，请重试' });
    });
  },

  openForm: function (e) {
    var index = Number(e.currentTarget.dataset.index);
    var item = this.data.items[index];
    if (!item) return;
    this.setData({
      formOpen: true,
      selected: item,
      rating: 0,
      skinFeel: '',
      effect: '',
      repurchase: null,
      note: '',
      keyboardOffset: 0,
    });
  },

  closeForm: function () {
    if (this.data.submitting) return;
    this.setData({ formOpen: false, selected: null, keyboardOffset: 0 });
  },

  onRating: function (e) {
    this.setData({ rating: Number(e.currentTarget.dataset.value) || 0 });
  },

  onSkinFeelTap: function (e) {
    var value = e.currentTarget.dataset.value || '';
    this.setData({ skinFeel: this.data.skinFeel === value ? '' : value });
  },

  onEffectTap: function (e) {
    var value = e.currentTarget.dataset.value || '';
    this.setData({ effect: this.data.effect === value ? '' : value });
  },

  onRepurchaseTap: function (e) {
    var value = e.currentTarget.dataset.value;
    this.setData({ repurchase: value === 'yes' ? true : value === 'no' ? false : null });
  },

  onNote: function (e) {
    this.setData({ note: (e.detail.value || '').slice(0, 200) });
  },

  // 补充说明输入时手动让弹层避开键盘：页面留在键盘下方继续绘制，半透明键盘不透出黑色底层
  onNoteKeyboardHeightChange: function (event) {
    var height = event && event.detail ? Number(event.detail.height) || 0 : 0;
    var offset = keyboardUtil.getKeyboardLift(height);
    if (offset === this.data.keyboardOffset) return;
    this.setData({ keyboardOffset: offset });
  },

  onNoteBlur: function () {
    if (this.data.keyboardOffset) this.setData({ keyboardOffset: 0 });
  },

  submit: function () {
    var self = this;
    var selected = self.data.selected;
    if (!selected || self.data.submitting) return;
    if (self.data.rating < 1) {
      wx.showToast({ title: '请先给产品打分', icon: 'none' });
      return;
    }
    self.setData({ submitting: true });
    request({
      base: 'advisory',
      url: '/api/user/product-feedback',
      method: 'POST',
      showError: false,
      data: {
        productId: selected.productId,
        sessionId: selected.sessionId,
        rating: self.data.rating,
        skinFeel: self.data.skinFeel || null,
        effect: self.data.effect || null,
        repurchase: typeof self.data.repurchase === 'boolean' ? self.data.repurchase : null,
        note: (self.data.note || '').trim() || null,
      },
    }).then(function () {
      var items = self.data.items.filter(function (item) {
        return !(item.productId === selected.productId && item.sessionId === selected.sessionId);
      });
      analytics.track('feedback_submit', {
        targetType: 'product',
        productId: selected.productId,
        rating: self.data.rating,
      }, selected.sessionId);
      self.setData({ items: items, submitting: false, formOpen: false, selected: null, keyboardOffset: 0 });
      wx.showToast({ title: '感谢反馈，已记录你的使用感受', icon: 'none' });
    }).catch(function (err) {
      self.setData({ submitting: false });
      wx.showToast({ title: (err && err.message) || '提交失败，请稍后重试', icon: 'none' });
    });
  },

  onBack: function () {
    wx.navigateBack({
      fail: function () {
        wx.switchTab({ url: '/pages/archive/archive' });
      },
    });
  },
});
