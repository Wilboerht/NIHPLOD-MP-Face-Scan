const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const storage = {};
const queue = [];
let app = null;
let capturedPage = null;
let failures = 0;
let loginAttempts = 0;

function assert(cond, message) {
  if (cond) console.log('ok:', message);
  else { failures += 1; console.error('FAIL:', message); }
}
function resetStorage() { for (const key of Object.keys(storage)) delete storage[key]; }

global.wx = {
  getStorageSync: (key) => (key in storage ? storage[key] : ''),
  setStorageSync: (key, value) => { storage[key] = value; },
  removeStorageSync: (key) => { delete storage[key]; },
  getStorageInfoSync: () => ({ keys: Object.keys(storage) }),
  getFileSystemManager: () => ({ unlink: () => {}, readFile: () => {} }),
  getPrivacySetting: (opts) => opts && opts.success && opts.success({ needAuthorization: false }),
  request: (opts) => {
    const next = queue.shift();
    if (!next) { opts.fail && opts.fail({ errMsg: 'mock request failed' }); return; }
    const body = Object.prototype.hasOwnProperty.call(next, 'data') ? next.data : next;
    opts.success && opts.success({ statusCode: next.statusCode || 200, data: body, header: next.header || {} });
  },
  showToast: () => {},
  reLaunch: () => {},
  navigateBack: () => {},
  stopPullDownRefresh: () => {},
  getCurrentPages: () => [{ route: 'pages/index/index', options: {} }],
  getWindowInfo: () => ({ statusBarHeight: 20, pixelRatio: 2 }),
  getSystemInfoSync: () => ({ SDKVersion: '3.16.2', pixelRatio: 2 }),
  getAppBaseInfo: () => ({ SDKVersion: '3.16.2' }),
  getRandomValues: (opts) => opts.success && opts.success({ randomValues: new Uint8Array(256).buffer }),
  login: (opts) => {
    loginAttempts += 1;
    if (opts && opts.success) opts.success({ code: 'wx-code-' + loginAttempts });
  },
};
global.getApp = () => app;
global.getCurrentPages = () => [{ route: 'pages/index/index', options: {} }];
global.App = (obj) => { app = obj; };
global.Page = (obj) => {
  capturedPage = obj;
  obj.data = JSON.parse(JSON.stringify(obj.data || {}));
  obj.setData = function (patch, cb) { Object.assign(this.data, patch); if (cb) cb(); };
};

const config = require(path.join(ROOT, 'config.js'));
const handoff = require(path.join(ROOT, 'utils/handoff.js'));
const percentileUtil = require(path.join(ROOT, 'utils/percentile.js'));
const accountUtil = require(path.join(ROOT, 'utils/account.js'));
const pointsUi = require(path.join(ROOT, 'utils/points-ui.js'));
const K = config.STORAGE_KEYS;
const auth = require(path.join(ROOT, 'utils/auth.js'));
const util = require(path.join(ROOT, 'utils/util.js'));
const reportView = require(path.join(ROOT, 'utils/report-view.js'));
const keyboardUtil = require(path.join(ROOT, 'utils/keyboard.js'));
require(path.join(ROOT, 'app.js'));
require(path.join(ROOT, 'pages/analyzing/analyzing.js'));
const analyzingPage = capturedPage;
require(path.join(ROOT, 'pages/history/history.js'));
const historyPage = capturedPage;
require(path.join(ROOT, 'pages/advisor/advisor.js'));
const advisorPage = capturedPage;
require(path.join(ROOT, 'pages/questionnaire/questionnaire.js'));
const questionnairePage = capturedPage;

function baseSession() {
  storage[K.USER_INFO] = { id: 'u1', name: 'A' };
  storage[K.ACCESS_TOKEN] = 'token';
  storage[K.REFRESH_TOKEN] = 'refresh';
  storage[K.TOKEN_EXPIRES_AT] = Date.now() + 3600000;
}

(async () => {
  // 文本清洗
  assert(util.plainText('用量&lt;1ml &amp; 温和') === '用量<1ml & 温和', 'plainText decodes entities');

  // 隐私同意：新同意 -> 服务端缺失 -> 补授权 -> 标记已同步
  resetStorage(); baseSession();
  app.recordPrivacyConsent({ pendingSync: true });
  assert(storage[K.PRIVACY_AGREED].pendingSync === true, 'fresh consent is pending');
  queue.push({ data: { success: true, data: { version: config.PRIVACY_VERSION, granted: [], missing: ['privacy','terms','face','health','ai'] } } });
  queue.push({ data: { success: true, data: { version: config.PRIVACY_VERSION, granted: ['privacy','terms','face','health','ai'], missing: [] } } });
  assert(await app.syncPrivacyConsent() === true, 'sync grants missing consent');
  assert(storage[K.PRIVACY_AGREED].pendingSync === false, 'sync marks consent synced');

  // 已同步的同意在服务端撤回后不能被静默重授
  queue.push({ data: { success: true, data: { version: config.PRIVACY_VERSION, granted: [], missing: ['privacy','terms','face','health','ai'] } } });
  assert(await app.syncPrivacyConsent() === false, 'sync refuses silent re-grant');
  assert(!storage[K.PRIVACY_AGREED], 'revoked consent cleared locally');

  // 服务端撤回时 index 的只读核对应清本地；待同步中的本地同意不拦截
  resetStorage(); baseSession();
  storage[K.PRIVACY_AGREED] = {
    version: config.PRIVACY_VERSION,
    consentedAt: new Date().toISOString(),
    userId: 'u1',
    scopes: ['privacy', 'terms', 'face', 'health', 'ai'],
    pendingSync: false,
  };
  queue.push({ data: { success: true, data: { version: config.PRIVACY_VERSION, granted: [], missing: ['privacy','terms','face','health','ai'] } } });
  const reconciled = await new Promise((resolve) => app.reconcilePrivacyConsent(resolve));
  assert(reconciled === false && !storage[K.PRIVACY_AGREED], 'reconcile clears server-revoked consent');
  storage[K.PRIVACY_AGREED] = {
    version: config.PRIVACY_VERSION,
    consentedAt: new Date().toISOString(),
    userId: 'u1',
    scopes: ['privacy', 'terms', 'face', 'health', 'ai'],
    pendingSync: true,
  };
  const pendingReconciled = await new Promise((resolve) => app.reconcilePrivacyConsent(resolve));
  assert(pendingReconciled === true && queue.length === 0, 'pending consent skips read-only reconcile');

  // 自动续期失败：保留在途流程，登录后按账号归属决定是否清理
  resetStorage(); baseSession();
  storage[K.ANSWERS] = { gender: 'female' };
  storage[K.ANSWERS_SAVED_AT] = Date.now();
  storage[K.FACE_IMAGE_PATH] = '/tmp/front.jpg';
  storage[K.PENDING_ANALYSIS] = { sessionId: 's', fingerprint: 'f', createdAt: Date.now() };
  auth.clearSession({ preserveFlow: true, preservePendingRoute: true });
  assert(!storage[K.ACCESS_TOKEN] && storage[K.FLOW_OWNER] === 'u1', 'preserveFlow stores owner');
  assert(storage[K.ANSWERS] && storage[K.FACE_IMAGE_PATH] && storage[K.PENDING_ANALYSIS], 'preserveFlow keeps in-flight data');
  storage[K.USER_INFO] = { id: 'u1' };
  assert(auth.ensureFlowOwnerForCurrentUser() === false && !!storage[K.ANSWERS], 'same user keeps flow');
  storage[K.USER_INFO] = { id: 'u2' };
  storage[K.FLOW_OWNER] = 'u1';
  assert(auth.ensureFlowOwnerForCurrentUser() === true && !storage[K.ANSWERS], 'different user clears flow');

  // 启动清理：旧版 pending 里的完整面部结果会被移除
  resetStorage();
  storage[K.PENDING_ANALYSIS] = { sessionId: 's', fingerprint: 'f', createdAt: Date.now(), faceAnalysis: { status: 'done', health: 'x' } };
  auth.cleanupStaleFlowState();
  const pending = storage[K.PENDING_ANALYSIS];
  assert(pending && !pending.faceAnalysis && pending.faceReady === true, 'cleanup strips pending PII');

  // 问卷草稿不再设 TTL（与 H5 一致），启动清理保留草稿与归属
  resetStorage();
  storage[K.ANSWERS] = { gender: 'female' };
  storage[K.ANSWERS_SAVED_AT] = Date.now() - 8 * 24 * 3600 * 1000;
  storage[K.FLOW_OWNER] = 'u1';
  auth.cleanupStaleFlowState();
  assert(!!storage[K.ANSWERS] && storage[K.FLOW_OWNER] === 'u1', 'stale draft kept without TTL');

  // 分析 session 复用规则
  storage['mp_flow_session_id'] = 's1';
  storage[K.PENDING_ANALYSIS] = { sessionId: 's1', fingerprint: 'fp1', faceReady: true, createdAt: Date.now() };
  analyzingPage._faceReady = false;
  assert(analyzingPage.loadPending('fp2') === false && analyzingPage._needsNewSession === true, 'changed fingerprint on same flow forces new session');
  storage[K.PENDING_ANALYSIS] = { sessionId: 's2', fingerprint: 'fp2', createdAt: Date.now() - 31 * 60 * 1000 };
  storage['mp_flow_session_id'] = 's2';
  assert(analyzingPage.loadPending('fp2', '', true) === true, 'photo pending reused within 6 hours');
  storage[K.PENDING_ANALYSIS] = { sessionId: 's2b', fingerprint: 'fp2', createdAt: Date.now() - 7 * 3600 * 1000 };
  storage['mp_flow_session_id'] = 's2b';
  assert(analyzingPage.loadPending('fp2', '', true) === false && analyzingPage._needsNewSession === true, 'photo pending expires after 6 hours');
  storage[K.PENDING_ANALYSIS] = { sessionId: 's2c', fingerprint: 'fp2', faceReady: true, createdAt: Date.now() - 23 * 3600 * 1000 };
  storage['mp_flow_session_id'] = 's2c';
  analyzingPage._faceReady = false;
  assert(analyzingPage.loadPending('fp2', '', false) === true, 'faceReady pending reused within 24 hours');
  storage[K.PENDING_ANALYSIS] = { sessionId: 's2d', fingerprint: 'fp2', faceReady: true, createdAt: Date.now() - 25 * 3600 * 1000 };
  storage['mp_flow_session_id'] = 's2d';
  assert(analyzingPage.loadPending('fp2', '', false) === false && analyzingPage._needsNewSession === true, 'faceReady pending expires after 24 hours');
  storage[K.PENDING_ANALYSIS] = { sessionId: 's3', fingerprint: 'fp3', faceReady: true, faceAnalysis: { secret: 1 }, createdAt: Date.now() };
  storage['mp_flow_session_id'] = 'new';
  analyzingPage._faceAnalysis = null;
  assert(analyzingPage.loadPending('fp3') === true && analyzingPage._faceAnalysis === null && analyzingPage._faceReady === true, 'only faceReady loaded from pending');

  // analyzing 重试回归：面部阶段已完成、本地照片被清理后，仍能只按答案 + 肤质复用 session
  storage[K.PENDING_ANALYSIS] = {
    sessionId: 's4',
    fingerprint: 'fp-with-photo',
    baseFingerprint: 'base4',
    faceReady: true,
    createdAt: Date.now(),
  };
  storage['mp_flow_session_id'] = 's4';
  analyzingPage._faceAnalysis = null;
  analyzingPage._faceReady = false;
  assert(
    analyzingPage.loadPending('fp-without-photo', 'base4', false) === true &&
    analyzingPage._sessionId === 's4' &&
    analyzingPage._faceReady === true &&
    analyzingPage._needsNewSession === false,
    'faceReady pending reused after local photo cleanup'
  );
  assert(
    analyzingPage.loadPending('fp-with-another-photo', 'base4', true) === false &&
    analyzingPage._needsNewSession === true,
    'changed photo fingerprint still forces new session'
  );
  assert(
    analyzingPage.loadPending('fp-without-photo', 'other-answers', false) === false,
    'different answers do not reuse faceReady pending'
  );
  analyzingPage._sessionId = 's5';
  analyzingPage._pendingFingerprint = 'fp5';
  analyzingPage._pendingBaseFingerprint = 'base5';
  analyzingPage.savePending();
  assert(
    storage[K.PENDING_ANALYSIS].sessionId === 's5' &&
    storage[K.PENDING_ANALYSIS].baseFingerprint === 'base5',
    'pending stores base fingerprint'
  );

  assert(analyzingPage.errorActionFor({ isConsent: true }) === 'reconsent', 'consent error routed to reconsent');
  assert(analyzingPage.errorActionFor({ statusCode: 429 }) === 'retry', 'rate limit error routed to retry');
  assert(analyzingPage.errorActionFor({ statusCode: 403 }) === 'home', 'forbidden error routed home');
  assert(analyzingPage.errorActionFor(null, 'FACE_REQUIRED') === 'retake', 'face error routed to retake');
  assert(analyzingPage.errorActionFor({ isFacePending: true }) === 'retry', 'face pending error routed to retry');

  // 图片 data URL 长度边界：服务端 1.5M 上限包含 data URL 前缀，超限先压缩
  const originalGetFs = wx.getFileSystemManager;
  const originalCompressImage = wx.compressImage;
  wx.getFileSystemManager = () => ({
    unlink: () => {},
    readFile: (opts) => {
      if (opts.filePath === '/tmp/huge.jpg') opts.success({ data: 'A'.repeat(1499990) });
      else if (opts.filePath === '/tmp/compressed.jpg') opts.success({ data: 'AAAA' });
      else if (opts.fail) opts.fail();
    },
  });
  wx.compressImage = (opts) => opts.success({ tempFilePath: '/tmp/compressed.jpg' });
  const hugeDataUrl = await analyzingPage.readImageAsBase64('/tmp/huge.jpg');
  assert(hugeDataUrl === 'data:image/jpeg;base64,AAAA', 'data url prefix counted in image size limit');
  wx.getFileSystemManager = originalGetFs;
  if (originalCompressImage) wx.compressImage = originalCompressImage;
  else delete wx.compressImage;

  // 百分位兜底与密码规则
  const lowPct = percentileUtil.fallbackPercentileForScore(60);
  const midPct = percentileUtil.fallbackPercentileForScore(72);
  const highPct = percentileUtil.fallbackPercentileForScore(84);
  assert(lowPct >= 1 && highPct <= 97 && lowPct < midPct && midPct < highPct, 'percentile fallback monotonic');
  assert(percentileUtil.fallbackPercentileForScore(NaN) >= 1, 'percentile fallback handles NaN');
  assert(accountUtil.validatePassword('Aa1' + '密'.repeat(29)) === '', 'password utf8 > 72 bytes allowed');
  assert(accountUtil.validatePassword('adminadmin') !== '', 'password rejects extra weak word');
  assert(accountUtil.validatePassword('Ax9Kp2Lm') === '', 'password valid baseline');
  assert(accountUtil.validatePassword('abcdef12') !== '', 'password requires uppercase');

  // 同意版本兼容旧版本
  resetStorage(); baseSession();
  storage[K.PRIVACY_AGREED] = {
    version: '2026-11-11',
    consentedAt: new Date().toISOString(),
    userId: 'u1',
    scopes: ['privacy', 'terms', 'face', 'health', 'ai'],
    pendingSync: false,
  };
  assert(app.hasPrivacyConsentForCurrentUser() === true, 'compatible consent version accepted');

  // 问卷多选不再限制 primaryConcern 数量；none/unknown 在所有多选题互斥
  questionnairePage.data.questions = [{
    id: 'primaryConcern',
    fieldName: 'primaryConcern',
    type: 'multiple',
    options: [
      { value: 'aging', label: 'A' }, { value: 'acne', label: 'B' }, { value: 'spots', label: 'C' },
      { value: 'dryness', label: 'D' }, { value: 'sensitivity', label: 'E' }, { value: 'dark_circles', label: 'F' },
    ],
  }, {
    id: 'medicalBeauty',
    fieldName: 'medicalBeauty',
    type: 'multiple',
    options: [{ value: 'none', label: '无' }, { value: 'laser', label: '激光' }, { value: 'acid', label: '酸' }],
  }];
  questionnairePage.data.answers = {};
  questionnairePage._genderConfirmed = true;
  questionnairePage.refreshVisible(0);
  assert(questionnairePage.data.maxSelect === 0, 'primaryConcern has no client-side max');
  ['aging', 'acne', 'spots', 'dryness', 'sensitivity', 'dark_circles'].forEach((value) => {
    questionnairePage.onMultiTap({ currentTarget: { dataset: { value } } });
  });
  assert(questionnairePage.data.multiDraft.length === 6, 'primaryConcern allows selecting all options');
  questionnairePage.data.multiDraft = ['laser', 'acid'];
  questionnairePage.onMultiTap({ currentTarget: { dataset: { value: 'none' } } });
  assert(questionnairePage.data.multiDraft.length === 1 && questionnairePage.data.multiDraft[0] === 'none', 'none is exclusive on all multiple questions');
  if (questionnairePage._advanceTimer) clearTimeout(questionnairePage._advanceTimer);
  questionnairePage._advanceTimer = null;
  questionnairePage._advancing = false;

  // 从拍照页返回问卷（退出拍照/重拍）后需能再次完成问卷进入下一步
  questionnairePage._finishing = true;
  questionnairePage.data.limitBlocked = false;
  questionnairePage.onShow();
  assert(questionnairePage._finishing === false, 'questionnaire resets finishing flag on show');

  // ReportView 文本清洗与 key
  resetStorage(); baseSession();
  const view = {
    meta: { skinTypeLabel: '混干', overallScore: 72, analyzedAt: '2026-11-14T00:00:00.000Z' },
    summary: { overview: '用量&lt;1ml', topFinding: { id: 'f1', title: '泛红&amp;干燥', severity: 'mild', severityLabel: '轻度', observation: '观察' }, strengths: ['稳定'], nextStep: '继续' },
    dimensions: [{ key: 'waterOil', label: '水油平衡', score: 70, gradeLabel: '良好', details: 'A &amp; B' }],
    zones: [{ key: 'forehead', condition: '正常', advice: '保持', scores: [], needsAttention: false }],
    conditions: [{ condition: '痘痘', severity: 'mild', severityLabel: '轻度', area: '额头', description: '描述' }],
    findings: [{ id: 'f1', title: '泛红', observation: '观察', evidence: [], severity: 'mild', severityLabel: '轻度' }],
    routine: { morning: [{ text: '清洁' }], night: [{ text: '修护' }] },
    safety: { excluded: ['酒精'], actives: [], conflicts: [], patchTest: '', sunProtection: '', whenToSeeDoctor: [] },
    next: { retestFocus: ['水油平衡'], retestInDays: 28 },
    products: [], legacy: false,
  };
  const pageData = reportView.toPageData(view);
  assert(pageData.summary === '用量<1ml' && pageData.topFinding.title === '泛红&干燥', 'ReportView decodes entities');
  assert(pageData.dimensionList[0].details === 'A & B', 'ReportView dimension text decoded');
  assert(pageData.conditions[0].key && pageData.routine.morning[0].key === 'm0' && pageData.routine.night[0].key === 'n0', 'ReportView keys added');

  // 历史列表静默刷新保留旧分页并保持排序
  resetStorage(); baseSession();
  historyPage.onLoad();
  function item(i) {
    return { sessionId: 's' + i, completedAt: '2026-11-' + String(20 - i).padStart(2, '0') + 'T10:00:00.000Z', view: { overallScore: 70, skinTypeLabel: '混干', topFinding: { title: 't' + i } } };
  }
  const first = [];
  for (let i = 0; i < 20; i++) first.push(item(i));
  queue.push({ history: first, pagination: { total: 40, totalPages: 2 } });
  await historyPage.fetchHistory(1);
  const fresh = [{ sessionId: 'new', completedAt: '2026-11-30T10:00:00.000Z', view: {} }];
  for (let i = 0; i < 19; i++) fresh.push(item(i));
  queue.push({ history: fresh, pagination: { total: 40, totalPages: 2 } });
  await historyPage.fetchHistory(1, { silent: true });
  assert(historyPage.data.list.length === 21, 'history silent refresh keeps older pages');
  assert(historyPage.data.list[0].sessionId === 'new', 'history silent refresh keeps sort order');
  assert(historyPage.data.hasMore === true, 'history hasMore uses total');

  // 登出撤销失败会持久化，随后重试成功才删除记录
  resetStorage(); baseSession();
  queue.push({ statusCode: 500, data: { error: 'server_error' } });
  const revokeAccepted = await auth.logout();
  assert(revokeAccepted === false, 'logout reports unconfirmed server revocation');
  assert(storage[K.PENDING_REVOCATION][0].token === 'refresh', 'failed revocation persisted');
  assert(!storage[K.ACCESS_TOKEN] && !storage[K.REFRESH_TOKEN], 'logout clears local tokens');
  queue.push({ statusCode: 200, data: {} });
  const revokeRetried = await auth.flushPendingRevocations();
  assert(revokeRetried === true && !storage[K.PENDING_REVOCATION], 'retry success clears pending revocation');

  // 登录：5xx 自动重试一次，成功保存会话
  resetStorage();
  const beforeLoginCalls = loginAttempts;
  queue.push({ statusCode: 500, data: { success: false, error: { code: 'INTERNAL_ERROR', message: '服务器内部错误' } } });
  queue.push({ statusCode: 200, data: { success: true, data: { accessToken: 'a-retry', refreshToken: 'r-retry', expiresIn: 900, user: { id: 'u1', nickname: 'Retry' } } } });
  const retried = await auth.login();
  assert(retried.accessToken === 'a-retry' && storage[K.ACCESS_TOKEN] === 'a-retry', 'login retries once on 5xx and saves session');
  assert(loginAttempts - beforeLoginCalls === 2, 'login retry requests a fresh wx.login code');

  // 登录：连续 5xx 重试后仍失败，展示友好文案并保留状态码
  resetStorage();
  const beforeFailCalls = loginAttempts;
  queue.push({ statusCode: 500, data: { success: false, error: { code: 'INTERNAL_ERROR', message: '服务器内部错误' } } });
  queue.push({ statusCode: 503, data: { success: false, error: { code: 'INTERNAL_ERROR', message: '服务器错误' } } });
  let loginErr = null;
  try { await auth.login(); } catch (e) { loginErr = e; }
  assert(loginErr && loginErr.message === '登录服务暂时不可用，请稍后重试', 'login maps 5xx to friendly message');
  assert(loginErr.statusCode === 503 && loginAttempts - beforeFailCalls === 2, 'login keeps statusCode and stops after one retry');

  // 登录：4xx 业务错误不重试，保留服务端文案
  resetStorage();
  const before4xxCalls = loginAttempts;
  queue.push({ statusCode: 401, data: { success: false, error: { code: 'WECHAT_AUTH_FAILED', message: '微信登录失败，请重试' } } });
  let login4xxErr = null;
  try { await auth.login(); } catch (e) { login4xxErr = e; }
  assert(login4xxErr && login4xxErr.message === '微信登录失败，请重试', 'login keeps 4xx business message');
  assert(loginAttempts - before4xxCalls === 1, 'login does not retry 4xx');

  // 发送验证码：5xx 不重试，转友好文案
  resetStorage();
  queue.push({ statusCode: 500, data: { success: false, error: { code: 'INTERNAL_ERROR', message: '服务器错误' } } });
  let smsErr = null;
  try { await auth.sendBindSmsCode('13800138000', 'bind-token'); } catch (e) { smsErr = e; }
  assert(smsErr && smsErr.message === '验证码发送失败，请稍后重试' && smsErr.statusCode === 500, 'send sms maps 5xx to friendly message');
  assert(queue.length === 0, 'send sms does not auto retry');

  // 绑定成功直接复用响应双 Token，不再额外调用登录
  resetStorage();
  const beforeBindLoginCalls = loginAttempts;
  queue.push({ statusCode: 200, data: { success: true, data: { accessToken: 'bind-a', refreshToken: 'bind-r', expiresIn: 600, user: { id: 'u2', nickname: 'Binder', avatar: '/uploads/avatar.webp' } } } });
  await auth.bindWithSms('13800138000', '123456', 'bind-token');
  assert(storage[K.ACCESS_TOKEN] === 'bind-a' && storage[K.REFRESH_TOKEN] === 'bind-r', 'bind saves returned oauth tokens');
  assert(storage[K.USER_INFO].id === 'u2' && storage[K.USER_INFO].name === 'Binder', 'bind saves returned user');
  assert(storage[K.USER_INFO].avatarUrl === config.OFFICIAL_BASE_URL + '/uploads/avatar.webp', 'bind absolutizes avatar');
  assert(loginAttempts === beforeBindLoginCalls, 'bind skips redundant login request');

  // 发送验证码：bindToken 失效时自动重新微信静默授权并重试发码
  resetStorage();
  storage['mp_bind_token'] = 'stale-bind-token';
  storage['mp_bind_token_at'] = Date.now();
  const beforeSmsRefreshLogin = loginAttempts;
  queue.push({ statusCode: 401, data: { success: false, error: { code: 'BIND_AUTH_REQUIRED', message: '绑定授权已失效，请重新完成微信授权或登录本人账号后重试' } } });
  queue.push({ statusCode: 200, data: { success: true, data: { needBinding: true, bindToken: 'fresh-bind-token' } } });
  queue.push({ statusCode: 200, data: { success: true, data: { expiresIn: 300 } } });
  const smsPrepared = await auth.sendAccountLoginCode('13800138000');
  assert(smsPrepared.alreadyLoggedIn === false, 'send code does not report logged in');
  assert(storage['mp_bind_token'] === 'fresh-bind-token', 'send code refreshes stale bind token');
  assert(loginAttempts === beforeSmsRefreshLogin + 1, 'send code re-authenticates once for stale bind token');

  // 登录：bindToken 已使用时刷新 bindToken 并用新 token 重试绑定
  resetStorage();
  storage['mp_bind_token'] = 'stale-bind-token';
  storage['mp_bind_token_at'] = Date.now();
  queue.push({ statusCode: 400, data: { success: false, error: { code: 'BIND_TOKEN_USED', message: '该微信授权已使用，请重新获取微信授权' } } });
  queue.push({ statusCode: 200, data: { success: true, data: { needBinding: true, bindToken: 'fresh-bind-token' } } });
  queue.push({ statusCode: 200, data: { success: true, data: { accessToken: 'bind-a2', refreshToken: 'bind-r2', expiresIn: 600, user: { id: 'u3', nickname: 'Bound' } } } });
  const reloginResult = await auth.accountLogin('13800138000', '123456');
  assert(reloginResult.alreadyLoggedIn === false && storage[K.ACCESS_TOKEN] === 'bind-a2', 'account login retries bind with fresh bind token');

  // 登录：bind 实际已在服务端完成时，刷新授权直接恢复登录
  resetStorage();
  storage['mp_bind_token'] = 'stale-bind-token';
  storage['mp_bind_token_at'] = Date.now();
  queue.push({ statusCode: 400, data: { success: false, error: { code: 'BIND_TOKEN_USED', message: '该微信授权已使用，请重新获取微信授权' } } });
  queue.push({ statusCode: 200, data: { success: true, data: { needBinding: false, accessToken: 'auto-a', refreshToken: 'auto-r', expiresIn: 900, user: { id: 'u4', nickname: 'Auto' } } } });
  const recovered = await auth.accountLogin('13800138000', '123456');
  assert(recovered.alreadyLoggedIn === true && storage[K.ACCESS_TOKEN] === 'auto-a', 'account login recovers when bind already completed');

  // 主站法律同意同步：登录后补写 /api/oauth/consent，并记录标记
  resetStorage(); baseSession();
  storage[K.PRIVACY_AGREED] = {
    version: config.PRIVACY_VERSION,
    consentedAt: new Date().toISOString(),
    userId: 'u1',
    scopes: ['privacy', 'terms', 'face', 'health', 'ai'],
    pendingSync: false,
  };
  queue.push({ data: { success: true } });
  const mainConsent = require(path.join(ROOT, 'utils/main-consent.js'));
  assert(await mainConsent.syncMainLegalConsent({ force: true }) === true, 'main consent sync posts');
  assert(storage[K.PRIVACY_AGREED].mainConsentVersion === config.PRIVACY_VERSION, 'main consent marker saved');

  // 游客同意不继承到登录账号
  resetStorage(); baseSession();
  storage[K.PRIVACY_AGREED] = {
    version: config.PRIVACY_VERSION,
    consentedAt: new Date().toISOString(),
    userId: '',
    scopes: ['privacy', 'terms', 'face', 'health', 'ai'],
    pendingSync: false,
  };
  assert(app.adoptPrivacyConsentForCurrentUser() === false, 'guest consent not adopted');

  // 顾问图片消息映射：相对 URL 绝对化、[图片] 占位不重复展示
  const mappedImage = advisorPage.mapMessage.call({}, {
    id: 'm-img',
    senderType: 'USER',
    clientMessageId: 'c_img',
    content: '[图片]',
    attachments: [{
      id: 'att1',
      type: 'image',
      url: '/api/advisor/chat/media/att1?exp=1&sig=x',
      width: 720,
      height: 960,
    }],
    createdAt: '2026-12-11T10:00:00.000Z',
  });
  assert(mappedImage.isImage === true && mappedImage.attachments.length === 1, 'advisor maps image attachment');
  assert(
    mappedImage.attachments[0].url.indexOf(config.OFFICIAL_BASE_URL + '/api/advisor/chat/media/') === 0,
    'advisor absolutizes image URL'
  );
  assert(mappedImage.showText === false, 'advisor hides [图片] fallback text');

  const mappedCaption = advisorPage.mapMessage.call({}, {
    id: 'm-img-2',
    senderType: 'USER',
    clientMessageId: 'c_img_2',
    content: '看看这个',
    attachments: [{ id: 'att2', type: 'image', url: '/x.webp', width: 1, height: 1 }],
    createdAt: '2026-12-11T10:01:00.000Z',
  });
  assert(mappedCaption.showText === true, 'advisor keeps image caption text');

  // 服务端消息到达后按 clientMessageId 替换乐观图片消息，不重复
  const optimisticCtx = {
    data: {
      messages: [{
        id: 'local_1',
        clientMessageId: 'c_img',
        content: '[图片]',
        attachments: [{ id: 'local_1', type: 'image', url: 'wxfile://tmp.jpg' }],
        createdAt: '2026-12-11T09:59:00.000Z',
        failed: false,
        aiFailed: false,
      }],
    },
    _failedPayloads: {},
  };
  const mergedMessages = advisorPage.mergeMessages.call(optimisticCtx, [mappedImage]);
  assert(mergedMessages.length === 1 && mergedMessages[0].id === 'm-img', 'advisor merge replaces optimistic image');

  const mappedProduct = advisorPage.mapMessage.call({}, {
    id: 'm-prod',
    senderType: 'AI',
    content: '可以看看这两款。',
    productCards: {
      version: 1,
      catalogVersion: 'c1',
      items: [{
        id: 'p1',
        name: '净透温和洁面慕斯',
        category: '洁面',
        price: '680',
        image: 'https://smart.nihplod.cn/uploads/products/cleanser.webp',
        benefits: ['温和清洁'],
        keyIngredients: ['椰油酰甘氨酸钾'],
        purchaseLinks: [{
          platformKey: 'tmall',
          platform: '天猫国际',
          url: 'https://detail.tmall.com/item.htm?id=1',
        }],
      }],
    },
    createdAt: '2026-12-11T10:00:00.000Z',
  });
  assert(mappedProduct.productCards.length === 1, 'advisor maps product cards');
  assert(mappedProduct.productCards[0].priceText === '¥680', 'advisor keeps product price text');
  assert(
    mappedProduct.productCards[0].priceCurrency === '¥' &&
    mappedProduct.productCards[0].priceAmount === '680',
    'advisor splits product price for display'
  );
  assert(mappedProduct.productCards[0].purchaseLinks.length === 1, 'advisor keeps safe product links');

  const adminWithCards = advisorPage.mapMessage.call({}, {
    id: 'm-admin-cards',
    senderType: 'ADMIN',
    content: '人工推荐',
    productCards: {
      version: 1,
      catalogVersion: 'c1',
      items: [{
        id: 'pa1',
        name: '人工推荐面霜',
        category: '面霜',
        price: '980',
        image: 'https://nihplod.cn/uploads/products/cream.webp',
      }],
    },
    createdAt: '2026-12-11T10:00:00.000Z',
  });
  assert(adminWithCards.productCards.length === 1, 'advisor maps admin product cards');

  const userWithCards = advisorPage.mapMessage.call({}, {
    id: 'm-user-cards',
    senderType: 'USER',
    content: '不要显示卡片',
    productCards: {
      version: 1,
      catalogVersion: 'c1',
      items: [{ id: 'p1', name: '恶意卡片', category: '洁面', price: '1', image: 'https://x.test/a.webp' }],
    },
    createdAt: '2026-12-11T10:00:00.000Z',
  });
  assert(userWithCards.productCards.length === 0, 'advisor never renders user product cards');

  // 转人工意图：只识别明确命令，不把咨询/否定/转述误判为转人工
  for (const text of [
    '转人工',
    '帮我转人工',
    '麻烦帮我转接人工客服',
    '请转人工，谢谢',
    '我要人工客服',
    '能帮我转人工吗？',
    '人工客服在吗',
    '找人工',
    '真人客服',
    '转人工吧',
  ]) {
    assert(handoff.isAdvisorHandoffRequest(text) === true, `handoff true: ${text}`);
  }
  for (const text of [
    '人工客服几点上班？',
    '人工客服周末在吗',
    '人工客服怎么联系',
    '你们有人工客服吗',
    '我不想转人工',
    '不用转人工',
    '不需要人工客服',
    '先不转人工',
    '人工客服说让我等消息',
    '转人工后还需要等多久',
    '怎么转人工',
    '如何转人工',
  ]) {
    assert(handoff.isAdvisorHandoffRequest(text) === false, `handoff false: ${text}`);
  }

  // 法律同意成功必须清掉卡片/loading，否则会停在“提交中”且无法再次提交
  resetStorage(); baseSession();
  advisorPage.data.legalConsentRequired = true;
  advisorPage.data.legalConsentLoading = false;
  advisorPage.data.error = 'old-error';
  advisorPage._reportSessionId = '';
  const originalFetchChat = advisorPage.fetchChat;
  const originalStartPolling = advisorPage.startPolling;
  advisorPage.fetchChat = function () { return Promise.resolve(); };
  advisorPage.startPolling = function () {};
  queue.push({ data: { success: true, data: {} } });
  queue.push({ data: { success: true, data: {} } });
  advisorPage.onAgreeLegalConsent();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert(
    advisorPage.data.legalConsentRequired === false &&
    advisorPage.data.legalConsentLoading === false &&
    advisorPage.data.error === '',
    'legal consent success clears card/loading'
  );
  advisorPage.fetchChat = originalFetchChat;
  advisorPage.startPolling = originalStartPolling;

  // 退出登录/401：清空头部权益、档案、待发图片与草稿
  advisorPage.data.messages = [{ id: 'm1' }];
  advisorPage.data.membershipLabel = '金卡会员';
  advisorPage.data.membershipLevel = 'GOLD';
  advisorPage.data.profileEntries = [{ key: '肤质', value: '干性' }];
  advisorPage.data.pendingImage = { localPath: 'x' };
  advisorPage.data.input = 'draft';
  advisorPage.data.hasReportContext = true;
  advisorPage._userId = 'u1';
  advisorPage._sendSeq = 0;
  advisorPage._fetchSeq = 0;
  advisorPage._pendingImageSeq = 0;
  advisorPage._failedPayloads = { c1: { content: 'x' } };
  advisorPage.clearSignedOutState({
    clearMessages: true,
    clearIdentity: true,
    clearReportContext: true,
  });
  assert(advisorPage.data.notLoggedIn === true, 'signed-out sets login state');
  assert(advisorPage.data.messages.length === 0, 'signed-out clears messages');
  assert(advisorPage.data.membershipLabel === '' && advisorPage.data.membershipLevel === '', 'signed-out clears membership header');
    assert(advisorPage.data.copiedMessageId === '', 'signed-out clears copy state');
  assert(advisorPage.data.pendingImage === null && advisorPage.data.input === '', 'signed-out clears draft and pending image');
  assert(advisorPage.data.hasReportContext === false, 'signed-out hides report context');
  assert(advisorPage._userId === '', 'signed-out clears identity');

  // 同一账号重新登录：只清 transient loading，不清消息
  advisorPage.data.messages = [{ id: 'm2' }];
  advisorPage.data.sending = true;
  advisorPage.data.sendingImage = true;
  advisorPage.data.handoffLoading = true;
  advisorPage.data.consentLoading = true;
  advisorPage.data.legalConsentLoading = true;
  advisorPage.data.loadingEarlier = true;
  advisorPage._sending = true;
  advisorPage._pendingHandoffAt = Date.now();
  advisorPage.resetTransientLoadingState();
  assert(advisorPage.data.messages.length === 1, 'same-user epoch change keeps messages');
  assert(
    advisorPage.data.sending === false &&
    advisorPage.data.sendingImage === false &&
    advisorPage.data.handoffLoading === false &&
    advisorPage.data.consentLoading === false &&
    advisorPage.data.legalConsentLoading === false &&
    advisorPage.data.loadingEarlier === false,
    'same-user epoch change clears transient loading'
  );
  assert(advisorPage._pendingHandoffAt === 0, 'same-user epoch change clears handoff marker');

  // 欢迎语 SYSTEM 消息不作为聊天消息展示，空会话用于触发欢迎卡片
  const welcomeMsg = advisorPage.mapMessage.call({}, {
    id: 'sys-welcome',
    senderType: 'SYSTEM',
    content: '您好，我是您的专属护肤顾问。可以告诉我您的肤质、当前诉求，或直接问我护肤和产品搭配问题。',
    createdAt: '2026-12-11T10:00:00.000Z',
  });
  assert(welcomeMsg.isWelcomeMessage === true, 'advisor marks welcome system message');
  const mergedWelcome = advisorPage.mergeMessages.call({ data: { messages: [] }, _failedPayloads: {} }, [welcomeMsg]);
  assert(mergedWelcome.length === 0, 'advisor hides welcome system message');

  // 过期图片：附件已清理时展示“已清理”提示，不显示 [图片] 占位气泡
  const expiredImage = advisorPage.mapMessage.call({}, {
    id: 'm-expired',
    senderType: 'USER',
    clientMessageId: 'c_expired',
    content: '[图片]',
    attachments: [],
    attachmentsExpired: true,
    createdAt: '2026-12-11T10:02:00.000Z',
  });
  assert(
    expiredImage.attachmentsExpired === true && expiredImage.showText === false,
    'advisor marks expired image without placeholder bubble'
  );

  // 积分商城展示映射与响应解包
  assert(pointsUi.unwrap({ success: true, data: { available: 10 } }).available === 10, 'points unwrap data envelope');
  assert(pointsUi.unwrap({ available: 8 }).available === 8, 'points unwrap flat body');
  const lockedGift = pointsUi.mapGift({ id: 'g1', name: 'A', cost: null, stock: null, affordable: false }, { unlockLevelName: '银卡会员' });
  assert(lockedGift.action === 'vip' && lockedGift.buttonText === '查看会员权益', 'gift locked for regular member');
  const soldOutGift = pointsUi.mapGift({ id: 'g2', name: 'B', cost: 100, stock: 0, affordable: true }, {});
  assert(soldOutGift.action === 'disabled' && soldOutGift.statusClass === 'soldout', 'gift sold out disabled');
  const redeemableGift = pointsUi.mapGift({ id: 'g3', name: 'C', cost: 100, stock: 2, affordable: true }, {});
  assert(redeemableGift.action === 'redeem' && redeemableGift.costText === '100 积分', 'gift redeemable mapping');
  const ledgerRow = pointsUi.mapLedgerRow({ id: 'l1', type: 'CHECKIN', amount: 2, remaining: 2, expiresAt: '2027-01-01T00:00:00.000Z', createdAt: '2026-12-01T00:00:00.000Z' });
  assert(ledgerRow.typeLabel === '打卡奖励' && ledgerRow.amountText === '+2', 'ledger row mapping');
  const redemptionRow = pointsUi.mapRedemptionRow({ id: 'r1', productName: '礼品', status: 'FULFILLED', points: 120, createdAt: '2026-12-01T00:00:00.000Z' });
  assert(redemptionRow.statusText === '已发货' && redemptionRow.pointsText === '-120 积分', 'redemption row mapping');
  assert(redemptionRow.pointsValueText === '120 积分' && redemptionRow.statusTone === 'fulfilled', 'redemption display fields');
  assert(redeemableGift.costNumber === '100' && redeemableGift.descriptionText === '', 'gift display fields');
  const htmlGift = pointsUi.mapGift({ id: 'g4', name: 'D', description: '<p>舒缓修护</p>', cost: 100, stock: 1, affordable: true }, {});
  assert(htmlGift.descriptionText === '舒缓修护' && pointsUi.stripHtml('<p>A <b>B</b></p>') === 'A B', 'gift description strip html');
  const ledgerRowWithNote = pointsUi.mapLedgerRow({ id: 'l2', type: 'CHECKIN', amount: 3, note: '连续打卡第3天', createdAt: '2026-12-01T00:00:00.000Z' });
  assert(ledgerRowWithNote.displayLabel === '打卡奖励（连续打卡第3天）' && /^\d{4}-\d{2}-\d{2}$/.test(ledgerRowWithNote.dateOnly), 'ledger display label');

  const originalGetWindowInfo = wx.getWindowInfo;
  wx.getWindowInfo = () => ({ screenHeight: 852, windowHeight: 852 });
  assert(keyboardUtil.getKeyboardLift(0) === 0, 'keyboard lift hidden is 0');
  assert(keyboardUtil.getKeyboardLift(336) === 336, 'keyboard lift full screen equals keyboard height');
  wx.getWindowInfo = () => ({ screenHeight: 852, windowHeight: 769 });
  assert(keyboardUtil.getKeyboardLift(336) === 253, 'keyboard lift subtracts native tabBar gap');
  assert(keyboardUtil.getKeyboardLift(60) === 0, 'keyboard lift never negative');
  wx.getWindowInfo = () => ({ screenHeight: 852, windowHeight: 516 });
  assert(keyboardUtil.getKeyboardLift(336) === 0, 'keyboard lift subtracts resized window height');
  wx.getWindowInfo = originalGetWindowInfo;

  if (failures > 0) {
    console.error(`\n${failures} test(s) failed`);
    process.exit(1);
  }
  console.log('\nAll core tests passed');
})();
