import { Asset } from "expo-asset";
import * as FileSystem from "expo-file-system/legacy";
import * as ImageManipulator from "expo-image-manipulator";

const DETECTION_MODEL = require("../../assets/models/det.onnx");
const RECOGNITION_MODEL = require("../../assets/models/arabic_rec.onnx");
const DICTIONARY_MODEL = require("../../assets/models/arabic_dict.txt");
const MODEL_DIRECTORY = `${FileSystem.documentDirectory}hishflow-models/`;
const OCR_CACHE_DIRECTORY = `${FileSystem.cacheDirectory}hishflow-ocr/`;
const MODEL_FILES = [
  { moduleId: DETECTION_MODEL, name: "det.onnx", minimumBytes: 1024 * 1024 },
  { moduleId: RECOGNITION_MODEL, name: "arabic_rec.onnx", minimumBytes: 1024 * 1024 },
  { moduleId: DICTIONARY_MODEL, name: "arabic_dict.txt", minimumBytes: 128 },
];

let servicePromise;

function base64ToArrayBuffer(value) {
  const binary = globalThis.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

async function ensureLocalAsset(moduleId, name, minimumBytes) {
  await FileSystem.makeDirectoryAsync(MODEL_DIRECTORY, { intermediates: true });
  const targetUri = `${MODEL_DIRECTORY}${name}`;
  const existing = await FileSystem.getInfoAsync(targetUri);
  if (!existing.exists || (existing.size || 0) < minimumBytes) {
    const asset = Asset.fromModule(moduleId);
    await asset.downloadAsync();
    const sourceUri = asset.localUri || asset.uri;
    await FileSystem.deleteAsync(targetUri, { idempotent: true });
    await FileSystem.copyAsync({ from: sourceUri, to: targetUri });
  }
  const verified = await FileSystem.getInfoAsync(targetUri);
  if (!verified.exists || (verified.size || 0) < minimumBytes) {
    throw new Error(`ملف نموذج OCR المحلي غير صالح: ${name}`);
  }
  return targetUri;
}

async function localFileToArrayBuffer(uri) {
  const base64 = await FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return base64ToArrayBuffer(base64);
}

async function uriToArrayBuffer(uri) {
  return localFileToArrayBuffer(uri);
}

async function prepareLocalJpeg(uri) {
  await FileSystem.makeDirectoryAsync(OCR_CACHE_DIRECTORY, { intermediates: true });
  const transformed = await ImageManipulator.manipulateAsync(
    uri,
    [{ resize: { width: 1280 } }],
    { compress: 0.92, format: ImageManipulator.SaveFormat.JPEG },
  );
  const targetUri = `${OCR_CACHE_DIRECTORY}input-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`;
  await FileSystem.copyAsync({ from: transformed.uri, to: targetUri });
  const info = await FileSystem.getInfoAsync(targetUri);
  if (!info.exists || (info.size || 0) === 0) {
    throw new Error("تعذر إنشاء ملف JPEG محلي صالح للصورة");
  }
  return targetUri;
}

async function getService() {
  if (!servicePromise) {
    servicePromise = (async () => {
      const [{ PaddleOcrService }, localFiles] = await Promise.all([
        Promise.resolve(require("ppu-paddle-ocr/mobile")),
        Promise.all(MODEL_FILES.map(({ moduleId, name, minimumBytes }) => ensureLocalAsset(moduleId, name, minimumBytes))),
      ]);
      const [detectionPath, recognitionPath, dictionaryPath] = localFiles;
      const [detection, recognition, dictionary] = await Promise.all(localFiles.map(localFileToArrayBuffer));
      const service = new PaddleOcrService({
        model: {
          // ppu-paddle-ocr's mobile loader accepts buffers; these buffers are
          // read from the verified persistent local paths above, never asset://.
          detection,
          recognition,
          charactersDictionary: dictionary,
        },
        session: { executionProviders: ["cpu"] },
        detection: { maxSideLength: 1920 },
        recognition: {
          strategy: "per-box",
          minimumConfidence: 0.15,
          charactersDictionary: [],
        },
      });
      void detectionPath;
      void recognitionPath;
      void dictionaryPath;
      await service.initialize();
      return service;
    })().catch((error) => {
      servicePromise = undefined;
      throw error;
    });
  }
  return servicePromise;
}

function normalizeDigits(value) {
  return value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

function cleanForCsv(value) {
  const digits = normalizeDigits(value);
  return digits
    .replace(/(?<=\d)[٫](?=\d)/g, ".")
    .replace(/[|_~,،]/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function sortArabicResults(results) {
  const averageHeight = results.length
    ? results.reduce((sum, item) => sum + item.box.height, 0) / results.length
    : 0;
  const tolerance = Math.max(2, averageHeight * 0.6);
  const lines = [];

  for (const item of results) {
    const top = item.box.y;
    let line = lines.find((candidate) => Math.abs(candidate.top - top) <= tolerance);
    if (!line) {
      line = { top, items: [] };
      lines.push(line);
    }
    line.items.push(item);
    line.top = line.items.reduce((sum, entry) => sum + entry.box.y, 0) / line.items.length;
  }

  return lines
    .sort((a, b) => a.top - b.top)
    .map((line) => line.items
      .sort((a, b) => b.box.x - a.box.x)
      .map((item) => cleanForCsv(item.text))
      .filter(Boolean)
      .join(" "))
    .filter(Boolean)
    .join("\n");
}

export async function recognizeArabicOCR(uri) {
  const localJpegUri = await prepareLocalJpeg(uri);
  try {
    // The mobile API accepts ArrayBuffer/Canvas, not file:// strings.
    const image = await uriToArrayBuffer(localJpegUri);
    const result = await (await getService()).recognize(image, {
      strategy: "per-box",
      minimumConfidence: 0.15,
      flatten: true,
    });
    return sortArabicResults(result.results || []);
  } finally {
    await FileSystem.deleteAsync(localJpegUri, { idempotent: true });
  }
}

export async function destroyArabicOCR() {
  if (servicePromise) {
    const service = await servicePromise;
    await service.destroy();
    servicePromise = undefined;
  }
}
