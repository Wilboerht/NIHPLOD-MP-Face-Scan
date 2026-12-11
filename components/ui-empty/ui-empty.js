Component({
  options: {
    multipleSlots: true,
    addGlobalClass: true,
  },

  properties: {
    show: { type: Boolean, value: true },
    title: { type: String, value: '' },
    desc: { type: String, value: '' },
    actionText: { type: String, value: '' },
    actionType: { type: String, value: 'primary' },
    compact: { type: Boolean, value: false },
  },

  methods: {
    onAction: function () {
      this.triggerEvent('action');
    },
  },
});
