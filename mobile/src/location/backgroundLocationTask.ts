// Uygulama arka plandayken/kapalıyken bile partnerinle aranızdaki mesafeyi
// güncel tutmak için sürekli konum takibi. "Konum (yaklaşık mesafe için)"
// açıldığında (bkz. AuthContext.shareLocationNow) hem ön plan hem "her zaman
// izin ver" (arka plan) konum izni istenir ve bu görev başlatılır.
//
// ÖNEMLİ: TaskManager.defineTask çağrısı modül YÜKLENİR YÜKLENMEZ (component
// mount'undan bağımsız, en üst seviyede) çalışmalı -- OS, uygulamayı arka
// planda "headless" biçimde (kullanıcı açmadan) yeniden başlatıp konum
// güncellemesi teslim edebilir; bu görev o an tanımlı değilse güncelleme
// sessizce kaybolur. Bu yüzden bu dosya AuthContext.tsx'in en üstünde import
// ediliyor.
import { Platform } from 'react-native';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import * as SecureStore from 'expo-secure-store';
import { API_URL } from '../api/client';
import { readBatteryInfo } from './batteryInfo';

export const BACKGROUND_LOCATION_TASK = 'uspulse-background-location-task';

// AuthContext.tsx'teki TOKEN_KEY ile aynı olmalı. Burada bilerek tekrar
// tanımlanıyor: bu görev, uygulamanın normal JS bağlamından bağımsız
// (headless) çalışabildiği için bellekteki auth durumuna (in-memory
// authToken) güvenilemez -- jetonu her seferinde doğrudan diskten okuyoruz.
// SecureStore (iOS Keychain / Android Keystore) kullanıyoruz, düz AsyncStorage
// değil -- oturum jetonu hassas bir kimlik bilgisi, bkz. AuthContext.tsx.
const TOKEN_KEY = 'uspulse_token';

// Bu uygulama sürecinde görev güncel ayarlarla başlatıldı mı (bkz.
// startBackgroundLocationTracking). Süreç yeniden başlayınca sıfırlanır, böylece
// eski ayarlarla kalmış bir görev bir sonraki açılışta yenilenir.
let optionsApplied = false;

TaskManager.defineTask(BACKGROUND_LOCATION_TASK, async ({ data, error }) => {
  if (error) return;
  const locations = (data as { locations?: Location.LocationObject[] } | undefined)?.locations;
  const last = locations?.[locations.length - 1];
  if (!last) return;
  try {
    const token = await SecureStore.getItemAsync(TOKEN_KEY);
    if (!token) return;
    const { batteryLevel, charging } = await readBatteryInfo();
    await fetch(`${API_URL}/me/location`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        lat: last.coords.latitude,
        lng: last.coords.longitude,
        batteryLevel,
        charging,
      }),
    });
  } catch {
    // ağ hatası ya da sunucu geçici olarak erişilemez -- bir sonraki
    // güncellemede zaten tekrar denenecek, sessizce geç.
  }
});

/**
 * Arka plan konum takibini başlatır. "Her zaman izin ver" konum izni daha
 * önce alınmış olmalı (bkz. AuthContext.shareLocationNow) -- izin yoksa OS
 * bu çağrıyı reddeder ve false döner.
 */
export async function startBackgroundLocationTracking(): Promise<boolean> {
  try {
    const already = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(
      () => false,
    );
    if (already) {
      // Görev daha önce (eski, seyrek aralıklarla) başlatılmış olabilir -- OS
      // görevi uygulama güncellense bile eski ayarlarıyla sürdürür. Bu
      // uygulama oturumunda ayarları BİR KEZ yeni değerlerle yeniden uygula.
      if (optionsApplied) return true;
      await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => {});
    }
    await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
      accuracy: Location.Accuracy.Balanced,
      // "Anlık" konum için sık güncelleme. Android'de timeInterval + mesafe
      // filtresi birlikte uygulanır: eskiden 5dk + 250m olduğu için kullanıcı
      // az hareket ederse (ya da 5dk dolmadan) partner ekranında konum
      // güncellenmiyor, ancak uygulama açılınca (ön plan) güncelleniyordu.
      // distanceInterval 0 => mesafe filtresi yok, her 30sn'de bir güncelleme
      // (durağan olsa da pil yüzdesi güncel kalır).
      timeInterval: 30 * 1000, // Android: en az 30 sn
      // iOS timeInterval'ı yok sayar, yalnızca mesafe filtresine bakar; sürekli
      // güncelleme pil tüketmesin diye iOS'ta 50 m.
      distanceInterval: Platform.OS === 'ios' ? 50 : 0,
      showsBackgroundLocationIndicator: false,
      pausesUpdatesAutomatically: false,
      foregroundService: {
        notificationTitle: 'UsPulse konum paylaşımı açık',
        notificationBody: 'Partnerinle aranızdaki mesafeyi güncel tutmak için konumun arka planda paylaşılıyor.',
        notificationColor: '#FF8F82',
      },
    });
    optionsApplied = true;
    return true;
  } catch {
    return false;
  }
}

export async function stopBackgroundLocationTracking(): Promise<void> {
  optionsApplied = false;
  try {
    const started = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    if (started) {
      await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    }
  } catch {
    // zaten durmuş olabilir, sorun değil.
  }
}

export async function isBackgroundLocationTrackingActive(): Promise<boolean> {
  try {
    return await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
  } catch {
    return false;
  }
}
