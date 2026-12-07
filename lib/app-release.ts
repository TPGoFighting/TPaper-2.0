export function getLatestAppRelease() {
  return {
    latestVersion: process.env.TPAPER_LATEST_VERSION?.trim() || '1.4.0',
    runtimeVersion: process.env.TPAPER_LATEST_RUNTIME_VERSION?.trim() || '1.4.0',
    versionCode: Number(process.env.TPAPER_LATEST_VERSION_CODE || 6) || 6,
    apkUrl: process.env.TPAPER_LATEST_APK_URL?.trim() || 'https://github.com/TPGoFighting/TransPaper-App/releases/download/v1.4.0/TransPaper-v1.4.0-release.apk',
    releasePageUrl: process.env.TPAPER_LATEST_RELEASE_URL?.trim() || 'https://github.com/TPGoFighting/TransPaper-App/releases/tag/v1.4.0',
    repoUrl: 'https://github.com/TPGoFighting/TransPaper-App',
    apkFileName: 'TransPaper-v1.4.0-release.apk',
    apkSize: '110.2 MB',
    apkSha256: 'c6f36e323c1bc08a802971ee1a88c46969793dfa9285be8f63a3c523ae3353cb',
    minAndroid: 'Android 7.0+',
    releaseNotes: [
      '界面与动效全面升级：焕新工作台与 3D TP 吉祥物解析动效，新增字体大小与默认字体设置',
      '题型自适应与三色手写批注：附带橘/蓝/红三色批注、错题本/收藏夹中心、模拟考倒计时与离线试卷库',
      '代码展示重构：选择题与答案代码块默认自动折行并配行号槽、横滑切换与全屏阅读器',
      '多选上传与自定义模拟卷：导入文件、拍照与相册均支持多选；模拟卷支持「与原卷一致 / 按资料规定 / 自定义」命题标准',
    ],
  };
}
