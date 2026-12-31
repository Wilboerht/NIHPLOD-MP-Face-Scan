// 收货地址簿（积分兑礼寄送用）：列表 / 新增 / 编辑 / 删除
// 直连主站 /api/oauth/addresses（Bearer；编辑用 PUT 别名，wx.request 不支持 PATCH）
var config = require('../../config.js');
var request = require('../../utils/request.js').request;
var auth = require('../../utils/auth.js');
var account = require('../../utils/account.js');
var keyboardUtil = require('../../utils/keyboard.js');
var definePage = require('../../utils/page.js').definePage;

var MAX_ADDRESSES = 20;

definePage({
  data: {
    assetBase: config.ADVISORY_BASE_URL,
    loading: true,
    notLoggedIn: false,
    loadError: false,
    loadErrorNeedConsent: false,
    loadErrorMessage: '地址加载失败',
    list: [],
    view: 'list', // list | form
    editingId: '',
    form: {
      recipient: '',
      phone: '',
      region: '',
      detail: '',
      isDefault: false,
    },
    confirmingDeleteId: '',
    saving: false,
    deleting: false,
    keyboardLift: 0,
  },

  onLoad: function () {
    this._unloaded = false;
    this._saving = false;
    this._deleting = false;
    keyboardUtil.initPageKeyboard(this);
    if (!auth.isLoggedIn()) {
      this.setData({ loading: false, notLoggedIn: true });
      return;
    }
    this.load();
  },

  onShow: function () {
    if (!this.data.notLoggedIn) return;
    if (!auth.isLoggedIn()) return;
    this.setData({ notLoggedIn: false, loading: true });
    this.load();
  },

  onHide: function () {
    keyboardUtil.resetPageKeyboard(this);
  },

  onUnload: function () {
    this._unloaded = true;
    if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
    keyboardUtil.resetPageKeyboard(this);
  },

  onFieldFocus: function (event) {
    keyboardUtil.handleFieldFocus(this, event);
  },

  onKeyboardHeightChange: function (event) {
    keyboardUtil.handleKeyboardHeightChange(this, event);
  },

  onGoLogin: function () {
    wx.navigateTo({ url: '/pages/login/login' });
  },

  load: function () {
    var self = this;
    self.setData({ loadError: false, loadErrorNeedConsent: false });
    request({
      base: 'official',
      url: '/api/oauth/addresses',
      method: 'GET',
      showError: false,
    }).then(function (res) {
      if (self._unloaded) return;
      var raw = res && res.data && res.data.addresses;
      var list = Array.isArray(raw) ? raw : [];
      self.setData({ loading: false, loadError: false, loadErrorNeedConsent: false, list: list });
    }).catch(function (err) {
      if (self._unloaded) return;
      var message = '地址加载失败，请检查网络后重试';
      if (account.isConsentRequired(err)) {
        message = '请先在首页同意隐私政策与服务条款后再使用地址簿';
      } else if (account.isInsufficientScope(err)) {
        message = '当前登录未获得地址管理权限，请退出后重新登录再试';
      } else if (err && err.statusCode === 403) {
        message = '地址管理暂不可用，请稍后重试或联系客服';
      }
      self.setData({
        loading: false,
        loadError: true,
        loadErrorNeedConsent: account.isConsentRequired(err),
        loadErrorMessage: message,
      });
    });
  },

  onRetry: function () {
    this.setData({ loading: true });
    this.load();
  },

  onGoHomeConsent: function () {
    wx.reLaunch({ url: '/pages/index/index' });
  },

  // --------------------------------------------------------------------------
  // 表单视图
  // --------------------------------------------------------------------------

  resetForm: function () {
    this.setData({
      editingId: '',
      form: { recipient: '', phone: '', region: '', detail: '', isDefault: false },
    });
  },

  onAdd: function () {
    if (this.data.list.length >= MAX_ADDRESSES) {
      account.toast('最多保存 ' + MAX_ADDRESSES + ' 个收货地址');
      return;
    }
    this.resetForm();
    this.setData({ view: 'form' }, this.afterShowForm);
  },

  onEdit: function (e) {
    var index = Number(e.currentTarget.dataset.index);
    var item = this.data.list[index];
    if (!item) return;
    this.setData({
      editingId: item.id,
      form: {
        recipient: item.recipient || '',
        phone: item.phone || '',
        region: item.region || '',
        detail: item.detail || '',
        isDefault: !!item.isDefault,
      },
      view: 'form',
    }, this.afterShowForm);
  },

  afterShowForm: function () {
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    if (wx.enableAlertBeforeUnload) {
      wx.enableAlertBeforeUnload({ message: '地址尚未保存，确定离开吗？' });
    }
  },

  leaveForm: function () {
    if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
    keyboardUtil.resetPageKeyboard(this);
    this.setData({ view: 'list' }, function () {
      wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    });
  },

  onFormCancel: function () {
    if (this.data.saving) return;
    this.resetForm();
    this.leaveForm();
  },

  onRecipientInput: function (e) {
    this.setData({ 'form.recipient': e.detail.value || '' });
  },

  onPhoneInput: function (e) {
    this.setData({ 'form.phone': String(e.detail.value || '').replace(/\D/g, '') });
  },

  onRegionInput: function (e) {
    this.setData({ 'form.region': (e.detail.value || '').slice(0, 50) });
  },

  onDetailInput: function (e) {
    this.setData({ 'form.detail': e.detail.value || '' });
  },

  onDefaultChange: function (e) {
    this.setData({ 'form.isDefault': !!e.detail.value });
  },

  onToggleDefault: function () {
    this.setData({ 'form.isDefault': !this.data.form.isDefault });
  },

  onFormSave: function () {
    var self = this;
    if (this._saving) return;
    var form = this.data.form;
    var recipient = (form.recipient || '').trim();
    var phone = form.phone || '';
    var region = (form.region || '').trim();
    var detail = (form.detail || '').trim();
    if (!recipient) {
      account.toast('请填写收货人姓名');
      return;
    }
    if (recipient.length > 20) {
      account.toast('收货人姓名过长');
      return;
    }
    if (!/^1[3-9]\d{9}$/.test(phone)) {
      account.toast('请输入正确的手机号');
      return;
    }
    if (!region) {
      account.toast('请填写省市区');
      return;
    }
    if (region.length > 50) {
      account.toast('省市区过长');
      return;
    }
    if (!detail) {
      account.toast('请填写详细地址');
      return;
    }
    if (detail.length > 120) {
      account.toast('详细地址过长');
      return;
    }
    var body = {
      recipient: recipient,
      phone: phone,
      region: region,
      detail: detail,
      isDefault: !!form.isDefault,
    };
    var editingId = this.data.editingId;
    this._saving = true;
    this.setData({ saving: true });
    request({
      base: 'official',
      url: '/api/oauth/addresses' + (editingId ? '/' + editingId : ''),
      method: editingId ? 'PUT' : 'POST',
      data: body,
      showError: false,
    }).then(function (res) {
      if (self._unloaded) return;
      self._saving = false;
      self.setData({ saving: false });
      if (res && res.success) {
        wx.showToast({ title: editingId ? '地址已更新' : '地址已添加', icon: 'success' });
        self.resetForm();
        keyboardUtil.resetPageKeyboard(self);
        if (wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
        self.setData({ view: 'list', loading: true }, function () {
          wx.pageScrollTo({ scrollTop: 0, duration: 0 });
        });
        self.load();
      } else {
        account.toast((res && res.error && res.error.message) || '保存失败，请稍后重试');
      }
    }).catch(function (err) {
      if (self._unloaded) return;
      self._saving = false;
      self.setData({ saving: false });
      if (account.isConsentRequired(err)) {
        account.toast('请先回首页同意隐私政策与服务条款');
        return;
      }
      if (account.isInsufficientScope(err)) {
        account.relogin('当前登录未获得地址管理权限，请重新登录');
        return;
      }
      account.toast((err && err.message) || '网络异常，保存失败，请稍后重试');
    });
  },

  // --------------------------------------------------------------------------
  // 删除（两步行内确认）
  // --------------------------------------------------------------------------

  onDeleteTap: function (e) {
    if (this.data.deleting) return;
    this.setData({ confirmingDeleteId: e.currentTarget.dataset.id });
  },

  onDeleteCancel: function () {
    if (this.data.deleting) return;
    this.setData({ confirmingDeleteId: '' });
  },

  onDeleteConfirm: function (e) {
    var self = this;
    var id = e.currentTarget.dataset.id;
    if (this._deleting || !id) return;
    this._deleting = true;
    this.setData({ deleting: true });
    request({
      base: 'official',
      url: '/api/oauth/addresses/' + id,
      method: 'DELETE',
      showError: false,
    }).then(function (res) {
      if (self._unloaded) return;
      self._deleting = false;
      self.setData({ deleting: false, confirmingDeleteId: '' });
      if (res && res.success) {
        wx.showToast({ title: '地址已删除', icon: 'none' });
        self.setData({ loading: true });
        self.load();
      } else {
        account.toast((res && res.error && res.error.message) || '删除失败，请稍后重试');
      }
    }).catch(function (err) {
      if (self._unloaded) return;
      self._deleting = false;
      self.setData({ deleting: false });
      if (account.isConsentRequired(err)) {
        account.toast('请先回首页同意隐私政策与服务条款');
        return;
      }
      if (account.isInsufficientScope(err)) {
        account.relogin('当前登录未获得地址管理权限，请重新登录');
        return;
      }
      account.toast((err && err.message) || '网络异常，删除失败，请稍后重试');
    });
  },
});
