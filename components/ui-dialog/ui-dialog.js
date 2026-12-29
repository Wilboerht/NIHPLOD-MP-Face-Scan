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
