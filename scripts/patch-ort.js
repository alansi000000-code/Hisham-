const fs = require("node:fs");
const path = require("node:path");

const gradlePath = path.join(
  process.cwd(),
  "node_modules",
  "onnxruntime-react-native",
  "android",
  "build.gradle",
);

if (!fs.existsSync(gradlePath)) {
  console.log("[patch-ort] onnxruntime-react-native/android/build.gradle not found; skipping.");
  process.exit(0);
}

const source = fs.readFileSync(gradlePath, "utf8");
const condition = /VersionNumber\.parse\(REACT_NATIVE_VERSION\)\s*<\s*VersionNumber\.parse\([\"']0\.71[\"']\)/g;
const patched = source.replace(condition, "false");

if (patched !== source) {
  fs.writeFileSync(gradlePath, patched);
  console.log("[patch-ort] Replaced the Gradle 9-incompatible VersionNumber condition with false.");
} else {
  console.log("[patch-ort] No VersionNumber < 0.71 condition found; nothing to change.");
}
