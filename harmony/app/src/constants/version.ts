/**
 * 版本号单一来源（JS 侧）。
 * 鸿蒙的 versionName/versionCode 在 AppScope/app.json5，打包时由构建脚本写入，
 * 两处必须同步升级 —— 改这里时记得一起改 app.json5。
 */
export const APP_VERSION = '2.1.2-harmony.34';
export const APP_BUILD = '10035';
export const APP_VERSION_TEXT = `${APP_VERSION}（${APP_BUILD}）`;
