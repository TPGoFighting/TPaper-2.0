export function getAuthEnv() {
  return {
    secret: process.env.BETTER_AUTH_SECRET?.trim() || '',
    baseUrl: process.env.BETTER_AUTH_URL?.trim() || 'https://tpaper.tpgofighting.top',
    githubClientId: process.env.GITHUB_CLIENT_ID?.trim() || '',
    githubClientSecret: process.env.GITHUB_CLIENT_SECRET?.trim() || '',
    googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || '',
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || '',
  };
}

export function getMailEnv() {
  return {
    resendApiKey: process.env.RESEND_API_KEY?.trim() || '',
    from:
      process.env.EMAIL_FROM?.trim() ||
      process.env.RESEND_FROM?.trim() ||
      process.env.SMTP_FROM?.trim() ||
      '',
    smtpHost: process.env.SMTP_HOST?.trim() || '',
    smtpPort: Number(process.env.SMTP_PORT || 465),
    smtpSecure: process.env.SMTP_SECURE !== 'false',
    smtpUser: process.env.SMTP_USER?.trim() || '',
    smtpPass: process.env.SMTP_PASS?.trim() || '',
  };
}

export function getPayEnv() {
  return {
    baseUrl: process.env.TP_PAY_BASE_URL?.trim() || '',
    internalUrl: process.env.TP_PAY_INTERNAL_URL?.trim() || '',
    appId: process.env.TP_PAY_APP_ID?.trim() || 'tpaper',
    appSecret: process.env.TP_PAY_APP_SECRET?.trim() || '',
  };
}

export function getLlmEnv() {
  return {
    engine: process.env.TPAPER_ENGINE?.trim() || 'qwen',
    antigravityBaseUrl:
      process.env.ANTIGRAVITY_API_BASE_URL?.trim() || 'https://token.tpgofighting.top/antigravity/v1',
    antigravityApiKey: process.env.ANTIGRAVITY_API_KEY?.trim() || '',
    antigravityModel: process.env.ANTIGRAVITY_API_MODEL?.trim() || 'gemini-3.8-flash',
    antigravityEnrichModel: process.env.ANTIGRAVITY_API_ENRICH_MODEL?.trim() || '',
    antigravityEnrichFallbackModel: process.env.ANTIGRAVITY_API_ENRICH_FALLBACK_MODEL?.trim() || '',
    qwenApiKey: process.env.QWEN_API_KEY?.trim() || '',
    qwenBaseUrl: process.env.QWEN_BASE_URL?.trim() || '',
    qwenModel: process.env.QWEN_MODEL?.trim() || '',
  };
}

export function getOtaEnv() {
  return {
    publicOrigin: process.env.TPAPER_PUBLIC_ORIGIN?.trim() || 'https://tpaper.tpgofighting.top',
    otaDir: process.env.TPAPER_OTA_DIR?.trim() || '',
    latestVersion: process.env.TPAPER_LATEST_VERSION?.trim() || '',
    latestVersionCode: process.env.TPAPER_LATEST_VERSION_CODE?.trim() || '',
    latestRuntimeVersion: process.env.TPAPER_LATEST_RUNTIME_VERSION?.trim() || '',
    latestApkUrl: process.env.TPAPER_LATEST_APK_URL?.trim() || '',
    latestReleaseUrl: process.env.TPAPER_LATEST_RELEASE_URL?.trim() || '',
  };
}
