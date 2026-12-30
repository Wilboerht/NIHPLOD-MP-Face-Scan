// 键盘弹起时的自定义抬升计算（配合 input/textarea 的 adjust-position="{{false}}" 使用）
// 1. 键盘高度以屏幕底部为基准；
// 2. 自定义导航页的 webview 从屏幕顶部 y=0 绘制，但底部可能因原生 tabBar 高于屏幕底部；
// 3. 部分机型/系统在键盘弹起时还会压缩 windowHeight，这部分已经让出的高度需要扣除；
// 4. 返回相对 webview 底部需要抬升的 px，保证输入区紧贴键盘顶部，同时页面内容继续绘制在键盘下方，
//    避免 iOS 半透明键盘透出原生底层背景（发黑）。
function getKeyboardLift(keyboardHeight) {
  var height = Number(keyboardHeight) || 0;
  if (height <= 0) return 0;
  var info = null;
  try {
    info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
  } catch (e) {
    info = null;
  }
  if (!info) return height;
  var screenHeight = Number(info.screenHeight) || 0;
  var windowHeight = Number(info.windowHeight) || 0;
  if (!screenHeight || !windowHeight) return height;
  var bottomGap = screenHeight - windowHeight;
  if (!(bottomGap > 0)) return height;
  return Math.max(0, height - bottomGap);
}

module.exports = {
  getKeyboardLift: getKeyboardLift,
};
