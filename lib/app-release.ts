export function getLatestAppRelease() {
  return {
    latestVersion: process.env.TPAPER_LATEST_VERSION?.trim() || '1.5.0',
    runtimeVersion: process.env.TPAPER_LATEST_RUNTIME_VERSION?.trim() || '1.5.0',
    versionCode: Number(process.env.TPAPER_LATEST_VERSION_CODE || 7) || 7,
    apkUrl: process.env.TPAPER_LATEST_APK_URL?.trim() || 'https://github.com/TPGoFighting/TransPaper-App/releases/download/v1.5.0/TransPaper-v1.5.0-release.apk',
    releasePageUrl: process.env.TPAPER_LATEST_RELEASE_URL?.trim() || 'https://github.com/TPGoFighting/TransPaper-App/releases/tag/v1.5.0',
    repoUrl: 'https://github.com/TPGoFighting/TransPaper-App',
    apkFileName: 'TransPaper-v1.5.0-release.apk',
    apkSize: '110.4 MB',
    apkSha256: 'a5bd6c4b8c40e2861b00bbda1b120c9c8ab0c89c3ddb0d194916bc3184e7e92e',
    minAndroid: 'Android 7.0+',
    releaseNotes: [
      '服务与热更新域名迁移至 transpaper.space，支持跨端云同步答题进度、错题与收藏',
      '新增交卷前盲猜预估分（提交锁定）、单题「蒙的」标记、即时诊断报告与按需 AI 深度诊断',
      '错题本升级为可清零弱项工作台：重做答对自动封堵归档，支持 T+3 天本地复盘提醒与连续 3 次低分题型预警',
      '新增 9:16 瓷白成绩诊断战报卡一键分享，以及 2–5 卷多卷考情 Rubric 融合预测卷',
    ],
  };
}
