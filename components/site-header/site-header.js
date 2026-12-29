var config = require('../../config.js');
var navMetrics = require('../../utils/nav-metrics.js');

Component({
  options: {
    addGlobalClass: true,
  },

  properties: {
    mode: { type: String, value: 'flow' },
    title: { type: String, value: '' },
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
    syncMenuItems: function () {
      var mode = this.properties.mode;
      var isReport = mode === 'report';
      var isHome = mode === 'home';
      var items = isReport
        ? [
            {
              key: 'account',
              label: '我的账户',
              description: '个人资料与会员权益',
              icon: 'circle-user-round',
              tintBg: '#DCE4EE',
            },
            {
              key: 'retest',
              label: '重新测试',
              description: '重新开始一次测肤',
              icon: 'rotate-ccw',
              tintBg: '#E8EFE5',
            },
          ]
        : (isHome
            ? [
                {
                  key: 'gift',
                  label: '测肤分享赢好礼',
                  description: '分享测肤海报，赢取专属好礼',
                  icon: 'gift-bronze',
                  tintBg: '#F5F0E7',
                  badge: '有礼',
                },
              ]
            : []
          ).concat([
            {
              key: 'factions',
              label: '了解肌智派',
              description: '认识肤质派系与护肤理念',
              icon: 'sparkles-azure',
              tintBg: '#DCE4EE',
            },
            {
              key: 'diary',
              label: '护肤档案',
              description: '每日打卡、肌肤趋势与测肤记录',
              icon: 'notebook-pen-ink',
              tintBg: '#E7EDF0',
            },
            {
              key: 'vip',
              label: '会员中心',
              description: '等级权益、积分商城与专属顾问',
              icon: 'crown',
              tintBg: '#F5F0E7',
            },
            {
              key: 'faq',
              label: '常见问题',
              description: '测肤、账户与积分兑换说明',
              icon: 'circle-help',
              tintBg: '#DCE4EE',
            },
          ]);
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
      else if (key === 'diary') this.openTab('diary');
      else if (key === 'vip') this.openTab('vip');
      else if (key === 'account') this.openTab('profile');
      else if (key === 'retest') this.triggerEvent('retest');
      else if (key === 'faq') wx.navigateTo({ url: '/pages/faq/faq' });
      else if (key === 'factions' || key === 'skin-types') wx.navigateTo({ url: '/pages/skin-types/skin-types' });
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
  },
});
