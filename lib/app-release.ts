export function getLatestAppRelease() {
  return {
    latestVersion: process.env.TPAPER_LATEST_VERSION?.trim() || '1.5.2',
    runtimeVersion: process.env.TPAPER_LATEST_RUNTIME_VERSION?.trim() || '1.5.1',
    versionCode: Number(process.env.TPAPER_LATEST_VERSION_CODE || 9) || 9,
    apkUrl: process.env.TPAPER_LATEST_APK_URL?.trim() || 'https://github.com/TPGoFighting/TransPaper-App/releases/download/v1.5.2/TransPaper-v1.5.2-release.apk',
    releasePageUrl: process.env.TPAPER_LATEST_RELEASE_URL?.trim() || 'https://github.com/TPGoFighting/TransPaper-App/releases/tag/v1.5.2',
    repoUrl: 'https://github.com/TPGoFighting/TransPaper-App',
    apkFileName: 'TransPaper-v1.5.2-release.apk',
    apkSize: '15.9 MB',
    apkSha256: '62bd56da767e97e9494818be8d3df753ab52cf1f1827c047a27807a523279ffc',
    minAndroid: 'Android 7.0+ (arm64-v8a)',
    releaseNotes: [
      '彻底修复 Android 正式包「相册选图 / 拍照识题」在系统 Photo Picker 下的卡死问题，改为无损原图直传并补齐 R8 保护规则',
      '全链路加固文件上传与试卷解析：自动按文件头魔数/MIME 补全后缀、>1 MB 自动切换 96 KB 分片续传、支持扫描件 PDF / DOCX / 无扩展名图片稳定解析',
      '全链路加固主观题 AI 批改与深度诊断：接入双引擎自动故障切换与指数退避重试，模拟考交卷断点保留已完成评分',
      '保持 15.9 MB 极简 arm64-v8a 安装包体积，兼容 v1.5.1 热更新通道与跨端云同步',
    ],
  };
}
