Component({
  options: {
    addGlobalClass: true,
  },

  properties: {
    label: { type: String, value: '' },
    required: { type: Boolean, value: false },
    type: { type: String, value: 'text' },
    value: { type: String, value: '' },
    placeholder: { type: String, value: '' },
    maxlength: { type: Number, value: -1 },
    disabled: { type: Boolean, value: false },
    error: { type: String, value: '' },
  },

  methods: {
    onInput: function (event) {
      this.triggerEvent('fieldinput', { value: event.detail.value });
    },
  },
});
