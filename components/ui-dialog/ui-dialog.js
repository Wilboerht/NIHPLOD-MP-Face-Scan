var config = require('../../config.js');

Component({
  options: {
    addGlobalClass: true,
    multipleSlots: true,
  },

  properties: {
    show: { type: Boolean, value: false },
    variant: { type: String, value: 'sheet' },
    title: { type: String, value: '' },
    icon: { type: String, value: '' },
    dismissible: { type: Boolean, value: true },
    footer: { type: Boolean, value: false },
    footerCols: { type: String, value: '2' },
    closeButton: { type: Boolean, value: true },
    // 键盘弹起时需要抬升的高度（px）：底部弹层整体上移并压缩最大高度，避免输入区被键盘遮挡
    keyboardOffset: { type: Number, value: 0 },
  },

  data: {
    assetBase: config.ADVISORY_BASE_URL,
  },

  methods: {
    noop: function () {},

    onMaskTap: function () {
      if (this.properties.dismissible) this.triggerEvent('close');
    },

    onClose: function () {
      if (this.properties.dismissible) this.triggerEvent('close');
    },
  },
});
