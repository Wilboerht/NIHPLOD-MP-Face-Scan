// 自定义顶部栏对齐微信原生胶囊：返回状态栏/导航栏/整栏高度（px）
function getNavMetrics() {
  var info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
  var statusBarHeight = (info && info.statusBarHeight) || 20;
  var navBarHeight = 44;
  try {
    var rect = wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null;
    if (rect && rect.height && rect.top >= statusBarHeight) {
      var computed = (rect.top - statusBarHeight) * 2 + rect.height;
      if (computed >= 36 && computed <= 64) navBarHeight = computed;
    }
  } catch (e) {}
  return {
    statusBarHeight: statusBarHeight,
    navBarHeight: navBarHeight,
    headerHeight: statusBarHeight + navBarHeight,
  };
}

module.exports = {
  getNavMetrics: getNavMetrics,
};
