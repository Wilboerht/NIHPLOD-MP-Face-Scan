// 键盘弹起时的自定义抬升计算（配合 input/textarea 的 adjust-position="{{false}}" 使用）
// 1. 键盘高度以屏幕底部为基准；
// 2. 自定义导航页的 webview 从屏幕顶部 y=0 绘制，但底部可能因原生 tabBar 高于屏幕底部；
// 3. 部分机型/系统在键盘弹起时还会压缩 windowHeight，这部分已经让出的高度需要扣除；
// 4. 返回相对 webview 底部需要抬升的 px，保证输入区紧贴键盘顶部，同时页面内容继续绘制在键盘下方，
//    避免 iOS 半透明键盘透出原生底层背景（发黑）。
var navMetrics = require('./nav-metrics.js');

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

// 常规滚动表单页手动避让键盘时，把聚焦控件滚到键盘上方（或固定顶栏下方）的可视区域
function scrollFieldIntoView(fieldId, options) {
  if (!fieldId) return;
  var opts = options || {};
  var lift = Number(opts.lift) || 0;
  var margin = Number(opts.margin);
  if (isNaN(margin)) margin = 16;
  var safeTop = Number(opts.safeTop);
  if (isNaN(safeTop) || safeTop < 0) {
    safeTop = navMetrics.getNavMetrics().headerHeight + 4;
  }
  var info = null;
  try {
    info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
  } catch (e) {
    info = null;
  }
  var viewportHeight = (info && Number(info.windowHeight)) || 0;
  if (!viewportHeight) return;
  var keyboardTop = viewportHeight - lift;
  var query = wx.createSelectorQuery();
  query.selectViewport().scrollOffset();
  query.select('#' + fieldId).boundingClientRect();
  query.exec(function (res) {
    var offset = res && res[0];
    var rect = res && res[1];
    if (!rect) return;
    var scrollTop = Number(offset && offset.scrollTop) || 0;
    var target = scrollTop;
    if (lift > 0 && rect.bottom > keyboardTop - margin) {
      target = scrollTop + (rect.bottom - (keyboardTop - margin));
    } else if (safeTop > 0 && rect.top < safeTop) {
      target = scrollTop - (safeTop - rect.top);
    }
    if (Math.abs(target - scrollTop) < 1) return;
    wx.pageScrollTo({
      scrollTop: Math.max(0, Math.round(target)),
      duration: 160,
    });
  });
}

// ===== 常规滚动表单页统一接入 =====
// 页面需在 data 中声明 keyboardLift: 0，并在根节点末尾放占位：
// <view wx:if="{{keyboardLift}}" class="kb-spacer" style="height: {{keyboardLift}}px;"></view>
// 输入控件需声明 id、adjust-position="{{false}}" 并绑定：
// bindfocus="onFieldFocus" bindkeyboardheightchange="onKeyboardHeightChange"

function initPageKeyboard(page) {
  if (!page) return;
  page._focusedFieldId = '';
  page._scrollTimer = null;
}

function resetPageKeyboard(page) {
  if (!page) return;
  if (page._scrollTimer) {
    clearTimeout(page._scrollTimer);
    page._scrollTimer = null;
  }
  if (page.data && page.data.keyboardLift) page.setData({ keyboardLift: 0 });
}

function handleFieldFocus(page, event) {
  if (!page) return;
  var id = (event && event.currentTarget && event.currentTarget.id) || '';
  if (!id) return;
  page._focusedFieldId = id;
  if (page.data.keyboardLift > 0) ensureFieldVisible(page);
}

function handleKeyboardHeightChange(page, event) {
  if (!page) return;
  var height = event && event.detail ? Number(event.detail.height) || 0 : 0;
  var lift = getKeyboardLift(height);
  if (lift === page.data.keyboardLift) return;
  page.setData({ keyboardLift: lift }, function () {
    if (lift > 0) ensureFieldVisible(page);
  });
}

function ensureFieldVisible(page) {
  if (page._scrollTimer) clearTimeout(page._scrollTimer);
  page._scrollTimer = setTimeout(function () {
    page._scrollTimer = null;
    if (page._unloaded) return;
    scrollFieldIntoView(page._focusedFieldId, {
      lift: page.data.keyboardLift,
      margin: 16,
    });
  }, 90);
}

module.exports = {
  getKeyboardLift: getKeyboardLift,
  scrollFieldIntoView: scrollFieldIntoView,
  initPageKeyboard: initPageKeyboard,
  resetPageKeyboard: resetPageKeyboard,
  handleFieldFocus: handleFieldFocus,
  handleKeyboardHeightChange: handleKeyboardHeightChange,
};
