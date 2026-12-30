// 全局常量配置
// 接口字段与 H5 仓库 skin-advisor-standalone 的 src/app/api/** 保持一致
function resolveEnv() {
  try {
    if (typeof wx !== 'undefined' && wx.getAccountInfoSync) {
      var info = wx.getAccountInfoSync();
      var version = info && info.miniProgram && info.miniProgram.envVersion;
      if (version === 'develop') return 'dev';
    }
  } catch (e) {}
  return 'prod';
}

var PRIVACY_VERSION = '2026-11-19';
var PRIVACY_COMPATIBLE_VERSIONS = ['2026-11-19', '2026-11-11', '2026-10-27'];
function isConsentVersionCompatible(version) {
  return PRIVACY_COMPATIBLE_VERSIONS.indexOf(version) !== -1;
}

var ENV = resolveEnv();
// 本地开发覆盖（config.local.js 可把 develop 环境指向线上或自定义联调地址；不存在时走默认本地地址）
var localConfig = null;
try { localConfig = require('./config.local.js'); } catch (e) {}
var OFFICIAL_BASE_URL = ENV === 'dev'
  ? ((localConfig && localConfig.OFFICIAL_BASE_URL) || 'http://127.0.0.1:3000')
  : 'https://nihplod.cn';
var ADVISORY_BASE_URL = ENV === 'dev'
  ? ((localConfig && localConfig.ADVISORY_BASE_URL) || 'http://127.0.0.1:3002')
  : 'https://smart.nihplod.cn';

module.exports = {
  ENV: ENV,
  // 官网主站（登录 / token 刷新）
  OFFICIAL_BASE_URL: OFFICIAL_BASE_URL,
  // 测肤子站（questions / face-analyze / analyze / session/status / history）
  ADVISORY_BASE_URL: ADVISORY_BASE_URL,
  // OAuth public client（无 secret）
  MP_CLIENT_ID: 'wechat-mp-skin',

  // 订阅消息模板 ID（微信公众平台申请后填入；留空自动跳过订阅请求，功能静默降级）
  //   REPORT_READY    报告完成通知（公共模板库「检测报告生成提醒」：thing1=服务名称 / thing2=温馨提示 / time3=完结时间）
  //   RETEST_REMINDER 复测提醒（公共模板库「打卡提醒」：thing1=活动名称 / thing2=温馨提示 / time3=提醒时间；
  //                   与报告完成同一次授权弹窗一起勾选；发送侧：官网 cron 每日扫描「上次测肤满 28 天」用户）
  //   ADVISOR_REPLY   人工顾问回复通知（需与主站 MP_ADVISOR_TEMPLATE_REPLY 配置同一模板才生效；留空跳过）
  // 生命周期回顾/产品建议/反馈邀请/换季推荐暂不启用，后续有运营计划再申请并补充模板。
  SUBSCRIBE_TEMPLATES: {
    REPORT_READY: 'BMlKM4BcD4loHeWmHiT1ktvK3sugpDQaQNm2cLAZocI',
    RETEST_REMINDER: 'eWR6LRZzF8sgcxkxCbqgHbtWVnbBlfzpSi8lVLQ6tZ8',
    ADVISOR_REPLY: '',
  },

  // 隐私协议版本：与子站当前 CONSENT_VERSION 保持一致
  PRIVACY_VERSION: PRIVACY_VERSION,
  // 兼容的旧版本（与 H5 consent-constants.ts 的 CONSENT_COMPATIBLE_VERSIONS 对齐）
  PRIVACY_COMPATIBLE_VERSIONS: PRIVACY_COMPATIBLE_VERSIONS,
  isConsentVersionCompatible: isConsentVersionCompatible,

  // 微信小店：当前商品级短链/商品 id 存在后端 purchaseLinks 中，
  // 有 shortLink 才显示「微信小店购买」；没有配置时按钮自动隐藏。
  // store-product 升级预留：拿到小店 appid + 商品 id 后在此填 appid，
  // 并把结果页购买入口切到 <store-product>（基础库 3.5.5+，Windows/Mac 不支持）。
  WECHAT_SHOP: {
    appid: '',
    itemPath: '',
  },

  // 积分商城小程序（与测肤小程序同一主站账号体系，跳转前需在 app.json 声明 appid）
  POINTS_MP: {
    appid: 'wx9fb8f3d1c719c4ed',
    path: 'pages/home/home',
  },

  // 本地存储 key
  STORAGE_KEYS: {
    ACCESS_TOKEN: 'mp_access_token',
    REFRESH_TOKEN: 'mp_refresh_token',
    PENDING_REVOCATION: 'mp_pending_revocation',
    TOKEN_EXPIRES_AT: 'mp_token_expires_at',
    USER_INFO: 'mp_user_info',
    NEED_BINDING: 'mp_need_binding',
    PRIVACY_AGREED: 'mp_privacy_agreed',
    ANSWERS: 'mp_advisor_answers',
    ANSWERS_SAVED_AT: 'mp_advisor_answers_saved_at',
    ANSWERS_STEP: 'mp_advisor_step',
    SKIN_STATE: 'mp_skin_state',
    LAST_GENDER: 'mp_last_test_gender',
    FACE_ERROR: 'mp_face_error',
    FREE_RETRY: 'mp_free_retry',
    FREE_RETRY_SESSION_ID: 'mp_free_retry_session_id',
    GENDER_MISMATCH_ACK: 'mp_gender_mismatch_ack',
    REPORT_FEEDBACK_PREFIX: 'mp_report_feedback_',
    FACE_IMAGE_PATH: 'mp_face_image_path',
    FACE_IMAGE_SIDE_PATHS: 'mp_face_image_side_paths',
    RESULT_PREFIX: 'mp_result_',
    LATEST_SESSION: 'mp_latest_session',
    LATEST_SESSION_OWNER: 'mp_latest_session_owner',
    PENDING_ANALYSIS: 'mp_pending_analysis',
    PENDING_ROUTE: 'mp_pending_route',
    FLOW_OWNER: 'mp_flow_owner',
    ADVISOR_REPORT_CONTEXT: 'mp_advisor_report_context',
  },
};
