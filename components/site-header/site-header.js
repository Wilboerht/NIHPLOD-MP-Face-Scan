var config = require('../../config.js');
var navMetrics = require('../../utils/nav-metrics.js');

// 「探索更多」菜单项定义（单一定义源，各页面通过 mode 只决定顺序/取舍）
var MENU_ITEMS = {
  gift: {
    key: 'gift',
    label: '测肤分享赢好礼',
    description: '分享测肤海报，赢取专属好礼',
    icon: 'gift-bronze',
    tintBg: '#F5F0E7',
    badge: '有礼',
  },
  retest: {
    key: 'retest',
    label: '重新测试',
    description: '',
    icon: 'rotate-ccw',
    tintBg: '#E8EFE5',
  },
  account: {
    key: 'account',
    label: '我的账户',
    description: '',
    icon: 'circle-user-round',
    tintBg: '#DCE4EE',
  },
  diary: {
    key: 'diary',
    label: '护肤档案',
    description: '每日打卡、肌肤趋势与测肤记录',
    icon: 'notebook-pen-ink',
    tintBg: '#E7EDF0',
  },
  vip: {
    key: 'vip',
    label: '会员中心',
    description: '等级权益、积分商城与专属顾问',
    icon: 'crown',
    tintBg: '#F5F0E7',
  },
  factions: {
    key: 'factions',
    label: '了解肌智派',
    description: '认识肤质派系与护肤理念',
    icon: 'sparkles-azure',
    tintBg: '#DCE4EE',
  },
  faq: {
    key: 'faq',
    label: '常见问题',
    description: '测肤、账户与积分兑换说明',
    icon: 'circle-help',
    tintBg: '#DCE4EE',
  },
  home: {
    key: 'home',
    label: '返回首页',
    description: '',
    icon: 'house',
    tintBg: '#E7EDF0',
  },
};

// 各页面菜单排序（按当前页面主任务优先；当前页入口不展示；返回类操作置底）
var MENU_ORDER = {
  // 首页：活动置顶，其次高频档案/会员，科普与帮助靠后
  home: ['gift', 'diary', 'vip', 'factions', 'faq'],
  // 结果页：复测与历史对比优先，账户/帮助靠后，返回首页置底
  report: ['retest', 'diary', 'account', 'faq', 'home'],
  // 档案页：隐藏当前页「护肤档案」，会员中心前置
  diary: ['vip', 'factions', 'faq'],
  // 顾问页：会员权益优先
  flow: ['vip', 'factions', 'diary', 'faq'],
  // 我的：页面内已有会员中心入口，菜单弱化会员，隐藏当前账户入口
  profile: ['factions', 'faq', 'diary'],
};

Component({
  options: {
    addGlobalClass: true,
  },

  properties: {
    mode: { type: String, value: 'flow' },
    title: { type: String, value: '' },
    showBack: { type: Boolean, value: false },
    showMenu: { type: Boolean, value: true },
    showExit: { type: Boolean, value: false },
    exitDisabled: { type: Boolean, value: false },
    interceptTabNav: { type: Boolean, value: false },
  },

  data: {
    assetBase: config.ADVISORY_BASE_URL,
    statusBarHeight: 20,
    navBarHeight: 44,
    headerHeight: 64,
    menuOpen: false,
    year: new Date().getFullYear(),
    menuItems: [],
  },

  observers: {
    mode: function () {
      this.syncMenuItems();
    },
    showMenu: function (visible) {
      if (!visible) this.closeMenu();
    },
  },

  lifetimes: {
    attached: function () {
      var metrics = navMetrics.getNavMetrics();
      this.setData({
        statusBarHeight: metrics.statusBarHeight,
        navBarHeight: metrics.navBarHeight,
        headerHeight: metrics.headerHeight,
      });
      this.syncMenuItems();
    },
    detached: function () {
      wx.showTabBar({ animation: false, fail: function () {} });
    },
  },

  pageLifetimes: {
    hide: function () {
      this.closeMenu();
    },
  },

  methods: {
    onBack: function () {
      this.triggerEvent('back');
    },

    syncMenuItems: function () {
      var mode = this.properties.mode;
      var order = MENU_ORDER[mode] || MENU_ORDER.flow;
      var items = order.map(function (key) {
        return Object.assign({}, MENU_ITEMS[key]);
      });
      this.setData({ menuItems: items });
    },

    noop: function () {},

    setTabBarVisible: function (visible) {
      var opts = { animation: false, fail: function () {} };
      if (visible) {
        if (wx.showTabBar) wx.showTabBar(opts);
      } else if (wx.hideTabBar) {
        wx.hideTabBar(opts);
      }
    },

    onToggleMenu: function () {
      if (!this.properties.showMenu) return;
      var next = !this.data.menuOpen;
      this.setData({ menuOpen: next });
      this.setTabBarVisible(!next);
    },

    closeMenu: function () {
      if (this.data.menuOpen) {
        this.setData({ menuOpen: false });
        this.setTabBarVisible(true);
      }
    },

    onLogo: function () {
      this.closeMenu();
      wx.reLaunch({ url: '/pages/index/index' });
    },

    openTab: function (tab) {
      if (tab === 'vip') {
        wx.navigateTo({ url: '/pages/membership/membership' });
        return;
      }
      if (this.properties.interceptTabNav) {
        this.triggerEvent('tabnav', { tab: tab });
        return;
      }
      var url = tab === 'diary'
        ? '/pages/archive/archive'
        : '/pages/profile/profile';
      wx.switchTab({ url: url });
    },

    onMenuItem: function (e) {
      var key = e.currentTarget.dataset.key;
      this.closeMenu();
      if (key === 'gift') this.triggerEvent('gift');
      else if (key === 'home') this.onReturnHome();
      else if (key === 'diary') this.openTab('diary');
      else if (key === 'vip') this.openTab('vip');
      else if (key === 'account') this.openTab('profile');
      else if (key === 'retest') this.triggerEvent('retest');
      else if (key === 'faq') wx.navigateTo({ url: '/pages/faq/faq' });
      else if (key === 'factions') wx.navigateTo({ url: '/pages/skin-types/skin-types' });
    },

    onReturnHome: function () {
      this.closeMenu();
      wx.reLaunch({ url: '/pages/index/index' });
    },

    onExitTap: function () {
      if (this.properties.exitDisabled) return;
      this.closeMenu();
      this.triggerEvent('exit');
    },

    onOpenPrivacy: function () {
      this.closeMenu();
      wx.navigateTo({ url: '/pages/legal/legal?type=privacy' });
    },

    onOpenTerms: function () {
      this.closeMenu();
      wx.navigateTo({ url: '/pages/legal/legal?type=terms' });
    },

    onOpenOfficial: function () {
      this.closeMenu();
      wx.setClipboardData({
        data: 'https://nihplod.cn',
        success: function () {
          wx.showToast({ title: '已复制官网地址', icon: 'none' });
        },
      });
    },
  },
});
