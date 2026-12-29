var config = require('../../config.js');
var navMetrics = require('../../utils/nav-metrics.js');

Component({
  options: {
    addGlobalClass: true,
    multipleSlots: true,
  },

  properties: {
    backLabel: { type: String, value: '' },
    progressCurrent: { type: Number, value: 0 },
    progressTotal: { type: Number, value: 0 },
    showExit: { type: Boolean, value: false },
    exitDisabled: { type: Boolean, value: false },
    interceptTabNav: { type: Boolean, value: false },
  },

  data: {
    assetBase: config.ADVISORY_BASE_URL,
    headerHeight: 64,
    hasTopRow: false,
    hasProgress: false,
    progressWidth: 0,
  },

  observers: {
    'backLabel, progressCurrent, progressTotal': function () {
      this.syncLayout();
    },
  },

  lifetimes: {
    attached: function () {
      var metrics = navMetrics.getNavMetrics();
      this.setData({ headerHeight: metrics.headerHeight });
      this.syncLayout();
    },
  },

  methods: {
    syncLayout: function () {
      var backLabel = this.properties.backLabel;
      var current = this.properties.progressCurrent;
      var total = this.properties.progressTotal;
      var hasProgress = total > 0;
      var ratio = hasProgress
        ? Math.min(1, (current + 0.5) / Math.max(total, 1))
        : 0;
      this.setData({
        hasTopRow: !!backLabel || hasProgress,
        hasProgress: hasProgress,
        progressWidth: Math.round(ratio * 1000) / 10,
      });
    },

    onBack: function () {
      this.triggerEvent('back');
    },
    onHeaderExit: function () {
      this.triggerEvent('exit');
    },
    onHeaderTabNav: function (e) {
      this.triggerEvent('tabnav', e.detail || {});
    },
  },
});
