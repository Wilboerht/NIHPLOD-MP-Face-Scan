var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var definePage = require('../../utils/page.js').definePage;
var pointsUi = require('../../utils/points-ui.js');
var uuid = require('../../utils/uuid.js').uuid;

var GIFT_PREVIEW_COUNT = 4;
var RECORD_PREVIEW_COUNT = 3;

var MEMBERSHIP_CARD_BG = {
  REGULAR: '/images/membership-card-regular.webp',
  SILVER: '/images/membership-card-silver.webp',
  GOLD: '/images/membership-card-gold.webp',
  ADVANCED: '/images/membership-card-gold.webp',
  DIAMOND: '/images/membership-card-diamond.webp',
};

var MEMBERSHIP_CARD_BORDER = {
  REGULAR: 'rgba(220, 216, 206, 0.6)',
  SILVER: 'rgba(220, 216, 206, 0.7)',
  GOLD: 'rgba(176, 106, 59, 0.3)',
  ADVANCED: 'rgba(176, 106, 59, 0.3)',
  DIAMOND: 'rgba(91, 124, 174, 0.3)',
};

function cardVisual(level) {
  var key = String(level || 'REGULAR').toUpperCase();
  var imagePath = MEMBERSHIP_CARD_BG[key] || MEMBERSHIP_CARD_BG.REGULAR;
  return {
    balanceBg: config.ADVISORY_BASE_URL + imagePath,
    balanceBorder: MEMBERSHIP_CARD_BORDER[key] || MEMBERSHIP_CARD_BORDER.REGULAR,
  };
}

function requestIdKey(giftId) {
  var user = auth.getUser() || {};
  return 'mp_points_request_id_' + String(user.id || 'guest') + '_' + String(giftId || '');
}

function getStoredRequestId(giftId) {
  try {
    var value = wx.getStorageSync(requestIdKey(giftId));
    return typeof value === 'string' ? value : '';
  } catch (e) {
    return '';
  }
}

function getOrCreateRequestId(giftId) {
  var existing = getStoredRequestId(giftId);
  if (existing) return existing;
  var created = 'rd_' + Date.now().toString(36) + '_' + uuid();
  try { wx.setStorageSync(requestIdKey(giftId), created); } catch (e) {}
  return created;
}

function clearRequestId(giftId) {
  try { wx.removeStorageSync(requestIdKey(giftId)); } catch (e) {}
}

function callOfficial(url, method, data) {
  var options = {
    base: 'official',
    url: url,
    method: method || 'GET',
    showError: false,
  };
  if (data !== undefined) options.data = data;
  return request(options).then(pointsUi.unwrap);
}

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    loading: true,
    notLoggedIn: false,
    error: '',
    availableText: '0',
    expiringSoonText: '',
    expiringSoonDate: '',
    membershipLevel: '',
    redeemRate: null,
    canRedeem: false,
    gifts: [],
    visibleGifts: [],
    hiddenGiftsCount: 0,
    giftsExpanded: false,
    recentRows: [],
    rules: null,
    unlockLevelName: '',
    showDetail: false,
    detailGift: null,
    addresses: [],
    addressId: '',
    addressesLoading: false,
    addressesError: '',
    submitting: false,
    showRules: false,
    showLedger: false,
    balanceBg: config.ADVISORY_BASE_URL + MEMBERSHIP_CARD_BG.REGULAR,
    balanceBorder: MEMBERSHIP_CARD_BORDER.REGULAR,
    previewRedemptions: [],
    redemptionsLoading: true,
    redemptionsError: '',
    redemptionTotal: 0,
  },

  onLoad: function () {
    this._loadedOnce = false;
    this._unloaded = false;
    this._loadSeq = 0;
    this._previewSeq = 0;
    this._addrSeq = 0;
    this._recordsTimer = null;
  },

  onUnload: function () {
    this._unloaded = true;
    this._loadSeq += 1;
    this._previewSeq += 1;
    this._addrSeq += 1;
    if (this._recordsTimer) {
      clearTimeout(this._recordsTimer);
      this._recordsTimer = null;
    }
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this.setData({ loading: false, notLoggedIn: true, gifts: [] });
      return;
    }
    this.setData({ notLoggedIn: false });
    if (!this._loadedOnce) {
      this._loadedOnce = true;
      this.load();
      return;
    }
    if (this.data.showDetail) {
      this.loadAddresses();
      return;
    }
    // 从兑换记录/明细页返回时静默刷新余额、礼品可兑状态与最近记录
    this.load({ silent: this.data.gifts.length > 0 });
  },

  onPullDownRefresh: function () {
    this.load({ silent: true }).then(function () {
      if (wx.stopPullDownRefresh) wx.stopPullDownRefresh();
    }).catch(function () {
      if (wx.stopPullDownRefresh) wx.stopPullDownRefresh();
    });
  },

  load: function (options) {
    var self = this;
    var silent = !!(options && options.silent) && !!(this.data.gifts && this.data.gifts.length);
    var seq = ++this._loadSeq;
    if (!silent) self.setData({ loading: true, error: '' });
    self.loadRedemptionsPreview();
    return Promise.all([
      callOfficial('/api/oauth/points'),
      callOfficial('/api/oauth/points/gifts'),
      callOfficial('/api/oauth/points/rules').catch(function () { return null; }),
    ]).then(function (results) {
      if (self._unloaded || seq !== self._loadSeq) return;
      var points = results[0] || {};
      var giftsData = results[1] || {};
      var rules = results[2] || null;
      var unlockLevel = null;
      if (rules && Array.isArray(rules.levels)) {
        unlockLevel = rules.levels.filter(function (lv) { return lv && lv.redeemRate !== null; })[0];
      }
      var unlockLevelName = unlockLevel ? (unlockLevel.name || '') : '';
      var redeemRate = typeof giftsData.redeemRate === 'number' ? giftsData.redeemRate : null;
      var canRedeem = redeemRate !== null;
      var gifts = (Array.isArray(giftsData.gifts) ? giftsData.gifts : []).map(function (gift) {
        return pointsUi.mapGift(gift, { unlockLevelName: unlockLevelName });
      });
      var expanded = self.data.giftsExpanded;
      var visibleGifts = expanded ? gifts : gifts.slice(0, GIFT_PREVIEW_COUNT);
      var hiddenGiftsCount = Math.max(0, gifts.length - GIFT_PREVIEW_COUNT);
      var recent = (Array.isArray(points.recent) ? points.recent : []).map(pointsUi.mapLedgerRow);
      var expiring = points.expiringSoon;
      var membershipLevel = giftsData.membershipLevel || '';
      var visual = cardVisual(membershipLevel);
      self.setData({
        loading: false,
        error: '',
        availableText: pointsUi.formatPoints(points.available || 0),
        expiringSoonText: expiring && expiring.points ? pointsUi.formatPoints(expiring.points) : '',
        expiringSoonDate: expiring && expiring.date ? pointsUi.formatDateOnly(expiring.date) : '',
        membershipLevel: membershipLevel,
        redeemRate: redeemRate,
        canRedeem: canRedeem,
        gifts: gifts,
        visibleGifts: visibleGifts,
        hiddenGiftsCount: hiddenGiftsCount,
        recentRows: recent,
        rules: rules,
        unlockLevelName: unlockLevelName,
        balanceBg: visual.balanceBg,
        balanceBorder: visual.balanceBorder,
      });
    }).catch(function (err) {
      if (self._unloaded || seq !== self._loadSeq) return;
      if (silent) {
        self.setData({ loading: false });
        wx.showToast({ title: '刷新失败，请稍后重试', icon: 'none' });
        return;
      }
      self.setData({
        loading: false,
        error: (err && err.message) || '积分商城加载失败，请稍后重试',
      });
    });
  },

  loadRedemptionsPreview: function () {
    var self = this;
    var seq = ++this._previewSeq;
    self.setData({ redemptionsLoading: true, redemptionsError: '' });
    return callOfficial('/api/oauth/points/redemptions?offset=0').then(function (data) {
      if (self._unloaded || seq !== self._previewSeq) return;
      var rows = (Array.isArray(data.redemptions) ? data.redemptions : []).map(pointsUi.mapRedemptionRow);
      self.setData({
        redemptionsLoading: false,
        redemptionsError: '',
        previewRedemptions: rows.slice(0, RECORD_PREVIEW_COUNT),
        redemptionTotal: Number(data.total) || rows.length,
      });
    }).catch(function (err) {
      if (self._unloaded || seq !== self._previewSeq) return;
      self.setData({
        redemptionsLoading: false,
        redemptionsError: (err && err.message) || '记录加载失败',
        previewRedemptions: [],
      });
    });
  },

  onToggleLedger: function () {
    this.setData({ showLedger: !this.data.showLedger });
  },

  onToggleGifts: function () {
    var expanded = !this.data.giftsExpanded;
    var gifts = this.data.gifts || [];
    this.setData({
      giftsExpanded: expanded,
      visibleGifts: expanded ? gifts : gifts.slice(0, GIFT_PREVIEW_COUNT),
    });
  },

  loadAddresses: function () {
    var self = this;
    self.setData({ addressesLoading: true, addressesError: '' });
    callOfficial('/api/oauth/addresses').then(function (data) {
      var list = (Array.isArray(data.addresses) ? data.addresses : []).map(function (item) {
        return {
          id: item.id,
          recipient: item.recipient || '',
          phoneMasked: pointsUi.maskPhone(item.phone || ''),
          region: item.region || '',
          detail: item.detail || '',
          isDefault: !!item.isDefault,
        };
      });
      var picked = list.filter(function (a) { return a.id === self.data.addressId; })[0] ||
        list.filter(function (a) { return a.isDefault; })[0] || list[0];
      self.setData({
        addressesLoading: false,
        addressesError: '',
        addresses: list,
        addressId: picked ? picked.id : '',
      });
    }).catch(function (err) {
      self.setData({
        addressesLoading: false,
        addressesError: (err && err.message) || '地址加载失败，请稍后重试',
      });
    });
  },

  onOpenGift: function (e) {
    var id = e.currentTarget.dataset.id;
    var gift = this.data.gifts.filter(function (g) { return String(g.id) === String(id); })[0];
    if (!gift) return;
    this.setData({
      showDetail: true,
      detailGift: gift,
      addressId: '',
      addresses: [],
      addressesError: '',
    });
    if (gift.action === 'redeem') this.loadAddresses();
  },

  onCloseDetail: function () {
    if (this.data.submitting) return;
    this.setData({ showDetail: false, detailGift: null });
  },

  onSelectAddress: function (e) {
    var id = e.currentTarget.dataset.id;
    if (id) this.setData({ addressId: id });
  },

  onAddAddress: function () {
    if (this.data.addresses.length >= 20) {
      wx.showToast({ title: '最多保存 20 个收货地址', icon: 'none' });
      return;
    }
    wx.navigateTo({ url: '/pages/addresses/addresses' });
  },

  onDetailAction: function () {
    var gift = this.data.detailGift;
    if (!gift) return;
    if (gift.action === 'vip') {
      this.setData({ showDetail: false, detailGift: null });
      wx.navigateTo({ url: '/pages/membership/membership' });
      return;
    }
    if (gift.action === 'earn') {
      this.setData({ showDetail: false, detailGift: null });
      wx.navigateTo({ url: '/pages/spent-adjustments/spent-adjustments' });
      return;
    }
    if (gift.action === 'disabled') {
      wx.showToast({ title: '该礼品已兑完', icon: 'none' });
      return;
    }
    this.submitRedeem();
  },

  submitRedeem: function () {
    var self = this;
    var gift = self.data.detailGift;
    if (!gift || self.data.submitting) return;
    if (!self.data.addressId) {
      wx.showToast({ title: '请先选择收货地址', icon: 'none' });
      return;
    }
    var hadPending = !!getStoredRequestId(gift.id);
    var run = function () { self.doRedeem(); };
    if (hadPending) {
      wx.showModal({
        title: '上次提交结果未知',
        content: '请先到兑换记录确认结果；继续将按原请求重试，避免重复兑换。',
        confirmText: '继续重试',
        success: function (res) {
          if (res.confirm) run();
        },
      });
      return;
    }
    run();
  },

  doRedeem: function () {
    var self = this;
    var gift = self.data.detailGift;
    if (!gift) return;
    var requestId = getOrCreateRequestId(gift.id);
    self.setData({ submitting: true });
    callOfficial('/api/oauth/points/redeem', 'POST', {
      productId: gift.id,
      addressId: self.data.addressId,
      requestId: requestId,
      expectedPoints: gift.cost,
    }).then(function (result) {
      if (self._unloaded) return;
      clearRequestId(gift.id);
      self.setData({ submitting: false, showDetail: false, detailGift: null });
      wx.showToast({
        title: result && result.duplicated ? '已兑换成功，请勿重复提交' : '兑换成功',
        icon: 'success',
      });
      if (self._recordsTimer) clearTimeout(self._recordsTimer);
      self._recordsTimer = setTimeout(function () {
        self._recordsTimer = null;
        if (self._unloaded) return;
        wx.navigateTo({
          url: '/pages/points-records/points-records',
          fail: function () {
            wx.showToast({ title: '打开兑换记录失败，请重试', icon: 'none' });
          },
        });
      }, 600);
      self.load({ silent: true });
    }).catch(function (err) {
      if (self._unloaded) return;
      self.setData({ submitting: false });
      var rawError = err && err.data && err.data.error;
      var code = typeof rawError === 'string'
        ? rawError
        : ((rawError && typeof rawError === 'object' && rawError.code) ||
          (err && err.data && err.data.code) || '');
      var message = (rawError && typeof rawError === 'object' && rawError.message) ||
        (err && err.message) || '兑换失败，请稍后重试';
      if (code === 'PRICE_CHANGED' || code === 'OUT_OF_STOCK' || code === 'NOT_ELIGIBLE' ||
          code === 'REDEMPTION_LIMIT_REACHED') {
        wx.showModal({
          title: code === 'PRICE_CHANGED' ? '所需积分已调整' : '暂时无法兑换',
          content: message,
          showCancel: false,
        });
        // 价格变化/库存变化/限购/等级不符：关闭确认弹层并刷新礼品与积分
        clearRequestId(gift.id);
        self.setData({ showDetail: false, detailGift: null });
        self.load();
        return;
      }
      if (err && (err.isNetworkError || err.statusCode === 0 || err.statusCode === undefined ||
          err.statusCode >= 500)) {
        wx.showModal({
          title: '提交结果未知',
          content: '网络或服务异常，请先到兑换记录确认结果；重试将按上次提交的地址处理。',
          showCancel: false,
        });
        return;
      }
      if (err && err.statusCode >= 400 && err.statusCode < 500) {
        clearRequestId(gift.id);
      }
      wx.showToast({ title: message, icon: 'none' });
    });
  },

  onOpenRules: function () {
    this.setData({ showRules: true });
  },

  onCloseRules: function () {
    this.setData({ showRules: false });
  },

  onGoLedger: function () {
    wx.navigateTo({ url: '/pages/points-ledger/points-ledger' });
  },

  onGoRecords: function () {
    wx.navigateTo({ url: '/pages/points-records/points-records' });
  },

  onGoSpentAdjustments: function () {
    wx.navigateTo({ url: '/pages/spent-adjustments/spent-adjustments' });
  },

  onGoMembership: function () {
    wx.navigateTo({ url: '/pages/membership/membership' });
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  onPreviewGiftImage: function () {
    var gift = this.data.detailGift;
    if (!gift || !gift.imageUrl) return;
    wx.previewImage({ current: gift.imageUrl, urls: [gift.imageUrl] });
  },
});
