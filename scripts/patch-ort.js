const fs = require("node:fs");
const path = require("node:path");

function patchSkiaImageBridge() {
  const mobilePlatformPath = path.join(
    process.cwd(),
    "node_modules",
    "ppu-ocv",
    "platform",
    "mobile.js",
  );
  if (!fs.existsSync(mobilePlatformPath)) {
    console.log("[patch-ort] ppu-ocv/platform/mobile.js not found; skipping Skia image bridge patch.");
    return;
  }

  const source = fs.readFileSync(mobilePlatformPath, "utf8");
  const original = "Skia.Data.fromBytes(new Uint8Array(source))";
  const replacement = "Skia.Data.fromBytes(Uint8Array.from(new Uint8Array(source)))";
  const patched = source.replaceAll(original, replacement);
  if (patched !== source) {
    fs.writeFileSync(mobilePlatformPath, patched);
    console.log("[patch-ort] Patched Skia image decoding to pass an owned contiguous byte array.");
  } else if (source.includes(replacement)) {
    console.log("[patch-ort] Skia image bridge patch already applied.");
  } else {
    console.log("[patch-ort] Skia image decode call not found; no image bridge patch applied.");
  }
}

const gradlePath = path.join(
  process.cwd(),
  "node_modules",
  "onnxruntime-react-native",
  "android",
  "build.gradle",
);

if (fs.existsSync(gradlePath)) {
  const source = fs.readFileSync(gradlePath, "utf8");
  const condition = /VersionNumber\.parse\(REACT_NATIVE_VERSION\)\s*<\s*VersionNumber\.parse\(["']0\.71["']\)/g;
  const patched = source.replace(condition, "false");

  if (patched !== source) {
    fs.writeFileSync(gradlePath, patched);
    console.log("[patch-ort] Replaced the Gradle 9-incompatible VersionNumber condition with false.");
  } else {
    console.log("[patch-ort] No VersionNumber < 0.71 condition found; nothing to change.");
  }
} else {
  console.log("[patch-ort] onnxruntime-react-native/android/build.gradle not found; skipping Gradle source patch.");
}

patchSkiaImageBridge();

const gradlePropertiesPath = path.join(process.cwd(), "android", "gradle.properties");
if (fs.existsSync(gradlePropertiesPath)) {
  const settings = [
    "org.gradle.jvmargs=-Xmx2048m -XX:MaxMetaspaceSize=512m -Dfile.encoding=UTF-8",
    "org.gradle.workers.max=2",
    "org.gradle.daemon=false",
  ];
  let properties = fs.readFileSync(gradlePropertiesPath, "utf8");
  for (const setting of settings) {
    const key = setting.slice(0, setting.indexOf("="));
    const line = new RegExp(`^${key.replaceAll(".", "\\.")}=.*$`, "m");
    properties = line.test(properties) ? properties.replace(line, setting) : `${properties.trimEnd()}\n${setting}\n`;
  }
  fs.writeFileSync(gradlePropertiesPath, properties);
  console.log("[patch-ort] Applied Gradle memory and worker limits.");
} else {
  console.log("[patch-ort] android/gradle.properties not found; Expo plugin will apply Gradle limits during prebuild.");
}
