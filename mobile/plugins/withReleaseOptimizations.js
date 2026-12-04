// Google Play uyarılarına yönelik iki Android ayarı (bkz. Play Console >
// Teknik kalite):
//
// 1) "Ön plan hizmeti türleri kısıtlandı" (Android 15, BOOT_COMPLETED):
//    expo-audio kütüphanesi manifest'ine iki ön plan hizmeti (mediaPlayback ve
//    microphone türünde) ekliyor: AudioControlsService ve AudioRecordingService.
//    Uygulama bunları HİÇ kullanmıyor -- kilit ekranı denetimi
//    (setActiveForLockScreen) ve arka planda kayıt (allowsBackgroundRecording)
//    çağrılmıyor, ses notu kaydı/oynatma yalnızca ön planda. Play'in statik
//    analizi ise bu hizmetleri BOOT_COMPLETED ile başlatılabilir sandığı için
//    uyarı veriyor. Kullanılmayan hizmetleri (ve onlara ait MEDIA_PLAYBACK ön
//    plan hizmeti iznini) birleşik manifest'ten çıkarıyoruz.
//
// 2) "DEX kodu optimizasyonu eşiğin altında" (kod karartma %2):
//    Release derlemelerinde R8 küçültme/karartmayı ve kullanılmayan kaynak
//    temizliğini açıyoruz (expo-build-properties paketine gerek kalmadan,
//    doğrudan gradle.properties üzerinden). Widget kütüphanesi için ek
//    "keep" kuralı ekleniyor (yansıma ile erişiliyor olabilir).
const { withAndroidManifest, withGradleProperties, withDangerousMod } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

const REMOVED_SERVICES = [
  'expo.modules.audio.service.AudioControlsService',
  'expo.modules.audio.service.AudioRecordingService',
];
const REMOVED_PERMISSIONS = ['android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK'];

const PROGUARD_MARKER = '# --- UsPulse withReleaseOptimizations ---';
const PROGUARD_RULES = `
${PROGUARD_MARKER}
-keep class com.reactnativeandroidwidget.** { *; }
-dontwarn com.reactnativeandroidwidget.**
`;

function applyManifestRemovals(manifest) {
  manifest.$ = manifest.$ ?? {};
  manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';

  const app = (manifest.application ?? [])[0];
  if (app) {
    const services = app.service ?? [];
    for (const name of REMOVED_SERVICES) {
      const existing = services.find((s) => s.$ && s.$['android:name'] === name);
      if (existing) {
        existing.$['tools:node'] = 'remove';
      } else {
        services.push({ $: { 'android:name': name, 'tools:node': 'remove' } });
      }
    }
    app.service = services;
  }

  const perms = manifest['uses-permission'] ?? [];
  for (const name of REMOVED_PERMISSIONS) {
    const existing = perms.find((p) => p.$ && p.$['android:name'] === name);
    if (existing) {
      existing.$['tools:node'] = 'remove';
    } else {
      perms.push({ $: { 'android:name': name, 'tools:node': 'remove' } });
    }
  }
  manifest['uses-permission'] = perms;
  return manifest;
}

function setGradleProperty(props, key, value) {
  const existing = props.find((p) => p.type === 'property' && p.key === key);
  if (existing) {
    existing.value = value;
  } else {
    props.push({ type: 'property', key, value });
  }
  return props;
}

function applyGradleProps(props) {
  setGradleProperty(props, 'android.enableMinifyInReleaseBuilds', 'true');
  setGradleProperty(props, 'android.enableShrinkResourcesInReleaseBuilds', 'true');
  return props;
}

function appendProguardRules(text) {
  if (text.includes(PROGUARD_MARKER)) return text;
  return text.replace(/\s*$/, '\n') + PROGUARD_RULES;
}

module.exports = function withReleaseOptimizations(config) {
  config = withAndroidManifest(config, (cfg) => {
    applyManifestRemovals(cfg.modResults.manifest);
    return cfg;
  });
  config = withGradleProperties(config, (cfg) => {
    applyGradleProps(cfg.modResults);
    return cfg;
  });
  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const file = path.join(cfg.modRequest.platformProjectRoot, 'app', 'proguard-rules.pro');
      if (fs.existsSync(file)) {
        fs.writeFileSync(file, appendProguardRules(fs.readFileSync(file, 'utf8')));
      }
      return cfg;
    },
  ]);
  return config;
};

module.exports.applyManifestRemovals = applyManifestRemovals;
module.exports.applyGradleProps = applyGradleProps;
module.exports.appendProguardRules = appendProguardRules;
