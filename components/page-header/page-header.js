var config = require('../../config.js');
var navMetrics = require('../../utils/nav-metrics.js');

Component({
  options: {
    addGlobalClass: true,
  },

  properties: {
    title: { type: String, value: '' },
    showBack: { type: Boolean, value: true },
    fallbackUrl: { type: String, value: '/pages/index/index' },
    interceptBack: { type: Boolean, value: false },
  },

  data: {
    assetBase: config.ADVISORY_BASE_URL,
    statusBarHeight: 20,
    navBarHeight: 44,
    headerHeight: 64,
  },

  lifetimes: {
    attached: function () {
      var metrics = navMetrics.getNavMetrics();
      this.setData({
        statusBarHeight: metrics.statusBarHeight,
        navBarHeight: metrics.navBarHeight,
        headerHeight: metrics.headerHeight,
      });
    },
  },

  methods: {
    onBack: function () {
      if (this.properties.interceptBack) {
        this.triggerEvent('back');
        return;
      }
      var pages = getCurrentPages ? getCurrentPages() : [];
      if (pages.length > 1) {
        wx.navigateBack({ delta: 1 });
        return;
      }
      var fallbackUrl = this.properties.fallbackUrl || '/pages/index/index';
      wx.switchTab({
        url: fallbackUrl,
        fail: function () {
          wx.reLaunch({ url: fallbackUrl });
        },
      });
    },
  },
});
