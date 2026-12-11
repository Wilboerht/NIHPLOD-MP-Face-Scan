Component({
  options: {
    multipleSlots: true,
    addGlobalClass: true,
  },

  properties: {
    label: { type: String, value: '' },
    value: { type: String, value: '' },
    arrow: { type: Boolean, value: true },
    clickable: { type: Boolean, value: true },
    danger: { type: Boolean, value: false },
  },

  methods: {
    onTap: function () {
      if (!this.properties.clickable) return;
      this.triggerEvent('rowtap');
    },
  },
});
