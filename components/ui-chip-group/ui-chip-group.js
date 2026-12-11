Component({
  options: {
    addGlobalClass: true,
  },

  properties: {
    options: { type: Array, value: [] },
    value: { type: null, value: '' },
    multiple: { type: Boolean, value: false },
    max: { type: Number, value: 0 },
    columns: { type: Number, value: 0 },
    size: { type: String, value: 'md' },
  },

  data: {
    items: [],
  },

  lifetimes: {
    attached: function () {
      this.buildItems();
    },
  },

  observers: {
    'options, value': function () {
      this.buildItems();
    },
  },

  methods: {
    buildItems: function () {
      var options = Array.isArray(this.properties.options) ? this.properties.options : [];
      var value = this.properties.value;
      var multiple = this.properties.multiple;
      var selected = multiple
        ? (Array.isArray(value) ? value : [])
        : value;
      this.setData({
        items: options.map(function (option) {
          var item = option && typeof option === 'object' ? option : { value: option, label: String(option) };
          return {
            value: item.value,
            label: item.label,
            color: item.color || '',
            selected: multiple
              ? selected.indexOf(item.value) > -1
              : selected === item.value,
          };
        }),
      });
    },

    onTap: function (event) {
      var value = event.currentTarget.dataset.value;
      if (!this.properties.multiple) {
        this.triggerEvent('change', { value: value });
        return;
      }
      var current = Array.isArray(this.properties.value) ? this.properties.value.slice() : [];
      var index = current.indexOf(value);
      if (index > -1) {
        current.splice(index, 1);
      } else {
        var max = this.properties.max;
        if (max > 0 && current.length >= max) {
          this.triggerEvent('overflow', { max: max });
          return;
        }
        current.push(value);
      }
      this.triggerEvent('change', { value: current });
    },

    noop: function () {},
  },
});
