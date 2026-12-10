/**
 * 项目内扩展的 Error 字段（request/auth 层统一附加的元数据）。
 * 仅用于 checkJs 类型检查，不改变运行时行为。
 */
interface Error {
  statusCode?: number;
  data?: any;
  headers?: Record<string, string>;
  isNetworkError?: boolean;
  isSessionStale?: boolean;
  isRefreshRejected?: boolean;
  isAccountDisabled?: boolean;
  isAdvisoryDisabled?: boolean;
  requireLogin?: boolean;
  skippedRedirect?: boolean;
  needRefresh?: boolean;
  isConsent?: boolean;
  isConsentTransient?: boolean;
  isFacePending?: boolean;
}

interface WxRequestResultLike {
  statusCode: number;
  data?: any;
  header?: Record<string, string>;
}
