package com.example.petpersonal;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.provider.MediaStore;
import android.provider.Settings;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.location.Address;
import android.location.Geocoder;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.app.NotificationManager;
import android.os.Build;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebResourceRequest;
import android.webkit.WebViewClient;
import android.webkit.RenderProcessGoneDetail;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;

public class MainActivity extends Activity {
    private WebView webView;
    private ValueCallback<Uri[]> fileCallback;
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int CAMERA_REQUEST = 1002;
    private static final int LOCATION_REQUEST = 1003;
    private static final int NOTIFY_REQUEST = 1004;
    private static final int CAMERA_PERMISSION_REQUEST = 1006;
    private String pendingOpenTab;
    private volatile Location freshLocation;
    private volatile long locationFetchStartedAt;
    private LocationListener locationListener;

    /** 数据桥：把全部病例数据存到应用私有目录，重启不丢，离线可用。 */
    public class StorageBridge {
        private File dataFile() {
            return new File(getFilesDir(), "pet-personal.json");
        }

        @JavascriptInterface
        public synchronized String load() {
            String main = readFile(dataFile());
            return main.isEmpty() ? readFile(backupFile()) : main;
        }

        private File backupFile() {
            return backupFile(0);
        }

        private File backupFile(int index) {
            return new File(getFilesDir(),
                    index == 0 ? "pet-personal.json.bak"
                            : "pet-personal.json.bak" + (index + 1));
        }

        private String readFile(File f) {
            try {
                if (!f.exists()) return "";
                try (FileInputStream in = new FileInputStream(f);
                     ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) >= 0) out.write(buf, 0, n);
                    return out.toString("UTF-8");
                }
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public synchronized String loadBackup() {
            return readFile(backupFile());
        }

        @JavascriptInterface
        public synchronized String loadBackupIndex(int index) {
            if (index < 0 || index > 2) return "";
            return readFile(backupFile(index));
        }

        private boolean writeAndSync(File f, byte[] bytes) {
            // 不做 FD.sync 强制刷盘：保存走同步桥在网页线程上，
            // 刷盘会堵住切应用动画。临时文件+改名+长度校验已保证不写坏，
            // 系统缓存最终会落盘，三份自动备份兜底。
            try (FileOutputStream out = new FileOutputStream(f)) {
                out.write(bytes);
                out.flush();
                return f.length() == bytes.length;
            } catch (Exception e) {
                return false;
            }
        }

        /** 返回是否真存上，页面据此提示，不能假装已保存。 */
        @JavascriptInterface
        public synchronized boolean save(String json) {
            try {
                byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
                File tmp = new File(getFilesDir(), "pet-personal.json.tmp");
                if (!writeAndSync(tmp, bytes)) {
                    tmp.delete();
                    return false;
                }
                // 保留三份自动备份：改名轮换即可，不再整文件复制（照片多时很费 IO）
                File cur = dataFile();
                if (cur.exists() && cur.length() > 0) {
                    File bak3 = backupFile(2);
                    if (bak3.exists()) bak3.delete();
                    File bak2 = backupFile(1);
                    if (bak2.exists()) bak2.renameTo(bak3);
                    File bak = backupFile(0);
                    if (bak.exists()) bak.renameTo(bak2);
                    if (!cur.renameTo(bak)) {
                        // 轮换失败也不能丢当前数据：直接覆盖写新数据
                        boolean ok = writeAndSync(cur, bytes);
                        tmp.delete();
                        return ok;
                    }
                }
                if (tmp.renameTo(dataFile())) {
                    return dataFile().length() == bytes.length;
                }
                boolean ok = writeAndSync(dataFile(), bytes);
                tmp.delete();
                return ok;
            } catch (Exception e) {
                return false;
            }
        }

        /** 导入备份前把当前数据另存一份快照，导错了可一键回退。独立文件，不进同步和导出。 */
        private File snapshotFile() {
            return new File(getFilesDir(), "pet-personal.preimport.json");
        }

        private boolean writeAtomic(File target, byte[] bytes) {
            File tmp = new File(target.getParentFile(), target.getName() + ".tmp");
            if (!writeAndSync(tmp, bytes)) { tmp.delete(); return false; }
            if (tmp.renameTo(target)) return target.length() == bytes.length;
            tmp.delete();
            return false;
        }

        @JavascriptInterface
        public synchronized boolean saveSnapshot(String json) {
            return writeAtomic(snapshotFile(), json.getBytes(StandardCharsets.UTF_8));
        }

        @JavascriptInterface
        public synchronized String loadSnapshot() {
            return readFile(snapshotFile());
        }

        @JavascriptInterface
        public synchronized void clearSnapshot() {
            snapshotFile().delete();
            snapshotMetaFile().delete();
        }

        /** 快照小元信息（时间/宠物数）：页面只读它，不整份解析含照片的快照。 */
        private File snapshotMetaFile() {
            return new File(getFilesDir(), "pet-personal.preimport.meta.json");
        }

        @JavascriptInterface
        public synchronized boolean saveSnapshotMeta(String json) {
            return writeAtomic(snapshotMetaFile(), json.getBytes(StandardCharsets.UTF_8));
        }

        @JavascriptInterface
        public synchronized String loadSnapshotMeta() {
            return readFile(snapshotMetaFile());
        }

        @JavascriptInterface
        public synchronized boolean hasSnapshot() {
            return snapshotFile().exists() && snapshotFile().length() > 0;
        }
    }


    /**
     * 拍照桥：应用内拍照（CameraActivity 取景页），拍完照片经缓存文件回传页面加水印。
     * 系统相机路线在队长 OPPO 上连续四次不回传照片，已放弃，不再留两条路。
     */
    public class CameraBridge {
        /** granted=已授权，ask=可申请，blocked=被拒且不再弹窗（需去设置开）。 */
        @JavascriptInterface
        public String cameraPermissionState() {
            if (checkSelfPermission(Manifest.permission.CAMERA)
                    == PackageManager.PERMISSION_GRANTED) return "granted";
            boolean asked = getSharedPreferences("camera", MODE_PRIVATE)
                    .getBoolean("camera_permission_asked", false);
            if (asked && !shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)) {
                return "blocked";
            }
            return "ask";
        }

        @JavascriptInterface
        public void requestCameraPermission() {
            runOnUiThread(() -> {
                getSharedPreferences("camera", MODE_PRIVATE).edit()
                        .putBoolean("camera_permission_asked", true).apply();
                requestPermissions(new String[]{Manifest.permission.CAMERA},
                        CAMERA_PERMISSION_REQUEST);
            });
        }

        @JavascriptInterface
        public void openAppSettings() {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public void takePhoto(final String petName) {
            runOnUiThread(() -> {
                if (checkSelfPermission(Manifest.permission.CAMERA)
                        != PackageManager.PERMISSION_GRANTED) {
                    callJs("window.__onPhotoError && window.__onPhotoError('还没给相机权限，拍不了照')");
                    return;
                }
                startLocationFetch();
                try {
                    Intent intent = new Intent(MainActivity.this, CameraActivity.class);
                    intent.putExtra(CameraActivity.EXTRA_PET_NAME, petName);
                    startActivityForResult(intent, CAMERA_REQUEST);
                } catch (Exception e) {
                    callJs("window.__onPhotoError && window.__onPhotoError('摄像头打不开')");
                }
            });
        }


        /** 带水印照片同时存一份到系统相册“宠物档案”文件夹。相册选入的照片不走这里，不会重复存回。 */
        @JavascriptInterface
        public boolean savePhotoToAlbum(String dataUrl, String filename) {
            try {
                if (dataUrl == null) return false;
                int comma = dataUrl.indexOf(',');
                if (comma < 0) return false;
                byte[] bytes = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT);
                if (bytes.length == 0) return false;
                String name = (filename == null || filename.trim().isEmpty())
                        ? "水印照片_" + System.currentTimeMillis() + ".jpg" : filename.trim();
                ContentValues values = new ContentValues();
                values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
                values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                Uri uri;
                if (Build.VERSION.SDK_INT >= 29) {
                    // 安卓10+走媒体库不用存储权限
                    values.put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/宠物档案");
                    values.put(MediaStore.Images.Media.IS_PENDING, 1);
                    uri = getContentResolver().insert(
                            MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return false;
                    try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                        if (out == null) throw new java.io.IOException("no stream");
                        out.write(bytes);
                    }
                    values.clear();
                    values.put(MediaStore.Images.Media.IS_PENDING, 0);
                    getContentResolver().update(uri, values, null, null);
                    return true;
                } else {
                    // 安卓9及以下要存储权限，没给就存不上（档案里仍有）
                    if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                            != PackageManager.PERMISSION_GRANTED) {
                        runOnUiThread(() -> requestPermissions(
                                new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, 1007));
                        return false;
                    }
                    java.io.File dir = new java.io.File(
                            android.os.Environment.getExternalStoragePublicDirectory(
                                    android.os.Environment.DIRECTORY_PICTURES), "宠物档案");
                    if (!dir.exists() && !dir.mkdirs()) return false;
                    java.io.File file = new java.io.File(dir, name);
                    try (FileOutputStream out = new FileOutputStream(file)) { out.write(bytes); }
                    values.put(MediaStore.Images.Media.DATA, file.getAbsolutePath());
                    getContentResolver().insert(
                            MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                    return true;
                }
            } catch (Exception e) {
                return false;
            }
        }

        /** granted=已授权，ask=可申请，declined=用户说过不带地点（拍照时不再问），blocked=被拒且不再弹窗。 */
        @JavascriptInterface
        public String locationPermissionState() {
            // 水印要到镇村，必须精确定位；只给粗略不算开好，拍照时还会问一次升级
            if (hasFineLocationPermission()) return "granted";
            boolean asked = getSharedPreferences("camera", MODE_PRIVATE)
                    .getBoolean("location_fine_permission_asked", false);
            if (asked && !shouldShowRequestPermissionRationale(
                    Manifest.permission.ACCESS_FINE_LOCATION)) return "blocked";
            if (getSharedPreferences("camera", MODE_PRIVATE)
                    .getBoolean("location_fine_prompt_declined", false)) return "declined";
            return "ask";
        }

        /** 用户在拍照前选了不带地点：记下来，以后拍照不再弹定位说明；详情页按钮仍可主动开。 */
        @JavascriptInterface
        public void declineLocationPrompt() {
            getSharedPreferences("camera", MODE_PRIVATE).edit()
                    .putBoolean("location_fine_prompt_declined", true).apply();
        }

        @JavascriptInterface
        public void requestLocation() {
            runOnUiThread(() -> {
                if (hasFineLocationPermission()) {
                    callJs("window.__onLocationResult && window.__onLocationResult(true)");
                } else {
                    // 精确+粗略一起申请：安卓12+系统弹窗里可选精确或大概，选大概就只能到区县
                    getSharedPreferences("camera", MODE_PRIVATE).edit()
                            .putBoolean("location_fine_permission_asked", true)
                            .putBoolean("location_fine_prompt_declined", false).apply();
                    requestPermissions(new String[]{
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION}, LOCATION_REQUEST);
                }
            });
        }
    }

    private boolean hasLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                        == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                        == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasFineLocationPermission() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    /**
     * 点拍照时主动取一次新位置（取景期间在后台取，不耽误拍照）。
     * 以前只读系统缓存的旧位置，主页拍照又从没申请过定位，所以水印一直没地点。
     */
    private void startLocationFetch() {
        freshLocation = null;
        locationFetchStartedAt = 0;
        if (!hasLocationPermission()) return;
        try {
            LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
            if (lm == null) return;
            if (Build.VERSION.SDK_INT >= 28 && !lm.isLocationEnabled()) return;
            locationFetchStartedAt = System.currentTimeMillis();
            java.util.List<String> providers = new java.util.ArrayList<>();
            if (hasFineLocationPermission()) providers.add(LocationManager.GPS_PROVIDER);
            if (Build.VERSION.SDK_INT >= 31) providers.add(LocationManager.FUSED_PROVIDER);
            providers.add(LocationManager.NETWORK_PROVIDER);
            providers.add(LocationManager.PASSIVE_PROVIDER);
            Executor direct = Runnable::run;
            for (String provider : providers) {
                try {
                    if (!lm.isProviderEnabled(provider)) continue;
                    if (Build.VERSION.SDK_INT >= 30) {
                        lm.getCurrentLocation(provider, new CancellationSignal(), direct,
                                loc -> {
                                    if (isBetterLocation(loc, freshLocation)) {
                                        freshLocation = loc;
                                    }
                                });
                    } else {
                        if (locationListener == null) {
                            locationListener = new LocationListener() {
                                @Override public void onLocationChanged(Location loc) {
                                    if (isBetterLocation(loc, freshLocation)) {
                                        freshLocation = loc;
                                    }
                                }
                                @Override public void onProviderEnabled(String p) {}
                                @Override public void onProviderDisabled(String p) {}
                                @Override public void onStatusChanged(String p, int st, Bundle e) {}
                            };
                        }
                        lm.requestSingleUpdate(provider, locationListener,
                                Looper.getMainLooper());
                    }
                    // 持续听一会儿：室内先回来的多是粗位置，后面卫星定位更准，要等它覆盖
                    if (locationListener == null) {
                        locationListener = new LocationListener() {
                            @Override public void onLocationChanged(Location loc) {
                                if (isBetterLocation(loc, freshLocation)) {
                                    freshLocation = loc;
                                }
                            }
                            @Override public void onProviderEnabled(String p) {}
                            @Override public void onProviderDisabled(String p) {}
                            @Override public void onStatusChanged(String p, int st, Bundle e) {}
                        };
                    }
                    try {
                        lm.requestLocationUpdates(provider, 1000L, 0f,
                                locationListener, Looper.getMainLooper());
                    } catch (Exception ignored) {
                    }
                } catch (Exception ignored) {
                }
            }
        } catch (Exception ignored) {
        }
    }

    /** 新位置更准、或明显更新时才覆盖，免得粗位置把准位置顶掉。 */
    private static boolean isBetterLocation(Location cand, Location cur) {
        if (cand == null) return false;
        if (cur == null) return true;
        float ca = cand.hasAccuracy() ? cand.getAccuracy() : 99999f;
        float ua = cur.hasAccuracy() ? cur.getAccuracy() : 99999f;
        if (ca < ua - 10f) return true;
        if (ca > ua + 50f) return false;
        return cand.getTime() >= cur.getTime();
    }

    private void stopLocationFetch() {
        try {
            if (locationListener != null) {
                LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
                if (lm != null) lm.removeUpdates(locationListener);
            }
        } catch (Exception ignored) {
        }
    }

    /** 备份桥：导出备份文件，弹出系统分享让用户存到手机或发给自己。 */
    public class BackupBridge {
        @JavascriptInterface
        public void exportBackup(String json, String filename) {
            exportFile(json, filename, "application/json");
        }

        /** 通用文件导出：医疗档案等文本文件走系统分享，可存文件、发微信或打印。 */
        @JavascriptInterface
        public void exportFile(String content, String filename, String mime) {
            final String json = content;
            final String mimeType = (mime == null || mime.isEmpty()) ? "text/plain" : mime;
            new Thread(() -> {
                try {
                    File dir = new File(getCacheDir(), "backups");
                    dir.mkdirs();
                    String safe = filename == null ? "pet-backup.json"
                            : filename.replaceAll("[^A-Za-z0-9._-]", "_");
                    File f = new File(dir, safe);
                    try (FileOutputStream out = new FileOutputStream(f)) {
                        out.write(json.getBytes(StandardCharsets.UTF_8));
                    }
                    Uri uri = new Uri.Builder()
                            .scheme("content")
                            .authority(getPackageName() + ".fileprovider")
                            .appendPath("backups")
                            .appendPath(f.getName())
                            .build();
                    Intent intent = new Intent(Intent.ACTION_SEND);
                    intent.setType(mimeType);
                    intent.putExtra(Intent.EXTRA_STREAM, uri);
                    intent.putExtra(Intent.EXTRA_SUBJECT, safe);
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    runOnUiThread(() -> {
                        try {
                            startActivity(Intent.createChooser(intent, "保存/分享宠物档案文件"));
                            callJs("window.__onBackupResult && window.__onBackupResult(true,'选个地方保存备份文件')");
                        } catch (Exception e) {
                            callJs("window.__onBackupResult && window.__onBackupResult(false,'打不开保存界面')");
                        }
                    });
                } catch (Exception e) {
                    callJs("window.__onBackupResult && window.__onBackupResult(false,'备份导出失败')");
                }
            }).start();
        }
    }

    /** 通知桥：到期提醒的系统通知。权限由用户在提醒页主动开启时才申请。 */
    public class NotifyBridge {
        @JavascriptInterface
        public String status() {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            boolean enabled = nm != null && nm.areNotificationsEnabled();
            if (Build.VERSION.SDK_INT >= 33
                    && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                            != PackageManager.PERMISSION_GRANTED) {
                return "denied";
            }
            return enabled ? "granted" : "denied";
        }

        @JavascriptInterface
        public void requestPermission() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 33
                        && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                                != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{
                            Manifest.permission.POST_NOTIFICATIONS}, NOTIFY_REQUEST);
                } else {
                    callJs("window.__onNotifyPermission && window.__onNotifyPermission("
                            + "granted".equals(status()) + ")");
                }
            });
        }

        /** 页面传排期 JSON，返回实际排上的条数，-1 表示数据不对。 */
        @JavascriptInterface
        public int schedule(String json) {
            return ReminderReceiver.schedule(MainActivity.this, json);
        }

        @JavascriptInterface
        public void cancelAll() {
            ReminderReceiver.cancelAll(MainActivity.this);
        }
    }

    /**
     * 水印地点：优先用这次拍照刚取到的新位置；取不到才用半小时内的缓存位置。
     * 再旧就不用，免得把错地点打上水印。按省、市、区县、乡镇街道、村社区写，
     * 反查不到哪一级就写到能查到的最细一级并明示，不编地点。
     */
    private String locationText() {
        if (!hasLocationPermission()) return "";
        try {
            // 室内精确定位慢：等到位置够准（误差100米内）或最多等15秒，期间持续更新在后台跑
            long deadline = locationFetchStartedAt + 15000;
            while (locationFetchStartedAt > 0
                    && System.currentTimeMillis() < deadline) {
                Location f = freshLocation;
                if (f != null && f.hasAccuracy() && f.getAccuracy() <= 100f) break;
                try { Thread.sleep(200); } catch (InterruptedException e) { break; }
            }
            Location best = freshLocation;
            if (best != null
                    && System.currentTimeMillis() - best.getTime() > 15L * 60 * 1000) {
                best = null;
            }
            if (best == null) {
                LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
                if (lm != null) {
                    java.util.List<String> providers = new java.util.ArrayList<>();
                    if (hasFineLocationPermission()) providers.add(LocationManager.GPS_PROVIDER);
                    if (Build.VERSION.SDK_INT >= 31) providers.add(LocationManager.FUSED_PROVIDER);
                    providers.add(LocationManager.NETWORK_PROVIDER);
                    providers.add(LocationManager.PASSIVE_PROVIDER);
                    for (String provider : providers) {
                        try {
                            Location loc = lm.getLastKnownLocation(provider);
                            if (isBetterLocation(loc, best)) {
                                best = loc;
                            }
                        } catch (Exception ignored) {
                        }
                    }
                }
                if (best != null
                        && System.currentTimeMillis() - best.getTime() > 30L * 60 * 1000) {
                    best = null;
                }
            }
            if (best == null) return "";
            String place = reverseGeocode(best);
            if (!place.isEmpty()) return place;
            return String.format(Locale.US, "地点坐标：%.4f, %.4f（未查到地名）",
                    best.getLatitude(), best.getLongitude());
        } catch (Exception e) {
            return "";
        } finally {
            stopLocationFetch();
        }
    }

    private String reverseGeocode(Location loc) {
        try {
            Geocoder geocoder = new Geocoder(this, Locale.CHINA);
            List<Address> list;
            if (Build.VERSION.SDK_INT >= 33) {
                final List<Address>[] holder = new List[1];
                CountDownLatch latch = new CountDownLatch(1);
                geocoder.getFromLocation(loc.getLatitude(), loc.getLongitude(), 3,
                        new Geocoder.GeocodeListener() {
                            @Override public void onGeocode(List<Address> addresses) {
                                holder[0] = addresses;
                                latch.countDown();
                            }
                            @Override public void onError(String errorMessage) {
                                latch.countDown();
                            }
                        });
                if (!latch.await(3, TimeUnit.SECONDS)) return "";
                list = holder[0];
            } else {
                list = geocoder.getFromLocation(loc.getLatitude(), loc.getLongitude(), 3);
            }
            if (list != null && !list.isEmpty()) {
                // 挑层级最全的一条，按省、市、区县、乡镇街道、村社区拼
                String bestText = "";
                for (Address a : list) {
                    String t = formatPlace(a);
                    if (t.length() > bestText.length()) bestText = t;
                }
                return bestText;
            }
        } catch (Exception ignored) {
        }
        return "";
    }

    /** 按省、市、区县、乡镇街道、村社区拼地点；缺哪级明示，不编。 */
    private static String formatPlace(Address a) {
        java.util.List<String> parts = new java.util.ArrayList<>();
        addPlacePart(parts, a.getAdminArea());      // 省
        addPlacePart(parts, a.getLocality());       // 市
        addPlacePart(parts, a.getSubAdminArea());   // 区县（部分机型放这里）
        addPlacePart(parts, a.getSubLocality());    // 区县
        addPlacePart(parts, a.getThoroughfare());   // 乡镇街道/路
        addPlacePart(parts, a.getSubThoroughfare());// 村社区/门牌段
        addPlacePart(parts, a.getFeatureName());    // 村/地标名
        addPlacePart(parts, a.getPremises());
        if (parts.isEmpty()) return "";
        StringBuilder sb = new StringBuilder();
        for (String p : parts) sb.append(p);
        boolean hasTown = false, hasVillage = false;
        for (String p : parts) {
            if (p.endsWith("镇") || p.endsWith("乡") || p.endsWith("街道")) hasTown = true;
            if (p.endsWith("村") || p.endsWith("社区") || p.endsWith("庄")
                    || p.endsWith("屯") || p.endsWith("组")) hasVillage = true;
        }
        if (!hasTown && !hasVillage) sb.append("（未查到镇村）");
        else if (!hasVillage) sb.append("（未查到村）");
        return sb.toString();
    }

    private static void addPlacePart(java.util.List<String> parts, String part) {
        if (part == null) return;
        String p = part.trim();
        if (p.isEmpty() || p.matches("[0-9]+")) return; // 纯数字多是门牌，不要
        for (String exist : parts) {
            if (exist.contains(p) || p.contains(exist)) {
                // 已有更全的写法就跳过；新来的更全就替换短的
                if (p.length() > exist.length()) {
                    parts.set(parts.indexOf(exist), p);
                }
                return;
            }
        }
        parts.add(p);
    }

    private void callJs(String script) {
        runOnUiThread(() -> {
            if (webView != null) webView.evaluateJavascript(script, null);
        });
    }

    private static String jsString(String value) {
        return "'" + value.replace("\\", "\\\\").replace("'", "\\'")
                .replace("\n", " ").replace("\r", " ") + "'";
    }

    private boolean sendBitmap(Bitmap bitmap) {
        try {
            int maxSide = Math.max(bitmap.getWidth(), bitmap.getHeight());
            if (maxSide > 1280) {
                float scale = 1280f / maxSide;
                bitmap = Bitmap.createScaledBitmap(bitmap,
                        Math.max(1, Math.round(bitmap.getWidth() * scale)),
                        Math.max(1, Math.round(bitmap.getHeight() * scale)), true);
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 82, out) || out.size() == 0) return false;
            String dataUrl = "data:image/jpeg;base64,"
                    + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
            callJs("window.__onPhotoTaken && window.__onPhotoTaken("
                    + jsString(dataUrl) + "," + jsString(locationText()) + ")");
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions,
                                           int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == LOCATION_REQUEST) {
            if (!hasFineLocationPermission()) {
                // 没给精确（拒绝或只选了大概）就记下来，拍照时不再反复问；详情页按钮仍可主动开
                getSharedPreferences("camera", MODE_PRIVATE).edit()
                        .putBoolean("location_fine_prompt_declined", true).apply();
            }
            callJs("window.__onLocationResult && window.__onLocationResult("
                    + hasFineLocationPermission() + ")");
        }
        if (requestCode == CAMERA_PERMISSION_REQUEST) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            callJs("window.__onCameraPermission && window.__onCameraPermission("
                    + granted + ")");
        }
        if (requestCode == NOTIFY_REQUEST) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            callJs("window.__onNotifyPermission && window.__onNotifyPermission("
                    + granted + ")");
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        webView = new WebView(this);
        // 不给整个 WebView 套硬件层：大页面会占一大块显存、滚动重绘拖慢整机，默认硬件加速足够
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(false); // 数据走原生桥，不用网页存储
        settings.setSaveFormData(false);
        settings.setAllowFileAccess(false); // 内置页面在 android_asset，不需要读本地文件
        settings.setAllowUniversalAccessFromFileURLs(true); // 本地页面访问用户自填的同步服务器
        settings.setBuiltInZoomControls(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setTextZoom(100);
        // 页面是内置资源，不需要网页缓存：关掉缓存少占存储、少后台写盘
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setGeolocationEnabled(false); // 定位走原生桥，网页定位不用
        settings.setDatabaseEnabled(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        if (Build.VERSION.SDK_INT >= 26) {
            // 本地内置页面不需要安全浏览后台检查，关掉少一个后台任务
            settings.setSafeBrowsingEnabled(false);
        }
        // 页面不可见时允许系统降低渲染进程优先级、回收内存，
        // 不然切到后台还按前台占着整机资源，切应用就一顿一顿
        webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_BOUND, true);

        webView.addJavascriptInterface(new StorageBridge(), "AndroidStorage");
        webView.addJavascriptInterface(new CameraBridge(), "AndroidCamera");
        webView.addJavascriptInterface(new BackupBridge(), "AndroidBackup");
        webView.addJavascriptInterface(new NotifyBridge(), "AndroidNotify");
        if (getIntent() != null) pendingOpenTab = getIntent().getStringExtra("open_tab");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleExternalUrl(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleExternalUrl(url == null ? null : Uri.parse(url));
            }

            private boolean handleExternalUrl(Uri uri) {
                if (uri == null) return false;
                String scheme = uri.getScheme();
                if (scheme == null || "file".equals(scheme)) return false;
                if ("tel".equals(scheme) || "sms".equals(scheme) || "mailto".equals(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {
                    }
                }
                // 其他外部链接不让网页跳走，免得离开应用页面回不来
                return true;
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // 渲染进程被系统回收或崩溃时重建页面，数据在原生存储里不丢，不整退
                try {
                    if (webView != null) {
                        webView.destroy();
                        webView = null;
                    }
                } catch (Exception ignored) {}
                recreate();
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (pendingOpenTab != null) {
                    String tab = pendingOpenTab;
                    pendingOpenTab = null;
                    callJs("window.__openTab && window.__openTab(" + jsString(tab) + ")");
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            // 拦截系统弹窗，页面里用应用内弹窗，避免露出网址
            @Override
            public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                result.confirm();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                result.cancel();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message,
                                      String defaultValue, JsPromptResult result) {
                result.cancel();
                return true;
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                String[] accept = params.getAcceptTypes();
                if (accept != null && accept.length > 0
                        && !(accept.length == 1 && accept[0].isEmpty())) {
                    intent.putExtra(Intent.EXTRA_MIME_TYPES, accept);
                } else {
                    intent.putExtra(Intent.EXTRA_MIME_TYPES,
                            new String[]{"image/*", "application/pdf"});
                }
                try {
                    boolean isBackup = accept != null && String.join(",", accept).contains("json");
                    startActivityForResult(Intent.createChooser(intent,
                            isBackup ? "选择备份文件" : "选择照片文件"),
                            FILE_CHOOSER_REQUEST);
                } catch (Exception e) {
                    fileCallback = null;
                    callback.onReceiveValue(null);
                    return false;
                }
                return true;
            }
        });

        // 数据在原生存储里，页面每次从内置资源重载即可；
        // 不存/恢复 WebView 状态，切后台时少一轮状态序列化，切换更跟手
        webView.loadUrl("file:///android_asset/index.html");
    }


    /** 应用内拍照回传：读缓存照片发给页面加水印；取消就明说取消。 */
    private void handleInAppPhotoResult(final int resultCode) {
        if (resultCode != RESULT_OK) {
            stopLocationFetch();
            callJs("window.__onPhotoError && window.__onPhotoError('拍照取消')");
            return;
        }
        new Thread(() -> {
            File f = new File(getCacheDir(), CameraActivity.PHOTO_FILE);
            Bitmap bmp = null;
            try {
                if (f.exists() && f.length() > 0) {
                    bmp = BitmapFactory.decodeFile(f.getAbsolutePath());
                }
            } catch (Exception ignored) {}
            if (bmp != null && hasFineLocationPermission()) {
                callJs("window.__onPhotoLocating && window.__onPhotoLocating()");
            }
            boolean sent = bmp != null && sendBitmap(bmp);
            try { f.delete(); } catch (Exception ignored) {}
            if (!sent) {
                callJs("window.__onPhotoError && window.__onPhotoError('照片读取失败，再拍一张')");
            }
        }).start();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == CAMERA_REQUEST) {
            handleInAppPhotoResult(resultCode);
            return;
        }
        if (requestCode == FILE_CHOOSER_REQUEST && fileCallback != null) {
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
            fileCallback.onReceiveValue(result);
            fileCallback = null;
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String tab = intent == null ? null : intent.getStringExtra("open_tab");
        if (tab != null && webView != null) {
            callJs("window.__openTab && window.__openTab(" + jsString(tab) + ")");
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onPause() {
        // 切后台/锁屏前把防抖中的保存落盘，避免丢最后一次修改
        if (webView != null) {
            webView.evaluateJavascript("window.__flushSave && window.__flushSave()", null);
            // 真正暂停网页：停渲染和页面定时器。以前没这一步，
            // 切到后台网页还按前台跑，拖慢整机切应用动画
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        // 整机内存吃紧时主动让出网页缓存，别占着不放
        if (level >= TRIM_MEMORY_RUNNING_CRITICAL && webView != null) {
            webView.clearCache(true);
        }
    }

    @Override
    protected void onDestroy() {
        // 退出时彻底销毁网页，释放渲染进程和显存，不常驻占内存
        if (webView != null) {
            webView.stopLoading();
            webView.clearHistory();
            webView.removeAllViews();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webView == null) { finish(); return; }
        webView.evaluateJavascript(
                "(window.__handleBack && window.__handleBack()) ? '1' : '0'",
                value -> {
                    if (!"\"1\"".equals(value)) {
                        webView.evaluateJavascript(
                                "window.__flushSave && window.__flushSave()", v -> finish());
                    }
                });
    }
}
