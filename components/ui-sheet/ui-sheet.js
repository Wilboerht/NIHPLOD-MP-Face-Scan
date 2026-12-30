Component({
  options: {
    multipleSlots: true,
    addGlobalClass: true,
  },

  properties: {
    show: { type: Boolean, value: false },
    title: { type: String, value: '' },
    titleIcon: { type: String, value: '' },
    subtitle: { type: String, value: '' },
    maxHeight: { type: String, value: '86vh' },
    closeOnMask: { type: Boolean, value: true },
    footer: { type: Boolean, value: false },
    borderless: { type: Boolean, value: false },
    // 键盘弹起时需要抬升的高度（px）：弹层整体上移并压缩最大高度，避免输入区被键盘遮挡
    keyboardOffset: { type: Number, value: 0 },
  },

  methods: {
    noop: function () {},

    onMaskTap: function () {
      if (this.properties.closeOnMask) this.triggerEvent('close');
    },

    onClose: function () {
      this.triggerEvent('close');
    },
  },
});
