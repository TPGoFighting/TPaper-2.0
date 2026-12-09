export function getLatestAppRelease() {
  return {
    latestVersion: process.env.TPAPER_LATEST_VERSION?.trim() || '1.5.1',
    runtimeVersion: process.env.TPAPER_LATEST_RUNTIME_VERSION?.trim() || '1.5.1',
    versionCode: Number(process.env.TPAPER_LATEST_VERSION_CODE || 8) || 8,
    apkUrl: process.env.TPAPER_LATEST_APK_URL?.trim() || 'https://github.com/TPGoFighting/TransPaper-App/releases/download/v1.5.1/TransPaper-v1.5.1-release.apk',
    releasePageUrl: process.env.TPAPER_LATEST_RELEASE_URL?.trim() || 'https://github.com/TPGoFighting/TransPaper-App/releases/tag/v1.5.1',
    repoUrl: 'https://github.com/TPGoFighting/TransPaper-App',
    apkFileName: 'TransPaper-v1.5.1-release.apk',
    apkSize: '15.8 MB',
    apkSha256: '34a4cc1a63f523892810b2e6fefadf227db80c79370b5e9ce525e11b7b1dbaf4',
    minAndroid: 'Android 7.0+ (arm64-v8a)',
    releaseNotes: [
      '安装包极致瘦身：Android 正式包由 110.4 MB 降至 15.8 MB（-85.7%），所有功能、动效与视觉 100% 不变',
      '服务与原生热更新迁移至 transpaper.space，跨端云同步答题进度、错题与收藏',
      '支持交卷前盲猜预估分、单题「蒙的」标记、即时诊断报告、按需 AI 深度诊断与 9:16 瓷白战报卡分享',
      '错题本升级为可清零弱项工作台，支持 T+3 天本地复盘提醒、连续 3 次低分题型预警与多卷考情 Rubric 融合预测卷',
    ],
  };
}
