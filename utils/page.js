/**
 * 页面注册包装（用于 checkJs 类型检查）
 *
 * 小程序页面普遍通过 `this._xxx` 挂载非 data 的自定义实例属性（定时器、请求序号等），
 * 官方 Page 类型只认识 data 与 options 里的方法，直接 checkJs 会产生大量
 * “Property does not exist” 噪音。这里把自定义实例部分放宽为 Record<string, any>，
 * 同时保留 data 字面量推断与 wx API 调用的类型检查。
 *
 * 后续可为具体页面用更精确的 TCustom typedef 替换 Record<string, any>，逐步收紧。
 *
 * @template TData
 * @param {WechatMiniprogram.Page.Options<TData, Record<string, any>>} options
 */
function definePage(options) {
  Page(options);
}

module.exports = {
  definePage: definePage,
};
