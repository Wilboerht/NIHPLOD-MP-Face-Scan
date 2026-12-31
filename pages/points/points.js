var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var definePage = require('../../utils/page.js').definePage;
var pointsUi = require('../../utils/points-ui.js');
var uuid = require('../../utils/uuid.js').uuid;
var keyboardUtil = require('../../utils/keyboard.js');

var GIFT_PREVIEW_COUNT = 4;
var RECORD_PREVIEW_COUNT = 3;
var MAX_ADDRESSES = 20;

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

var MALL_VIEW_TITLES = {
  main: '积分商城',
  redeem: '确认兑换',
  'redeem-address': '新增收货地址',
  detail: '兑换详情',
};

function cardVisual(level) {
  var key = String(level || 'REGULAR').toUpperCase();
  var imagePath = MEMBERSHIP_CARD_BG[key] || MEMBERSHIP_CARD_BG.REGULAR;
  return {
    balanceBg: config.ADVISORY_BASE_URL + imagePath,
    balanceBorder: MEMBERSHIP_CARD_BORDER[key] || MEMBERSHIP_CARD_BORDER.REGULAR,
  };
}

function emptyAddressForm() {
  return { recipient: '', phone: '', region: '', detail: '', isDefault: false };
}

function createRedeemRequestId() {
  return 'rd_' + Date.now().toString(36) + '_' + uuid();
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
    pageTitle: '积分商城',
    mallView: 'main',
    redeemSuccess: false,
    showDetail: false,
    detailGift: null,
    detailImageIndex: 0,
    confirmGift: null,
    addresses: [],
    addressId: '',
    addressesLoading: false,
    addressesError: '',
    addressForm: emptyAddressForm(),
    savingAddress: false,
    submitting: false,
    selectedRedemption: null,
    trackingLoading: false,
    trackingRoutes: [],
    trackingMessage: '',
    trackingFailed: false,
    copiedWaybill: false,
    showRules: false,
    showLedger: false,
    balanceBg: config.ADVISORY_BASE_URL + MEMBERSHIP_CARD_BG.REGULAR,
    balanceBorder: MEMBERSHIP_CARD_BORDER.REGULAR,
    previewRedemptions: [],
    redemptionsLoading: true,
    redemptionsError: '',
    redemptionTotal: 0,
    keyboardLift: 0,
  },

  onLoad: function () {
    this._loadedOnce = false;
    this._unloaded = false;
    this._loadSeq = 0;
    this._previewSeq = 0;
    this._addrSeq = 0;
    this._trackingSeq = 0;
    this._redeeming = false;
    this._savingAddress = false;
    this._redeemRequestId = '';
    this._knownRedemptionIds = {};
    this._successTimer = null;
    this._copyTimer = null;
    keyboardUtil.initPageKeyboard(this);
  },

  onHide: function () {
    keyboardUtil.resetPageKeyboard(this);
  },

  onUnload: function () {
    this._unloaded = true;
    this._loadSeq += 1;
    this._previewSeq += 1;
    this._addrSeq += 1;
    this._trackingSeq += 1;
    this.stopSuccessTimer();
    this.stopCopyTimer();
    keyboardUtil.resetPageKeyboard(this);
  },

  onFieldFocus: function (event) {
    keyboardUtil.handleFieldFocus(this, event);
  },

  onKeyboardHeightChange: function (event) {
    keyboardUtil.handleKeyboardHeightChange(this, event);
  },

  onShow: function () {
    if (!auth.isLoggedIn()) {
      this.clearMallState();
      this.setData({ loading: false, notLoggedIn: true, gifts: [] });
      return;
    }
    this.setData({ notLoggedIn: false });
    if (!this._loadedOnce) {
      this._loadedOnce = true;
      this.load();
      return;
    }
    if (this.data.mallView === 'main') {
      this.load({ silent: this.data.gifts.length > 0 });
    }
  },

  onPullDownRefresh: function () {
    if (this.data.mallView !== 'main') {
      if (wx.stopPullDownRefresh) wx.stopPullDownRefresh();
      return;
    }
    this.load({ silent: true }).then(function () {
      if (wx.stopPullDownRefresh) wx.stopPullDownRefresh();
    }).catch(function () {
      if (wx.stopPullDownRefresh) wx.stopPullDownRefresh();
    });
  },

  clearMallState: function () {
    this.stopSuccessTimer();
    this.stopCopyTimer();
    this._redeeming = false;
    this._savingAddress = false;
    this._redeemRequestId = '';
    this.setData({
      pageTitle: '积分商城',
      mallView: 'main',
      redeemSuccess: false,
      showDetail: false,
      detailGift: null,
      detailImageIndex: 0,
      confirmGift: null,
      submitting: false,
      selectedRedemption: null,
      trackingLoading: false,
      trackingRoutes: [],
      trackingMessage: '',
      trackingFailed: false,
      copiedWaybill: false,
      savingAddress: false,
      addressForm: emptyAddressForm(),
    });
  },

  changeView: function (view) {
    var next = MALL_VIEW_TITLES[view] ? view : 'main';
    keyboardUtil.resetPageKeyboard(this);
    this.setData({
      mallView: next,
      pageTitle: MALL_VIEW_TITLES[next],
    }, function () {
      if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    });
  },

  load: function (options) {
    var self = this;
    var opts = options || {};
    var silent = !!opts.silent && !!(this.data.gifts && this.data.gifts.length);
    var seq = ++this._loadSeq;
    if (!silent) self.setData({ loading: true, error: '' });
    if (!opts.skipPreview) self.loadRedemptionsPreview();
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
      var known = {};
      rows.forEach(function (row) { known[String(row.id)] = true; });
      self._knownRedemptionIds = known;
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

  findGiftById: function (id) {
    var gifts = this.data.gifts || [];
    for (var i = 0; i < gifts.length; i++) {
      if (String(gifts[i].id) === String(id)) return gifts[i];
    }
    return null;
  },

  onOpenGift: function (e) {
    var gift = this.findGiftById(e.currentTarget.dataset.id);
    if (!gift) return;
    this.setData({
      showDetail: true,
      detailGift: gift,
      detailImageIndex: 0,
    });
  },

  onCloseDetail: function () {
    this.setData({
      showDetail: false,
      detailGift: null,
      detailImageIndex: 0,
    });
  },

  onGiftSwiperChange: function (e) {
    var index = e && e.detail ? Number(e.detail.current) : 0;
    if (!isNaN(index)) this.setData({ detailImageIndex: index });
  },

  onGiftPrevImage: function () {
    var gift = this.data.detailGift;
    if (!gift || !gift.galleryImages || gift.galleryImages.length < 2) return;
    var len = gift.galleryImages.length;
    this.setData({ detailImageIndex: (this.data.detailImageIndex - 1 + len) % len });
  },

  onGiftNextImage: function () {
    var gift = this.data.detailGift;
    if (!gift || !gift.galleryImages || gift.galleryImages.length < 2) return;
    var len = gift.galleryImages.length;
    this.setData({ detailImageIndex: (this.data.detailImageIndex + 1) % len });
  },

  onGiftSetImage: function (e) {
    var index = Number(e.currentTarget.dataset.index);
    if (isNaN(index)) return;
    this.setData({ detailImageIndex: index });
  },

  onGiftDetailRedeem: function () {
    var gift = this.data.detailGift;
    if (!gift) return;
    if (gift.soldOut || !gift.affordable || gift.action !== 'redeem') return;
    this.setData({
      showDetail: false,
      detailGift: null,
      detailImageIndex: 0,
    });
    this.openRedeem(gift);
  },

  onGiftRedeemTap: function (e) {
    var gift = this.findGiftById(e.currentTarget.dataset.id);
    if (!gift) return;
    if (gift.soldOut || !gift.affordable || gift.action !== 'redeem') return;
    this.openRedeem(gift);
  },

  onGiftSearchKeyword: function () {
    var gift = this.data.detailGift;
    var keyword = gift && gift.detailSearchKeyword;
    if (!keyword) return;
    wx.setClipboardData({
      data: keyword,
      success: function () {
        wx.showToast({ title: '已复制搜索词，请到小红书搜索', icon: 'none' });
      },
    });
  },

  openRedeem: function (gift) {
    if (!gift) return;
    this._redeemRequestId = createRedeemRequestId();
    this.setData({
      confirmGift: gift,
      addressesError: '',
    });
    this.changeView('redeem');
    this.loadAddresses();
  },

  loadAddresses: function (preferredId) {
    var self = this;
    var seq = ++this._addrSeq;
    var keepId = typeof preferredId === 'string' ? preferredId : self.data.addressId;
    self.setData({ addressesLoading: true, addressesError: '' });
    callOfficial('/api/oauth/addresses').then(function (data) {
      if (self._unloaded || seq !== self._addrSeq) return;
      var list = (Array.isArray(data.addresses) ? data.addresses : []).map(function (item) {
        var phone = item.phone || '';
        return {
          id: item.id,
          recipient: item.recipient || '',
          phoneRaw: phone,
          phoneMasked: pointsUi.maskPhone(phone),
          region: item.region || '',
          detail: item.detail || '',
          isDefault: !!item.isDefault,
        };
      });
      var picked = list.filter(function (a) { return a.id === keepId; })[0] ||
        list.filter(function (a) { return a.isDefault; })[0] || list[0];
      self.setData({
        addressesLoading: false,
        addressesError: '',
        addresses: list,
        addressId: picked ? picked.id : '',
      });
    }).catch(function (err) {
      if (self._unloaded || seq !== self._addrSeq) return;
      self.setData({
        addressesLoading: false,
        addressesError: (err && err.message) || '地址加载失败，请稍后重试',
      });
    });
  },

  onRetryAddresses: function () {
    if (this.data.addressesLoading) return;
    this.loadAddresses();
  },

  onSelectAddress: function (e) {
    var id = e.currentTarget.dataset.id;
    if (id) this.setData({ addressId: id });
  },

  onGoRedeemAddress: function () {
    if (this.data.addresses.length >= MAX_ADDRESSES) {
      wx.showToast({ title: '最多保存 20 个收货地址', icon: 'none' });
      return;
    }
    this.setData({ addressForm: emptyAddressForm() });
    this.changeView('redeem-address');
  },

  onCancelRedeemAddress: function () {
    if (this._savingAddress || this.data.savingAddress) return;
    this.setData({ addressForm: emptyAddressForm() });
    this.changeView('redeem');
  },

  onAddressRecipientInput: function (e) {
    this.setData({ 'addressForm.recipient': (e.detail && e.detail.value) || '' });
  },

  onAddressPhoneInput: function (e) {
    var value = String((e.detail && e.detail.value) || '').replace(/\D/g, '');
    this.setData({ 'addressForm.phone': value });
  },

  onAddressRegionInput: function (e) {
    this.setData({ 'addressForm.region': (e.detail && e.detail.value) || '' });
  },

  onAddressDetailInput: function (e) {
    this.setData({ 'addressForm.detail': (e.detail && e.detail.value) || '' });
  },

  onToggleAddressDefault: function () {
    var form = this.data.addressForm;
    this.setData({ 'addressForm.isDefault': !form.isDefault });
  },

  onSaveRedeemAddress: function () {
    var self = this;
    if (self._savingAddress || self.data.savingAddress) return;
    var form = self.data.addressForm;
    var recipient = String(form.recipient || '').trim();
    var phone = String(form.phone || '');
    var region = String(form.region || '').trim();
    var detail = String(form.detail || '').trim();
    if (!recipient) {
      wx.showToast({ title: '请填写收货人姓名', icon: 'none' });
      return;
    }
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      wx.showToast({ title: '请输入正确的手机号', icon: 'none' });
      return;
    }
    if (!region) {
      wx.showToast({ title: '请填写省市区', icon: 'none' });
      return;
    }
    if (!detail) {
      wx.showToast({ title: '请填写详细地址', icon: 'none' });
      return;
    }
    self._savingAddress = true;
    self.setData({ savingAddress: true });
    callOfficial('/api/oauth/addresses', 'POST', {
      recipient: recipient,
      phone: phone,
      region: region,
      detail: detail,
      isDefault: !!form.isDefault,
    }).then(function (result) {
      if (self._unloaded) return;
      self._savingAddress = false;
      self.setData({ savingAddress: false });
      wx.showToast({ title: '地址已添加', icon: 'success' });
      var created = result && typeof result === 'object' ? (result.address || result) : null;
      var createdId = created && created.id ? String(created.id) : '';
      self.setData({
        addressForm: emptyAddressForm(),
        addressId: createdId,
      });
      self.changeView('redeem');
      self.loadAddresses(createdId);
    }).catch(function (err) {
      if (self._unloaded) return;
      self._savingAddress = false;
      self.setData({ savingAddress: false });
      wx.showToast({
        title: (err && err.message) || '保存失败，请稍后重试',
        icon: 'none',
      });
    });
  },

  onSubmitRedeem: function () {
    if (this._redeeming || this.data.submitting || !this.data.addressId) return;
    this.submitRedeem();
  },

  submitRedeem: function () {
    var self = this;
    var gift = self.data.confirmGift;
    if (!gift || self._redeeming || self.data.submitting) return;
    if (!self.data.addressId) return;
    self.doRedeem();
  },

  doRedeem: function () {
    var self = this;
    var gift = self.data.confirmGift;
    if (!gift || self._redeeming) return;
    var requestId = self._redeemRequestId || createRedeemRequestId();
    self._redeemRequestId = requestId;
    var addressId = self.data.addressId;
    var redeemedAddress = (self.data.addresses || []).filter(function (a) { return a.id === addressId; })[0] || null;
    var existingIds = {};
    var knownIds = self._knownRedemptionIds || {};
    Object.keys(knownIds).forEach(function (id) { existingIds[id] = true; });
    (self.data.previewRedemptions || []).forEach(function (row) { existingIds[String(row.id)] = true; });

    self._redeeming = true;
    self.setData({ submitting: true });
    callOfficial('/api/oauth/points/redeem', 'POST', {
      productId: gift.id,
      addressId: addressId,
      requestId: requestId,
      expectedPoints: gift.cost,
    }).then(function (result) {
      if (self._unloaded) return;
      self._redeemRequestId = '';
      var newRedemptionId = '';
      if (result && typeof result === 'object') {
        if (typeof result.id === 'string') newRedemptionId = result.id;
        else if (typeof result.redemptionId === 'string') newRedemptionId = result.redemptionId;
        else if (result.redemption && typeof result.redemption.id === 'string') newRedemptionId = result.redemption.id;
      }
      self.startSuccessBanner();
      self.load({ silent: true, skipPreview: true });

      var finalize = function (row) {
        if (self._unloaded) return;
        self._redeeming = false;
        self.setData({ submitting: false, confirmGift: null });
        self.openRedemptionDetail(row);
      };

      var buildFallback = function () {
        var addressText = redeemedAddress
          ? ((redeemedAddress.region || '') + ' ' + (redeemedAddress.detail || '')).trim()
          : '';
        return {
          id: newRedemptionId || 'local-' + requestId,
          productName: gift.name,
          priceYuan: gift.priceYuan || 0,
          points: gift.cost || 0,
          status: 'PENDING',
          recipient: redeemedAddress ? redeemedAddress.recipient : '',
          phone: redeemedAddress ? (redeemedAddress.phoneRaw || '') : '',
          address: addressText,
          carrier: '',
          waybillNo: '',
          fulfilledAt: '',
          createdAt: new Date().toISOString(),
        };
      };

      var finishWithLocal = function () {
        if (self._unloaded) return;
        var created = pointsUi.mapRedemptionRow(buildFallback());
        var preview = [created].concat((self.data.previewRedemptions || []).filter(function (row) {
          return String(row.id) !== String(created.id);
        })).slice(0, RECORD_PREVIEW_COUNT);
        self.setData({
          previewRedemptions: preview,
          redemptionTotal: (self.data.redemptionTotal || 0) + 1,
        });
        finalize(created);
      };

      return callOfficial('/api/oauth/points/redemptions?offset=0').then(function (data) {
        if (self._unloaded) return;
        var rows = (Array.isArray(data.redemptions) ? data.redemptions : []).map(pointsUi.mapRedemptionRow);
        var known = {};
        rows.forEach(function (row) { known[String(row.id)] = true; });
        self._knownRedemptionIds = known;
        self.setData({
          redemptionsLoading: false,
          redemptionsError: '',
          previewRedemptions: rows.slice(0, RECORD_PREVIEW_COUNT),
          redemptionTotal: Number(data.total) || rows.length,
        });
        var newestFirst = rows.slice().sort(function (a, b) {
          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        });
        var newlyAppeared = newestFirst.filter(function (row) { return !existingIds[String(row.id)]; });
        var createdFromList = null;
        if (newRedemptionId) {
          createdFromList = newestFirst.filter(function (row) { return String(row.id) === newRedemptionId; })[0] || null;
        }
        if (!createdFromList) {
          createdFromList = newlyAppeared.filter(function (row) { return row.productName === gift.name; })[0] ||
            newlyAppeared[0] || null;
        }
        if (createdFromList) {
          finalize(createdFromList);
          return;
        }
        finishWithLocal();
      }).catch(function () {
        finishWithLocal();
      });
    }).catch(function (err) {
      if (self._unloaded) return;
      self._redeeming = false;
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
        self._redeemRequestId = '';
        self.setData({ confirmGift: null });
        self.changeView('main');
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
        self._redeemRequestId = '';
      }
      wx.showToast({ title: message, icon: 'none' });
    });
  },

  startSuccessBanner: function () {
    var self = this;
    self.stopSuccessTimer();
    self.setData({ redeemSuccess: true });
    self._successTimer = setTimeout(function () {
      self._successTimer = null;
      if (!self._unloaded) self.setData({ redeemSuccess: false });
    }, 5000);
  },

  stopSuccessTimer: function () {
    if (this._successTimer) {
      clearTimeout(this._successTimer);
      this._successTimer = null;
    }
  },

  onCloseRedeemSuccess: function () {
    this.stopSuccessTimer();
    this.setData({ redeemSuccess: false });
  },

  onOpenPreviewRedemption: function (e) {
    var index = Number(e.currentTarget.dataset.index);
    var row = (this.data.previewRedemptions || [])[index];
    if (!row) return;
    this.openRedemptionDetail(row);
  },

  openRedemptionDetail: function (row) {
    if (!row) return;
    this.stopCopyTimer();
    this._trackingSeq += 1;
    this.setData({
      selectedRedemption: row,
      copiedWaybill: false,
      trackingLoading: false,
      trackingRoutes: [],
      trackingMessage: '',
      trackingFailed: false,
    });
    this.changeView('detail');
    if (row.waybillNo) this.loadTracking(row.id);
  },

  loadTracking: function (redemptionId) {
    var self = this;
    if (!redemptionId) return;
    var seq = ++self._trackingSeq;
    self.setData({
      trackingLoading: true,
      trackingRoutes: [],
      trackingMessage: '',
      trackingFailed: false,
    });
    callOfficial('/api/oauth/points/redemptions/' + encodeURIComponent(redemptionId) + '/tracking').then(function (data) {
      if (self._unloaded || seq !== self._trackingSeq) return;
      var rawRoutes = Array.isArray(data.routes) ? data.routes : [];
      var routes = rawRoutes.slice().reverse().map(function (route, index) {
        return {
          key: String(index),
          time: pointsUi.formatDateTime(route.time) || route.time || '',
          description: route.description || '',
          location: route.location || '',
        };
      });
      var message = '';
      var failed = false;
      if (data.supported && routes.length > 0) {
        message = '';
      } else if (data.error) {
        message = data.error;
        failed = true;
      } else {
        message = '物流轨迹暂不可用';
      }
      self.setData({
        trackingLoading: false,
        trackingRoutes: routes,
        trackingMessage: message,
        trackingFailed: failed,
      });
    }).catch(function () {
      if (self._unloaded || seq !== self._trackingSeq) return;
      self.setData({
        trackingLoading: false,
        trackingRoutes: [],
        trackingMessage: '',
        trackingFailed: false,
      });
    });
  },

  onRetryTracking: function () {
    var row = this.data.selectedRedemption;
    if (!row || !row.id || this.data.trackingLoading) return;
    this.loadTracking(row.id);
  },

  onCopyWaybill: function () {
    var row = this.data.selectedRedemption;
    var waybillNo = row && row.waybillNo;
    if (!waybillNo) return;
    var self = this;
    wx.setClipboardData({
      data: waybillNo,
      success: function () {
        self.stopCopyTimer();
        self.setData({ copiedWaybill: true });
        self._copyTimer = setTimeout(function () {
          self._copyTimer = null;
          if (!self._unloaded) self.setData({ copiedWaybill: false });
        }, 1500);
      },
      fail: function () {
        wx.showToast({ title: '复制失败，请手动复制', icon: 'none' });
      },
    });
  },

  stopCopyTimer: function () {
    if (this._copyTimer) {
      clearTimeout(this._copyTimer);
      this._copyTimer = null;
    }
  },

  onHeaderBack: function () {
    var view = this.data.mallView;
    if (view === 'redeem') {
      if (this._redeeming || this.data.submitting) return;
      this._redeemRequestId = '';
      this.setData({ confirmGift: null });
      this.changeView('main');
      return;
    }
    if (view === 'redeem-address') {
      if (this._savingAddress || this.data.savingAddress) return;
      this.setData({ addressForm: emptyAddressForm() });
      this.changeView('redeem');
      return;
    }
    if (view === 'detail') {
      this.stopCopyTimer();
      this.setData({ copiedWaybill: false });
      this.changeView('main');
      return;
    }
    this.changeView('main');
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

  noop: function () {},
});
