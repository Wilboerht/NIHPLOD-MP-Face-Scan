var FAQ = require('../../utils/faq-data.js');
var definePage = require('../../utils/page.js').definePage;

definePage({
  data: {
    items: FAQ.list || [],
    expanded: -1,
  },

  onLoad: function () {
    wx.setNavigationBarTitle({ title: '常见问题' });
  },

  onToggle: function (e) {
    var index = Number(e.currentTarget.dataset.index);
    this.setData({ expanded: this.data.expanded === index ? -1 : index });
  },
});
