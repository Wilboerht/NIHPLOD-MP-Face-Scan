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
