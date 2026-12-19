#!/usr/bin/env bash
# 手工构建 APK，不依赖 Gradle。需要 JDK 17 和 Android SDK（platform 34、build-tools 34）。
set -euo pipefail
cd "$(dirname "$0")"

: "${JAVA_HOME:?请先设置 JAVA_HOME 指向 JDK 17}"
: "${ANDROID_HOME:?请先设置 ANDROID_HOME 指向 Android SDK}"
export PATH="$JAVA_HOME/bin:$PATH"
BT="$ANDROID_HOME/build-tools/34.0.0"
PLATFORM="$ANDROID_HOME/platforms/android-34/android.jar"
OUT="build"
rm -rf "$OUT"
mkdir -p "$OUT/res" "$OUT/classes" "$OUT/dex"

"$BT/aapt2" compile --dir app/src/main/res -o "$OUT/res.zip"
"$BT/aapt2" link -o "$OUT/unsigned.apk" \
  -I "$PLATFORM" \
  --manifest app/src/main/AndroidManifest.xml \
  -A app/src/main/assets \
  "$OUT/res.zip"

"$JAVA_HOME/bin/javac" -encoding UTF-8 -source 8 -target 8 \
  -classpath "$PLATFORM" -d "$OUT/classes" \
  $(find app/src/main/java -name '*.java')

"$BT/d8" --lib "$PLATFORM" --min-api 26 --output "$OUT/dex" \
  $(find "$OUT/classes" -name '*.class')

cd "$OUT/dex" && zip -q ../unsigned.apk classes.dex && cd ../..

"$BT/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

# 签名：正式发布请用自己的密钥，通过环境变量传入，切勿把密钥提交到仓库。
#   KEYSTORE=/path/to/your.jks KEYSTORE_PASSWORD=... KEY_ALIAS=... KEY_PASSWORD=... ./build.sh
if [ -z "${KEYSTORE:-}" ]; then
  echo "未设置 KEYSTORE，生成本地测试签名（仅供自测，正式发布请换自己的签名）"
  KEYSTORE="$OUT/local-test.keystore"
  KEYSTORE_PASSWORD="local-test"
  KEY_ALIAS="local-test"
  KEY_PASSWORD="local-test"
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$KEYSTORE" \
    -storepass "$KEYSTORE_PASSWORD" -keypass "$KEY_PASSWORD" -alias "$KEY_ALIAS" \
    -keyalg RSA -keysize 2048 -validity 3650 \
    -dname "CN=Local Test, O=Open Source, C=CN" >/dev/null 2>&1
fi

"$BT/apksigner" sign --ks "$KEYSTORE" \
  --ks-pass "pass:$KEYSTORE_PASSWORD" \
  --ks-key-alias "$KEY_ALIAS" \
  --key-pass "pass:$KEY_PASSWORD" \
  --out "$OUT/pet-personal.apk" "$OUT/aligned.apk"

"$BT/apksigner" verify --verbose "$OUT/pet-personal.apk"
echo "构建完成：$OUT/pet-personal.apk"
